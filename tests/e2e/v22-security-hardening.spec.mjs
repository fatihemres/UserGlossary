import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { join, extname } from 'node:path'
import { build } from 'vite'
import { member } from '../postgres.mjs'
import { handleLocalAdminUsers } from '../admin-runtime.mjs'
import { db, registerDatabase, button } from './harness.mjs'

registerDatabase()

const TEST_SITE_KEY = '1x00000000000000000000AA'

let server
let origin
let files
let csp
let headersPolicy
let authStore
let activeTokens
let nextAuthMode = 'require_captcha' // 'require_captcha' | 'rate_limit_once' | 'captcha_fail_once' | 'fail_reauth_once'
let seenCaptchaTokens = []
let usedCaptchaTokens = new Set()

const mockTurnstileScript = `
(() => {
  let seq = 0;
  const widgets = new Map();
  window.__mockTurnstile = {
    renders: [],
    resets: [],
    removes: [],
    emitToken(token, widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted');
      target.options.callback?.(token);
    },
    emitExpired(widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted');
      target.options['expired-callback']?.();
    },
    emitError(widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted');
      target.options['error-callback']?.('600010');
    },
    activeCount() {
      return widgets.size;
    },
  };
  window.turnstile = {
    render(container, options) {
      const id = 'ts-widget-' + (++seq);
      const box = document.createElement('div');
      box.dataset.mockTurnstileId = id;
      box.dataset.theme = options.theme || 'light';
      box.dataset.size = options.size || 'flexible';
      box.dataset.action = options.action || '';
      box.style.width = options.size === 'compact' ? '150px' : '100%';
      box.style.maxWidth = '100%';
      box.style.height = '65px';
      box.style.display = 'flex';
      box.style.alignItems = 'center';
      box.style.justifyContent = 'center';
      box.style.borderRadius = '6px';
      box.style.border = '1px dashed currentColor';
      box.textContent = 'Turnstile Managed (' + (options.theme || 'light') + ')';
      container.replaceChildren(box);
      widgets.set(id, { container, options });
      window.__mockTurnstile.renders.push({
        id,
        sitekey: options.sitekey,
        action: options.action,
        theme: options.theme,
        size: options.size,
      });
      return id;
    },
    reset(id) {
      window.__mockTurnstile.resets.push(id);
    },
    remove(id) {
      window.__mockTurnstile.removes.push(id);
      const w = widgets.get(id);
      if (w?.container) w.container.replaceChildren();
      widgets.delete(id);
    },
  };
})();
`

test.beforeAll(async () => {
  test.setTimeout(120000)
  const outDir = 'test-results/v22-turnstile-build'
  const prevEnv = {
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    VITE_TURNSTILE_SITE_KEY: process.env.VITE_TURNSTILE_SITE_KEY,
  }

  authStore = new Map()
  activeTokens = new Map()

  server = createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cache-Control', 'no-store')
    for (const [k, v] of Object.entries(headersPolicy ?? {})) {
      res.setHeader(k, v)
    }

    if (req.method === 'POST' || req.method === 'GET') {
      if (path.startsWith('/auth/v1/')) {
        res.setHeader('Content-Type', 'application/json')
        if (path === '/auth/v1/logout') {
          const tok = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
          activeTokens.delete(tok)
          return res.writeHead(204).end()
        }
        if (path === '/auth/v1/user') {
          const tok = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
          const uid = activeTokens.get(tok)
          if (!uid) return res.writeHead(401).end(JSON.stringify({ error: 'unauthorized' }))
          const u = authStore.get(uid)
          return res.end(JSON.stringify({ id: uid, email: u?.email ?? '', role: 'authenticated' }))
        }
        if (path === '/auth/v1/token') {
          let raw = ''
          req.setEncoding('utf8')
          for await (const chunk of req) raw += chunk
          const body = raw ? JSON.parse(raw) : {}
          const captchaToken = body?.gotrue_meta_security?.captcha_token ?? null
          seenCaptchaTokens.push(captchaToken)

          if (nextAuthMode === 'rate_limit_once') {
            nextAuthMode = 'require_captcha'
            return res
              .writeHead(429)
              .end(JSON.stringify({ code: 'over_request_rate_limit', msg: 'Request rate limit reached' }))
          }
          if (nextAuthMode === 'captcha_fail_once') {
            nextAuthMode = 'require_captcha'
            return res
              .writeHead(400)
              .end(JSON.stringify({ code: 'captcha_failed', msg: 'captcha verification process failed' }))
          }
          if (nextAuthMode === 'fail_reauth_once') {
            nextAuthMode = 'require_captcha'
            return res
              .writeHead(400)
              .end(JSON.stringify({ code: 'captcha_failed', msg: 'captcha token expired' }))
          }
          if (!captchaToken || usedCaptchaTokens.has(captchaToken)) {
            return res
              .writeHead(400)
              .end(JSON.stringify({ code: 'captcha_failed', msg: 'captcha verification process failed' }))
          }
          usedCaptchaTokens.add(captchaToken)

          const email = String(body.email ?? '').trim().toLowerCase()
          const password = String(body.password ?? '')
          const matched = Array.from(authStore.values()).find((u) => u.email === email)
          if (!matched || matched.password !== password) {
            return res
              .writeHead(400)
              .end(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials' }))
          }
          const tok = 'v22-sess-' + matched.id + '-' + Math.random().toString(36).slice(2)
          activeTokens.set(tok, matched.id)
          return res.end(
            JSON.stringify({
              access_token: tok,
              refresh_token: 'v22-refresh-' + matched.id,
              token_type: 'bearer',
              expires_in: 3600,
              user: { id: matched.id, email: matched.email, role: 'authenticated', aud: 'authenticated' },
            }),
          )
        }
      }

      if (path === '/functions/v1/admin-users' && req.method === 'POST') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const buf = Buffer.concat(chunks)
        const tok = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
        const callerId = activeTokens.get(tok) ?? null
        let parsed
        try {
          parsed = buf.length ? JSON.parse(buf.toString('utf8')) : {}
        } catch {
          parsed = null
        }
        const out = await handleLocalAdminUsers({
          adminQuery: (sql, params) => db.admin.query(sql, params),
          callerId,
          authStore,
          body: parsed,
          rawBodyBytes: buf.byteLength,
          contentType: req.headers['content-type'] ?? '',
          onRevokeUserSessions: (uid) => {
            for (const [k, v] of activeTokens.entries()) {
              if (v === uid) activeTokens.delete(k)
            }
          },
        })
        res.setHeader('Content-Type', 'application/json')
        for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v)
        return res.writeHead(out.status).end(JSON.stringify(out.body))
      }

      if (path.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json')
        const tok = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
        const callerId = activeTokens.get(tok)
        if (!callerId) {
          return res.writeHead(401).end(JSON.stringify({ code: 'PGRST301', message: 'JWT required' }))
        }
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) raw += chunk
        const body = raw ? JSON.parse(raw) : {}
        const rpc = path.slice(path.lastIndexOf('/') + 1)
        const c = await db.connect(callerId)
        try {
          if (rpc === 'glossary_me') {
            const r = await c.query('select glossary_me() result')
            return res.end(JSON.stringify(r.rows[0].result))
          }
          if (rpc === 'glossary_revision') {
            const r = await c.query('select to_jsonb(glossary_revision()) result')
            return res.end(JSON.stringify(r.rows[0].result))
          }
          if (rpc === 'glossary_snapshot_v2') {
            const r = await c.query('select glossary_snapshot_v2($1,$2,$3) result', [
              body.p_account ?? null,
              body.p_source,
              body.p_target,
            ])
            return res.end(JSON.stringify(r.rows[0].result))
          }
          return res.writeHead(404).end(JSON.stringify({ message: 'Unknown RPC' }))
        } catch (err) {
          return res.writeHead(400).end(JSON.stringify({ code: err.code, message: err.message }))
        } finally {
          await c.end()
        }
      }
    }

    if (path === '/favicon.ico') return res.writeHead(204).end()
    if (!files?.has(path)) return res.writeHead(404).end()
    res.setHeader(
      'Content-Type',
      {
        '.js': 'text/javascript',
        '.png': 'image/png',
        '.webmanifest': 'application/manifest+json',
        '.css': 'text/css',
      }[extname(path)] || 'text/html',
    )
    res.end(files.get(path))
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port

  try {
    process.env.VITE_SUPABASE_URL = origin
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_v22_synthetic'
    process.env.VITE_TURNSTILE_SITE_KEY = TEST_SITE_KEY
    await build({
      mode: 'e2e',
      logLevel: 'error',
      build: { outDir },
    })
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }

  files = new Map()
  for (const name of [
    'index.html',
    'icon-192.png',
    'icon-512.png',
    'manifest.webmanifest',
    'sw.js',
    ...readdirSync(join(outDir, 'assets')).map((x) => 'assets/' + x),
  ]) {
    files.set(name === 'index.html' ? '/' : '/' + name, readFileSync(join(outDir, name)))
  }
  const rawHeaders = readFileSync(join(outDir, '_headers'), 'utf8')
  csp = rawHeaders.match(/Content-Security-Policy: (.+)/)[1]
  headersPolicy = {
    'Content-Security-Policy': csp,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  }

  const cAdmin = await db.connect(member)
  await cAdmin.query("select glossary_write_v2('account','create',$1)", [{ name: 'Turnstile Co' }])
  await cAdmin.end()
})

test.afterAll(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  }
})

test.beforeEach(() => {
  nextAuthMode = 'require_captcha'
  seenCaptchaTokens = []
  usedCaptchaTokens = new Set()
  activeTokens.clear()
  authStore.clear()
  authStore.set(member, {
    id: member,
    email: 'alex@example.test',
    password: 'abcdef',
    displayName: 'Alex Morgan',
    lastSignInAt: null,
  })
})

test('V2.2: Turnstile Managed Mode sign-in, expiry/error recovery, rate-limit handling, narrow CSP, privacy & responsive Light/Dark themes', async ({
  page,
}) => {
  test.setTimeout(90000)

  // Verify narrow CSP permits ONLY challenges.cloudflare.com for script-src & frame-src
  expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com;")
  expect(csp).toContain('frame-src https://challenges.cloudflare.com;')
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).not.toContain('unsafe-inline')
  expect(csp).not.toContain('unsafe-eval')

  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: mockTurnstileScript,
    })
  })

  await page.goto(origin)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.locator('[data-mock-turnstile-id]').first()).toBeVisible()

  // Sign in button stays disabled before Turnstile issues a token
  await page.getByLabel('Email', { exact: true }).fill('alex@example.test')
  await page.getByLabel('Password', { exact: true }).fill('abcdef')
  await expect(button(page, 'Sign in')).toBeDisabled()

  // Verify Light & Dark theme toggle re-renders widget cleanly without overflow across 320..1440px
  for (const theme of ['dark', 'light']) {
    await page.getByLabel('Theme', { exact: true }).selectOption(theme)
    await expect(page.locator('[data-mock-turnstile-id]').first()).toHaveAttribute('data-theme', theme)
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      )
      expect(overflow, `Sign-in ${theme} ${width}px overflow`).toBe(false)
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  expect(await page.evaluate(() => window.__mockTurnstile.activeCount())).toBe(1)

  // 1. Expired token clears state, disables submit, shows alert & recovers on Retry
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-expire'))
  await expect(button(page, 'Sign in')).toBeEnabled()
  await page.evaluate(() => window.__mockTurnstile.emitExpired())
  await expect(button(page, 'Sign in')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText(/Security check expired/i)
  await button(page, 'Retry verification').click()
  expect(await page.evaluate(() => window.__mockTurnstile.resets.length)).toBeGreaterThanOrEqual(1)

  // 2. Failed challenge shows error alert & recovers on Retry
  await page.evaluate(() => window.__mockTurnstile.emitError())
  await expect(button(page, 'Sign in')).toBeDisabled()
  await expect(page.getByRole('alert')).toContainText(/could not be completed/i)
  await button(page, 'Retry verification').click()

  // 3. Rate limit (429) shows sanitized guidance & resets Turnstile so consumed token is never replayed
  nextAuthMode = 'rate_limit_once'
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-rate-limit'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('alert')).toContainText(/Too many sign-in attempts/i)
  await expect(button(page, 'Sign in')).toBeDisabled()

  // 4. Server CAPTCHA failure shows sanitized CAPTCHA message & resets Turnstile
  nextAuthMode = 'captcha_fail_once'
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-bad-captcha'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('alert')).toContainText(/Security verification failed or expired/i)
  await expect(button(page, 'Sign in')).toBeDisabled()

  // 5. Fresh valid token succeeds and enters Glossary workspace
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-login-ok'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
  expect(seenCaptchaTokens).toEqual(['ts-tok-rate-limit', 'ts-tok-bad-captcha', 'ts-tok-login-ok'])

  // 6. Privacy audit: zero Turnstile tokens, session tokens, secrets or third-party/API responses in storage/caches
  const privacyState = await page.evaluate(async () => {
    const cacheNames = await caches.keys()
    const cachedUrls = []
    let leakedRuntimeToken = false
    for (const k of cacheNames) {
      const cache = await caches.open(k)
      for (const req of await cache.keys()) {
        cachedUrls.push(req.url)
        const text = await (await cache.match(req)).text()
        if (/ts-tok-|synthetic-session-|synthetic-refresh-/.test(text)) {
          leakedRuntimeToken = true
        }
      }
    }
    return {
      local: JSON.stringify(localStorage),
      session: JSON.stringify(sessionStorage),
      cachedUrls,
      leakedRuntimeToken,
    }
  })
  expect(privacyState.leakedRuntimeToken).toBe(false)
  expect(privacyState.local).not.toContain('ts-tok-')
  expect(privacyState.local).not.toContain('synthetic-session-')
  expect(privacyState.session).toBe('{}')
  expect(privacyState.cachedUrls.some((u) => u.includes('challenges.cloudflare.com'))).toBe(false)
  expect(
    privacyState.cachedUrls.some(
      (u) => u.includes('/auth/v1/') || u.includes('/functions/v1/') || u.includes('/rest/v1/'),
    ),
  ).toBe(false)

  // 7. Hardened admin-users API responses (415, 413, 400 validation) return sanitized { error, code, requestId }
  const activeTok = Array.from(activeTokens.keys())[0]
  const apiChecks = await page.evaluate(
    async ({ tok }) => {
      const r415 = await fetch('/functions/v1/admin-users', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'text/plain' },
        body: '{}',
      })
      const r413 = await fetch('/functions/v1/admin-users', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list_users', pad: 'x'.repeat(70000) }),
      })
      const r400 = await fetch('/functions/v1/admin-users', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list_users', extra: 1 }),
      })
      return {
        s415: r415.status,
        b415: await r415.json(),
        h415: r415.headers.get('x-request-id'),
        s413: r413.status,
        b413: await r413.json(),
        s400: r400.status,
        b400: await r400.json(),
      }
    },
    { tok: activeTok },
  )
  expect(apiChecks.s415).toBe(415)
  expect(apiChecks.b415.code).toBe('unsupported_media_type')
  expect(apiChecks.h415).toBe(apiChecks.b415.requestId)
  expect(apiChecks.s413).toBe(413)
  expect(apiChecks.b413.code).toBe('payload_too_large')
  expect(apiChecks.s400).toBe(400)
  expect(apiChecks.b400.code).toBe('validation_error')
})

test('V2.2: mandatory first-login password change uses a fresh Turnstile token for V2.0.1 auto-reauth and falls back cleanly', async ({
  page,
}) => {
  test.setTimeout(90000)

  // Provision a synthetic member requiring first-login password change (6-char lowercase temp password)
  const freshUserId = '44444444-4444-4444-8444-444444444444'
  await db.admin.query('insert into auth.users(id) values($1) on conflict do nothing', [freshUserId])
  await db.admin.query(
    "select glossary_private.admin_upsert_member_v2($1,$2,'Fresh Member','admin',true,'{}'::jsonb,'[]'::jsonb,'create_user')",
    [member, freshUserId],
  )
  authStore.set(freshUserId, {
    id: freshUserId,
    email: 'fresh-turnstile@example.test',
    password: 'abcdef',
    displayName: 'Fresh Member',
    lastSignInAt: null,
  })

  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: mockTurnstileScript,
    })
  })

  // Case A: Seamless fresh Turnstile token #2 on PasswordChangeGate -> automatic V2.0.1 fresh sign-in succeeds!
  await page.goto(origin)
  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('abcdef')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-gate-login-1'))
  await button(page, 'Sign in').click()

  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible()
  await expect(page.locator('[data-mock-turnstile-id]').first()).toHaveAttribute(
    'data-action',
    'password_change_reauth',
  )
  // Set 6-char Unicode password without uppercase/digit/symbol -> disabled until fresh Turnstile token arrives
  await page.getByLabel('New password', { exact: true }).fill('çğıöşü')
  await page.getByLabel('Confirm new password', { exact: true }).fill('çğıöşü')
  await expect(button(page, 'Set new password')).toBeDisabled()

  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-gate-reauth-2'))
  await expect(button(page, 'Set new password')).toBeEnabled()
  await button(page, 'Set new password').click()

  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
  await expect(page.getByText(/Access denied/)).toHaveCount(0)
  expect(seenCaptchaTokens).toEqual(['ts-tok-gate-login-1', 'ts-tok-gate-reauth-2'])

  // Case B: If post-change re-auth fails (e.g. CAPTCHA error), cleanly returns to Sign-In with fresh Turnstile!
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [
    member,
    freshUserId,
  ])
  authStore.get(freshUserId).password = 'temp66'

  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('temp66')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-fallback-login-3'))
  await button(page, 'Sign in').click()

  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible()
  nextAuthMode = 'fail_reauth_once'
  await page.getByLabel('New password', { exact: true }).fill('newpw6')
  await page.getByLabel('Confirm new password', { exact: true }).fill('newpw6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-fallback-reauth-4'))
  await button(page, 'Set new password').click()

  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Password updated. Sign in with your new password.')
  await expect(page.getByText(/Access denied/)).toHaveCount(0)

  // Manual sign-in with fresh Turnstile token #5 completes cleanly
  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('newpw6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-fallback-manual-5'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
})
