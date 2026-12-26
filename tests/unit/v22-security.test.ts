import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildCspHeader,
  classifySignInError,
  resolveTurnstileSiteKey,
  resolveTurnstileWidgetSize,
  TURNSTILE_FLEXIBLE_MIN_WIDTH,
  TURNSTILE_SCRIPT_ORIGIN,
} from '../../src/domain/security'
import { handleAdminUsersRequest, type AdminEnv } from '../../supabase/functions/admin-users/index.ts'
// @ts-expect-error Local Node test runtime without separate .d.ts
import { handleLocalAdminUsers, MAX_ADMIN_REQUEST_BYTES } from '../../tests/admin-runtime.mjs'

const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const TARGET_ID = '22222222-2222-4222-8222-222222222222'
const ACCT_ID = '33333333-3333-4333-8333-333333333333'
const CREATED_ID = '44444444-4444-4444-8444-444444444444'

const DEFAULT_ENV: AdminEnv = {
  get(key: string) {
    if (key === 'SUPABASE_URL') return 'https://example.supabase.co'
    if (key === 'SUPABASE_SERVICE_ROLE_KEY') return 'service-role-secret-never-log-me'
    if (key === 'ALLOWED_ORIGINS') return 'https://user-glossary-test.web.app'
    return undefined
  },
}

function makeAdminDeps(overrides?: {
  callerRole?: string
  callerActive?: boolean
  suspendedAt?: string | null
  throwDbError?: string
  throwDbCode?: string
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
      const err = new Error(overrides.throwDbError) as Error & { code?: string }
      if (overrides.throwDbCode) err.code = overrides.throwDbCode
      throw err
    }
    return { rows: [] }
  }

  return { authStore, adminQuery, logs }
}

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeEdgeRequest(
  body: unknown,
  opts?: {
    method?: string
    token?: string | null
    contentType?: string | null
    origin?: string
    extraHeaders?: Record<string, string>
    rawBody?: BodyInit | null
  },
): Request {
  const headers = new Headers(opts?.extraHeaders)
  if (opts?.origin !== undefined) headers.set('origin', opts.origin)
  else headers.set('origin', 'https://user-glossary-test.web.app')
  if (opts?.token !== null) {
    headers.set('authorization', `Bearer ${opts?.token ?? 'jwt-secret-token-value'}`)
  }
  if (opts?.contentType !== null) {
    headers.set('content-type', opts?.contentType ?? 'application/json')
  }
  const method = opts?.method ?? 'POST'
  const init: RequestInit = { method, headers }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    init.body = opts?.rawBody !== undefined ? opts.rawBody : JSON.stringify(body)
  }
  return new Request('https://example.supabase.co/functions/v1/admin-users', init)
}

function makeEdgeFetch(overrides?: {
  authUser?: () => Response | Promise<Response>
  memberLookup?: () => Response | Promise<Response>
  targetLookup?: () => Response | Promise<Response>
  authAdminPost?: () => Response | Promise<Response>
  authAdminPut?: () => Response | Promise<Response>
  authAdminDelete?: () => Response | Promise<Response>
  authAdminLogout?: () => Response | Promise<Response>
  authAdminList?: () => Response | Promise<Response>
  rpc?: (name: string) => Response | Promise<Response>
}) {
  const calls: { url: string; method: string }[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url, method })

    if (url.endsWith('/auth/v1/user')) {
      return overrides?.authUser
        ? overrides.authUser()
        : makeJsonResponse(200, { id: ADMIN_ID, is_anonymous: false })
    }
    if (url.includes('/rest/v1/provisioned_members?user_id=eq.') && url.includes('suspended_at')) {
      return overrides?.targetLookup
        ? overrides.targetLookup()
        : makeJsonResponse(200, [{ suspended_at: null, active: false }])
    }
    if (url.includes('/rest/v1/provisioned_members?user_id=eq.')) {
      return overrides?.memberLookup
        ? overrides.memberLookup()
        : makeJsonResponse(200, [
            {
              user_id: ADMIN_ID,
              active: true,
              role: 'admin',
              display_name: 'Admin User',
              must_change_password: false,
            },
          ])
    }
    if (url.includes('/rest/v1/rpc/')) {
      const rpcName = url.slice(url.lastIndexOf('/rpc/') + 5)
      return overrides?.rpc ? overrides.rpc(rpcName) : makeJsonResponse(200, null)
    }
    if (url.endsWith('/auth/v1/admin/users') && method === 'POST') {
      return overrides?.authAdminPost
        ? overrides.authAdminPost()
        : makeJsonResponse(200, { id: CREATED_ID })
    }
    if (url.includes('/auth/v1/admin/users/') && url.includes('/logout') && method === 'POST') {
      return overrides?.authAdminLogout ? overrides.authAdminLogout() : makeJsonResponse(204, {})
    }
    if (url.includes('/auth/v1/admin/users/') && method === 'PUT') {
      return overrides?.authAdminPut ? overrides.authAdminPut() : makeJsonResponse(200, { id: TARGET_ID })
    }
    if (url.includes('/auth/v1/admin/users/') && method === 'DELETE') {
      return overrides?.authAdminDelete ? overrides.authAdminDelete() : makeJsonResponse(200, {})
    }
    if (url.includes('/auth/v1/admin/users?')) {
      return overrides?.authAdminList
        ? overrides.authAdminList()
        : makeJsonResponse(200, { users: [] })
    }
    return makeJsonResponse(200, [])
  }
  return { fetchImpl, calls }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('V2.2 Security Hardening — Turnstile, CSP, Responsive Sizing & Sign-in classification', () => {
  it('validates public Turnstile site keys and rejects .env.example and other placeholders', () => {
    expect(resolveTurnstileSiteKey(undefined)).toBeNull()
    expect(resolveTurnstileSiteKey('')).toBeNull()
    expect(resolveTurnstileSiteKey('   ')).toBeNull()
    expect(resolveTurnstileSiteKey('0x4AAAAAAA_REPLACE_ME')).toBeNull()
    expect(resolveTurnstileSiteKey('0x4AAAAAAA_PUBLIC_SITE_KEY')).toBeNull()
    expect(resolveTurnstileSiteKey('0x4AAAAAAA1234567890_valid')).toBe(
      '0x4AAAAAAA1234567890_valid',
    )
    expect(resolveTurnstileSiteKey(' 1x00000000000000000000AA ')).toBe(
      '1x00000000000000000000AA',
    )
    expect(() => resolveTurnstileSiteKey('0x4_REPLACE_ME', true)).toThrow(
      /public Cloudflare Turnstile/,
    )
    expect(() => resolveTurnstileSiteKey('0x4AAAAAAA_PUBLIC_SITE_KEY', true)).toThrow(
      /public Cloudflare Turnstile/,
    )
    expect(() => resolveTurnstileSiteKey('bad key with spaces', true)).toThrow(
      /public Cloudflare Turnstile/,
    )
    expect(() => resolveTurnstileSiteKey('short', true)).toThrow(/public Cloudflare Turnstile/)

    // F5: Verify the exact documented placeholder from .env.example is rejected in strict mode.
    const envExample = readFileSync(resolve('.env.example'), 'utf8')
    const match = envExample.match(/VITE_TURNSTILE_SITE_KEY=([^\s#]+)/)
    expect(match?.[1]).toBeTruthy()
    expect(() => resolveTurnstileSiteKey(match![1], true)).toThrow(/public Cloudflare Turnstile/)
  })

  it('selects compact Turnstile size below 300px container width and flexible at 300px or wider', () => {
    expect(TURNSTILE_FLEXIBLE_MIN_WIDTH).toBe(300)
    expect(resolveTurnstileWidgetSize(244)).toBe('compact')
    expect(resolveTurnstileWidgetSize(299)).toBe('compact')
    expect(resolveTurnstileWidgetSize(299.9)).toBe('compact')
    expect(resolveTurnstileWidgetSize(300)).toBe('flexible')
    expect(resolveTurnstileWidgetSize(304)).toBe('flexible')
    expect(resolveTurnstileWidgetSize(390)).toBe('flexible')
    expect(resolveTurnstileWidgetSize(1440)).toBe('flexible')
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
    expect(classifySignInError({ status: 400, message: 'Invalid login credentials' })).toEqual({
      message: 'Sign-in failed. Check your credentials and connection.',
      isRateLimit: false,
      isCaptcha: false,
    })
  })
})

describe('V2.2 Security Hardening — Actual Edge Function Contract Tests (F6 & F7)', () => {
  it('enforces method, CORS, missing env, auth, 415 Content-Type, and streaming 64 KiB 413 cap before GoTrue', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const { fetchImpl, calls } = makeEdgeFetch()

    const preflight = await handleAdminUsersRequest(
      makeEdgeRequest(null, { method: 'OPTIONS', token: null, contentType: null }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://user-glossary-test.web.app',
    )
    expect(preflight.headers.get('Referrer-Policy')).toBe('no-referrer')

    const badMethod = await handleAdminUsersRequest(
      makeEdgeRequest(null, { method: 'GET', token: null, contentType: null }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(badMethod.status).toBe(405)
    expect((await badMethod.json()).code).toBe('method_not_allowed')

    const misconfigured = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'list_users' }),
      { get: () => undefined },
      fetchImpl,
    )
    expect(misconfigured.status).toBe(500)
    expect((await misconfigured.json()).code).toBe('server_misconfigured')

    const noToken = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'list_users' }, { token: null }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(noToken.status).toBe(401)
    expect((await noToken.json()).code).toBe('unauthorized')

    const badCt = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'list_users' }, { contentType: 'text/plain' }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(badCt.status).toBe(415)
    const badCtBody = await badCt.json()
    expect(badCtBody.code).toBe('unsupported_media_type')
    expect(badCt.headers.get('X-Request-Id')).toBe(badCtBody.requestId)

    // Real streaming body > 64 KiB WITHOUT Content-Length header must be rejected with 413 before GoTrue!
    const chunk = new Uint8Array(16 * 1024).fill(65)
    let sent = 0
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 5) {
          controller.close()
          return
        }
        sent += 1
        controller.enqueue(chunk)
      },
    })
    const reqStream = new Request('https://example.supabase.co/functions/v1/admin-users', {
      method: 'POST',
      headers: {
        authorization: 'Bearer jwt-value',
        'content-type': 'application/json',
      },
      body: bigStream,
      // @ts-expect-error Node fetch Request duplex option for streaming bodies
      duplex: 'half',
    })
    const tooLargeStream = await handleAdminUsersRequest(reqStream, DEFAULT_ENV, fetchImpl)
    expect(tooLargeStream.status).toBe(413)
    expect((await tooLargeStream.json()).code).toBe('payload_too_large')
    expect(calls.length).toBe(0)
  })

  it('cleans up unread request streams safely with strict byte and time bounds on all early rejection paths', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    function makeTrackedStream(
      chunkCount: number,
      chunkSize = 16 * 1024,
      opts?: { failAtPull?: number; hangAtPull?: number },
    ) {
      const stats = { pulls: 0, bytesEnqueued: 0, eof: false, cancelled: false, cancelCalls: 0 }
      const chunk = new Uint8Array(chunkSize).fill(65)
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            stats.pulls += 1
            if (opts?.failAtPull && stats.pulls === opts.failAtPull) {
              controller.error(new Error('simulated stream read failure'))
              return
            }
            if (opts?.hangAtPull && stats.pulls === opts.hangAtPull) {
              // Simulate a stalled slow-loris client that never sends another chunk or closes.
              return new Promise<void>(() => {})
            }
            if (stats.pulls > chunkCount) {
              stats.eof = true
              controller.close()
              return
            }
            stats.bytesEnqueued += chunk.byteLength
            controller.enqueue(chunk)
          },
          cancel() {
            stats.cancelled = true
            stats.cancelCalls += 1
          },
        },
        { highWaterMark: 0 },
      )
      return { stream, stats }
    }

    function makeStreamRequest(
      stream: ReadableStream<Uint8Array>,
      opts?: {
        method?: string
        token?: string | null
        contentType?: string | null
        contentLength?: string
      },
    ): Request {
      const headers = new Headers({ origin: 'https://user-glossary-test.web.app' })
      if (opts?.token !== null) {
        headers.set('authorization', `Bearer ${opts?.token ?? 'jwt-token'}`)
      }
      if (opts?.contentType !== null) {
        headers.set('content-type', opts?.contentType ?? 'application/json')
      }
      if (opts?.contentLength !== undefined) {
        headers.set('content-length', opts.contentLength)
      }
      return new Request('https://example.supabase.co/functions/v1/admin-users', {
        method: opts?.method ?? 'POST',
        headers,
        body: stream,
        // @ts-expect-error Node fetch Request duplex option for streaming bodies
        duplex: 'half',
      })
    }

    const { fetchImpl, calls } = makeEdgeFetch()

    // 1. Declared Content-Length > 256 KiB (320 KiB) -> fast-cancels immediately with ZERO bytes pulled and Connection: close
    const clHuge = makeTrackedStream(20)
    const clHugeReq = makeStreamRequest(clHuge.stream, { contentLength: String(20 * 16 * 1024) })
    const clHugeRes = await handleAdminUsersRequest(clHugeReq, DEFAULT_ENV, fetchImpl)
    expect(clHugeRes.status).toBe(413)
    const clHugeBody = await clHugeRes.json()
    expect(clHugeBody.code).toBe('payload_too_large')
    expect(clHugeRes.headers.get('X-Request-Id')).toBe(clHugeBody.requestId)
    expect(clHugeRes.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(clHugeRes.headers.get('Cache-Control')).toBe('no-store')
    expect(clHugeRes.headers.get('Connection')).toBe('close')
    expect(clHuge.stats.cancelled).toBe(true)
    expect(clHuge.stats.pulls).toBe(0)
    expect(clHugeReq.body?.locked).toBe(false)

    // 2. Declared Content-Length between 64 KiB and 256 KiB (80 KiB) -> 413, bounded zero-copy cleanup reaches EOF cleanly
    const clMid = makeTrackedStream(5)
    const clMidReq = makeStreamRequest(clMid.stream, { contentLength: String(5 * 16 * 1024) })
    const clMidRes = await handleAdminUsersRequest(clMidReq, DEFAULT_ENV, fetchImpl)
    expect(clMidRes.status).toBe(413)
    expect((await clMidRes.json()).code).toBe('payload_too_large')
    expect(clMidRes.headers.get('Connection')).toBeNull()
    expect(clMid.stats.eof).toBe(true)
    expect(clMid.stats.cancelled).toBe(false)
    expect(clMidReq.body?.locked).toBe(false)

    // 3. Chunked stream > 64 KiB and <= 256 KiB (80 KiB, no Content-Length) -> 413, reaches EOF cleanly without keep-alive reset
    const chunkMid = makeTrackedStream(5)
    const chunkMidReq = makeStreamRequest(chunkMid.stream)
    const chunkMidRes = await handleAdminUsersRequest(chunkMidReq, DEFAULT_ENV, fetchImpl)
    expect(chunkMidRes.status).toBe(413)
    expect((await chunkMidRes.json()).code).toBe('payload_too_large')
    expect(chunkMidRes.headers.get('Connection')).toBeNull()
    expect(chunkMid.stats.eof).toBe(true)
    expect(chunkMidReq.body?.locked).toBe(false)

    // 4. Chunked stream > 256 KiB (512 KiB = 32 x 16 KiB, no Content-Length) -> stops immediately once 256 KiB budget is exhausted (16 pulls = 256 KiB), never requests chunk 17
    const streamHuge = makeTrackedStream(32)
    const streamHugeReq = makeStreamRequest(streamHuge.stream)
    const streamHugeRes = await handleAdminUsersRequest(streamHugeReq, DEFAULT_ENV, fetchImpl)
    expect(streamHugeRes.status).toBe(413)
    expect((await streamHugeRes.json()).code).toBe('payload_too_large')
    expect(streamHugeRes.headers.get('Connection')).toBe('close')
    expect(streamHuge.stats.cancelled).toBe(true)
    expect(streamHuge.stats.eof).toBe(false)
    expect(streamHuge.stats.pulls).toBe(16)
    expect(streamHuge.stats.bytesEnqueued).toBe(256 * 1024)
    expect(streamHugeReq.body?.locked).toBe(false)

    // 5. Slow-loris stalled stream -> hits bounded cleanup timeout, cancels stream, returns 413 + Connection: close
    const stalled = makeTrackedStream(5, 16 * 1024, { hangAtPull: 2 })
    const stalledReq = makeStreamRequest(stalled.stream, { contentLength: String(5 * 16 * 1024) })
    const t0 = Date.now()
    const stalledRes = await handleAdminUsersRequest(stalledReq, DEFAULT_ENV, fetchImpl)
    const elapsedMs = Date.now() - t0
    expect(stalledRes.status).toBe(413)
    expect((await stalledRes.json()).code).toBe('payload_too_large')
    expect(stalledRes.headers.get('Connection')).toBe('close')
    expect(stalled.stats.cancelled).toBe(true)
    expect(stalledReq.body?.locked).toBe(false)
    expect(elapsedMs).toBeLessThan(2000)

    // 6. All other early rejection paths (415, 401, 405, 500, OPTIONS):
    //    (a) <= 256 KiB bodies clean up to EOF without keep-alive poisoning;
    //    (b) > 256 KiB declared bodies fast-cancel with zero reads and Connection: close.
    const badCtSmall = makeTrackedStream(5)
    const badCtSmallRes = await handleAdminUsersRequest(
      makeStreamRequest(badCtSmall.stream, { contentType: 'text/plain', contentLength: String(5 * 16 * 1024) }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(badCtSmallRes.status).toBe(415)
    expect((await badCtSmallRes.json()).code).toBe('unsupported_media_type')
    expect(badCtSmall.stats.eof).toBe(true)

    const badCtHuge = makeTrackedStream(20)
    const badCtHugeRes = await handleAdminUsersRequest(
      makeStreamRequest(badCtHuge.stream, { contentType: 'text/plain', contentLength: String(20 * 16 * 1024) }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(badCtHugeRes.status).toBe(415)
    expect(badCtHugeRes.headers.get('Connection')).toBe('close')
    expect(badCtHuge.stats.cancelled).toBe(true)
    expect(badCtHuge.stats.pulls).toBe(0)

    const noAuthSmall = makeTrackedStream(5)
    const noAuthSmallRes = await handleAdminUsersRequest(
      makeStreamRequest(noAuthSmall.stream, { token: null, contentLength: String(5 * 16 * 1024) }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(noAuthSmallRes.status).toBe(401)
    expect((await noAuthSmallRes.json()).code).toBe('unauthorized')
    expect(noAuthSmall.stats.eof).toBe(true)

    const noAuthHuge = makeTrackedStream(20)
    const noAuthHugeRes = await handleAdminUsersRequest(
      makeStreamRequest(noAuthHuge.stream, { token: null, contentLength: String(20 * 16 * 1024) }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(noAuthHugeRes.status).toBe(401)
    expect(noAuthHugeRes.headers.get('Connection')).toBe('close')
    expect(noAuthHuge.stats.cancelled).toBe(true)
    expect(noAuthHuge.stats.pulls).toBe(0)

    const badMethodHuge = makeTrackedStream(20)
    const badMethodHugeRes = await handleAdminUsersRequest(
      makeStreamRequest(badMethodHuge.stream, { method: 'PUT', contentLength: String(20 * 16 * 1024) }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(badMethodHugeRes.status).toBe(405)
    expect((await badMethodHugeRes.json()).code).toBe('method_not_allowed')
    expect(badMethodHugeRes.headers.get('Connection')).toBe('close')
    expect(badMethodHuge.stats.cancelled).toBe(true)
    expect(badMethodHuge.stats.pulls).toBe(0)

    const misconfHuge = makeTrackedStream(20)
    const misconfHugeRes = await handleAdminUsersRequest(
      makeStreamRequest(misconfHuge.stream, { contentLength: String(20 * 16 * 1024) }),
      { get: () => undefined },
      fetchImpl,
    )
    expect(misconfHugeRes.status).toBe(500)
    expect((await misconfHugeRes.json()).code).toBe('server_misconfigured')
    expect(misconfHugeRes.headers.get('Connection')).toBe('close')
    expect(misconfHuge.stats.cancelled).toBe(true)
    expect(misconfHuge.stats.pulls).toBe(0)

    const optBody = makeTrackedStream(20)
    const optRes = await handleAdminUsersRequest(
      makeStreamRequest(optBody.stream, {
        method: 'OPTIONS',
        token: null,
        contentLength: String(20 * 16 * 1024),
      }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(optRes.status).toBe(204)
    expect(optRes.headers.get('Connection')).toBe('close')
    expect(optBody.stats.cancelled).toBe(true)
    expect(optBody.stats.pulls).toBe(0)

    // 7. Stream read failure mid-body -> returns 400 invalid_json, Connection: close, releases reader lock
    const brokenStream = makeTrackedStream(5, 1024, { failAtPull: 2 })
    const brokenReq = makeStreamRequest(brokenStream.stream)
    const brokenRes = await handleAdminUsersRequest(brokenReq, DEFAULT_ENV, fetchImpl)
    expect(brokenRes.status).toBe(400)
    expect((await brokenRes.json()).code).toBe('invalid_json')
    expect(brokenRes.headers.get('Connection')).toBe('close')
    expect(brokenReq.body?.locked).toBe(false)

    // None of the early rejections above should have touched GoTrue or PostgREST
    expect(calls.length).toBe(0)

    // 8. Exact 64 KiB boundary (65,536 B) succeeds; 65,537 B returns 413; follow-up normal authenticated call succeeds
    const baseJson = '{"action":"list_users"}'
    const exact64k = baseJson + ' '.repeat(MAX_ADMIN_REQUEST_BYTES - baseJson.length)
    expect(new TextEncoder().encode(exact64k).byteLength).toBe(MAX_ADMIN_REQUEST_BYTES)
    const exactRes = await handleAdminUsersRequest(
      makeEdgeRequest(null, { rawBody: exact64k }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(exactRes.status).toBe(200)
    const exactBody = await exactRes.json()
    expect(Array.isArray(exactBody.users)).toBe(true)

    const overBy1 = exact64k + ' '
    expect(new TextEncoder().encode(overBy1).byteLength).toBe(MAX_ADMIN_REQUEST_BYTES + 1)
    const overBy1Res = await handleAdminUsersRequest(
      makeEdgeRequest(null, { rawBody: overBy1 }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(overBy1Res.status).toBe(413)
    expect((await overBy1Res.json()).code).toBe('payload_too_large')

    const followUpRes = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'list_users' }),
      DEFAULT_ENV,
      fetchImpl,
    )
    expect(followUpRes.status).toBe(200)
  })

  it('bounds async cancellation within the 500 ms deadline, releases locks, swallows late rejections, and honors 256 KiB chunk boundaries', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const unhandledRejections: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    function makeReqWithStream(
      stream: ReadableStream<Uint8Array>,
      extraHeaders?: Record<string, string>,
    ): Request {
      const headers = new Headers({
        origin: 'https://user-glossary-test.web.app',
        authorization: 'Bearer jwt-token',
        'content-type': 'application/json',
        ...extraHeaders,
      })
      return new Request('https://example.supabase.co/functions/v1/admin-users', {
        method: 'POST',
        headers,
        body: stream,
        // @ts-expect-error Node fetch Request duplex option for streaming bodies
        duplex: 'half',
      })
    }

    function makeDeferredReject() {
      let rejectFn!: (err: Error) => void
      const promise = new Promise<void>((_, reject) => {
        rejectFn = reject
      })
      return { promise, reject: rejectFn }
    }

    const { fetchImpl, calls } = makeEdgeFetch()

    try {
      vi.useFakeTimers()

      // A. Immediate cancellation path (exact Content-Length = 256 KiB) with never-settling cancel() + late rejection
      const immediateCancelDeferred = makeDeferredReject()
      let immediatePulls = 0
      let immediateCancelCalls = 0
      const immediateStream = new ReadableStream<Uint8Array>(
        {
          pull() {
            immediatePulls += 1
          },
          cancel() {
            immediateCancelCalls += 1
            return immediateCancelDeferred.promise
          },
        },
        { highWaterMark: 0 },
      )
      const immediateReq = makeReqWithStream(immediateStream, {
        'content-length': String(256 * 1024),
      })
      let immediateDone = false
      const immediatePromise = handleAdminUsersRequest(immediateReq, DEFAULT_ENV, fetchImpl).then(
        (res) => {
          immediateDone = true
          return res
        },
      )
      await vi.advanceTimersByTimeAsync(499)
      expect(immediateDone).toBe(false)
      expect(immediateCancelCalls).toBe(1)
      expect(immediatePulls).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      const immediateRes = await immediatePromise
      expect(immediateRes.status).toBe(413)
      expect((await immediateRes.json()).code).toBe('payload_too_large')
      expect(immediateRes.headers.get('Connection')).toBe('close')
      expect(immediateReq.body?.locked).toBe(false)
      immediateCancelDeferred.reject(new Error('late immediate cancel rejection'))
      await vi.advanceTimersByTimeAsync(10)

      // B. Shared 500 ms deadline across slow reads (300 ms) + stalled read (200 ms) + never-settling cancel()
      //    Must finish at exactly 500 ms total (NOT 500 + 500 ms), release reader lock, and swallow late rejections.
      const stalledCancelDeferred = makeDeferredReject()
      const stalledPullDeferred = makeDeferredReject()
      let slowPulls = 0
      let slowCancelCalls = 0
      const slowChunk = new Uint8Array(16 * 1024).fill(65)
      const slowStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            slowPulls += 1
            if (slowPulls === 1) {
              controller.enqueue(slowChunk)
              return
            }
            if (slowPulls === 2) {
              return new Promise<void>((resolve) => {
                setTimeout(() => {
                  controller.enqueue(slowChunk)
                  resolve()
                }, 300)
              })
            }
            return stalledPullDeferred.promise
          },
          cancel() {
            slowCancelCalls += 1
            return stalledCancelDeferred.promise
          },
        },
        { highWaterMark: 0 },
      )
      const slowReq = makeReqWithStream(slowStream, { 'content-length': String(80 * 1024) })
      let slowDone = false
      const slowPromise = handleAdminUsersRequest(slowReq, DEFAULT_ENV, fetchImpl).then((res) => {
        slowDone = true
        return res
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(slowDone).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const slowRes = await slowPromise
      expect(slowRes.status).toBe(413)
      expect(slowRes.headers.get('Connection')).toBe('close')
      expect(slowCancelCalls).toBe(1)
      expect(slowReq.body?.locked).toBe(false)
      stalledPullDeferred.reject(new Error('late pull rejection'))
      stalledCancelDeferred.reject(new Error('late cancel rejection'))
      await vi.advanceTimersByTimeAsync(10)

      // C. Byte-cap reached after 100 ms + never-settling cancel() still settles at 500 ms total & releases reader lock
      const capCancelDeferred = makeDeferredReject()
      let capPulls = 0
      let capCancelCalls = 0
      const capChunk = new Uint8Array(128 * 1024).fill(66)
      const capStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            capPulls += 1
            if (capPulls === 1) {
              controller.enqueue(capChunk)
              return
            }
            if (capPulls === 2) {
              return new Promise<void>((resolve) => {
                setTimeout(() => {
                  controller.enqueue(capChunk)
                  resolve()
                }, 100)
              })
            }
            controller.enqueue(capChunk)
          },
          cancel() {
            capCancelCalls += 1
            return capCancelDeferred.promise
          },
        },
        { highWaterMark: 0 },
      )
      const capReq = makeReqWithStream(capStream)
      let capDone = false
      const capPromise = handleAdminUsersRequest(capReq, DEFAULT_ENV, fetchImpl).then((res) => {
        capDone = true
        return res
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(capDone).toBe(false)
      expect(capPulls).toBe(2)
      expect(capCancelCalls).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      const capRes = await capPromise
      expect(capRes.status).toBe(413)
      expect(capRes.headers.get('Connection')).toBe('close')
      expect(capReq.body?.locked).toBe(false)
      capCancelDeferred.reject(new Error('late cap cancel rejection'))
      await vi.advanceTimersByTimeAsync(10)

      // D. Stream read error during <= 64 KiB read -> returns 400 invalid_json, Connection: close, and releases reader lock
      let errPulls = 0
      const errStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            errPulls += 1
            if (errPulls === 1) {
              controller.enqueue(new Uint8Array(1024).fill(123))
              return
            }
            controller.error(new Error('read aborted'))
          },
        },
        { highWaterMark: 0 },
      )
      const errReq = makeReqWithStream(errStream)
      const errRes = await handleAdminUsersRequest(errReq, DEFAULT_ENV, fetchImpl)
      expect(errRes.status).toBe(400)
      expect((await errRes.json()).code).toBe('invalid_json')
      expect(errRes.headers.get('Connection')).toBe('close')
      expect(errReq.body?.locked).toBe(false)

      // D1. Immediate cancellation on 401 unauthorized (Content-Length >= 256 KiB) with never-settling cancel() bounds at 500 ms
      const unauthCancelDeferred = makeDeferredReject()
      let unauthCancelCalls = 0
      let unauthPulls = 0
      const unauthStream = new ReadableStream<Uint8Array>(
        {
          pull() {
            unauthPulls += 1
          },
          cancel() {
            unauthCancelCalls += 1
            return unauthCancelDeferred.promise
          },
        },
        { highWaterMark: 0 },
      )
      const unauthReq = new Request('https://example.supabase.co/functions/v1/admin-users', {
        method: 'POST',
        headers: {
          origin: 'https://user-glossary-test.web.app',
          'content-type': 'application/json',
          'content-length': String(300 * 1024),
        },
        body: unauthStream,
        // @ts-expect-error Node fetch Request duplex option for streaming bodies
        duplex: 'half',
      })
      let unauthDone = false
      const unauthPromise = handleAdminUsersRequest(unauthReq, DEFAULT_ENV, fetchImpl).then((res) => {
        unauthDone = true
        return res
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(unauthDone).toBe(false)
      expect(unauthPulls).toBe(0)
      expect(unauthCancelCalls).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      const unauthRes = await unauthPromise
      expect(unauthRes.status).toBe(401)
      expect((await unauthRes.json()).code).toBe('unauthorized')
      expect(unauthRes.headers.get('Connection')).toBe('close')
      expect(unauthReq.body?.locked).toBe(false)
      unauthCancelDeferred.reject(new Error('late 401 cancel rejection'))
      await vi.advanceTimersByTimeAsync(10)

      // D2. Top-level unexpected catch (500 internal_error) with never-settling cancel() bounds at 500 ms + swallows late rejection
      const crashCancelDeferred = makeDeferredReject()
      let crashCancelCalls = 0
      const crashStream = new ReadableStream<Uint8Array>(
        {
          pull() {},
          cancel() {
            crashCancelCalls += 1
            return crashCancelDeferred.promise
          },
        },
        { highWaterMark: 0 },
      )
      const crashReq = makeReqWithStream(crashStream)
      let crashDone = false
      let envReads = 0
      const throwingEnv: AdminEnv = {
        get() {
          envReads += 1
          if (envReads === 1) throw new Error('unexpected env crash')
          return undefined
        },
      }
      const crashPromise = handleAdminUsersRequest(crashReq, throwingEnv, fetchImpl).then((res) => {
        crashDone = true
        return res
      })
      await vi.advanceTimersByTimeAsync(499)
      expect(crashDone).toBe(false)
      expect(crashCancelCalls).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      const crashRes = await crashPromise
      expect(crashRes.status).toBe(500)
      expect((await crashRes.json()).code).toBe('internal_error')
      expect(crashRes.headers.get('Connection')).toBe('close')
      expect(crashReq.body?.locked).toBe(false)
      crashCancelDeferred.reject(new Error('late top-level catch cancel rejection'))
      await vi.advanceTimersByTimeAsync(10)

      // E. Chunk-boundary behavior:
      //    (1) 100 KiB chunks cross 256 KiB on chunk 3 (300 KiB) -> stops immediately, never pulls chunk 4
      let straddlePulls = 0
      let straddleCancelled = false
      const chunk100k = new Uint8Array(100 * 1024).fill(67)
      const straddleStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            straddlePulls += 1
            if (straddlePulls > 6) {
              controller.close()
              return
            }
            controller.enqueue(chunk100k)
          },
          cancel() {
            straddleCancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      const straddleReq = makeReqWithStream(straddleStream)
      const straddleRes = await handleAdminUsersRequest(straddleReq, DEFAULT_ENV, fetchImpl)
      expect(straddleRes.status).toBe(413)
      expect(straddleRes.headers.get('Connection')).toBe('close')
      expect(straddleCancelled).toBe(true)
      expect(straddlePulls).toBe(3)
      expect(straddleReq.body?.locked).toBe(false)

      //    (2) Single initial 300 KiB chunk >= 256 KiB -> stops immediately after pull 1 with zero additional drain reads
      let singlePulls = 0
      let singleCancelled = false
      const chunk300k = new Uint8Array(300 * 1024).fill(68)
      const singleStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            singlePulls += 1
            controller.enqueue(chunk300k)
          },
          cancel() {
            singleCancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      const singleReq = makeReqWithStream(singleStream)
      const singleRes = await handleAdminUsersRequest(singleReq, DEFAULT_ENV, fetchImpl)
      expect(singleRes.status).toBe(413)
      expect(singleRes.headers.get('Connection')).toBe('close')
      expect(singleCancelled).toBe(true)
      expect(singlePulls).toBe(1)
      expect(singleReq.body?.locked).toBe(false)

      //    (3) Declared Content-Length = 256 KiB - 1 (262,143 B) drains cleanly to EOF without Connection: close
      let justUnderBytes = 0
      const justUnderTarget = 256 * 1024 - 1
      const justUnderStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const rem = justUnderTarget - justUnderBytes
            if (rem <= 0) {
              controller.close()
              return
            }
            const sz = Math.min(16 * 1024, rem)
            justUnderBytes += sz
            controller.enqueue(new Uint8Array(sz).fill(69))
          },
        },
        { highWaterMark: 0 },
      )
      const justUnderReq = makeReqWithStream(justUnderStream, {
        'content-length': String(justUnderTarget),
      })
      const justUnderRes = await handleAdminUsersRequest(justUnderReq, DEFAULT_ENV, fetchImpl)
      expect(justUnderRes.status).toBe(413)
      expect(justUnderRes.headers.get('Connection')).toBeNull()
      expect(justUnderBytes).toBe(justUnderTarget)
      expect(justUnderReq.body?.locked).toBe(false)

      expect(calls.length).toBe(0)
      expect(unhandledRejections).toEqual([])
    } finally {
      vi.useRealTimers()
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('enforces auth/membership before JSON parsing and maps GoTrue /auth/v1/user 5xx to 502 (not 401)', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // Revoked JWT + invalid JSON -> 401 session_invalid (not 400)
    const revokedFetch = makeEdgeFetch({
      authUser: () => makeJsonResponse(401, { message: 'invalid JWT' }),
    })
    const revokedRes = await handleAdminUsersRequest(
      makeEdgeRequest(null, { rawBody: '{malformed-json' }),
      DEFAULT_ENV,
      revokedFetch.fetchImpl,
    )
    expect(revokedRes.status).toBe(401)
    expect((await revokedRes.json()).code).toBe('session_invalid')

    // GoTrue outage (503) on /auth/v1/user -> 502 upstream_auth_error (NOT 401!)
    const outageFetch = makeEdgeFetch({
      authUser: () => makeJsonResponse(503, { message: 'internal auth backend failure' }),
    })
    const outageRes = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'list_users' }),
      DEFAULT_ENV,
      outageFetch.fetchImpl,
    )
    expect(outageRes.status).toBe(502)
    const outageBody = await outageRes.json()
    expect(outageBody.code).toBe('upstream_auth_error')
    expect(JSON.stringify(outageBody)).not.toContain('internal auth backend failure')

    // Inactive member + invalid JSON -> 403 membership_inactive (not 400)
    const inactiveFetch = makeEdgeFetch({
      memberLookup: () =>
        makeJsonResponse(200, [
          {
            user_id: ADMIN_ID,
            active: false,
            role: 'admin',
            display_name: 'Admin',
            must_change_password: false,
          },
        ]),
    })
    const inactiveRes = await handleAdminUsersRequest(
      makeEdgeRequest(null, { rawBody: '{malformed-json' }),
      DEFAULT_ENV,
      inactiveFetch.fetchImpl,
    )
    expect(inactiveRes.status).toBe(403)
    expect((await inactiveRes.json()).code).toBe('membership_inactive')

    // Active Admin + non-object JSON array -> 400 invalid_json
    const activeFetch = makeEdgeFetch()
    const arrayBodyRes = await handleAdminUsersRequest(
      makeEdgeRequest(['not', 'an', 'object']),
      DEFAULT_ENV,
      activeFetch.fetchImpl,
    )
    expect(arrayBodyRes.status).toBe(400)
    expect((await arrayBodyRes.json()).code).toBe('invalid_json')
  })

  it('classifies upstream GoTrue and PostgREST failures accurately as sanitized 5xx while preserving domain 4xx', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // 1. create_user: GoTrue 503 -> 502 upstream_auth_error (NOT 400!)
    const auth503 = makeEdgeFetch({
      authAdminPost: () =>
        makeJsonResponse(503, { msg: 'postgres pool exhausted in gotrue internal shard' }),
    })
    const resAuth503 = await handleAdminUsersRequest(
      makeEdgeRequest({
        action: 'create_user',
        email: 'new@example.test',
        displayName: 'New User',
        role: 'translator',
        temporaryPassword: 'abcdef',
        permissionOverrides: {},
        grants: [],
      }),
      DEFAULT_ENV,
      auth503.fetchImpl,
    )
    expect(resAuth503.status).toBe(502)
    const bodyAuth503 = await resAuth503.json()
    expect(bodyAuth503.code).toBe('upstream_auth_error')
    expect(JSON.stringify(bodyAuth503)).not.toContain('gotrue internal shard')

    // 2. create_user: GoTrue 429 -> 503 upstream_rate_limited
    const auth429 = makeEdgeFetch({
      authAdminPost: () => makeJsonResponse(429, { msg: 'rate limit exceeded' }),
    })
    const resAuth429 = await handleAdminUsersRequest(
      makeEdgeRequest({
        action: 'create_user',
        email: 'new@example.test',
        displayName: 'New User',
        role: 'translator',
        temporaryPassword: 'abcdef',
      }),
      DEFAULT_ENV,
      auth429.fetchImpl,
    )
    expect(resAuth429.status).toBe(503)
    expect((await resAuth429.json()).code).toBe('upstream_rate_limited')

    // 3. create_user: GoTrue 422 duplicate email -> 409 email_exists
    const authDup = makeEdgeFetch({
      authAdminPost: () => makeJsonResponse(422, { error_code: 'email_exists', msg: 'already exists' }),
    })
    const resAuthDup = await handleAdminUsersRequest(
      makeEdgeRequest({
        action: 'create_user',
        email: 'dup@example.test',
        displayName: 'Dup User',
        role: 'translator',
        temporaryPassword: 'abcdef',
      }),
      DEFAULT_ENV,
      authDup.fetchImpl,
    )
    expect(resAuthDup.status).toBe(409)
    expect((await resAuthDup.json()).code).toBe('email_exists')

    // 4. create_user: PostgREST internal DB error rolls back orphan Auth user AND returns 502 (not 400!)
    const dbCrash = makeEdgeFetch({
      rpc: () =>
        makeJsonResponse(500, {
          message: 'ERROR: relation "glossary_private.internal_table" violates constraint "secret_ck"',
        }),
    })
    const resDbCrash = await handleAdminUsersRequest(
      makeEdgeRequest({
        action: 'create_user',
        email: 'rollback@example.test',
        displayName: 'Rollback User',
        role: 'translator',
        temporaryPassword: 'abcdef',
      }),
      DEFAULT_ENV,
      dbCrash.fetchImpl,
    )
    expect(resDbCrash.status).toBe(502)
    const bodyDbCrash = await resDbCrash.json()
    expect(bodyDbCrash.code).toBe('provision_failed')
    expect(JSON.stringify(bodyDbCrash)).not.toContain('glossary_private')
    expect(
      dbCrash.calls.some(
        (c) => c.method === 'DELETE' && c.url.endsWith(`/auth/v1/admin/users/${CREATED_ID}`),
      ),
    ).toBe(true)

    // 5. suspend_user: PostgREST 500 -> 502 suspend_failed (NOT 409!), while self-suspend -> 409
    const suspend500 = makeEdgeFetch({
      rpc: () => makeJsonResponse(500, { message: 'deadlock detected on pg_locks' }),
    })
    const resSuspend500 = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'suspend_user', userId: TARGET_ID, suspectedCompromise: false }),
      DEFAULT_ENV,
      suspend500.fetchImpl,
    )
    expect(resSuspend500.status).toBe(502)
    expect((await resSuspend500.json()).code).toBe('suspend_failed')

    const selfSuspend = makeEdgeFetch({
      rpc: () =>
        makeJsonResponse(400, {
          message: 'Administrators cannot suspend their own active account',
        }),
    })
    const resSelfSuspend = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'suspend_user', userId: ADMIN_ID, suspectedCompromise: false }),
      DEFAULT_ENV,
      selfSuspend.fetchImpl,
    )
    expect(resSelfSuspend.status).toBe(409)
    expect((await resSelfSuspend.json()).code).toBe('self_suspend_forbidden')

    // 6. reactivate_user: target lookup PostgREST 503 -> 502 upstream_error (NOT 404 User not found!)
    const reactivate503 = makeEdgeFetch({
      targetLookup: () => makeJsonResponse(503, { message: 'postgrest unavailable' }),
    })
    const resReactivate503 = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'reactivate_user', userId: TARGET_ID }),
      DEFAULT_ENV,
      reactivate503.fetchImpl,
    )
    expect(resReactivate503.status).toBe(502)
    expect((await resReactivate503.json()).code).toBe('upstream_error')

    // 7. reactivate_user: target genuinely absent (200 []) -> 404 not_found
    const reactivate404 = makeEdgeFetch({
      targetLookup: () => makeJsonResponse(200, []),
    })
    const resReactivate404 = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'reactivate_user', userId: TARGET_ID }),
      DEFAULT_ENV,
      reactivate404.fetchImpl,
    )
    expect(resReactivate404.status).toBe(404)
    expect((await resReactivate404.json()).code).toBe('not_found')

    // 8. reset_password: GoTrue 404 -> 404 not_found; GoTrue 503 -> 502 auth_reset_failed; DB finalize 500 -> 502
    const reset404 = makeEdgeFetch({
      authAdminPut: () => makeJsonResponse(404, { msg: 'User not found' }),
    })
    const resReset404 = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'reset_password', userId: TARGET_ID, temporaryPassword: 'abcdef' }),
      DEFAULT_ENV,
      reset404.fetchImpl,
    )
    expect(resReset404.status).toBe(404)
    expect((await resReset404.json()).code).toBe('not_found')

    const resetDb500 = makeEdgeFetch({
      rpc: () => makeJsonResponse(500, { message: 'db connection reset' }),
    })
    const resResetDb500 = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'reset_password', userId: TARGET_ID, temporaryPassword: 'abcdef' }),
      DEFAULT_ENV,
      resetDb500.fetchImpl,
    )
    expect(resResetDb500.status).toBe(502)
    expect((await resResetDb500.json()).code).toBe('reset_finalize_failed')

    // 9. complete_password_change: preserves 6-char Unicode password policy & maps DB finalize failure to 502
    const pwOk = makeEdgeFetch()
    const resPwOk = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'complete_password_change', newPassword: 'çğıöşü' }),
      DEFAULT_ENV,
      pwOk.fetchImpl,
    )
    expect(resPwOk.status).toBe(200)

    const pwDbFail = makeEdgeFetch({
      rpc: () => makeJsonResponse(500, { message: 'rpc failed' }),
    })
    const resPwDbFail = await handleAdminUsersRequest(
      makeEdgeRequest({ action: 'complete_password_change', newPassword: 'abcdef' }),
      DEFAULT_ENV,
      pwDbFail.fetchImpl,
    )
    expect(resPwDbFail.status).toBe(502)
    expect((await resPwDbFail.json()).code).toBe('profile_finalize_failed')
  })

  it('keeps secrets, passwords, emails, names and reasons out of actual Edge Function operational logs', async () => {
    const capturedLogs: string[] = []
    vi.spyOn(console, 'info').mockImplementation((...args) => capturedLogs.push(args.join(' ')))
    vi.spyOn(console, 'warn').mockImplementation((...args) => capturedLogs.push(args.join(' ')))
    vi.spyOn(console, 'error').mockImplementation((...args) => capturedLogs.push(args.join(' ')))

    const secretPw = 'TopSecretTempPw!99'
    const privateEmail = 'confidential.person@acme-corp.test'
    const privateName = 'Acme Secret Executive'
    const privateReason = 'Confidential Acme Corp incident'

    const edgeFetch = makeEdgeFetch({
      rpc: (name) =>
        name === 'admin_upsert_member_v2'
          ? makeJsonResponse(500, { message: 'internal pg crash' })
          : makeJsonResponse(200, null),
    })

    await handleAdminUsersRequest(
      makeEdgeRequest(
        {
          action: 'create_user',
          email: privateEmail,
          displayName: privateName,
          role: 'translator',
          temporaryPassword: secretPw,
          permissionOverrides: {},
          grants: [],
        },
        { token: 'bearer-jwt-secret-xyz' },
      ),
      DEFAULT_ENV,
      edgeFetch.fetchImpl,
    )

    await handleAdminUsersRequest(
      makeEdgeRequest(
        {
          action: 'suspend_user',
          userId: TARGET_ID,
          suspectedCompromise: true,
          reason: privateReason,
        },
        { token: 'bearer-jwt-secret-xyz' },
      ),
      DEFAULT_ENV,
      edgeFetch.fetchImpl,
    )

    const joined = capturedLogs.join('\n')
    expect(capturedLogs.length).toBe(2)
    expect(joined).toContain('"event":"admin_users"')
    expect(joined).not.toContain(secretPw)
    expect(joined).not.toContain(privateEmail)
    expect(joined).not.toContain(privateName)
    expect(joined).not.toContain(privateReason)
    expect(joined).not.toContain('Acme')
    expect(joined).not.toContain('bearer-jwt-secret-xyz')
    expect(joined).not.toContain('service-role-secret-never-log-me')
  })
})

describe('V2.2 Security Hardening — Local Admin Runtime Parity', () => {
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
  })

  it('rejects unknown fields, non-boolean safety flags, control chars, and duplicate grants', async () => {
    const { authStore, adminQuery } = makeAdminDeps()

    const unknownField = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'list_users', unexpectedFlag: true },
    })
    expect(unknownField.status).toBe(400)
    expect(unknownField.body.code).toBe('validation_error')

    const stringBoolReactivate = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'reactivate_user',
        userId: TARGET_ID,
        acknowledgeTokenWindow: 'false',
      },
    })
    expect(stringBoolReactivate.status).toBe(400)
    expect(stringBoolReactivate.body.code).toBe('validation_error')

    const stringBoolSuspend = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: {
        action: 'suspend_user',
        userId: TARGET_ID,
        suspectedCompromise: 'false',
      },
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

    const validTurkish6 = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: 'çğıöşü' },
    })
    expect(validTurkish6.status).toBe(200)

    const valid72B = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: '😀'.repeat(18) },
    })
    expect(valid72B.status).toBe(200)

    const over72B = await handleLocalAdminUsers({
      adminQuery,
      callerId: ADMIN_ID,
      authStore,
      body: { action: 'complete_password_change', newPassword: '😀'.repeat(19) },
    })
    expect(over72B.status).toBe(400)
    expect(over72B.body.code).toBe('invalid_password')
  })

  it('sanitizes unexpected DB errors as 502 while mapping domain FK/conflict errors accurately', async () => {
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
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('provision_failed')
    expect(res.body.error).toBe('Could not provision user.')
    expect(JSON.stringify(res.body)).not.toContain('glossary_private')
    expect(JSON.stringify(res.body)).not.toContain('secret_ck')

    // Foreign-key scope violation maps cleanly to 400 invalid_scope
    const fkDeps = makeAdminDeps({
      throwDbError: 'insert or update on table "member_grants" violates foreign key constraint',
      throwDbCode: '23503',
    })
    const fkRes = await handleLocalAdminUsers({
      adminQuery: fkDeps.adminQuery,
      callerId: ADMIN_ID,
      authStore: fkDeps.authStore,
      body: {
        action: 'update_user',
        userId: TARGET_ID,
        displayName: 'Target Member',
        role: 'translator',
        permissionOverrides: {},
        grants: [{ accountId: ACCT_ID, permissions: {} }],
      },
    })
    expect(fkRes.status).toBe(400)
    expect(fkRes.body.code).toBe('invalid_scope')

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
  })
})
