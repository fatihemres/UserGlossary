import { randomUUID } from 'node:crypto'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALE_RE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/
const B5_JWT_WINDOW_MS = 60 * 60 * 1000
export const MAX_ADMIN_REQUEST_BYTES = 64 * 1024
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

const ACTION_ALLOWED_KEYS = {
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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyAllowedKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

function sanitizePermissionMap(raw, scopeOnly) {
  if (raw === undefined || raw === null) return {}
  if (!isPlainObject(raw)) return null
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

function validateDisplayName(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const len = Array.from(trimmed).length
  if (len < 1 || len > MAX_DISPLAY_NAME_CODE_POINTS || CONTROL_CHAR_RE.test(trimmed)) return null
  return trimmed
}

function validateEmail(raw) {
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

function validateReason(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: '' }
  if (typeof raw !== 'string') return { ok: false }
  const trimmed = raw.trim()
  if (Array.from(trimmed).length > MAX_REASON_CODE_POINTS || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false }
  }
  return { ok: true, value: trimmed }
}

function sanitizeGrants(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 100) return null
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!isPlainObject(item) || !hasOnlyAllowedKeys(item, ALLOWED_GRANT_KEYS)) return null
    if (item.id !== undefined && item.id !== null && item.id !== '') {
      if (typeof item.id !== 'string' || !UUID_RE.test(item.id)) return null
    }
    if (typeof item.accountId !== 'string' || !UUID_RE.test(item.accountId)) return null

    let productId = null
    if (item.productId !== undefined && item.productId !== null && item.productId !== '') {
      if (typeof item.productId !== 'string' || !UUID_RE.test(item.productId)) return null
      productId = item.productId
    }

    let sourceLocale = null
    let targetLocale = null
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

function mapDbMutationError(err, fallbackCode, fallbackError) {
  const msg = typeof err?.message === 'string' ? err.message : ''
  const pgCode = typeof err?.code === 'string' ? err.code : ''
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
    return { status: 404, code: 'not_found', error: 'User not found.', outcome: 'invalid' }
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
    return { status: 400, code: 'validation_error', error: 'Select a valid role.', outcome: 'invalid' }
  }
  return { status: 502, code: fallbackCode, error: fallbackError, outcome: 'error' }
}

function errRes(status, code, error, requestId, extra) {
  return {
    status,
    headers: { 'X-Request-Id': requestId },
    body: { error, code, requestId, ...(extra ?? {}) },
  }
}

/**
 * Local Node/PostgreSQL handler implementing the exact same server-side
 * /functions/v1/admin-users contract as supabase/functions/admin-users/index.ts.
 * Used exclusively by local E2E/unit tests and the isolated local preview server.
 */
export async function handleLocalAdminUsers({
  adminQuery,
  callerId,
  authStore,
  body,
  rawBodyBytes,
  contentType = 'application/json',
  onRevokeUserSessions,
  onUserCreated,
  onLog,
}) {
  const startedAt = Date.now()
  const requestId = randomUUID()
  let actionLabel = 'unknown'

  const finish = (res, outcome, errorCode) => {
    onLog?.({
      event: 'admin_users',
      requestId,
      action: actionLabel,
      status: res.status,
      outcome,
      actorId: callerId ?? null,
      durationMs: Date.now() - startedAt,
      ...(errorCode ? { errorCode } : {}),
    })
    return res
  }

  try {
    if (!callerId) {
      return finish(errRes(401, 'unauthorized', 'Authentication required.', requestId), 'denied', 'unauthorized')
    }

    const mediaType = String(contentType ?? '').split(';')[0].trim().toLowerCase()
    if (mediaType !== 'application/json') {
      return finish(
        errRes(415, 'unsupported_media_type', 'Content-Type must be application/json.', requestId),
        'invalid',
        'unsupported_media_type',
      )
    }

    const effectiveBytes =
      typeof rawBodyBytes === 'number'
        ? rawBodyBytes
        : utf8Encoder.encode(JSON.stringify(body ?? {})).byteLength
    if (effectiveBytes > MAX_ADMIN_REQUEST_BYTES) {
      return finish(
        errRes(413, 'payload_too_large', 'Request payload exceeds the 64 KiB limit.', requestId),
        'invalid',
        'payload_too_large',
      )
    }

    const callerRow = (
      await adminQuery(
        'select user_id, active, role, display_name, must_change_password from public.provisioned_members where user_id = $1',
        [callerId],
      )
    ).rows[0]
    if (!callerRow || !callerRow.active) {
      return finish(
        errRes(403, 'membership_inactive', 'Access denied. Membership is inactive.', requestId),
        'denied',
        'membership_inactive',
      )
    }

    if (!isPlainObject(body)) {
      return finish(
        errRes(400, 'invalid_json', 'Request body must be a JSON object.', requestId),
        'invalid',
        'invalid_json',
      )
    }

    const action = typeof body.action === 'string' ? body.action : ''
    if (ALLOWED_ACTIONS.has(action)) actionLabel = action

    if (action === 'complete_password_change') {
      if (!hasOnlyAllowedKeys(body, ACTION_ALLOWED_KEYS.complete_password_change)) {
        return finish(
          errRes(400, 'validation_error', 'Unexpected request field.', requestId),
          'invalid',
          'validation_error',
        )
      }
      const pwErr = validatePassword(body.newPassword)
      if (pwErr) {
        return finish(errRes(400, 'invalid_password', pwErr, requestId), 'invalid', 'invalid_password')
      }
      const userRec = authStore.get(callerId)
      if (userRec) userRec.password = body.newPassword
      onRevokeUserSessions?.(callerId)
      await adminQuery('select glossary_private.complete_password_change($1)', [callerId])
      return finish({ status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true } }, 'ok')
    }

    if (callerRow.role !== 'admin' || callerRow.must_change_password) {
      return finish(
        errRes(403, 'admin_required', 'Administrator permission required.', requestId),
        'denied',
        'admin_required',
      )
    }

    if (!ALLOWED_ACTIONS.has(action)) {
      return finish(
        errRes(400, 'unknown_action', 'Unknown administration action.', requestId),
        'invalid',
        'unknown_action',
      )
    }
    if (!hasOnlyAllowedKeys(body, ACTION_ALLOWED_KEYS[action])) {
      return finish(
        errRes(400, 'validation_error', 'Unexpected request field.', requestId),
        'invalid',
        'validation_error',
      )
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
      return finish(
        { status: 200, headers: { 'X-Request-Id': requestId }, body: { users, auditLog } },
        'ok',
      )
    }

    if (action === 'create_user') {
      const email = validateEmail(body.email)
      const displayName = validateDisplayName(body.displayName)
      const role = body.role
      const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
      const grants = sanitizeGrants(body.grants)
      const pwErr = validatePassword(body.temporaryPassword)
      if (!email) {
        return finish(
          errRes(400, 'validation_error', 'Enter a valid email address.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (!displayName) {
        return finish(
          errRes(400, 'validation_error', 'Enter a full name (1–120 characters).', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (!['admin', 'project_manager', 'translator'].includes(role)) {
        return finish(
          errRes(400, 'validation_error', 'Select a valid role.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (pwErr) {
        return finish(errRes(400, 'invalid_password', pwErr, requestId), 'invalid', 'invalid_password')
      }
      if (permissionOverrides === null) {
        return finish(
          errRes(400, 'validation_error', 'Invalid permission overrides.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (grants === null) {
        return finish(
          errRes(400, 'validation_error', 'Invalid scope assignments.', requestId),
          'invalid',
          'validation_error',
        )
      }
      for (const u of authStore.values()) {
        if (u.email === email) {
          return finish(
            errRes(409, 'email_exists', 'A user with this email already exists.', requestId),
            'invalid',
            'email_exists',
          )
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
        const mapped = mapDbMutationError(
          err,
          'provision_failed',
          'Could not provision user.',
        )
        return finish(
          errRes(mapped.status, mapped.code, mapped.error, requestId),
          mapped.outcome,
          mapped.code,
        )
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
      return finish(
        { status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true, userId } },
        'ok',
      )
    }

    if (action === 'update_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      const displayName = validateDisplayName(body.displayName)
      const role = body.role
      const permissionOverrides = sanitizePermissionMap(body.permissionOverrides, false)
      const grants = sanitizeGrants(body.grants)
      if (!UUID_RE.test(userId)) {
        return finish(
          errRes(400, 'validation_error', 'Invalid user ID.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (!displayName) {
        return finish(
          errRes(400, 'validation_error', 'Enter a full name (1–120 characters).', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (!['admin', 'project_manager', 'translator'].includes(role)) {
        return finish(
          errRes(400, 'validation_error', 'Select a valid role.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (permissionOverrides === null) {
        return finish(
          errRes(400, 'validation_error', 'Invalid permission overrides.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (grants === null) {
        return finish(
          errRes(400, 'validation_error', 'Invalid scope assignments.', requestId),
          'invalid',
          'validation_error',
        )
      }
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
        return finish({ status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true } }, 'ok')
      } catch (err) {
        const mapped = mapDbMutationError(err, 'update_failed', 'Could not update user.')
        return finish(
          errRes(mapped.status, mapped.code, mapped.error, requestId),
          mapped.outcome,
          mapped.code,
        )
      }
    }

    if (action === 'suspend_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      if (!UUID_RE.test(userId)) {
        return finish(
          errRes(400, 'validation_error', 'Invalid user ID.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (
        body.suspectedCompromise !== undefined &&
        typeof body.suspectedCompromise !== 'boolean'
      ) {
        return finish(
          errRes(400, 'validation_error', 'Invalid suspension flag.', requestId),
          'invalid',
          'validation_error',
        )
      }
      const reasonCheck = validateReason(body.reason)
      if (!reasonCheck.ok) {
        return finish(
          errRes(
            400,
            'validation_error',
            'Suspension reason must be plain text up to 240 characters.',
            requestId,
          ),
          'invalid',
          'validation_error',
        )
      }
      const suspectedCompromise = body.suspectedCompromise === true
      const reason = reasonCheck.value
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
        return finish({ status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true } }, 'ok')
      } catch (err) {
        const mapped = mapDbMutationError(err, 'suspend_failed', 'Could not suspend user.')
        return finish(
          errRes(mapped.status, mapped.code, mapped.error, requestId),
          mapped.outcome,
          mapped.code,
        )
      }
    }

    if (action === 'reactivate_user') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      if (!UUID_RE.test(userId)) {
        return finish(
          errRes(400, 'validation_error', 'Invalid user ID.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (
        body.acknowledgeTokenWindow !== undefined &&
        typeof body.acknowledgeTokenWindow !== 'boolean'
      ) {
        return finish(
          errRes(400, 'validation_error', 'Invalid acknowledgement flag.', requestId),
          'invalid',
          'validation_error',
        )
      }
      const acknowledgeTokenWindow = body.acknowledgeTokenWindow === true
      const row = (
        await adminQuery('select suspended_at, active from public.provisioned_members where user_id = $1', [
          userId,
        ])
      ).rows[0]
      if (!row) {
        return finish(errRes(404, 'not_found', 'User not found.', requestId), 'invalid', 'not_found')
      }
      if (row.suspended_at) {
        const elapsed = Date.now() - new Date(row.suspended_at).getTime()
        if (elapsed < B5_JWT_WINDOW_MS && !acknowledgeTokenWindow) {
          const safeAfter = new Date(new Date(row.suspended_at).getTime() + B5_JWT_WINDOW_MS).toISOString()
          return finish(
            errRes(
              409,
              'token_window_ack_required',
              `Access tokens issued before suspension may remain valid until ${safeAfter}. Confirm the token-expiry acknowledgement before reactivating.`,
              requestId,
              { requiresTokenWindowAck: true, safeAfter },
            ),
            'invalid',
            'token_window_ack_required',
          )
        }
      }
      try {
        await adminQuery('select glossary_private.admin_set_status($1,$2,$3,$4)', [
          callerId,
          userId,
          true,
          JSON.stringify({ acknowledgeTokenWindow }),
        ])
        return finish({ status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true } }, 'ok')
      } catch (err) {
        const mapped = mapDbMutationError(err, 'reactivate_failed', 'Could not reactivate user.')
        return finish(
          errRes(mapped.status, mapped.code, mapped.error, requestId),
          mapped.outcome,
          mapped.code,
        )
      }
    }

    if (action === 'reset_password') {
      const userId = typeof body.userId === 'string' ? body.userId : ''
      const pwErr = validatePassword(body.temporaryPassword)
      if (!UUID_RE.test(userId)) {
        return finish(
          errRes(400, 'validation_error', 'Invalid user ID.', requestId),
          'invalid',
          'validation_error',
        )
      }
      if (pwErr) {
        return finish(errRes(400, 'invalid_password', pwErr, requestId), 'invalid', 'invalid_password')
      }
      const au = authStore.get(userId)
      if (au) au.password = body.temporaryPassword
      onRevokeUserSessions?.(userId)
      try {
        await adminQuery('select glossary_private.admin_mark_password_reset($1,$2)', [
          callerId,
          userId,
        ])
        return finish({ status: 200, headers: { 'X-Request-Id': requestId }, body: { ok: true } }, 'ok')
      } catch (err) {
        const mapped = mapDbMutationError(
          err,
          'reset_finalize_failed',
          'Password updated, but reset flag failed.',
        )
        return finish(
          errRes(mapped.status, mapped.code, mapped.error, requestId),
          mapped.outcome,
          mapped.code,
        )
      }
    }

    return finish(
      errRes(400, 'unknown_action', 'Unknown administration action.', requestId),
      'invalid',
      'unknown_action',
    )
  } catch {
    return finish(
      errRes(500, 'internal_error', 'An unexpected server error occurred.', requestId),
      'error',
      'internal_error',
    )
  }
}
