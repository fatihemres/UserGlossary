/**
 * User Glossary V2.2 — Server-Side User Administration Edge Function.
 *
 * Security invariants:
 * - Exclusively holds SUPABASE_SERVICE_ROLE_KEY inside the Edge runtime (zero client secrets).
 * - Enforces application/json Content-Type (415) and strict 64 KiB body size limit (413).
 * - Enforces strict per-action field allowlists, strict primitive types, control-character
 *   rejection, duplicate-grant rejection, and preserved 6-code-point / 72-UTF-8-byte password rules.
 * - Verifies live GoTrue session via GET /auth/v1/user on every call (revoked tokens denied immediately).
 * - Admin actions additionally require active=true, role='admin', must_change_password=false in PostgreSQL.
 * - Mandatory first-login password change ('complete_password_change') updates GoTrue FIRST and clears
 *   must_change_password ONLY upon GoTrue success (zero PostgREST flag-flip bypass).
 * - Enforces B-5 60-minute JWT expiry window warning on reactivation after suspension.
 * - Enforces last-active-admin protection and returns standardized sanitized errors ({ error, code, requestId }).
 * - Emits strictly sanitized operational logs (never logs passwords, emails, tokens, reasons, or company data).
 */

declare const Deno:
  | {
      env: { get(key: string): string | undefined }
      serve(handler: (req: Request) => Response | Promise<Response>): void
    }
  | undefined

export type AdminEnv = { get(key: string): string | undefined }

type Role = 'admin' | 'project_manager' | 'translator'
type GrantInput = {
  accountId: string
  productId?: string | null
  sourceLocale?: string | null
  targetLocale?: string | null
  permissions?: Record<string, boolean>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALE_RE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/
const B5_JWT_WINDOW_MS = 60 * 60 * 1000
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_CLEANUP_DRAIN_BYTES = 256 * 1024
const MAX_CLEANUP_DRAIN_MS = 500
const MAX_EMAIL_LENGTH = 254
const MAX_DISPLAY_NAME_CODE_POINTS = 120
const MAX_REASON_CODE_POINTS = 240

const ALLOWED_ACTIONS = new Set([
  'complete_password_change',
  'list_users',
  'create_user',
  'update_user',
  'suspend_user',
  'reactivate_user',
  'reset_password',
])

const ACTION_ALLOWED_KEYS: Record<string, Set<string>> = {
  complete_password_change: new Set(['action', 'newPassword']),
  list_users: new Set(['action']),
  create_user: new Set([
    'action',
    'email',
    'displayName',
    'role',
    'temporaryPassword',
    'permissionOverrides',
    'grants',
  ]),
  update_user: new Set([
    'action',
    'userId',
    'displayName',
    'role',
    'permissionOverrides',
    'grants',
  ]),
  suspend_user: new Set(['action', 'userId', 'suspectedCompromise', 'reason']),
  reactivate_user: new Set(['action', 'userId', 'acknowledgeTokenWindow']),
  reset_password: new Set(['action', 'userId', 'temporaryPassword']),
}

const ALLOWED_GRANT_KEYS = new Set([
  'id',
  'accountId',
  'productId',
  'sourceLocale',
  'targetLocale',
  'permissions',
])

const ALLOWED_SCOPE_PERMISSIONS = new Set([
  'viewGlossary',
  'createUserEntry',
  'editOwnEntry',
  'editOtherEntry',
  'createCustomerEntry',
  'editCustomerEntry',
  'softDeleteOwnEntry',
  'softDeleteOtherEntry',
  'importUserGlossary',
  'importCustomerGlossary',
  'mergeCustomerGlossary',
  'exportGlossary',
  'restoreArchivedEntry',
  'manageProducts',
  'manageLanguagePairs',
])
const ALLOWED_GLOBAL_PERMISSIONS = new Set([
  ...ALLOWED_SCOPE_PERMISSIONS,
  'manageAccounts',
  'manageCategories',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

function sanitizePermissionMap(
  raw: unknown,
  scopeOnly: boolean,
): Record<string, boolean> | null {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) return null
  const allow = scopeOnly ? ALLOWED_SCOPE_PERMISSIONS : ALLOWED_GLOBAL_PERMISSIONS
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!allow.has(k) || typeof v !== 'boolean') return null
    out[k] = v
  }
  return out
}

function corsHeaders(
  origin: string | null,
  requestId: string,
  env?: AdminEnv,
): Record<string, string> {
  const allowed = (env?.get('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const allowOrigin =
    origin && (allowed.length === 0 || allowed.includes(origin)) ? origin : (allowed[0] ?? '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Request-Id': requestId,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
  if (allowOrigin) headers['Access-Control-Allow-Origin'] = allowOrigin
  return headers
}

function json(
  status: number,
  body: unknown,
  origin: string | null,
  requestId: string,
  env?: AdminEnv,
  extraHeaders?: Record<string, string>,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin, requestId, env), ...(extraHeaders ?? {}) },
  })
}

function errorJson(
  status: number,
  code: string,
  error: string,
  origin: string | null,
  requestId: string,
  extra?: Record<string, unknown>,
  env?: AdminEnv,
  extraHeaders?: Record<string, string>,
) {
  return json(
    status,
    { error, code, requestId, ...(extra ?? {}) },
    origin,
    requestId,
    env,
    extraHeaders,
  )
}

function logOperational(entry: {
  requestId: string
  action: string
  status: number
  outcome: 'ok' | 'denied' | 'invalid' | 'error'
  actorId: string | null
  durationMs: number
  errorCode?: string
}) {
  // Strictly non-sensitive structured telemetry: zero passwords, tokens, emails, names, reasons, or company data.
  const payload = JSON.stringify({ event: 'admin_users', ...entry })
  if (entry.status >= 500) console.error(payload)
  else if (entry.status >= 400) console.warn(payload)
  else console.info(payload)
}

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

function validatePassword(pw: unknown): string | null {
  if (typeof pw !== 'string' || !pw) return 'Password is required.'
  if (Array.from(pw).length < 6) return 'Password must be at least 6 characters.'
  if (utf8Encoder.encode(pw).length > 72)
    return 'Password must be 72 UTF-8 bytes or fewer (up to 72 ASCII characters; fewer for multi-byte characters).'
  return null
}

function validateDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const len = Array.from(trimmed).length
  if (len < 1 || len > MAX_DISPLAY_NAME_CODE_POINTS || CONTROL_CHAR_RE.test(trimmed)) return null
  return trimmed
}

function validateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (
    !trimmed ||
    trimmed.length > MAX_EMAIL_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed) ||
    !EMAIL_RE.test(trimmed)
  ) {
    return null
  }
  return trimmed
}

function validateReason(raw: unknown): { ok: true; value: string } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: '' }
  if (typeof raw !== 'string') return { ok: false }
  const trimmed = raw.trim()
  if (Array.from(trimmed).length > MAX_REASON_CODE_POINTS || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false }
  }
  return { ok: true, value: trimmed }
}

function sanitizeGrants(raw: unknown): GrantInput[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 100) return null
  const out: GrantInput[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isPlainObject(item) || !hasOnlyAllowedKeys(item, ALLOWED_GRANT_KEYS)) return null
    if (item.id !== undefined && item.id !== null && item.id !== '') {
      if (typeof item.id !== 'string' || !UUID_RE.test(item.id)) return null
    }
    if (typeof item.accountId !== 'string' || !UUID_RE.test(item.accountId)) return null

    let productId: string | null = null
    if (item.productId !== undefined && item.productId !== null && item.productId !== '') {
      if (typeof item.productId !== 'string' || !UUID_RE.test(item.productId)) return null
      productId = item.productId
    }

    let sourceLocale: string | null = null
    let targetLocale: string | null = null
    if (item.sourceLocale !== undefined && item.sourceLocale !== null && item.sourceLocale !== '') {
      if (typeof item.sourceLocale !== 'string') return null
      sourceLocale = item.sourceLocale.trim()
    }
    if (item.targetLocale !== undefined && item.targetLocale !== null && item.targetLocale !== '') {
      if (typeof item.targetLocale !== 'string') return null
      targetLocale = item.targetLocale.trim()
    }
    if ((sourceLocale === null) !== (targetLocale === null)) return null
    if (sourceLocale && targetLocale) {
      if (
        !LOCALE_RE.test(sourceLocale) ||
        !LOCALE_RE.test(targetLocale) ||
        sourceLocale === targetLocale
      ) {
        return null
      }
    }

    const permissions = sanitizePermissionMap(item.permissions, true)
    if (permissions === null) return null

    const dedupeKey = [
      item.accountId.toLowerCase(),
      productId?.toLowerCase() ?? '*',
      sourceLocale ?? '*',
      targetLocale ?? '*',
    ].join('|')
    if (seen.has(dedupeKey)) return null
    seen.add(dedupeKey)

    out.push({ accountId: item.accountId, productId, sourceLocale, targetLocale, permissions })
  }
  return out
}

async function raceWithDeadline<T>(
  promise: Promise<T>,
  deadline: number,
): Promise<{ settled: true; value: T } | { settled: false }> {
  // Attach a noop rejection handler immediately so any rejection arriving after
  // the deadline expires cannot surface as an unhandled promise rejection.
  promise.catch(() => {})
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    return { settled: false }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => {
        timer = setTimeout(() => resolve({ settled: false }), remainingMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function cancelBounded(
  target: { cancel(): Promise<unknown> },
  deadline: number,
): Promise<void> {
  let cancelPromise: Promise<unknown>
  try {
    cancelPromise = target.cancel()
  } catch {
    return
  }
  try {
    await raceWithDeadline(cancelPromise, deadline)
  } catch {
    // Ignore cancellation errors on already-closed or aborted request streams.
  }
}

async function cancelRequestBody(
  req: Request,
  deadline = Date.now() + MAX_CLEANUP_DRAIN_MS,
): Promise<void> {
  const body = req.body
  if (!body || body.locked) return
  await cancelBounded(body, deadline)
}

/**
 * Safely cleans up an unread or partially read request body on early rejection.
 *
 * Supabase Edge Runtime's UserWorker relay pipes incoming request bodies into the
 * isolate in parallel with awaiting the Response. Canceling a >64 KiB body before
 * EOF can stall the relay's body pipe on warm isolates and surface as gateway 503s.
 *
 * To avoid both relay stalls and unbounded DoS draining:
 * - Declared bodies >= MAX_CLEANUP_DRAIN_BYTES (256 KiB) cancel immediately with zero reads.
 * - Smaller or chunked bodies are discarded in O(1) memory under a single shared
 *   MAX_CLEANUP_DRAIN_MS (500 ms) deadline that bounds both reading and cancellation.
 * - No further chunks are requested once discarded bytes reach or exceed
 *   MAX_CLEANUP_DRAIN_BYTES (256 KiB). Because ReadableStream delivers whole chunks,
 *   a final in-flight chunk that straddles the threshold (or an initial chunk >= 256 KiB)
 *   may push total bytes read past 256 KiB by at most that single chunk before stopping.
 * - Whenever cleanup does not confirm EOF before either bound is hit, cancellation is
 *   initiated within the shared deadline, the reader lock is always released, and the
 *   response signals Connection: close (RFC 9112 §9.6).
 */
async function drainReaderBounded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  initialBytes: number,
  maxBytes = MAX_CLEANUP_DRAIN_BYTES,
  deadline = Date.now() + MAX_CLEANUP_DRAIN_MS,
): Promise<{ drainedCleanly: boolean }> {
  let total = initialBytes
  if (total >= maxBytes) {
    await cancelBounded(reader, deadline)
    return { drainedCleanly: false }
  }
  try {
    while (true) {
      if (deadline - Date.now() <= 0) {
        await cancelBounded(reader, deadline)
        return { drainedCleanly: false }
      }
      const raceResult = await raceWithDeadline(reader.read(), deadline)
      if (!raceResult.settled) {
        await cancelBounded(reader, deadline)
        return { drainedCleanly: false }
      }
      const { done, value } = raceResult.value
      if (done) return { drainedCleanly: true }
      if (value) {
        total += value.byteLength
        if (total >= maxBytes) {
          await cancelBounded(reader, deadline)
          return { drainedCleanly: false }
        }
      }
    }
  } catch {
    await cancelBounded(reader, deadline)
    return { drainedCleanly: false }
  }
}

async function cleanupRequestBody(req: Request): Promise<{ drainedCleanly: boolean }> {
  const body = req.body
  if (!body) return { drainedCleanly: true }
  if (body.locked) return { drainedCleanly: false }

  const deadline = Date.now() + MAX_CLEANUP_DRAIN_MS
  const contentLengthRaw = req.headers.get('content-length')
  if (contentLengthRaw !== null) {
    const declared = Number(contentLengthRaw)
    if (Number.isFinite(declared) && declared >= MAX_CLEANUP_DRAIN_BYTES) {
      await cancelRequestBody(req, deadline)
      return { drainedCleanly: false }
    }
  }

  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    reader = body.getReader()
  } catch {
    await cancelRequestBody(req, deadline)
    return { drainedCleanly: false }
  }
  try {
    return await drainReaderBounded(reader, 0, MAX_CLEANUP_DRAIN_BYTES, deadline)
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Ignore release failures on already-closed streams.
    }
  }
}

async function readBoundedRawBytes(
  req: Request,
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: number; code: string; error: string; closeConnection: boolean }
> {
  const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    const { drainedCleanly } = await cleanupRequestBody(req)
    return {
      ok: false,
      status: 415,
      code: 'unsupported_media_type',
      error: 'Content-Type must be application/json.',
      closeConnection: !drainedCleanly,
    }
  }
  const contentLengthRaw = req.headers.get('content-length')
  if (contentLengthRaw !== null) {
    const declared = Number(contentLengthRaw)
    if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
      const { drainedCleanly } = await cleanupRequestBody(req)
      return {
        ok: false,
        status: 413,
        code: 'payload_too_large',
        error: 'Request payload exceeds the 64 KiB limit.',
        closeConnection: !drainedCleanly,
      }
    }
  }

  let bytes: Uint8Array
  if (req.body) {
    let reader: ReadableStreamDefaultReader<Uint8Array>
    try {
      reader = req.body.getReader()
    } catch {
      await cancelRequestBody(req)
      return {
        ok: false,
        status: 400,
        code: 'invalid_json',
        error: 'Invalid JSON request body.',
        closeConnection: true,
      }
    }
    const chunks: Uint8Array[] = []
    let total = 0
    let streamFinished = false
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          streamFinished = true
          break
        }
        if (value) {
          total += value.byteLength
          if (total > MAX_REQUEST_BYTES) {
            chunks.length = 0
            const { drainedCleanly } = await drainReaderBounded(
              reader,
              total,
              MAX_CLEANUP_DRAIN_BYTES,
              Date.now() + MAX_CLEANUP_DRAIN_MS,
            )
            streamFinished = true
            return {
              ok: false,
              status: 413,
              code: 'payload_too_large',
              error: 'Request payload exceeds the 64 KiB limit.',
              closeConnection: !drainedCleanly,
            }
          }
          chunks.push(value)
        }
      }
    } catch {
      await cancelBounded(reader, Date.now() + MAX_CLEANUP_DRAIN_MS)
      streamFinished = true
      return {
        ok: false,
        status: 400,
        code: 'invalid_json',
        error: 'Invalid JSON request body.',
        closeConnection: true,
      }
    } finally {
      if (!streamFinished) {
        await cancelBounded(reader, Date.now() + MAX_CLEANUP_DRAIN_MS)
      }
      try {
        reader.releaseLock()
      } catch {
        // Ignore release failures on already-closed streams.
      }
    }
    bytes = new Uint8Array(total)
    let offset = 0
    for (const c of chunks) {
      bytes.set(c, offset)
      offset += c.byteLength
    }
  } else {
    bytes = new Uint8Array(0)
  }
  return { ok: true, bytes }
}

function parsePlainJsonObject(
  bytes: Uint8Array,
): { ok: true; body: Record<string, unknown> } | { ok: false; status: number; code: string; error: string } {
  let parsed: unknown
  try {
    const text = utf8Decoder.decode(bytes)
    parsed = JSON.parse(text)
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'invalid_json',
      error: 'Invalid JSON request body.',
    }
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_json',
      error: 'Request body must be a JSON object.',
    }
  }
  return { ok: true, body: parsed }
}

function mapAuthCreateError(
  upstreamStatus: number,
  payload: { msg?: unknown; message?: unknown; error_code?: unknown },
): { status: number; code: string; error: string; outcome: 'invalid' | 'error' } {
  if (upstreamStatus >= 500) {
    return {
      status: 502,
      code: 'upstream_auth_error',
      error: 'Authentication service is temporarily unavailable.',
      outcome: 'error',
    }
  }
  if (upstreamStatus === 429) {
    return {
      status: 503,
      code: 'upstream_rate_limited',
      error: 'Authentication service is temporarily busy. Try again shortly.',
      outcome: 'error',
    }
  }
  const combined =
    `${String(payload.error_code ?? '')} ${String(payload.msg ?? '')} ${String(payload.message ?? '')}`.toLowerCase()
  if (
    combined.includes('already been registered') ||
    combined.includes('already exists') ||
    combined.includes('email_exists')
  ) {
    return {
      status: 409,
      code: 'email_exists',
      error: 'A user with this email already exists.',
      outcome: 'invalid',
    }
  }
  if (upstreamStatus >= 400 && upstreamStatus < 500) {
    if (combined.includes('password')) {
      return {
        status: 400,
        code: 'invalid_password',
        error: 'Password does not meet authentication requirements.',
        outcome: 'invalid',
      }
    }
    return {
      status: 400,
      code: 'auth_create_failed',
      error: 'Could not create auth user.',
      outcome: 'invalid',
    }
  }
  return {
    status: 502,
    code: 'upstream_auth_error',
    error: 'Authentication service is temporarily unavailable.',
    outcome: 'error',
  }
}

function mapAuthUpdateError(
  upstreamStatus: number,
  payload: { msg?: unknown; message?: unknown; error_code?: unknown },
  fallbackCode: string,
  fallbackError: string,
): { status: number; code: string; error: string; outcome: 'invalid' | 'error' } {
  if (upstreamStatus === 404) {
    return {
      status: 404,
      code: 'not_found',
      error: 'User not found.',
      outcome: 'invalid',
    }
  }
  if (upstreamStatus >= 500) {
    return {
      status: 502,
      code: fallbackCode,
      error: fallbackError,
      outcome: 'error',
    }
  }
  if (upstreamStatus === 429) {
    return {
      status: 503,
      code: 'upstream_rate_limited',
      error: 'Authentication service is temporarily busy. Try again shortly.',
      outcome: 'error',
    }
  }
  const combined =
    `${String(payload.error_code ?? '')} ${String(payload.msg ?? '')} ${String(payload.message ?? '')}`.toLowerCase()
  if (upstreamStatus >= 400 && upstreamStatus < 500 && combined.includes('password')) {
    return {
      status: 400,
      code: 'invalid_password',
      error: 'Password does not meet authentication requirements.',
      outcome: 'invalid',
    }
  }
  return {
    status: 502,
    code: fallbackCode,
    error: fallbackError,
    outcome: 'error',
  }
}

function mapDbMutationError(
  upstreamStatus: number,
  payload: { message?: unknown; code?: unknown } | null,
  fallbackCode: string,
  fallbackError: string,
): { status: number; code: string; error: string; outcome: 'invalid' | 'error' } {
  if (upstreamStatus >= 500) {
    return { status: 502, code: fallbackCode, error: fallbackError, outcome: 'error' }
  }
  const msg = typeof payload?.message === 'string' ? payload.message : ''
  const pgCode = typeof payload?.code === 'string' ? payload.code : ''
  if (msg.includes('Last active administrator cannot be removed or suspended')) {
    return {
      status: 409,
      code: 'last_admin_protected',
      error: 'Last active administrator cannot be removed or suspended.',
      outcome: 'invalid',
    }
  }
  if (msg.includes('Administrators cannot suspend their own active account')) {
    return {
      status: 409,
      code: 'self_suspend_forbidden',
      error: 'Administrators cannot suspend their own active account.',
      outcome: 'invalid',
    }
  }
  if (msg.includes('User not found') || msg.includes('Member not found')) {
    return {
      status: 404,
      code: 'not_found',
      error: 'User not found.',
      outcome: 'invalid',
    }
  }
  if (
    pgCode === '23503' ||
    msg.includes('Invalid scope') ||
    msg.includes('Invalid grants') ||
    msg.includes('Too many scope grants') ||
    msg.includes('Account not found') ||
    msg.includes('Product not found')
  ) {
    return {
      status: 400,
      code: 'invalid_scope',
      error: 'One or more assigned accounts or products are invalid.',
      outcome: 'invalid',
    }
  }
  if (msg.includes('Invalid role')) {
    return {
      status: 400,
      code: 'validation_error',
      error: 'Select a valid role.',
      outcome: 'invalid',
    }
  }
  // Any other upstream PostgREST/PostgreSQL failure is an unexpected server/upstream failure (5xx).
  return { status: 502, code: fallbackCode, error: fallbackError, outcome: 'error' }
}

export async function handleAdminUsersRequest(
  req: Request,
  env: AdminEnv | undefined = typeof Deno !== 'undefined' ? Deno.env : undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const startedAt = Date.now()
  const requestId = crypto.randomUUID()
  const origin = req.headers.get('origin')
  let actionLabel = 'unknown'
  let actorId: string | null = null

  const okJson = (body: unknown) => json(200, body, origin, requestId, env)
  const errResp = (
    status: number,
    code: string,
    error: string,
    extra?: Record<string, unknown>,
    closeConnection = false,
  ) =>
    errorJson(
      status,
      code,
      error,
      origin,
      requestId,
      extra,
      env,
      closeConnection ? { Connection: 'close' } : undefined,
    )

  const respond = (
    status: number,
    res: Response,
    outcome: 'ok' | 'denied' | 'invalid' | 'error',
    errorCode?: string,
  ) => {
    logOperational({
      requestId,
      action: actionLabel,
      status,
      outcome,
      actorId,
      durationMs: Date.now() - startedAt,
      ...(errorCode ? { errorCode } : {}),
    })
    return res
  }

  try {
    if (req.method === 'OPTIONS') {
      const { drainedCleanly } = await cleanupRequestBody(req)
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(origin, requestId, env),
          ...(!drainedCleanly ? { Connection: 'close' } : {}),
        },
      })
    }
    if (req.method !== 'POST') {
      const { drainedCleanly } = await cleanupRequestBody(req)
      return respond(
        405,
        errResp(405, 'method_not_allowed', 'Method not allowed.', undefined, !drainedCleanly),
        'invalid',
        'method_not_allowed',
      )
    }

    const supabaseUrl = env?.get('SUPABASE_URL')?.replace(/\/+$/, '')
    const serviceKey = env?.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      const { drainedCleanly } = await cleanupRequestBody(req)
      return respond(
        500,
        errResp(
          500,
          'server_misconfigured',
          'Server administration environment is not configured.',
          undefined,
          !drainedCleanly,
        ),
        'error',
        'server_misconfigured',
      )
    }

    const authHeader = req.headers.get('authorization') ?? ''
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!jwt) {
      const { drainedCleanly } = await cleanupRequestBody(req)
      return respond(
        401,
        errResp(401, 'unauthorized', 'Authentication required.', undefined, !drainedCleanly),
        'denied',
        'unauthorized',
      )
    }

    const rawBody = await readBoundedRawBytes(req)
    if (!rawBody.ok) {
      return respond(
        rawBody.status,
        errResp(rawBody.status, rawBody.code, rawBody.error, undefined, rawBody.closeConnection),
        'invalid',
        rawBody.code,
      )
    }

    const serviceHeaders = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    }

    async function pgJson<T>(
      path: string,
      init?: RequestInit,
    ): Promise<{ ok: boolean; status: number; data: T | null }> {
      const res = await fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
        ...init,
        headers: { ...serviceHeaders, ...(init?.headers as Record<string, string> | undefined) },
      })
      const text = await res.text()
      let data: T | null = null
      if (text) {
        try {
          data = JSON.parse(text) as T
        } catch {
          data = null
        }
      }
      return { ok: res.ok, status: res.status, data }
    }

    // 1. Live GoTrue session verification (rejects expired, forged, or revoked sessions immediately).
    const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${jwt}` },
    })
    if (!userRes.ok) {
      if (userRes.status === 401 || userRes.status === 403) {
        return respond(
          401,
          errResp(401, 'session_invalid', 'Session expired or revoked. Sign in again.'),
          'denied',
          'session_invalid',
        )
      }
      if (userRes.status === 429) {
        return respond(
          503,
          errResp(
            503,
            'upstream_rate_limited',
            'Authentication service is temporarily busy. Try again shortly.',
          ),
          'error',
          'upstream_rate_limited',
        )
      }
      return respond(
        502,
        errResp(502, 'upstream_auth_error', 'Could not verify session. Try again.'),
        'error',
        'upstream_auth_error',
      )
    }
    const authUser = (await userRes.json().catch(() => null)) as {
      id?: string
      is_anonymous?: boolean
    } | null
    if (!authUser) {
      return respond(
        502,
        errResp(502, 'upstream_auth_error', 'Could not verify session. Try again.'),
        'error',
        'upstream_auth_error',
      )
    }
    if (!authUser.id || authUser.is_anonymous) {
      return respond(
        403,
        errResp(403, 'forbidden', 'Authorized member account required.'),
        'denied',
        'forbidden',
      )
    }
    actorId = authUser.id

    // 2. Verify caller membership row in PostgreSQL.
    const memberRes = await pgJson<
      {
        user_id: string
        active: boolean
        role: Role
        display_name: string
        must_change_password: boolean
      }[]
    >(
      `provisioned_members?user_id=eq.${encodeURIComponent(authUser.id)}&select=user_id,active,role,display_name,must_change_password`,
    )
    if (!memberRes.ok) {
      return respond(
        502,
        errResp(502, 'upstream_error', 'Could not verify membership status.'),
        'error',
        'upstream_error',
      )
    }
    const caller = memberRes.data?.[0]
    if (!caller || !caller.active) {
      return respond(
        403,
        errResp(403, 'membership_inactive', 'Access denied. Membership is inactive.'),
        'denied',
        'membership_inactive',
      )
    }

    const parsedBody = parsePlainJsonObject(rawBody.bytes)
    if (!parsedBody.ok) {
      return respond(
        parsedBody.status,
        errResp(parsedBody.status, parsedBody.code, parsedBody.error),
        'invalid',
        parsedBody.code,
      )
    }
    const body = parsedBody.body

    const rawAction = typeof body.action === 'string' ? body.action : ''
    if (ALLOWED_ACTIONS.has(rawAction)) actionLabel = rawAction

    // 3. Self-service mandatory password change (available to any active member).
    if (rawAction === 'complete_password_change') {
      if (!hasOnlyAllowedKeys(body, ACTION_ALLOWED_KEYS.complete_password_change)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Unexpected request field.'),
          'invalid',
          'validation_error',
        )
      }
      const pwErr = validatePassword(body.newPassword)
      if (pwErr) {
        return respond(
          400,
          errResp(400, 'invalid_password', pwErr),
          'invalid',
          'invalid_password',
        )
      }
      const updRes = await fetchImpl(
        `${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(caller.user_id)}`,
        {
          method: 'PUT',
          headers: serviceHeaders,
          body: JSON.stringify({ password: body.newPassword }),
        },
      )
      if (!updRes.ok) {
        const updPayload = (await updRes.json().catch(() => ({}))) as {
          msg?: unknown
          message?: unknown
          error_code?: unknown
        }
        const mapped = mapAuthUpdateError(
          updRes.status,
          updPayload,
          'auth_update_failed',
          'Could not update password. Try again.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      const clearRes = await pgJson('rpc/admin_complete_password_change', {
        method: 'POST',
        body: JSON.stringify({ p_user_id: caller.user_id }),
      })
      if (!clearRes.ok) {
        return respond(
          502,
          errResp(
            502,
            'profile_finalize_failed',
            'Password updated, but profile state could not be finalized.',
          ),
          'error',
          'profile_finalize_failed',
        )
      }
      return respond(200, okJson({ ok: true }), 'ok')
    }

    // 4. All remaining actions require active Admin who has completed password change.
    if (caller.role !== 'admin' || caller.must_change_password) {
      return respond(
        403,
        errResp(403, 'admin_required', 'Administrator permission required.'),
        'denied',
        'admin_required',
      )
    }

    if (!ALLOWED_ACTIONS.has(rawAction)) {
      return respond(
        400,
        errResp(400, 'unknown_action', 'Unknown administration action.'),
        'invalid',
        'unknown_action',
      )
    }
    if (!hasOnlyAllowedKeys(body, ACTION_ALLOWED_KEYS[rawAction])) {
      return respond(
        400,
        errResp(400, 'validation_error', 'Unexpected request field.'),
        'invalid',
        'validation_error',
      )
    }

    if (rawAction === 'list_users') {
      const [membersQ, grantsQ, auditQ, authListRes] = await Promise.all([
        pgJson<
          {
            user_id: string
            active: boolean
            role: Role
            display_name: string
            must_change_password: boolean
            permission_overrides: Record<string, boolean>
            suspended_at: string | null
            created_at: string
            updated_at: string
          }[]
        >(
          'provisioned_members?select=user_id,active,role,display_name,must_change_password,permission_overrides,suspended_at,created_at,updated_at&order=display_name,created_at',
        ),
        pgJson<
          {
            id: string
            user_id: string
            account_id: string
            product_id: string | null
            source_locale: string | null
            target_locale: string | null
            permissions: Record<string, boolean>
          }[]
        >('member_grants?select=id,user_id,account_id,product_id,source_locale,target_locale,permissions'),
        pgJson<
          {
            id: string
            actor_id: string
            target_user_id: string | null
            action: string
            details: Record<string, unknown>
            created_at: string
          }[]
        >(
          'admin_audit_log?select=id,actor_id,target_user_id,action,details,created_at&order=created_at.desc&limit=100',
        ),
        fetchImpl(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1000`, {
          headers: serviceHeaders,
        }),
      ])
      if (!membersQ.ok || !grantsQ.ok || !auditQ.ok || !authListRes.ok) {
        return respond(
          502,
          errResp(502, 'upstream_error', 'Could not load user directory.'),
          'error',
          'upstream_error',
        )
      }
      const authPayload = (await authListRes.json().catch(() => null)) as {
        users?: { id: string; email?: string; last_sign_in_at?: string | null }[]
      } | null
      if (!authPayload) {
        return respond(
          502,
          errResp(502, 'upstream_error', 'Could not load user directory.'),
          'error',
          'upstream_error',
        )
      }
      const authById = new Map((authPayload.users ?? []).map((u) => [u.id, u]))
      const grantsByUser = new Map<
        string,
        {
          id: string
          accountId: string
          productId: string | null
          sourceLocale: string | null
          targetLocale: string | null
          permissions: Record<string, boolean>
        }[]
      >()
      for (const g of grantsQ.data ?? []) {
        const list = grantsByUser.get(g.user_id) ?? []
        list.push({
          id: g.id,
          accountId: g.account_id,
          productId: g.product_id,
          sourceLocale: g.source_locale,
          targetLocale: g.target_locale,
          permissions: g.permissions ?? {},
        })
        grantsByUser.set(g.user_id, list)
      }
      const nameById = new Map(
        (membersQ.data ?? []).map((m) => [
          m.user_id,
          m.display_name || authById.get(m.user_id)?.email || 'Team member',
        ]),
      )

      const users = (membersQ.data ?? []).map((m) => {
        const au = authById.get(m.user_id)
        return {
          userId: m.user_id,
          email: au?.email ?? '',
          displayName: m.display_name,
          role: m.role,
          active: m.active,
          mustChangePassword: m.must_change_password,
          suspendedAt: m.suspended_at,
          createdAt: m.created_at,
          updatedAt: m.updated_at,
          lastSignInAt: au?.last_sign_in_at ?? null,
          permissionOverrides: m.role === 'admin' ? {} : (m.permission_overrides ?? {}),
          grants: grantsByUser.get(m.user_id) ?? [],
        }
      })
      const auditLog = (auditQ.data ?? []).map((a) => ({
        id: a.id,
        action: a.action,
        actorName: nameById.get(a.actor_id) ?? 'System',
        targetName: a.target_user_id ? (nameById.get(a.target_user_id) ?? 'Member') : null,
        details: a.details,
        createdAt: a.created_at,
      }))
      return respond(200, okJson({ users, auditLog }), 'ok')
    }

    if (rawAction === 'create_user') {
      const email = validateEmail(body.email)
      const displayName = validateDisplayName(body.displayName)
      const role = body.role as Role
      const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
      const grants = sanitizeGrants(body.grants)
      const pwErr = validatePassword(body.temporaryPassword)
      if (!email) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Enter a valid email address.'),
          'invalid',
          'validation_error',
        )
      }
      if (!displayName) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Enter a full name (1–120 characters).'),
          'invalid',
          'validation_error',
        )
      }
      if (!['admin', 'project_manager', 'translator'].includes(role)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Select a valid role.'),
          'invalid',
          'validation_error',
        )
      }
      if (pwErr) {
        return respond(
          400,
          errResp(400, 'invalid_password', pwErr),
          'invalid',
          'invalid_password',
        )
      }
      if (permissionOverrides === null) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid permission overrides.'),
          'invalid',
          'validation_error',
        )
      }
      if (grants === null) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid scope assignments.'),
          'invalid',
          'validation_error',
        )
      }

      const createAuthRes = await fetchImpl(`${supabaseUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: serviceHeaders,
        body: JSON.stringify({
          email,
          password: body.temporaryPassword,
          email_confirm: true,
          user_metadata: { display_name: displayName },
        }),
      })
      const createdAuth = (await createAuthRes.json().catch(() => ({}))) as {
        id?: string
        msg?: string
        message?: string
        error_code?: string
      }
      if (!createAuthRes.ok || !createdAuth.id) {
        const mapped = mapAuthCreateError(createAuthRes.status, createdAuth)
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }

      const dbRes = await pgJson<{ message?: string; code?: string }>('rpc/admin_upsert_member_v2', {
        method: 'POST',
        body: JSON.stringify({
          p_actor: caller.user_id,
          p_user_id: createdAuth.id,
          p_display_name: displayName,
          p_role: role,
          p_must_change: true,
          p_permission_overrides: role === 'admin' ? {} : permissionOverrides,
          p_grants: role === 'admin' ? [] : grants,
          p_action: 'create_user',
        }),
      })
      if (!dbRes.ok) {
        await fetchImpl(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(createdAuth.id)}`, {
          method: 'DELETE',
          headers: serviceHeaders,
        }).catch(() => {})
        const mapped = mapDbMutationError(
          dbRes.status,
          dbRes.data,
          'provision_failed',
          'Could not provision user.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      return respond(200, okJson({ ok: true, userId: createdAuth.id }), 'ok')
    }

    if (rawAction === 'update_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      const displayName = validateDisplayName(body.displayName)
      const role = body.role as Role
      const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
      const grants = sanitizeGrants(body.grants)
      if (!UUID_RE.test(userId)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid user ID.'),
          'invalid',
          'validation_error',
        )
      }
      if (!displayName) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Enter a full name (1–120 characters).'),
          'invalid',
          'validation_error',
        )
      }
      if (!['admin', 'project_manager', 'translator'].includes(role)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Select a valid role.'),
          'invalid',
          'validation_error',
        )
      }
      if (permissionOverrides === null) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid permission overrides.'),
          'invalid',
          'validation_error',
        )
      }
      if (grants === null) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid scope assignments.'),
          'invalid',
          'validation_error',
        )
      }

      const dbRes = await pgJson<{ message?: string; code?: string }>('rpc/admin_upsert_member_v2', {
        method: 'POST',
        body: JSON.stringify({
          p_actor: caller.user_id,
          p_user_id: userId,
          p_display_name: displayName,
          p_role: role,
          p_must_change: false,
          p_permission_overrides: role === 'admin' ? {} : permissionOverrides,
          p_grants: role === 'admin' ? [] : grants,
          p_action: 'update_user',
        }),
      })
      if (!dbRes.ok) {
        const mapped = mapDbMutationError(
          dbRes.status,
          dbRes.data,
          'update_failed',
          'Could not update user.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      return respond(200, okJson({ ok: true }), 'ok')
    }

    if (rawAction === 'suspend_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      if (!UUID_RE.test(userId)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid user ID.'),
          'invalid',
          'validation_error',
        )
      }
      if (
        body.suspectedCompromise !== undefined &&
        typeof body.suspectedCompromise !== 'boolean'
      ) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid suspension flag.'),
          'invalid',
          'validation_error',
        )
      }
      const reasonCheck = validateReason(body.reason)
      if (!reasonCheck.ok) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Suspension reason must be plain text up to 240 characters.'),
          'invalid',
          'validation_error',
        )
      }
      const suspectedCompromise = body.suspectedCompromise === true
      const reason = reasonCheck.value

      const dbRes = await pgJson<{ message?: string; code?: string }>('rpc/admin_set_status', {
        method: 'POST',
        body: JSON.stringify({
          p_actor: caller.user_id,
          p_user_id: userId,
          p_active: false,
          p_details: {
            suspectedCompromise,
            ...(reason ? { reason } : {}),
            sessionsRevoked: true,
          },
        }),
      })
      if (!dbRes.ok) {
        const mapped = mapDbMutationError(
          dbRes.status,
          dbRes.data,
          'suspend_failed',
          'Could not suspend user.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      await fetchImpl(
        `${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout?scope=global`,
        {
          method: 'POST',
          headers: serviceHeaders,
        },
      ).catch(() => {})
      return respond(200, okJson({ ok: true }), 'ok')
    }

    if (rawAction === 'reactivate_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      if (!UUID_RE.test(userId)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid user ID.'),
          'invalid',
          'validation_error',
        )
      }
      if (
        body.acknowledgeTokenWindow !== undefined &&
        typeof body.acknowledgeTokenWindow !== 'boolean'
      ) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid acknowledgement flag.'),
          'invalid',
          'validation_error',
        )
      }
      const acknowledgeTokenWindow = body.acknowledgeTokenWindow === true

      const targetQ = await pgJson<{ suspended_at: string | null; active: boolean }[]>(
        `provisioned_members?user_id=eq.${encodeURIComponent(userId)}&select=suspended_at,active`,
      )
      if (!targetQ.ok) {
        return respond(
          502,
          errResp(502, 'upstream_error', 'Could not verify user status.'),
          'error',
          'upstream_error',
        )
      }
      const target = targetQ.data?.[0]
      if (!target) {
        return respond(
          404,
          errResp(404, 'not_found', 'User not found.'),
          'invalid',
          'not_found',
        )
      }
      if (target.suspended_at) {
        const elapsed = Date.now() - new Date(target.suspended_at).getTime()
        if (elapsed < B5_JWT_WINDOW_MS && !acknowledgeTokenWindow) {
          const safeAfter = new Date(
            new Date(target.suspended_at).getTime() + B5_JWT_WINDOW_MS,
          ).toISOString()
          return respond(
            409,
            errResp(
              409,
              'token_window_ack_required',
              `Access tokens issued before suspension may remain valid until ${safeAfter}. Confirm the token-expiry acknowledgement before reactivating.`,
              { requiresTokenWindowAck: true, safeAfter },
            ),
            'invalid',
            'token_window_ack_required',
          )
        }
      }

      const dbRes = await pgJson<{ message?: string; code?: string }>('rpc/admin_set_status', {
        method: 'POST',
        body: JSON.stringify({
          p_actor: caller.user_id,
          p_user_id: userId,
          p_active: true,
          p_details: { acknowledgeTokenWindow },
        }),
      })
      if (!dbRes.ok) {
        const mapped = mapDbMutationError(
          dbRes.status,
          dbRes.data,
          'reactivate_failed',
          'Could not reactivate user.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      return respond(200, okJson({ ok: true }), 'ok')
    }

    if (rawAction === 'reset_password') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      const pwErr = validatePassword(body.temporaryPassword)
      if (!UUID_RE.test(userId)) {
        return respond(
          400,
          errResp(400, 'validation_error', 'Invalid user ID.'),
          'invalid',
          'validation_error',
        )
      }
      if (pwErr) {
        return respond(
          400,
          errResp(400, 'invalid_password', pwErr),
          'invalid',
          'invalid_password',
        )
      }

      const updRes = await fetchImpl(
        `${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
        {
          method: 'PUT',
          headers: serviceHeaders,
          body: JSON.stringify({ password: body.temporaryPassword }),
        },
      )
      if (!updRes.ok) {
        const updPayload = (await updRes.json().catch(() => ({}))) as {
          msg?: unknown
          message?: unknown
          error_code?: unknown
        }
        const mapped = mapAuthUpdateError(
          updRes.status,
          updPayload,
          'auth_reset_failed',
          'Could not reset user password.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }

      await fetchImpl(
        `${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout?scope=global`,
        {
          method: 'POST',
          headers: serviceHeaders,
        },
      ).catch(() => {})

      const dbRes = await pgJson<{ message?: string; code?: string }>('rpc/admin_mark_password_reset', {
        method: 'POST',
        body: JSON.stringify({ p_actor: caller.user_id, p_user_id: userId }),
      })
      if (!dbRes.ok) {
        const mapped = mapDbMutationError(
          dbRes.status,
          dbRes.data,
          'reset_finalize_failed',
          'Password updated, but reset flag failed.',
        )
        return respond(
          mapped.status,
          errResp(mapped.status, mapped.code, mapped.error),
          mapped.outcome,
          mapped.code,
        )
      }
      return respond(200, okJson({ ok: true }), 'ok')
    }

    return respond(
      400,
      errResp(400, 'unknown_action', 'Unknown administration action.'),
      'invalid',
      'unknown_action',
    )
  } catch {
    await cancelRequestBody(req)
    return respond(
      500,
      errResp(500, 'internal_error', 'An unexpected server error occurred.', undefined, true),
      'error',
      'internal_error',
    )
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req: Request) => handleAdminUsersRequest(req, Deno.env))
}
