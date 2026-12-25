import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildCspHeader,
  classifySignInError,
  resolveTurnstileSiteKey,
  TURNSTILE_SCRIPT_ORIGIN,
} from '../../src/domain/security'
// @ts-expect-error Local Node test runtime without separate .d.ts
import { handleLocalAdminUsers, MAX_ADMIN_REQUEST_BYTES } from '../../tests/admin-runtime.mjs'

const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const TARGET_ID = '22222222-2222-4222-8222-222222222222'
const ACCT_ID = '33333333-3333-4333-8333-333333333333'

function makeAdminDeps(overrides?: {
  callerRole?: string
  callerActive?: boolean
  suspendedAt?: string | null
  throwDbError?: string
}) {
  const logs: Record<string, unknown>[] = []
  const authStore = new Map<
    string,
    { id: string; email: string; password: string; displayName: string; lastSignInAt: string | null }
  >([
    [
      ADMIN_ID,
      {
        id: ADMIN_ID,
        email: 'admin@example.test',
        password: 'existing-password',
        displayName: 'Admin User',
        lastSignInAt: null,
      },
    ],
    [
      TARGET_ID,
      {
        id: TARGET_ID,
        email: 'target@example.test',
        password: 'target-password',
        displayName: 'Target Member',
        lastSignInAt: null,
      },
    ],
  ])

  const adminQuery = async (sql: string) => {
    if (sql.includes('from public.provisioned_members where user_id = $1')) {
      if (sql.includes('suspended_at')) {
        return {
          rows: [
            {
              suspended_at: overrides?.suspendedAt ?? new Date().toISOString(),
              active: false,
            },
          ],
        }
      }
      return {
        rows: [
          {
            user_id: ADMIN_ID,
            active: overrides?.callerActive ?? true,
            role: overrides?.callerRole ?? 'admin',
            display_name: 'Admin User',
            must_change_password: false,
          },
        ],
      }
    }
    if (overrides?.throwDbError && sql.includes('glossary_private.')) {
      throw new Error(overrides.throwDbError)
    }
    return { rows: [] }
  }

  return { authStore, adminQuery, logs }
}

describe('V2.2 Security Hardening — Turnstile, CSP & Sign-in classification', () => {
  it('validates public Turnstile site keys and rejects placeholders or unsafe characters', () => {
    expect(resolveTurnstileSiteKey(undefined)).toBeNull()
    expect(resolveTurnstileSiteKey('')).toBeNull()
    expect(resolveTurnstileSiteKey('   ')).toBeNull()
    expect(resolveTurnstileSiteKey('0x4AAAAAAA_REPLACE_ME')).toBeNull()
    expect(resolveTurnstileSiteKey('0x4AAAAAAA1234567890_valid')).toBe(
      '0x4AAAAAAA1234567890_valid',
    )
    expect(resolveTurnstileSiteKey(' 1x00000000000000000000AA ')).toBe(
      '1x00000000000000000000AA',
    )
    expect(() => resolveTurnstileSiteKey('0x4_REPLACE_ME', true)).toThrow(/public Cloudflare Turnstile/)
    expect(() => resolveTurnstileSiteKey('bad key with spaces', true)).toThrow(/public Cloudflare Turnstile/)
    expect(() => resolveTurnstileSiteKey('short', true)).toThrow(/public Cloudflare Turnstile/)
  })

  it('builds narrow CSP without Turnstile by default and adds only required Turnstile origins when enabled', () => {
    const baseCsp = buildCspHeader({
      supabaseOrigin: 'https://example.supabase.co',
      turnstileEnabled: false,
    })
    expect(baseCsp).toContain("default-src 'none'")
    expect(baseCsp).toContain("script-src 'self';")
    expect(baseCsp).toContain("frame-ancestors 'none'")
    expect(baseCsp).toContain("connect-src 'self' https://example.supabase.co")
    expect(baseCsp).not.toContain('frame-src')
    expect(baseCsp).not.toContain(TURNSTILE_SCRIPT_ORIGIN)

    const turnstileCsp = buildCspHeader({
      supabaseOrigin: 'https://example.supabase.co',
      turnstileEnabled: true,
    })
    expect(turnstileCsp).toContain(`script-src 'self' ${TURNSTILE_SCRIPT_ORIGIN};`)
    expect(turnstileCsp).toContain(`frame-src ${TURNSTILE_SCRIPT_ORIGIN};`)
    expect(turnstileCsp).toContain("frame-ancestors 'none'")
    expect(turnstileCsp).toContain("connect-src 'self' https://example.supabase.co")
    expect(turnstileCsp).not.toContain('unsafe-inline')
    expect(turnstileCsp).not.toContain('unsafe-eval')
    expect(turnstileCsp).not.toContain('*')
  })

  it('classifies sign-in rate limit and CAPTCHA failures without leaking credential existence', () => {
    expect(classifySignInError({ status: 429, message: 'Request rate limit reached' })).toEqual({
      message: 'Too many sign-in attempts. Wait a moment and try again.',
      isRateLimit: true,
      isCaptcha: false,
    })
    expect(
      classifySignInError({
        status: 400,
        code: 'captcha_failed',
        message: 'captcha verification process failed',
      }),
    ).toEqual({
      message: 'Security verification failed or expired. Complete the check again.',
      isRateLimit: false,
      isCaptcha: true,
    })
    expect(
      classifySignInError({ status: 400, message: 'Invalid login credentials' }),
    ).toEqual({
      message: 'Sign-in failed. Check your credentials and connection.',
      isRateLimit: false,
      isCaptcha: false,
    })
  })
})

describe('V2.2 Security Hardening — Admin API validation, size limits, sanitization & logging', () => {
  it('enforces application/json Content-Type (415) and 64 KiB body limit (413)', async () => {
    const { authStore, adminQuery, logs } = makeAdminDeps()

    const badCt = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'list_users' },
      contentType: 'text/plain',
      onLog: (e: Record<string, unknown>) => logs.push(e),
    })
    expect(badCt.status).toBe(415)
    expect(badCt.body.code).toBe('unsupported_media_type')
    expect(badCt.body.requestId).toBeTruthy()
    expect(badCt.headers['X-Request-Id']).toBe(badCt.body.requestId)

    const tooLarge = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'list_users' },
      rawBodyBytes: MAX_ADMIN_REQUEST_BYTES + 1,
      contentType: 'application/json',
      onLog: (e: Record<string, unknown>) => logs.push(e),
    })
    expect(tooLarge.status).toBe(413)
    expect(tooLarge.body.code).toBe('payload_too_large')
    expect(tooLarge.body.requestId).toBeTruthy()
  })

  it('rejects unknown fields, non-boolean safety flags, control chars, and duplicate grants', async () => {
    const { authStore, adminQuery } = makeAdminDeps()

    const extraField = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'list_users', unexpected: true },
    })
    expect(extraField.status).toBe(400)
    expect(extraField.body.code).toBe('validation_error')

    // String "false" MUST NOT coerce to true for B-5 acknowledgement or compromise flag
    const stringBoolReactivate = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'reactivate_user', userId: TARGET_ID, acknowledgeTokenWindow: 'false' },
    })
    expect(stringBoolReactivate.status).toBe(400)
    expect(stringBoolReactivate.body.code).toBe('validation_error')

    const stringBoolSuspend = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'suspend_user', userId: TARGET_ID, suspectedCompromise: 'false', reason: 'ok' },
    })
    expect(stringBoolSuspend.status).toBe(400)

    const ctrlDisplayName = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'create_user',
        email: 'new-user@example.test',
        displayName: 'Bad\nName',
        role: 'translator',
        temporaryPassword: 'abcdef',
        permissionOverrides: {},
        grants: [],
      },
    })
    expect(ctrlDisplayName.status).toBe(400)

    const dupGrants = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'update_user',
        userId: TARGET_ID,
        displayName: 'Target Member',
        role: 'translator',
        permissionOverrides: {},
        grants: [
          { accountId: ACCT_ID, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR', permissions: {} },
          { accountId: ACCT_ID, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR', permissions: {} },
        ],
      },
    })
    expect(dupGrants.status).toBe(400)

    const extraGrantKey = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'update_user',
        userId: TARGET_ID,
        displayName: 'Target Member',
        role: 'translator',
        permissionOverrides: {},
        grants: [{ accountId: ACCT_ID, injected: true }],
      },
    })
    expect(extraGrantKey.status).toBe(400)

    const invalidGrantId = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'update_user',
        userId: TARGET_ID,
        displayName: 'Target Member',
        role: 'translator',
        permissionOverrides: {},
        grants: [{ id: 'not-a-uuid', accountId: ACCT_ID, permissions: {} }],
      },
    })
    expect(invalidGrantId.status).toBe(400)

    const validOptionalGrantId = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'update_user',
        userId: TARGET_ID,
        displayName: 'Target Member',
        role: 'translator',
        permissionOverrides: {},
        grants: [{ id: ACCT_ID, accountId: ACCT_ID, permissions: {} }],
      },
    })
    expect(validOptionalGrantId.status).toBe(200)
  })

  it('preserves the 6-character / 72-UTF-8-byte password policy without mandatory character classes', async () => {
    const { authStore, adminQuery } = makeAdminDeps()

    const shortPw = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: 'abcde' },
    })
    expect(shortPw.status).toBe(400)
    expect(shortPw.body.code).toBe('invalid_password')

    const validLower6 = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: 'abcdef' },
    })
    expect(validLower6.status).toBe(200)

    const validEmoji72B = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: '😀'.repeat(18) },
    })
    expect(validEmoji72B.status).toBe(200)

    const over72B = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: '😀'.repeat(19) },
    })
    expect(over72B.status).toBe(400)
    expect(over72B.body.code).toBe('invalid_password')
  })

  it('sanitizes internal DB errors and keeps secrets, emails, names and reasons out of operational logs', async () => {
    const secretPw = 'super-secret-pw-999'
    const privateEmail = 'private-user@acme-corp.test'
    const privateName = 'Acme Secret Person'
    const privateReason = 'Confidential Acme Corp incident'

    const { authStore, adminQuery, logs } = makeAdminDeps({
      throwDbError: 'ERROR: relation "glossary_private.internal_table" violates constraint "secret_ck"',
    })

    const res = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'create_user',
        email: privateEmail,
        displayName: privateName,
        role: 'translator',
        temporaryPassword: secretPw,
        permissionOverrides: {},
        grants: [],
      },
      onLog: (e: Record<string, unknown>) => logs.push(e),
    })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('provision_failed')
    expect(res.body.error).toBe('Could not provision user.')
    expect(JSON.stringify(res.body)).not.toContain('glossary_private')
    expect(JSON.stringify(res.body)).not.toContain('secret_ck')

    await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'suspend_user',
        userId: TARGET_ID,
        suspectedCompromise: true,
        reason: privateReason,
      },
      onLog: (e: Record<string, unknown>) => logs.push(e),
    })

    const serializedLogs = JSON.stringify(logs)
    expect(logs.length).toBe(2)
    expect(serializedLogs).not.toContain(secretPw)
    expect(serializedLogs).not.toContain(privateEmail)
    expect(serializedLogs).not.toContain(privateName)
    expect(serializedLogs).not.toContain(privateReason)
    expect(serializedLogs).not.toContain('Acme')

    // Unexpected low-level failures must also return sanitized 500 internal_error without raw details.
    const unexpected = await handleLocalAdminUsers({
      adminQuery: async (sql: string) => {
        if (sql.includes('from public.provisioned_members')) {
          return {
            rows: [
              {
                user_id: ADMIN_ID,
                active: true,
                role: 'admin',
                display_name: 'Admin User',
                must_change_password: false,
              },
            ],
          }
        }
        throw new Error('PG_INTERNAL_SECRET_DETAIL: socket hang up on 10.0.0.5')
      },
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'list_users' },
    })
    expect(unexpected.status).toBe(500)
    expect(unexpected.body.code).toBe('internal_error')
    expect(JSON.stringify(unexpected.body)).not.toContain('PG_INTERNAL_SECRET_DETAIL')
    expect(JSON.stringify(unexpected.body)).not.toContain('10.0.0.5')
  })

  it('verifies parity between Edge Function source and hardened API invariants', () => {
    const fnSrc = readFileSync(resolve('supabase/functions/admin-users/index.ts'), 'utf8')
    expect(fnSrc).toContain('MAX_REQUEST_BYTES = 64 * 1024')
    expect(fnSrc).toContain('unsupported_media_type')
    expect(fnSrc).toContain('payload_too_large')
    expect(fnSrc).toContain("'X-Request-Id'")
    expect(fnSrc).toContain("'Referrer-Policy': 'no-referrer'")
    expect(fnSrc).toContain('ACTION_ALLOWED_KEYS')
    expect(fnSrc).toContain('ALLOWED_GRANT_KEYS')
    expect(fnSrc).toContain('mapAuthCreateError')
    expect(fnSrc).toContain('mapDbMutationError')
    expect(fnSrc).toContain('logOperational')
    // Must never log passwords, emails, reasons, or auth headers
    expect(fnSrc).not.toMatch(/console\.(log|info|warn|error)\([^)]*(password|email|reason|authorization|jwt)/i)
  })
})
