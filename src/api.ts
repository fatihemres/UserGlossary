import { createClient } from '@supabase/supabase-js'
import type {
  Action,
  AdminAuditRecord,
  AdminUserRecord,
  Kind,
  MemberGrant,
  MemberProfile,
  MemberRole,
  PaginatedResult,
  PermissionMap,
  Selection,
  Snapshot,
  TerminologyAuditPageItem,
  TerminologyAuditRecord,
} from './domain/model'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export type AuthSessionBinding = {
  readonly epoch: number
  readonly userId: string
}

export class StaleSessionError extends Error {
  readonly staleSession = true
  constructor(message = 'Session changed before operation completed.') {
    super(message)
    this.name = 'StaleSessionError'
  }
}

export function isStaleSessionError(error: unknown): boolean {
  return (
    error instanceof StaleSessionError ||
    Boolean(
      error &&
        typeof error === 'object' &&
        'staleSession' in error &&
        (error as { staleSession?: unknown }).staleSession === true,
    )
  )
}

export class AuthUnavailableError extends Error {
  readonly authUnavailable = true
  constructor(
    message = 'Authentication service temporarily unavailable. Wait a moment and try again.',
  ) {
    super(message)
    this.name = 'AuthUnavailableError'
  }
}

export function isAuthUnavailableError(error: unknown): error is AuthUnavailableError {
  return (
    error instanceof AuthUnavailableError ||
    Boolean(
      error &&
        typeof error === 'object' &&
        'authUnavailable' in error &&
        (error as { authUnavailable?: unknown }).authUnavailable === true,
    )
  )
}

function isRetryableAuthLookupError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const rec = error as { name?: unknown; status?: unknown }
  const name = typeof rec.name === 'string' ? rec.name : ''
  const status = typeof rec.status === 'number' ? rec.status : undefined
  return (
    name === 'AuthRetryableFetchError' ||
    name === 'AuthUnknownError' ||
    name === 'AuthInvalidTokenResponseError' ||
    name === 'AuthRefreshDiscardedError' ||
    status === 0 ||
    (typeof status === 'number' && status >= 500)
  )
}

let authSessionEpoch = 0
let authSessionUserId: string | null = null
const signalSessionBindings = new WeakMap<AbortSignal, AuthSessionBinding>()

export function getAuthSessionEpoch(): number {
  return authSessionEpoch
}

export function getCurrentAuthSession(): AuthSessionBinding | null {
  if (!authSessionUserId) return null
  return { epoch: authSessionEpoch, userId: authSessionUserId }
}

export function isAuthSessionActive(binding?: AuthSessionBinding | null): boolean {
  if (!binding) return false
  return binding.epoch === authSessionEpoch && binding.userId === authSessionUserId
}

export function advanceAuthSessionEpoch(nextUserId: string | null = null): number {
  authSessionEpoch += 1
  authSessionUserId = nextUserId
  return authSessionEpoch
}

async function isCurrentBearer(
  binding: AuthSessionBinding | null,
  sentAuth: string | null,
): Promise<boolean> {
  if (!client || !isAuthSessionActive(binding) || !sentAuth) return false
  try {
    const { data } = await client.auth.getSession()
    if (!isAuthSessionActive(binding)) return false
    const activeToken = data.session?.access_token
    const activeUserId = data.session?.user?.id
    return Boolean(
      activeToken &&
        activeUserId === binding!.userId &&
        sentAuth === `Bearer ${activeToken}`,
    )
  } catch {
    return false
  }
}

async function resolveBoundBearer(binding: AuthSessionBinding): Promise<string> {
  if (!client || !isAuthSessionActive(binding)) throw new StaleSessionError()
  let sessionData: { session: { access_token?: string; user?: { id?: string } } | null }
  let sessionError: unknown
  try {
    const res = await client.auth.getSession()
    sessionData = res.data
    sessionError = res.error
  } catch {
    if (!isAuthSessionActive(binding)) throw new StaleSessionError()
    throw new AuthUnavailableError()
  }
  if (!isAuthSessionActive(binding)) throw new StaleSessionError()
  const token = sessionData.session?.access_token
  const tokenUserId = sessionData.session?.user?.id
  if (token) {
    if (tokenUserId !== binding.userId) {
      throw new StaleSessionError()
    }
    return `Bearer ${token}`
  }
  // Session binding is still owned by this mounted user, but no verified token is
  // currently available. Separate transient auth service unavailability (recoverable;
  // keep user signed in and preserve drafts/partial progress) from non-retryable
  // session expiration or revocation.
  if (isRetryableAuthLookupError(sessionError)) {
    throw new AuthUnavailableError()
  }
  if (isAuthSessionActive(binding)) {
    window.dispatchEvent(new Event('access-denied'))
  }
  throw new AdminApiError('Session expired. Sign in again.', 401)
}

function createBoundAbortSignal(
  binding: AuthSessionBinding,
  timeoutMs?: number,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController()
  const timer =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? setTimeout(() => {
          controller.abort(new DOMException('Request timed out', 'TimeoutError'))
        }, timeoutMs)
      : undefined
  signalSessionBindings.set(controller.signal, binding)
  return {
    controller,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer)
    },
  }
}

function isScopedRbacDenialMessage(msg: string): boolean {
  return (
    msg.startsWith('Insufficient permissions') ||
    msg.startsWith('Only administrators') ||
    msg.startsWith('Administrator permission required') ||
    msg.startsWith('Explicit confirmation') ||
    msg.startsWith('Translators can') ||
    msg.startsWith('Translators cannot')
  )
}

function isAdminMembershipDenialMessage(msg: string): boolean {
  return (
    msg === 'Access denied. Membership is inactive.' ||
    msg === 'Authorized member account required.'
  )
}

export const client =
  key &&
  !key.endsWith('REPLACE_ME') &&
  /^https:\/\/[^/]+\/?$|^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(url)
    ? createClient(url, key, {
        auth: { persistSession: false, detectSessionInUrl: false },
        global: {
          fetch: async (input, init) => {
            const boundSession = init?.signal ? signalSessionBindings.get(init.signal) : undefined
            if (boundSession && !isAuthSessionActive(boundSession)) {
              throw new DOMException('Superseded session request', 'AbortError')
            }
            if (init?.signal?.aborted) {
              throw new DOMException('Aborted request', 'AbortError')
            }
            const reqEpoch = boundSession?.epoch ?? authSessionEpoch
            const reqUserId = boundSession?.userId ?? authSessionUserId
            const effectiveBinding: AuthSessionBinding | null = reqUserId
              ? { epoch: reqEpoch, userId: reqUserId }
              : null
            const reqUrl =
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url
            const sentAuth =
              new Headers(init?.headers).get('authorization') ??
              (input instanceof Request ? input.headers.get('authorization') : null)
            const result = await fetch(input, { ...init, cache: 'no-store' })
            const targetUrl = result.url || reqUrl
            if (targetUrl.includes('/auth/v1/token')) {
              // Read response body before crossing back into GoTrueClient so a delayed
              // authentication response from a superseded session can never call
              // _saveSession() or overwrite/terminate a newer user's session.
              const bodyText = await result.text()
              if (reqEpoch !== authSessionEpoch) {
                throw new DOMException('Superseded authentication request', 'AbortError')
              }
              return new Response(bodyText, {
                status: result.status,
                statusText: result.statusText,
                headers: result.headers,
              })
            }
            if (boundSession && !isAuthSessionActive(boundSession)) {
              throw new DOMException('Superseded session response', 'AbortError')
            }
            if ((result.status === 401 || result.status === 403) && targetUrl.includes('/rest/v1/')) {
              if (result.status === 401) {
                if (await isCurrentBearer(effectiveBinding, sentAuth)) {
                  window.dispatchEvent(new Event('access-denied'))
                }
              } else {
                const parsed = (await result.clone().json().catch(() => null)) as {
                  message?: unknown
                } | null
                const msg = typeof parsed?.message === 'string' ? parsed.message : ''
                if (!isScopedRbacDenialMessage(msg) && isAuthSessionActive(effectiveBinding)) {
                  window.dispatchEvent(new Event('access-denied'))
                }
              }
            }
            return result
          },
        },
      })
    : null

async function failIfCurrent(
  error: { code?: string; message?: string },
  binding: AuthSessionBinding,
  sentAuth: string | null,
): Promise<never> {
  if (!isAuthSessionActive(binding)) throw new StaleSessionError()
  const msg = typeof error.message === 'string' ? error.message : ''
  // Trigger global sign-out only on membership/session denial (not scoped RBAC denials)
  // and only when the failing RPC belongs to the currently active auth session.
  const isJwtDenial = ['PGRST301', 'PGRST302', 'PGRST303'].includes(error.code ?? '')
  const isMembershipDenial =
    error.code === '42501' &&
    (!msg || msg === 'Membership required' || msg.startsWith('Client upgrade required'))
  if (isJwtDenial && (await isCurrentBearer(binding, sentAuth))) {
    window.dispatchEvent(new Event('access-denied'))
  } else if (isMembershipDenial && isAuthSessionActive(binding)) {
    window.dispatchEvent(new Event('access-denied'))
  } else if (
    error.code === '42501' &&
    msg.startsWith('Administrator permission required') &&
    isAuthSessionActive(binding)
  ) {
    // Admin audit RPCs use caller_role() != 'admin' for both role downgrade and
    // membership withdrawal. Refresh the active profile via glossary_me so a
    // downgraded member loses only admin views while a revoked member signs out.
    window.dispatchEvent(new Event('profile-refresh'))
  }
  throw error
}

async function callRpc<T>(
  fn: string,
  args?: Record<string, unknown>,
  timeoutMs?: number,
  session?: AuthSessionBinding,
): Promise<T> {
  const binding = session ?? getCurrentAuthSession()
  if (!binding || !isAuthSessionActive(binding)) throw new StaleSessionError()
  const verifiedBearer = await resolveBoundBearer(binding)
  if (!isAuthSessionActive(binding)) throw new StaleSessionError()
  const { controller, cleanup } = createBoundAbortSignal(binding, timeoutMs)
  try {
    if (!isAuthSessionActive(binding) || controller.signal.aborted) throw new StaleSessionError()
    const base = args ? client!.rpc(fn, args) : client!.rpc(fn)
    const query = base.setHeader('Authorization', verifiedBearer).abortSignal(controller.signal)
    const { data, error } = await query
    if (!isAuthSessionActive(binding)) throw new StaleSessionError()
    if (error) await failIfCurrent(error, binding, verifiedBearer)
    return data as T
  } finally {
    cleanup()
  }
}

export async function me(session?: AuthSessionBinding): Promise<MemberProfile> {
  const data = await callRpc<MemberProfile>('glossary_me', undefined, 12000, session)
  if (!data || typeof data.userId !== 'string') throw new Error('Missing member profile')
  return data
}

export async function revision(session?: AuthSessionBinding) {
  const data = await callRpc<number>('glossary_revision', undefined, 12000, session)
  if (!Number.isSafeInteger(data)) throw new Error('Missing revision')
  return data
}

export async function read(scope: Selection, session?: AuthSessionBinding) {
  const data = await callRpc<Snapshot>(
    'glossary_snapshot_v2',
    {
      p_account: scope.accountId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    },
    30000,
    session,
  )
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing snapshot')
  return data
}

export async function exportRead(scope: Selection, session?: AuthSessionBinding) {
  const data = await callRpc<Snapshot>(
    'glossary_export_snapshot_v2',
    {
      p_account: scope.accountId,
      p_product: scope.productId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    },
    30000,
    session,
  )
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing export snapshot')
  return data
}

export async function terminologyAudit(
  filters: {
    userId?: string
    action?: string
    operationSource?: string
    accountId?: string
    dateFrom?: string
    dateTo?: string
    query?: string
    limit?: number
  } = {},
  session?: AuthSessionBinding,
) {
  const data = await callRpc<TerminologyAuditRecord[]>(
    'glossary_admin_audit_v2',
    { filters },
    20000,
    session,
  )
  if (!Array.isArray(data)) throw new Error('Missing audit records')
  return data
}

export async function terminologyAuditPage(
  filters: {
    userId?: string
    action?: string
    operationSource?: string
    accountId?: string
    dateFrom?: string
    dateTo?: string
    query?: string
    page?: number
    pageSize?: number
  } = {},
  session?: AuthSessionBinding,
) {
  const data = await callRpc<PaginatedResult<TerminologyAuditPageItem>>(
    'glossary_admin_audit_page_v2',
    { filters },
    20000,
    session,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing audit page')
  return data
}

export async function terminologyAuditBatch(
  batchId: string,
  page = 1,
  pageSize = 25,
  session?: AuthSessionBinding,
) {
  const data = await callRpc<PaginatedResult<TerminologyAuditRecord>>(
    'glossary_admin_audit_batch_v2',
    {
      p_batch_id: batchId,
      p_page: page,
      p_page_size: pageSize,
    },
    20000,
    session,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing batch audit details')
  return data
}

export async function accessAuditPage(
  filters: {
    userId?: string
    action?: string
    dateFrom?: string
    dateTo?: string
    query?: string
    page?: number
    pageSize?: number
  } = {},
  session?: AuthSessionBinding,
) {
  const data = await callRpc<PaginatedResult<AdminAuditRecord>>(
    'glossary_admin_access_audit_v2',
    { filters },
    20000,
    session,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing access audit page')
  return data
}

export async function write(
  kind: Kind,
  action: Action,
  item: object,
  session?: AuthSessionBinding,
) {
  return callRpc<string>('glossary_write_v2', { kind, action, item }, undefined, session)
}

export async function batch(
  op: string,
  context: object,
  items: object[],
  session?: AuthSessionBinding,
) {
  await callRpc<unknown>('glossary_batch_v2', { op, context, items }, undefined, session)
}

export async function records(context: object, session?: AuthSessionBinding) {
  return callRpc<
    (import('./domain/model').Entry & {
      kind?: 'account' | 'product' | 'category'
      at: string
      scope: string
      category?: string
      inactive: boolean
      inactiveProduct?: boolean
      inactiveCategory?: boolean
      actor: string
      actorName?: string | null
      operation: string
    })[]
  >('glossary_records_v2', { context }, undefined, session)
}

export class AdminApiError extends Error {
  status: number
  requiresTokenWindowAck?: boolean
  safeAfter?: string
  constructor(
    message: string,
    status: number,
    extra?: { requiresTokenWindowAck?: boolean; safeAfter?: string },
  ) {
    super(message)
    this.status = status
    this.requiresTokenWindowAck = extra?.requiresTokenWindowAck
    this.safeAfter = extra?.safeAfter
  }
}

async function adminCall<T>(
  payload: Record<string, unknown>,
  session?: AuthSessionBinding,
): Promise<T> {
  const binding = session ?? getCurrentAuthSession()
  if (!binding || !isAuthSessionActive(binding)) throw new StaleSessionError()
  const verifiedBearer = await resolveBoundBearer(binding)
  if (!isAuthSessionActive(binding)) throw new StaleSessionError()
  const { controller, cleanup } = createBoundAbortSignal(binding, 20000)
  const base = url.replace(/\/+$/, '')
  try {
    if (!isAuthSessionActive(binding) || controller.signal.aborted) throw new StaleSessionError()
    const res = await fetch(`${base}/functions/v1/admin-users`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        apikey: key,
        Authorization: verifiedBearer,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const parsed = (await res.json().catch(() => ({}))) as {
      error?: string
      requiresTokenWindowAck?: boolean
      safeAfter?: string
    }
    if (!isAuthSessionActive(binding)) throw new StaleSessionError()
    const errMsg = typeof parsed.error === 'string' ? parsed.error : ''
    if (res.status === 401 && (await isCurrentBearer(binding, verifiedBearer))) {
      window.dispatchEvent(new Event('access-denied'))
    } else if (
      res.status === 403 &&
      isAdminMembershipDenialMessage(errMsg) &&
      isAuthSessionActive(binding)
    ) {
      window.dispatchEvent(new Event('access-denied'))
    } else if (
      res.status === 403 &&
      errMsg.startsWith('Administrator permission required') &&
      isAuthSessionActive(binding)
    ) {
      window.dispatchEvent(new Event('profile-refresh'))
    }
    if (!res.ok) {
      throw new AdminApiError(errMsg || 'Administration request failed.', res.status, {
        requiresTokenWindowAck: parsed.requiresTokenWindowAck,
        safeAfter: parsed.safeAfter,
      })
    }
    return parsed as T
  } catch (err) {
    if (!isAuthSessionActive(binding) || isStaleSessionError(err)) {
      throw new StaleSessionError()
    }
    throw err
  } finally {
    cleanup()
  }
}

export function completePasswordChange(newPassword: string, session?: AuthSessionBinding) {
  return adminCall<{ ok: true }>({ action: 'complete_password_change', newPassword }, session)
}

export function listAdminUsers(session?: AuthSessionBinding) {
  return adminCall<{ users: AdminUserRecord[]; auditLog: AdminAuditRecord[] }>(
    {
      action: 'list_users',
    },
    session,
  )
}

export function createAdminUser(
  input: {
    email: string
    displayName: string
    role: MemberRole
    temporaryPassword: string
    permissionOverrides?: PermissionMap
    grants: MemberGrant[]
  },
  session?: AuthSessionBinding,
) {
  return adminCall<{ ok: true; userId: string }>({ action: 'create_user', ...input }, session)
}

export function updateAdminUser(
  input: {
    userId: string
    displayName: string
    role: MemberRole
    permissionOverrides?: PermissionMap
    grants: MemberGrant[]
  },
  session?: AuthSessionBinding,
) {
  return adminCall<{ ok: true }>({ action: 'update_user', ...input }, session)
}

export function suspendAdminUser(
  input: {
    userId: string
    suspectedCompromise: boolean
    reason: string
  },
  session?: AuthSessionBinding,
) {
  return adminCall<{ ok: true }>({ action: 'suspend_user', ...input }, session)
}

export function reactivateAdminUser(
  input: {
    userId: string
    acknowledgeTokenWindow: boolean
  },
  session?: AuthSessionBinding,
) {
  return adminCall<{ ok: true }>({ action: 'reactivate_user', ...input }, session)
}

export function resetAdminUserPassword(
  input: { userId: string; temporaryPassword: string },
  session?: AuthSessionBinding,
) {
  return adminCall<{ ok: true }>({ action: 'reset_password', ...input }, session)
}

export function explain(error: unknown) {
  if (isStaleSessionError(error)) return ''
  if (isAuthUnavailableError(error)) return error.message
  if (error instanceof AdminApiError) return error.message
  const { message: raw, code } = (error ?? {}) as { message?: unknown; code?: string }
  const message = typeof raw === 'string' ? raw : ''
  if (message.startsWith('Client upgrade required')) return message
  if (
    message.startsWith('Insufficient permissions') ||
    message.startsWith('Only administrators') ||
    message.startsWith('Administrator permission required') ||
    message.startsWith('Explicit confirmation') ||
    message.startsWith('Translators can') ||
    message.startsWith('Translators cannot')
  )
    return message
  if (code === '42501' || code === 'PGRST301')
    return 'Access denied. Ask the project administrator to check your membership.'
  if (code === '23505') return 'This name or term already exists in this scope.'
  if (code === '23514' && (message?.includes('_safe_text') || message === 'Invalid catalog text'))
    return 'Remove unsupported characters and keep each field within 16,000 characters.'
  if (code === '23514' && message?.includes('valid_examples'))
    return 'Provide up to 4 complete examples, each within 4,000 characters.'
  if (code === '23514') return 'Check the fields. Product names All and General are reserved.'
  if (message === 'Default category cannot be changed')
    return 'The default General category cannot be renamed or archived.'
  if (message === 'Archived category exists')
    return 'An archived category with this name already exists. Restore it from the recycle bin first.'
  if (message === 'Cannot overwrite non-customer glossary entry')
    return 'Customer glossary updates cannot overwrite user-contributed or legacy entries.'
  if (message === 'Last active administrator cannot be removed or suspended')
    return message + '.'
  if (message === 'Active dependents') return 'Move or archive active terms and products first.'
  if (message === 'Review alternatives')
    return 'Refresh and review overlapping translations. Only one conflicting translation may have blank notes.'
  if (message === 'Stale revision' || message?.startsWith('Inactive') || code === '23503')
    return 'This record or scope changed. Close and refresh before trying again.'
  return 'Could not confirm the request. Check the connection and refresh before retrying.'
}
