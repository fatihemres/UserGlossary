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

let authSessionEpoch = 0

export function getAuthSessionEpoch(): number {
  return authSessionEpoch
}

export function advanceAuthSessionEpoch(): number {
  authSessionEpoch += 1
  return authSessionEpoch
}

async function currentBearerAuth(): Promise<string | null> {
  if (!client) return null
  try {
    const { data } = await client.auth.getSession()
    const token = data.session?.access_token
    return token ? `Bearer ${token}` : null
  } catch {
    return null
  }
}

async function isCurrentAuthSession(
  reqEpoch: number,
  sentAuth: string | null,
): Promise<boolean> {
  if (!client || reqEpoch !== authSessionEpoch || !sentAuth) return false
  try {
    const { data } = await client.auth.getSession()
    if (reqEpoch !== authSessionEpoch) return false
    const activeToken = data.session?.access_token
    return Boolean(activeToken && sentAuth === `Bearer ${activeToken}`)
  } catch {
    return false
  }
}

function isScopedRbacDenialMessage(msg: string): boolean {
  return (
    msg.startsWith('Insufficient permissions') ||
    msg.startsWith('Only administrators') ||
    msg.startsWith('Explicit confirmation') ||
    msg.startsWith('Translators can') ||
    msg.startsWith('Translators cannot')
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
            const reqEpoch = authSessionEpoch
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
            if ((result.status === 401 || result.status === 403) && targetUrl.includes('/rest/v1/')) {
              let shouldSignalDenied = result.status === 401
              if (result.status === 403) {
                const parsed = (await result.clone().json().catch(() => null)) as {
                  message?: unknown
                } | null
                const msg = typeof parsed?.message === 'string' ? parsed.message : ''
                shouldSignalDenied = !isScopedRbacDenialMessage(msg)
              }
              if (shouldSignalDenied && (await isCurrentAuthSession(reqEpoch, sentAuth))) {
                window.dispatchEvent(new Event('access-denied'))
              }
            }
            return result
          },
        },
      })
    : null

async function failIfCurrent(
  error: { code?: string; message?: string },
  reqEpoch: number,
  sentAuth: string | null,
): Promise<never> {
  const msg = typeof error.message === 'string' ? error.message : ''
  // Trigger global sign-out only on membership/session denial (not scoped RBAC denials)
  // and only when the failing RPC belongs to the currently active auth session.
  const isSessionOrMembershipDenial =
    ['PGRST301', 'PGRST302', 'PGRST303'].includes(error.code ?? '') ||
    (error.code === '42501' &&
      (!msg || msg === 'Membership required' || msg.startsWith('Client upgrade required')))
  if (isSessionOrMembershipDenial && (await isCurrentAuthSession(reqEpoch, sentAuth))) {
    window.dispatchEvent(new Event('access-denied'))
  }
  throw error
}

async function callRpc<T>(
  fn: string,
  args?: Record<string, unknown>,
  timeoutMs?: number,
): Promise<T> {
  const reqEpoch = authSessionEpoch
  const sentAuth = await currentBearerAuth()
  const base = args ? client!.rpc(fn, args) : client!.rpc(fn)
  const query = timeoutMs ? base.abortSignal(AbortSignal.timeout(timeoutMs)) : base
  const { data, error } = await query
  if (error) await failIfCurrent(error, reqEpoch, sentAuth)
  return data as T
}

export async function me(): Promise<MemberProfile> {
  const data = await callRpc<MemberProfile>('glossary_me', undefined, 12000)
  if (!data || typeof data.userId !== 'string') throw new Error('Missing member profile')
  return data
}

export async function revision() {
  const data = await callRpc<number>('glossary_revision', undefined, 12000)
  if (!Number.isSafeInteger(data)) throw new Error('Missing revision')
  return data
}

export async function read(scope: Selection) {
  const data = await callRpc<Snapshot>(
    'glossary_snapshot_v2',
    {
      p_account: scope.accountId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    },
    30000,
  )
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing snapshot')
  return data
}

export async function exportRead(scope: Selection) {
  const data = await callRpc<Snapshot>(
    'glossary_export_snapshot_v2',
    {
      p_account: scope.accountId,
      p_product: scope.productId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    },
    30000,
  )
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing export snapshot')
  return data
}

export async function terminologyAudit(filters: {
  userId?: string
  action?: string
  operationSource?: string
  accountId?: string
  dateFrom?: string
  dateTo?: string
  query?: string
  limit?: number
} = {}) {
  const data = await callRpc<TerminologyAuditRecord[]>('glossary_admin_audit_v2', { filters }, 20000)
  if (!Array.isArray(data)) throw new Error('Missing audit records')
  return data
}

export async function terminologyAuditPage(filters: {
  userId?: string
  action?: string
  operationSource?: string
  accountId?: string
  dateFrom?: string
  dateTo?: string
  query?: string
  page?: number
  pageSize?: number
} = {}) {
  const data = await callRpc<PaginatedResult<TerminologyAuditPageItem>>(
    'glossary_admin_audit_page_v2',
    { filters },
    20000,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing audit page')
  return data
}

export async function terminologyAuditBatch(batchId: string, page = 1, pageSize = 25) {
  const data = await callRpc<PaginatedResult<TerminologyAuditRecord>>(
    'glossary_admin_audit_batch_v2',
    {
      p_batch_id: batchId,
      p_page: page,
      p_page_size: pageSize,
    },
    20000,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing batch audit details')
  return data
}

export async function accessAuditPage(filters: {
  userId?: string
  action?: string
  dateFrom?: string
  dateTo?: string
  query?: string
  page?: number
  pageSize?: number
} = {}) {
  const data = await callRpc<PaginatedResult<AdminAuditRecord>>(
    'glossary_admin_access_audit_v2',
    { filters },
    20000,
  )
  if (!data || !Array.isArray(data.items)) throw new Error('Missing access audit page')
  return data
}

export async function write(kind: Kind, action: Action, item: object) {
  return callRpc<string>('glossary_write_v2', { kind, action, item })
}

export async function batch(op: string, context: object, items: object[]) {
  await callRpc<unknown>('glossary_batch_v2', { op, context, items })
}

export async function records(context: object) {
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
  >('glossary_records_v2', { context })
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

async function adminCall<T>(payload: Record<string, unknown>): Promise<T> {
  const reqEpoch = authSessionEpoch
  const { data: sessionData } = await client!.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) {
    if (reqEpoch === authSessionEpoch) window.dispatchEvent(new Event('access-denied'))
    throw new AdminApiError('Session expired. Sign in again.', 401)
  }
  const base = url.replace(/\/+$/, '')
  const res = await fetch(`${base}/functions/v1/admin-users`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  })
  const parsed = (await res.json().catch(() => ({}))) as {
    error?: string
    requiresTokenWindowAck?: boolean
    safeAfter?: string
  }
  if (res.status === 401 && (await isCurrentAuthSession(reqEpoch, `Bearer ${token}`))) {
    window.dispatchEvent(new Event('access-denied'))
  }
  if (!res.ok) {
    throw new AdminApiError(parsed.error || 'Administration request failed.', res.status, {
      requiresTokenWindowAck: parsed.requiresTokenWindowAck,
      safeAfter: parsed.safeAfter,
    })
  }
  return parsed as T
}

export function completePasswordChange(newPassword: string) {
  return adminCall<{ ok: true }>({ action: 'complete_password_change', newPassword })
}

export function listAdminUsers() {
  return adminCall<{ users: AdminUserRecord[]; auditLog: AdminAuditRecord[] }>({
    action: 'list_users',
  })
}

export function createAdminUser(input: {
  email: string
  displayName: string
  role: MemberRole
  temporaryPassword: string
  permissionOverrides?: PermissionMap
  grants: MemberGrant[]
}) {
  return adminCall<{ ok: true; userId: string }>({ action: 'create_user', ...input })
}

export function updateAdminUser(input: {
  userId: string
  displayName: string
  role: MemberRole
  permissionOverrides?: PermissionMap
  grants: MemberGrant[]
}) {
  return adminCall<{ ok: true }>({ action: 'update_user', ...input })
}

export function suspendAdminUser(input: {
  userId: string
  suspectedCompromise: boolean
  reason: string
}) {
  return adminCall<{ ok: true }>({ action: 'suspend_user', ...input })
}

export function reactivateAdminUser(input: {
  userId: string
  acknowledgeTokenWindow: boolean
}) {
  return adminCall<{ ok: true }>({ action: 'reactivate_user', ...input })
}

export function resetAdminUserPassword(input: { userId: string; temporaryPassword: string }) {
  return adminCall<{ ok: true }>({ action: 'reset_password', ...input })
}

export function explain(error: unknown) {
  if (error instanceof AdminApiError) return error.message
  const { message: raw, code } = (error ?? {}) as { message?: unknown; code?: string }
  const message = typeof raw === 'string' ? raw : ''
  if (message.startsWith('Client upgrade required')) return message
  if (
    message.startsWith('Insufficient permissions') ||
    message.startsWith('Only administrators') ||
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
