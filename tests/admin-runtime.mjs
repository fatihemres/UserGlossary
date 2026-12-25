import { randomUUID } from 'node:crypto'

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

function sanitizePermissionMap(raw, scopeOnly) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const allow = scopeOnly ? ALLOWED_SCOPE_PERMISSIONS : ALLOWED_GLOBAL_PERMISSIONS
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (!allow.has(k) || typeof v !== 'boolean') return null
    out[k] = v
  }
  return out
}

const utf8Encoder = new TextEncoder()

function validatePassword(pw) {
  if (typeof pw !== 'string' || !pw) return 'Password is required.'
  if (Array.from(pw).length < 6) return 'Password must be at least 6 characters.'
  if (utf8Encoder.encode(pw).length > 72)
    return 'Password must be 72 UTF-8 bytes or fewer (up to 72 ASCII characters; fewer for multi-byte characters).'
  return null
}

function sanitizeGrants(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 100) return null
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    if (typeof item.accountId !== 'string' || !UUID_RE.test(item.accountId)) return null
    const productId = item.productId ? String(item.productId) : null
    if (productId && !UUID_RE.test(productId)) return null
    const sourceLocale = item.sourceLocale ? String(item.sourceLocale).trim() : null
    const targetLocale = item.targetLocale ? String(item.targetLocale).trim() : null
    if ((sourceLocale === null) !== (targetLocale === null)) return null
    if (sourceLocale && targetLocale) {
      if (!LOCALE_RE.test(sourceLocale) || !LOCALE_RE.test(targetLocale) || sourceLocale === targetLocale)
        return null
    }
    const permissions = sanitizePermissionMap(item.permissions, true)
    if (permissions === null) return null
    out.push({ accountId: item.accountId, productId, sourceLocale, targetLocale, permissions })
  }
  return out
}

/**
 * Local Node/PostgreSQL handler implementing the exact same server-side
 * /functions/v1/admin-users contract as supabase/functions/admin-users/index.ts.
 * Used exclusively by local E2E tests and the isolated local preview server.
 */
export async function handleLocalAdminUsers({
  adminQuery,
  callerId,
  authStore,
  body,
  onRevokeUserSessions,
  onUserCreated,
}) {
  if (!callerId) return { status: 401, body: { error: 'Authentication required.' } }

  const callerRow = (
    await adminQuery(
      'select user_id, active, role, display_name, must_change_password from public.provisioned_members where user_id = $1',
      [callerId],
    )
  ).rows[0]
  if (!callerRow || !callerRow.active) {
    return { status: 403, body: { error: 'Access denied. Membership is inactive.' } }
  }

  const action = typeof body?.action === 'string' ? body.action : ''

  if (action === 'complete_password_change') {
    const pwErr = validatePassword(body.newPassword)
    if (pwErr) return { status: 400, body: { error: pwErr } }
    const userRec = authStore.get(callerId)
    if (userRec) userRec.password = body.newPassword
    // Mirror hosted Supabase GoTrue: updating a user's password invalidates existing sessions.
    onRevokeUserSessions?.(callerId)
    await adminQuery('select glossary_private.complete_password_change($1)', [callerId])
    return { status: 200, body: { ok: true } }
  }

  if (callerRow.role !== 'admin' || callerRow.must_change_password) {
    return { status: 403, body: { error: 'Administrator permission required.' } }
  }

  if (action === 'list_users') {
    const [membersRes, grantsRes, auditRes] = await Promise.all([
      adminQuery(
        'select user_id, active, role, display_name, must_change_password, permission_overrides, suspended_at, created_at, updated_at from public.provisioned_members order by display_name, created_at',
      ),
      adminQuery(
        'select id, user_id, account_id, product_id, source_locale, target_locale, permissions from public.member_grants',
      ),
      adminQuery(
        'select id, actor_id, target_user_id, action, details, created_at from public.admin_audit_log order by created_at desc limit 100',
      ),
    ])
    const grantsByUser = new Map()
    for (const g of grantsRes.rows) {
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
      membersRes.rows.map((m) => [
        m.user_id,
        m.display_name || authStore.get(m.user_id)?.email || 'Team member',
      ]),
    )
    const users = membersRes.rows.map((m) => {
      const au = authStore.get(m.user_id)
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
        lastSignInAt: au?.lastSignInAt ?? null,
        permissionOverrides: m.role === 'admin' ? {} : (m.permission_overrides ?? {}),
        grants: grantsByUser.get(m.user_id) ?? [],
      }
    })
    const auditLog = auditRes.rows.map((a) => ({
      id: a.id,
      action: a.action,
      actorName: nameById.get(a.actor_id) ?? 'System',
      targetName: a.target_user_id ? (nameById.get(a.target_user_id) ?? 'Member') : null,
      details: a.details,
      createdAt: a.created_at,
    }))
    return { status: 200, body: { users, auditLog } }
  }

  if (action === 'create_user') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
    const role = body.role
    const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
    const grants = sanitizeGrants(body.grants)
    const pwErr = validatePassword(body.temporaryPassword)
    if (!EMAIL_RE.test(email)) return { status: 400, body: { error: 'Enter a valid email address.' } }
    if (!displayName || displayName.length > 120) {
      return { status: 400, body: { error: 'Enter a full name (1–120 characters).' } }
    }
    if (!['admin', 'project_manager', 'translator'].includes(role)) {
      return { status: 400, body: { error: 'Select a valid role.' } }
    }
    if (pwErr) return { status: 400, body: { error: pwErr } }
    if (permissionOverrides === null) {
      return { status: 400, body: { error: 'Invalid permission overrides.' } }
    }
    if (grants === null) return { status: 400, body: { error: 'Invalid scope assignments.' } }
    for (const u of authStore.values()) {
      if (u.email === email) {
        return { status: 400, body: { error: 'A user with this email already exists.' } }
      }
    }

    const userId = randomUUID()
    await adminQuery('insert into auth.users(id) values($1)', [userId])
    try {
      await adminQuery(
        'select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          callerId,
          userId,
          displayName,
          role,
          true,
          JSON.stringify(role === 'admin' ? {} : permissionOverrides),
          JSON.stringify(role === 'admin' ? [] : grants),
          'create_user',
        ],
      )
    } catch (err) {
      await adminQuery('delete from auth.users where id = $1', [userId]).catch(() => {})
      return { status: 400, body: { error: err.message || 'Could not provision user.' } }
    }
    const created = {
      id: userId,
      email,
      password: body.temporaryPassword,
      displayName,
      lastSignInAt: null,
    }
    authStore.set(userId, created)
    if (onUserCreated) await onUserCreated(created)
    return { status: 200, body: { ok: true, userId } }
  }

  if (action === 'update_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
    const role = body.role
    const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
    const grants = sanitizeGrants(body.grants)
    if (!UUID_RE.test(userId)) return { status: 400, body: { error: 'Invalid user ID.' } }
    if (!displayName || displayName.length > 120) {
      return { status: 400, body: { error: 'Enter a full name (1–120 characters).' } }
    }
    if (!['admin', 'project_manager', 'translator'].includes(role)) {
      return { status: 400, body: { error: 'Select a valid role.' } }
    }
    if (permissionOverrides === null) {
      return { status: 400, body: { error: 'Invalid permission overrides.' } }
    }
    if (grants === null) return { status: 400, body: { error: 'Invalid scope assignments.' } }
    try {
      await adminQuery(
        'select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          callerId,
          userId,
          displayName,
          role,
          false,
          JSON.stringify(role === 'admin' ? {} : permissionOverrides),
          JSON.stringify(role === 'admin' ? [] : grants),
          'update_user',
        ],
      )
      const au = authStore.get(userId)
      if (au) au.displayName = displayName
      return { status: 200, body: { ok: true } }
    } catch (err) {
      return { status: 400, body: { error: err.message || 'Could not update user.' } }
    }
  }

  if (action === 'suspend_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const suspectedCompromise = Boolean(body.suspectedCompromise)
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : ''
    if (!UUID_RE.test(userId)) return { status: 400, body: { error: 'Invalid user ID.' } }
    try {
      await adminQuery('select glossary_private.admin_set_status($1,$2,$3,$4)', [
        callerId,
        userId,
        false,
        JSON.stringify({
          suspectedCompromise,
          ...(reason ? { reason } : {}),
          sessionsRevoked: true,
        }),
      ])
      onRevokeUserSessions?.(userId)
      return { status: 200, body: { ok: true } }
    } catch (err) {
      return { status: 409, body: { error: err.message || 'Could not suspend user.' } }
    }
  }

  if (action === 'reactivate_user') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const acknowledgeTokenWindow = Boolean(body.acknowledgeTokenWindow)
    if (!UUID_RE.test(userId)) return { status: 400, body: { error: 'Invalid user ID.' } }
    const row = (
      await adminQuery('select suspended_at, active from public.provisioned_members where user_id = $1', [
        userId,
      ])
    ).rows[0]
    if (!row) return { status: 404, body: { error: 'User not found.' } }
    if (row.suspended_at) {
      const elapsed = Date.now() - new Date(row.suspended_at).getTime()
      if (elapsed < B5_JWT_WINDOW_MS && !acknowledgeTokenWindow) {
        const safeAfter = new Date(new Date(row.suspended_at).getTime() + B5_JWT_WINDOW_MS).toISOString()
        return {
          status: 409,
          body: {
            error: `Access tokens issued before suspension may remain valid until ${safeAfter}. Confirm the token-expiry acknowledgement before reactivating.`,
            requiresTokenWindowAck: true,
            safeAfter,
          },
        }
      }
    }
    try {
      await adminQuery('select glossary_private.admin_set_status($1,$2,$3,$4)', [
        callerId,
        userId,
        true,
        JSON.stringify({ acknowledgeTokenWindow }),
      ])
      return { status: 200, body: { ok: true } }
    } catch (err) {
      return { status: 400, body: { error: err.message || 'Could not reactivate user.' } }
    }
  }

  if (action === 'reset_password') {
    const userId = typeof body.userId === 'string' ? body.userId : ''
    const pwErr = validatePassword(body.temporaryPassword)
    if (!UUID_RE.test(userId)) return { status: 400, body: { error: 'Invalid user ID.' } }
    if (pwErr) return { status: 400, body: { error: pwErr } }
    const au = authStore.get(userId)
    if (au) au.password = body.temporaryPassword
    onRevokeUserSessions?.(userId)
    try {
      await adminQuery('select glossary_private.admin_mark_password_reset($1,$2)', [
        callerId,
        userId,
      ])
      return { status: 200, body: { ok: true } }
    } catch (err) {
      return { status: 400, body: { error: err.message || 'Could not reset password.' } }
    }
  }

  return { status: 400, body: { error: 'Unknown administration action.' } }
}
