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

async function isCurrentBearerToken(sentAuth: string | null): Promise<boolean> {
  if (!sentAuth || !client) return true
  try {
    const { data } = await client.auth.getSession()
    const activeToken = data.session?.access_token
    return Boolean(activeToken && sentAuth === `Bearer ${activeToken}`)
  } catch {
    return true
  }
}

export const client =
  key &&
  !key.endsWith('REPLACE_ME') &&
  /^https:\/\/[^/]+\/?$|^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(url)
    ? createClient(url, key, {
        auth: { persistSession: false, detectSessionInUrl: false },
        global: {
          fetch: async (input, init) => {
            const sentAuth = new Headers(
              init?.headers ?? (input instanceof Request ? input.headers : undefined),
            ).get('authorization')
            const result = await fetch(input, { ...init, cache: 'no-store' })
            if (
              (result.status === 401 || result.status === 403) &&
              result.url.includes('/rest/v1/') &&
              (await isCurrentBearerToken(sentAuth))
            )
              window.dispatchEvent(new Event('access-denied'))
            return result
          },
        },
      })
    : null

function fail(error: { code?: string; message?: string }): never {
  const msg = typeof error.message === 'string' ? error.message : ''
  // Trigger global sign-out only on membership/session denial (not scoped RBAC denials).
  if (
    ['PGRST301', 'PGRST302', 'PGRST303'].includes(error.code ?? '') ||
    (error.code === '42501' &&
      (!msg || msg === 'Membership required' || msg.startsWith('Client upgrade required')))
  )
    window.dispatchEvent(new Event('access-denied'))
  throw error
}

export async function me(): Promise<MemberProfile> {
  const { data: sessionData } = await client!.auth.getSession()
  const sentAuth = sessionData.session?.access_token
    ? `Bearer ${sessionData.session.access_token}`
    : null
  const { data, error } = await client!.rpc('glossary_me').abortSignal(AbortSignal.timeout(12000))
  if (error) {
    if (await isCurrentBearerToken(sentAuth)) fail(error)
    throw error
  }
  if (!data || typeof data.userId !== 'string') throw new Error('Missing member profile')
  return data as MemberProfile
}

export async function revision() {
  const { data, error } = await client!.rpc('glossary_revision').abortSignal(AbortSignal.timeout(12000))
  if (error) fail(error)
  if (!Number.isSafeInteger(data)) throw new Error('Missing revision')
  return data as number
}

export async function read(scope: Selection) {
  const { data, error } = await client!
    .rpc('glossary_snapshot_v2', {
      p_account: scope.accountId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    })
    .abortSignal(AbortSignal.timeout(30000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing snapshot')
  return data as Snapshot
}

export async function exportRead(scope: Selection) {
  const { data, error } = await client!
    .rpc('glossary_export_snapshot_v2', {
      p_account: scope.accountId,
      p_product: scope.productId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    })
    .abortSignal(AbortSignal.timeout(30000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing export snapshot')
  return data as Snapshot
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
  const { data, error } = await client!
    .rpc('glossary_admin_audit_v2', { filters })
    .abortSignal(AbortSignal.timeout(20000))
  if (error) fail(error)
  if (!Array.isArray(data)) throw new Error('Missing audit records')
  return data as TerminologyAuditRecord[]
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
  const { data, error } = await client!
    .rpc('glossary_admin_audit_page_v2', { filters })
    .abortSignal(AbortSignal.timeout(20000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.items)) throw new Error('Missing audit page')
  return data as PaginatedResult<TerminologyAuditPageItem>
}

export async function terminologyAuditBatch(batchId: string, page = 1, pageSize = 25) {
  const { data, error } = await client!
    .rpc('glossary_admin_audit_batch_v2', {
      p_batch_id: batchId,
      p_page: page,
      p_page_size: pageSize,
    })
    .abortSignal(AbortSignal.timeout(20000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.items)) throw new Error('Missing batch audit details')
  return data as PaginatedResult<TerminologyAuditRecord>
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
  const { data, error } = await client!
    .rpc('glossary_admin_access_audit_v2', { filters })
    .abortSignal(AbortSignal.timeout(20000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.items)) throw new Error('Missing access audit page')
  return data as PaginatedResult<AdminAuditRecord>
}

export async function write(kind: Kind, action: Action, item: object) {
  const { data, error } = await client!.rpc('glossary_write_v2', { kind, action, item })
  if (error) fail(error)
  return data as string
}

export async function batch(op: string, context: object, items: object[]) {
  const { error } = await client!.rpc('glossary_batch_v2', { op, context, items })
  if (error) fail(error)
}

export async function records(context: object) {
  const { data, error } = await client!.rpc('glossary_records_v2', { context })
  if (error) fail(error)
  return data as (import('./domain/model').Entry & {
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
  const { data: sessionData } = await client!.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) {
    window.dispatchEvent(new Event('access-denied'))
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
  if (res.status === 401 && (await isCurrentBearerToken(`Bearer ${token}`))) {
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
