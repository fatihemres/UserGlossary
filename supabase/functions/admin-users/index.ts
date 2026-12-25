/**
 * User Glossary V2 / M2.4 — Server-Side User Administration Edge Function.
 *
 * Security invariants:
 * - Exclusively holds SUPABASE_SERVICE_ROLE_KEY inside the Edge runtime (zero client secrets).
 * - Verifies live GoTrue session via GET /auth/v1/user on every call (revoked tokens denied immediately).
 * - Admin actions additionally require active=true, role='admin', must_change_password=false in PostgreSQL.
 * - Mandatory first-login password change ('complete_password_change') updates GoTrue FIRST and clears
 *   must_change_password ONLY upon GoTrue success (zero PostgREST flag-flip bypass).
 * - Enforces B-5 60-minute JWT expiry window warning on reactivation after suspension.
 * - Enforces last-active-admin protection and records sanitized audit logs (never logs passwords/tokens).
 */

declare const Deno: {
  env: { get(key: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): void
}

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
const B5_JWT_WINDOW_MS = 60 * 60 * 1000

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

function sanitizePermissionMap(
  raw: unknown,
  scopeOnly: boolean,
): Record<string, boolean> | null {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const allow = scopeOnly ? ALLOWED_SCOPE_PERMISSIONS : ALLOWED_GLOBAL_PERMISSIONS
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!allow.has(k) || typeof v !== 'boolean') return null
    out[k] = v
  }
  return out
}

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const allowOrigin =
    origin && (allowed.length === 0 || allowed.includes(origin)) ? origin : allowed[0] ?? ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
  if (allowOrigin) headers['Access-Control-Allow-Origin'] = allowOrigin
  return headers
}

function json(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(origin) })
}

const utf8Encoder = new TextEncoder()

function validatePassword(pw: unknown): string | null {
  if (typeof pw !== 'string' || !pw) return 'Password is required.'
  if (Array.from(pw).length < 6) return 'Password must be at least 6 characters.'
  if (utf8Encoder.encode(pw).length > 72)
    return 'Password must be 72 UTF-8 bytes or fewer (up to 72 ASCII characters; fewer for multi-byte characters).'
  return null
}

function sanitizeGrants(raw: unknown): GrantInput[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 100) return null
  const out: GrantInput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const g = item as Record<string, unknown>
    if (typeof g.accountId !== 'string' || !UUID_RE.test(g.accountId)) return null
    const productId = g.productId ? String(g.productId) : null
    if (productId && !UUID_RE.test(productId)) return null
    const sourceLocale = g.sourceLocale ? String(g.sourceLocale).trim() : null
    const targetLocale = g.targetLocale ? String(g.targetLocale).trim() : null
    if ((sourceLocale === null) !== (targetLocale === null)) return null
    if (sourceLocale && targetLocale) {
      if (!LOCALE_RE.test(sourceLocale) || !LOCALE_RE.test(targetLocale) || sourceLocale === targetLocale)
        return null
    }
    const permissions = sanitizePermissionMap(g.permissions, true)
    if (permissions === null) return null
    out.push({ accountId: g.accountId, productId, sourceLocale, targetLocale, permissions })
  }
  return out
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) })
  }
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' }, origin)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.replace(/\/+$/, '')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceKey) {
    return json(500, { error: 'Server administration environment is not configured.' }, origin)
  }

  const authHeader = req.headers.get('authorization') ?? ''
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!jwt) return json(401, { error: 'Authentication required.' }, origin)

  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  }

  async function pgJson<T>(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
    const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
      ...init,
      headers: { ...serviceHeaders, ...(init?.headers as Record<string, string> | undefined) },
    })
    const text = await res.text()
    const data = (text ? JSON.parse(text) : null) as T
    return { ok: res.ok, status: res.status, data }
  }

  // 1. Live GoTrue session verification (rejects expired, forged, or revoked sessions immediately).
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${jwt}` },
  })
  if (!userRes.ok) return json(401, { error: 'Session expired or revoked. Sign in again.' }, origin)
  const authUser = (await userRes.json()) as { id?: string; is_anonymous?: boolean }
  if (!authUser?.id || authUser.is_anonymous) {
    return json(403, { error: 'Authorized member account required.' }, origin)
  }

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
    return json(502, { error: 'Could not verify membership status.' }, origin)
  }
  const caller = memberRes.data?.[0]
  if (!caller || !caller.active) {
    return json(403, { error: 'Access denied. Membership is inactive.' }, origin)
  }

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return json(400, { error: 'Invalid JSON request body.' }, origin)
  }
  const action = typeof body.action === 'string' ? body.action : ''

  // 3. Self-service mandatory password change (available to any active member).
  if (action === 'complete_password_change') {
    const pwErr = validatePassword(body.newPassword)
    if (pwErr) return json(400, { error: pwErr }, origin)
    const updRes = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(caller.user_id)}`, {
      method: 'PUT',
      headers: serviceHeaders,
      body: JSON.stringify({ password: body.newPassword }),
    })
    if (!updRes.ok) {
      return json(502, { error: 'Could not update password. Try again.' }, origin)
    }
    const clearRes = await pgJson('rpc/admin_complete_password_change', {
      method: 'POST',
      body: JSON.stringify({ p_user_id: caller.user_id }),
    })
    if (!clearRes.ok) {
      return json(500, { error: 'Password updated, but profile state could not be finalized.' }, origin)
    }
    return json(200, { ok: true }, origin)
  }

  // 4. All remaining actions require active Admin who has completed password change.
  if (caller.role !== 'admin' || caller.must_change_password) {
    return json(403, { error: 'Administrator permission required.' }, origin)
  }

  if (action === 'list_users') {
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
      >('provisioned_members?select=user_id,active,role,display_name,must_change_password,permission_overrides,suspended_at,created_at,updated_at&order=display_name,created_at'),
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
      >('admin_audit_log?select=id,actor_id,target_user_id,action,details,created_at&order=created_at.desc&limit=100'),
      fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1000`, { headers: serviceHeaders }),
    ])
    if (!membersQ.ok || !grantsQ.ok || !auditQ.ok || !authListRes.ok) {
      return json(502, { error: 'Could not load user directory.' }, origin)
    }
    const authPayload = (await authListRes.json()) as {
      users?: { id: string; email?: string; last_sign_in_at?: string | null }[]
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
      (membersQ.data ?? []).map((m) => [m.user_id, m.display_name || authById.get(m.user_id)?.email || 'Team member']),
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
    return json(200, { users, auditLog }, origin)
  }

  if (action === 'create_user') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
    const role = body.role as Role
    const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
    const grants = sanitizeGrants(body.grants)
    const pwErr = validatePassword(body.temporaryPassword)
    if (!EMAIL_RE.test(email)) return json(400, { error: 'Enter a valid email address.' }, origin)
    if (!displayName || displayName.length > 120) {
      return json(400, { error: 'Enter a full name (1–120 characters).' }, origin)
    }
    if (!['admin', 'project_manager', 'translator'].includes(role)) {
      return json(400, { error: 'Select a valid role.' }, origin)
    }
    if (pwErr) return json(400, { error: pwErr }, origin)
    if (permissionOverrides === null) {
      return json(400, { error: 'Invalid permission overrides.' }, origin)
    }
    if (grants === null) return json(400, { error: 'Invalid scope assignments.' }, origin)

    const createAuthRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers: serviceHeaders,
      body: JSON.stringify({
        email,
        password: body.temporaryPassword,
        email_confirm: true,
        user_metadata: { display_name: displayName },
      }),
    })
    const createdAuth = (await createAuthRes.json().catch(() => ({}))) as { id?: string; msg?: string; message?: string }
    if (!createAuthRes.ok || !createdAuth.id) {
      return json(400, { error: createdAuth.msg || createdAuth.message || 'Could not create auth user.' }, origin)
    }

    const dbRes = await pgJson<{ message?: string }>('rpc/admin_upsert_member_v2', {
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
      // Roll back orphan GoTrue user if provisioning fails.
      await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(createdAuth.id)}`, {
        method: 'DELETE',
        headers: serviceHeaders,
      }).catch(() => {})
      return json(400, { error: dbRes.data?.message || 'Could not provision user.' }, origin)
    }
    return json(200, { ok: true, userId: createdAuth.id }, origin)
  }

  if (action === 'update_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
    const role = body.role as Role
    const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
    const grants = sanitizeGrants(body.grants)
    if (!UUID_RE.test(userId)) return json(400, { error: 'Invalid user ID.' }, origin)
    if (!displayName || displayName.length > 120) {
      return json(400, { error: 'Enter a full name (1–120 characters).' }, origin)
    }
    if (!['admin', 'project_manager', 'translator'].includes(role)) {
      return json(400, { error: 'Select a valid role.' }, origin)
    }
    if (permissionOverrides === null) {
      return json(400, { error: 'Invalid permission overrides.' }, origin)
    }
    if (grants === null) return json(400, { error: 'Invalid scope assignments.' }, origin)

    const dbRes = await pgJson<{ message?: string }>('rpc/admin_upsert_member_v2', {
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
      return json(400, { error: dbRes.data?.message || 'Could not update user.' }, origin)
    }
    return json(200, { ok: true }, origin)
  }

  if (action === 'suspend_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const suspectedCompromise = Boolean(body.suspectedCompromise)
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : ''
    if (!UUID_RE.test(userId)) return json(400, { error: 'Invalid user ID.' }, origin)

    const dbRes = await pgJson<{ message?: string }>('rpc/admin_set_status', {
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
      return json(409, { error: dbRes.data?.message || 'Could not suspend user.' }, origin)
    }
    // Revoke all refresh tokens/sessions in GoTrue immediately.
    await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout?scope=global`, {
      method: 'POST',
      headers: serviceHeaders,
    }).catch(() => {})
    return json(200, { ok: true }, origin)
  }

  if (action === 'reactivate_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const acknowledgeTokenWindow = Boolean(body.acknowledgeTokenWindow)
    if (!UUID_RE.test(userId)) return json(400, { error: 'Invalid user ID.' }, origin)

    const targetQ = await pgJson<{ suspended_at: string | null; active: boolean }[]>(
      `provisioned_members?user_id=eq.${encodeURIComponent(userId)}&select=suspended_at,active`,
    )
    const target = targetQ.ok ? targetQ.data?.[0] : undefined
    if (!target) return json(404, { error: 'User not found.' }, origin)
    if (target.suspended_at) {
      const elapsed = Date.now() - new Date(target.suspended_at).getTime()
      if (elapsed < B5_JWT_WINDOW_MS && !acknowledgeTokenWindow) {
        const safeAfter = new Date(new Date(target.suspended_at).getTime() + B5_JWT_WINDOW_MS).toISOString()
        return json(
          409,
          {
            error: `Access tokens issued before suspension may remain valid until ${safeAfter}. Confirm the token-expiry acknowledgement before reactivating.`,
            requiresTokenWindowAck: true,
            safeAfter,
          },
          origin,
        )
      }
    }

    const dbRes = await pgJson<{ message?: string }>('rpc/admin_set_status', {
      method: 'POST',
      body: JSON.stringify({
        p_actor: caller.user_id,
        p_user_id: userId,
        p_active: true,
        p_details: { acknowledgeTokenWindow },
      }),
    })
    if (!dbRes.ok) {
      return json(400, { error: dbRes.data?.message || 'Could not reactivate user.' }, origin)
    }
    return json(200, { ok: true }, origin)
  }

  if (action === 'reset_password') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const pwErr = validatePassword(body.temporaryPassword)
    if (!UUID_RE.test(userId)) return json(400, { error: 'Invalid user ID.' }, origin)
    if (pwErr) return json(400, { error: pwErr }, origin)

    const updRes = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      headers: serviceHeaders,
      body: JSON.stringify({ password: body.temporaryPassword }),
    })
    if (!updRes.ok) return json(502, { error: 'Could not reset user password.' }, origin)

    await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout?scope=global`, {
      method: 'POST',
      headers: serviceHeaders,
    }).catch(() => {})

    const dbRes = await pgJson<{ message?: string }>('rpc/admin_mark_password_reset', {
      method: 'POST',
      body: JSON.stringify({ p_actor: caller.user_id, p_user_id: userId }),
    })
    if (!dbRes.ok) {
      return json(500, { error: dbRes.data?.message || 'Password updated, but reset flag failed.' }, origin)
    }
    return json(200, { ok: true }, origin)
  }

  return json(400, { error: 'Unknown administration action.' }, origin)
})
