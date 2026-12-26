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
let originalSwBuffer
let csp
let headersPolicy
let authStore
let activeTokens
let nextAuthMode = 'require_captcha' // 'require_captcha' | 'rate_limit_once' | 'captcha_fail_once' | 'fail_reauth_once'
let nextAdminPwChangeHook = null // optional async ({ req, res }) => boolean
let seenCaptchaTokens = []
let usedCaptchaTokens = new Set()

// Factory for complete mock Turnstile provider scripts with isolated widget registries,
// strict ownership tracking (detecting any foreign reset/remove calls), and real dimensions:
// - compact: 150px x 140px
// - flexible: min-width 300px, width 100%, height 65px
function makeMockTurnstileProviderScript(providerTag = 'default') {
  const tag = JSON.stringify(providerTag)
  return `
(() => {
  const providerTag = ${tag};
  let seq = 0;
  const widgets = new Map();
  const state = {
    providerTag,
    renders: [],
    resets: [],
    removes: [],
    foreignCalls: [],
    api: null,
    emitToken(token, widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted on ' + providerTag);
      target.options.callback?.(token);
    },
    emitExpired(widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted on ' + providerTag);
      target.options['expired-callback']?.();
    },
    emitError(widgetId) {
      const target = widgetId ? widgets.get(widgetId) : Array.from(widgets.values()).at(-1);
      if (!target) throw new Error('No Turnstile widget mounted on ' + providerTag);
      target.options['error-callback']?.('600010');
    },
    activeCount() {
      return widgets.size;
    },
  };
  const api = {
    render(container, options) {
      const id = providerTag + '-w' + (++seq);
      const isCompact = options.size === 'compact';
      const box = document.createElement('div');
      box.dataset.mockTurnstileId = id;
      box.dataset.provider = providerTag;
      box.dataset.theme = options.theme || 'light';
      box.dataset.size = options.size || 'flexible';
      box.dataset.action = options.action || '';
      box.style.boxSizing = 'border-box';
      box.style.width = isCompact ? '150px' : '100%';
      box.style.minWidth = isCompact ? '150px' : '300px';
      box.style.height = isCompact ? '140px' : '65px';
      box.style.flexShrink = '0';
      box.style.display = 'flex';
      box.style.alignItems = 'center';
      box.style.justifyContent = 'center';
      box.style.borderRadius = '6px';
      box.style.border = '1px dashed currentColor';
      box.textContent = 'Turnstile Managed (' + (options.theme || 'light') + ' · ' + (options.size || 'flexible') + ')';
      container.replaceChildren(box);
      widgets.set(id, { container, options });
      state.renders.push({
        id,
        sitekey: options.sitekey,
        action: options.action,
        theme: options.theme,
        size: options.size,
      });
      return id;
    },
    reset(id) {
      if (!widgets.has(id)) {
        state.foreignCalls.push({ op: 'reset', id });
        return;
      }
      state.resets.push(id);
    },
    remove(id) {
      if (!widgets.has(id)) {
        state.foreignCalls.push({ op: 'remove', id });
        return;
      }
      state.removes.push(id);
      const w = widgets.get(id);
      if (w?.container) w.container.replaceChildren();
      widgets.delete(id);
    },
  };
  state.api = api;
  window.__mockTurnstileProviders = window.__mockTurnstileProviders || {};
  window.__mockTurnstileProviders[providerTag] = state;
  window.__mockTurnstile = state;
  window.turnstile = api;
})();
`
}

const mockTurnstileScript = makeMockTurnstileProviderScript('ts-widget')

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
        if (parsed?.action === 'complete_password_change' && nextAdminPwChangeHook) {
          const hook = nextAdminPwChangeHook
          nextAdminPwChangeHook = null
          const handled = await hook({ req, res, parsed })
          if (handled) return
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
  originalSwBuffer = files.get('/sw.js')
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
  nextAdminPwChangeHook = null
  seenCaptchaTokens = []
  usedCaptchaTokens = new Set()
  activeTokens.clear()
  if (originalSwBuffer) files.set('/sw.js', originalSwBuffer)
  authStore.clear()
  authStore.set(member, {
    id: member,
    email: 'alex@example.test',
    password: 'abcdef',
    displayName: 'Alex Morgan',
    lastSignInAt: null,
  })
})

async function assertTurnstileGeometry(page, expectedSize) {
  const widget = page.locator('[data-mock-turnstile-id]').first()
  await expect(widget).toHaveAttribute('data-size', expectedSize)
  const metrics = await page.evaluate(() => {
    const slot = document.querySelector('.turnstile-slot')
    const box = document.querySelector('[data-mock-turnstile-id]')
    const slotRect = slot.getBoundingClientRect()
    const boxRect = box.getBoundingClientRect()
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      slotWidth: slotRect.width,
      slotLeft: slotRect.left,
      slotRight: slotRect.right,
      slotBottom: slotRect.bottom,
      boxWidth: boxRect.width,
      boxHeight: boxRect.height,
      boxLeft: boxRect.left,
      boxRight: boxRect.right,
      boxBottom: boxRect.bottom,
    }
  })
  expect(metrics.overflow).toBe(false)
  if (expectedSize === 'compact') {
    expect(metrics.boxWidth).toBeCloseTo(150, 0)
    expect(metrics.boxHeight).toBeCloseTo(140, 0)
  } else {
    expect(metrics.boxWidth).toBeGreaterThanOrEqual(299.5)
    expect(metrics.boxHeight).toBeCloseTo(65, 0)
  }
  expect(metrics.boxLeft).toBeGreaterThanOrEqual(metrics.slotLeft - 0.5)
  expect(metrics.boxRight).toBeLessThanOrEqual(metrics.slotRight + 0.5)
  expect(metrics.boxBottom).toBeLessThanOrEqual(metrics.slotBottom + 0.5)
}

test('V2.2: Turnstile Managed Mode sign-in, ResizeObserver sizing & orientation, draft preservation, expiry/error/rate-limit recovery, narrow CSP & privacy', async ({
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

  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(origin)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.locator('[data-mock-turnstile-id]').first()).toBeVisible()

  // Enter unsaved Sign-In drafts before testing responsive & orientation transitions (F3)
  await page.getByLabel('Email', { exact: true }).fill('alex@example.test')
  await page.getByLabel('Password', { exact: true }).fill('abcdef')
  await expect(button(page, 'Sign in')).toBeDisabled()

  // F3: Real widget dimensions & zero clipping at 320px (compact 150x140) and 375px (slot <300px -> compact 150x140)
  await assertTurnstileGeometry(page, 'compact')
  await page.setViewportSize({ width: 375, height: 844 })
  await assertTurnstileGeometry(page, 'compact')

  // F3: Portrait -> Landscape orientation change triggers ResizeObserver switch to flexible (>=300x65) while preserving drafts
  await page.setViewportSize({ width: 844, height: 375 })
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await assertTurnstileGeometry(page, 'flexible')
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // F3: Landscape -> Narrow portrait switches back to compact (150x140) with zero clipping and drafts intact
  await page.setViewportSize({ width: 360, height: 740 })
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await assertTurnstileGeometry(page, 'compact')
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // F3: Resizing within the flexible tier (768px -> 1440px) keeps flexible geometry AND preserves an already-verified token
  await page.setViewportSize({ width: 768, height: 1024 })
  await assertTurnstileGeometry(page, 'flexible')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-keep-on-wide-resize'))
  await expect(button(page, 'Sign in')).toBeEnabled()
  await page.setViewportSize({ width: 1440, height: 900 })
  await assertTurnstileGeometry(page, 'flexible')
  await expect(button(page, 'Sign in')).toBeEnabled()

  // Light & Dark theme toggle re-renders cleanly across narrow & wide viewports with zero clipping
  for (const theme of ['dark', 'light']) {
    await page.getByLabel('Theme', { exact: true }).selectOption(theme)
    await expect(page.locator('[data-mock-turnstile-id]').first()).toHaveAttribute('data-theme', theme)
    await page.setViewportSize({ width: 320, height: 844 })
    await assertTurnstileGeometry(page, 'compact')
    await page.setViewportSize({ width: 1280, height: 800 })
    await assertTurnstileGeometry(page, 'flexible')
  }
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
        if (/ts-tok-|synthetic-session-|synthetic-refresh-|v22-sess-|v22-refresh-/.test(text)) {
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
  expect(privacyState.local).not.toContain('v22-sess-')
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

test('V2.2 F2: bounded Turnstile script-loading timeout, accessible retry, offline cleanup and late-response isolation', async ({
  page,
}) => {
  test.setTimeout(90000)
  // Keep routed script-timeout interception outside root SW control (WebKit bypasses page.route after clients.claim).
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
  })
  await page.clock.install()

  let scriptAttempt = 0
  let releaseHungAttempt1 = null
  const attempt1Started = new Promise((resolve) => {
    releaseHungAttempt1 = resolve
  })
  let fulfillHungAttempt1 = null
  let releaseHungAttempt2 = null
  const attempt2Started = new Promise((resolve) => {
    releaseHungAttempt2 = resolve
  })
  let fulfillHungAttempt2 = null

  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', async (route) => {
    scriptAttempt += 1
    if (scriptAttempt === 1) {
      releaseHungAttempt1?.()
      await new Promise((resolve) => {
        fulfillHungAttempt1 = resolve
      })
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.__lateAttempt1Executed = true;',
      })
      return
    }
    if (scriptAttempt === 2) {
      releaseHungAttempt2?.()
      await new Promise((resolve) => {
        fulfillHungAttempt2 = resolve
      })
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: 'window.__lateAttempt2Executed = true;',
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: mockTurnstileScript,
    })
  })

  await page.goto(origin)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await attempt1Started

  await page.getByLabel('Email', { exact: true }).fill('alex@example.test')
  await page.getByLabel('Password', { exact: true }).fill('abcdef')
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'loading')
  expect(await page.locator('script[data-ug-turnstile="1"]').count()).toBe(1)

  // 1. Advance clock across the 10-second bounded timeout -> clean error + script DOM removal + accessible Retry
  await page.clock.fastForward(10000)
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'error')
  await expect(page.getByRole('alert')).toContainText(/timed out while loading/i)
  const retryBtn = button(page, 'Retry verification')
  await expect(retryBtn).toBeVisible()
  await expect(retryBtn).toBeEnabled()
  expect(await page.locator('script[data-ug-turnstile="1"]').count()).toBe(0)

  // Late HTTP response from timed-out Attempt #1 must NOT alter error state or mount a widget
  fulfillHungAttempt1?.()
  await page.clock.runFor(50)
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'error')
  await expect(page.locator('[data-mock-turnstile-id]')).toHaveCount(0)

  // 2. Keyboard retry starts Attempt #2, then going offline cancels Attempt #2 cleanly and removes <script>
  await retryBtn.focus()
  await page.keyboard.press('Enter')
  await attempt2Started
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'loading')
  expect(await page.locator('script[data-ug-turnstile="1"]').count()).toBe(1)

  await page.context().setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'offline')
  expect(await page.locator('script[data-ug-turnstile="1"]').count()).toBe(0)
  // Late HTTP response from offline-canceled Attempt #2 must be ignored cleanly
  fulfillHungAttempt2?.()
  await page.clock.runFor(50)
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'offline')
  await expect(page.locator('[data-mock-turnstile-id]')).toHaveCount(0)

  // 3. Reconnecting starts Attempt #3 which loads cleanly, renders once, and preserves typed drafts
  await page.context().setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('[data-mock-turnstile-id]').first()).toBeVisible()
  expect(await page.evaluate(() => window.__mockTurnstile.activeCount())).toBe(1)
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // Complete sign-in cleanly after retry + reconnect recovery
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-recovered-after-timeout'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
})

test('V2.2 F2 delayed provider: complete delayed script arriving after replacement widget triggers exact creator teardown, safe remount, renewal and sign-in without losing drafts', async ({
  page,
}) => {
  test.setTimeout(90000)
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
  })
  await page.clock.install()

  let scriptAttempt = 0
  let releaseAttempt1Started = null
  const attempt1Started = new Promise((resolve) => {
    releaseAttempt1Started = resolve
  })
  let fulfillDelayedAttempt1 = null

  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js**', async (route) => {
    scriptAttempt += 1
    if (scriptAttempt === 1) {
      releaseAttempt1Started?.()
      // Hold the complete Attempt #1 provider script until AFTER Attempt #2 has rendered its replacement widget!
      await new Promise((resolve) => {
        fulfillDelayedAttempt1 = resolve
      })
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: makeMockTurnstileProviderScript('attempt-1'),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: makeMockTurnstileProviderScript('attempt-2'),
    })
  })

  await page.goto(origin)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await attempt1Started

  // Fill form drafts before timeout & delayed-script recovery
  await page.getByLabel('Email', { exact: true }).fill('alex@example.test')
  await page.getByLabel('Password', { exact: true }).fill('abcdef')

  // 1. Attempt #1 hits the 10s bounded timeout -> clean error + accessible Retry button
  await page.clock.fastForward(10000)
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'error')
  const retryBtn = button(page, 'Retry verification')
  await expect(retryBtn).toBeVisible()

  // 2. Retry loads Attempt #2 provider and renders replacement widget attempt-2-w1
  await retryBtn.click()
  const activeWidget = page.locator('[data-mock-turnstile-id]')
  await expect(activeWidget).toHaveCount(1)
  await expect(activeWidget).toHaveAttribute('data-provider', 'attempt-2')
  await expect(activeWidget).toHaveAttribute('data-mock-turnstile-id', 'attempt-2-w1')
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // 3. NOW deliver Attempt #1's complete delayed provider script AFTER replacement widget attempt-2-w1 rendered!
  fulfillDelayedAttempt1?.()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const p1 = window.__mockTurnstileProviders?.['attempt-1']
        return Boolean(p1 && window.turnstile === p1.api)
      }),
    )
    .toBe(true)

  // Delayed provider script must NOT interfere with active replacement widget attempt-2-w1 or drafts!
  await expect(activeWidget).toHaveCount(1)
  await expect(activeWidget).toHaveAttribute('data-provider', 'attempt-2')
  await expect(activeWidget).toHaveAttribute('data-mock-turnstile-id', 'attempt-2-w1')
  const afterDelayedArrival = await page.evaluate(() => ({
    p1Renders: window.__mockTurnstileProviders['attempt-1'].renders.length,
    p1Foreign: window.__mockTurnstileProviders['attempt-1'].foreignCalls,
    p2Active: window.__mockTurnstileProviders['attempt-2'].activeCount(),
  }))
  expect(afterDelayedArrival).toEqual({ p1Renders: 0, p1Foreign: [], p2Active: 1 })
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // 4. Replacement widget expires -> Retry detects ownership mismatch (attempt-2 !== window.turnstile),
  //    removes attempt-2-w1 via its EXACT creator attempt-2 (zero foreign calls on attempt-1),
  //    and safely remounts a fresh widget on active provider attempt-1!
  await page.evaluate(() => window.__mockTurnstileProviders['attempt-2'].emitExpired('attempt-2-w1'))
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'expired')
  await expect(button(page, 'Sign in')).toBeDisabled()
  await button(page, 'Retry verification').click()

  await expect(activeWidget).toHaveCount(1)
  await expect(activeWidget).toHaveAttribute('data-provider', 'attempt-1')
  await expect(activeWidget).toHaveAttribute('data-mock-turnstile-id', 'attempt-1-w1')
  const afterRemount = await page.evaluate(() => ({
    p2Removes: window.__mockTurnstileProviders['attempt-2'].removes,
    p2Resets: window.__mockTurnstileProviders['attempt-2'].resets,
    p2Active: window.__mockTurnstileProviders['attempt-2'].activeCount(),
    p1Renders: window.__mockTurnstileProviders['attempt-1'].renders.length,
    p1Resets: window.__mockTurnstileProviders['attempt-1'].resets,
    p1Removes: window.__mockTurnstileProviders['attempt-1'].removes,
    p1Foreign: window.__mockTurnstileProviders['attempt-1'].foreignCalls,
    p1Active: window.__mockTurnstileProviders['attempt-1'].activeCount(),
  }))
  expect(afterRemount).toEqual({
    p2Removes: ['attempt-2-w1'],
    p2Resets: [],
    p2Active: 0,
    p1Renders: 1,
    p1Resets: [],
    p1Removes: [],
    p1Foreign: [],
    p1Active: 1,
  })
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  // 5. Consistent ownership on attempt-1-w1: expiration + Retry calls attempt-1.reset directly (no remount),
  //    token renewal enables Sign-In, drafts remain intact, and Sign-In succeeds!
  await page.evaluate(() => window.__mockTurnstileProviders['attempt-1'].emitExpired('attempt-1-w1'))
  await expect(page.locator('.turnstile-block')).toHaveAttribute('data-turnstile-status', 'expired')
  await button(page, 'Retry verification').click()

  const afterConsistentReset = await page.evaluate(() => ({
    p1Renders: window.__mockTurnstileProviders['attempt-1'].renders.length,
    p1Resets: window.__mockTurnstileProviders['attempt-1'].resets,
    p1Foreign: window.__mockTurnstileProviders['attempt-1'].foreignCalls,
  }))
  expect(afterConsistentReset).toEqual({
    p1Renders: 1,
    p1Resets: ['attempt-1-w1'],
    p1Foreign: [],
  })

  await page.evaluate(() =>
    window.__mockTurnstileProviders['attempt-1'].emitToken(
      'ts-tok-renewed-after-delayed-provider',
      'attempt-1-w1',
    ),
  )
  await expect(button(page, 'Sign in')).toBeEnabled()
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alex@example.test')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('abcdef')

  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
  expect(seenCaptchaTokens).toEqual(['ts-tok-renewed-after-delayed-provider'])

  // Clean teardown on Sign-In unmount removed attempt-1-w1 via its exact creator without foreign calls
  const afterUnmount = await page.evaluate(() => ({
    p1Removes: window.__mockTurnstileProviders['attempt-1'].removes,
    p1Foreign: window.__mockTurnstileProviders['attempt-1'].foreignCalls,
    p2Foreign: window.__mockTurnstileProviders['attempt-2'].foreignCalls,
  }))
  expect(afterUnmount).toEqual({
    p1Removes: ['attempt-1-w1'],
    p1Foreign: [],
    p2Foreign: [],
  })
})

test('V2.2 F4: mandatory password change preserves unused tokens on server failure, skips expired in-flight tokens, and preserves V2.0.1 auto-reauth & manual fallback', async ({
  page,
}) => {
  test.setTimeout(90000)
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
  })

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

  // Case A: Unused token is PRESERVED when complete_password_change fails, then succeeds on immediate retry (V2.0.1 auto-reauth)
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
  await page.getByLabel('New password', { exact: true }).fill('çğıöşü')
  await page.getByLabel('Confirm new password', { exact: true }).fill('çğıöşü')
  await expect(button(page, 'Set new password')).toBeDisabled()

  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-unused-preserved'))
  await expect(button(page, 'Set new password')).toBeEnabled()

  // Simulate transient 502 on complete_password_change (token is NOT sent to GoTrue -> unused!)
  nextAdminPwChangeHook = async ({ res }) => {
    res.setHeader('Content-Type', 'application/json')
    res.writeHead(502).end(
      JSON.stringify({
        error: 'Could not update password. Try again.',
        code: 'auth_update_failed',
        requestId: 'req-transient-502',
      }),
    )
    return true
  }
  await button(page, 'Set new password').click()
  await expect(page.getByRole('alert')).toContainText('Could not update password. Try again.')
  // Draft inputs AND valid unused token remain intact (zero unnecessary Turnstile reset!)
  await expect(page.getByLabel('New password', { exact: true })).toHaveValue('çğıöşü')
  await expect(page.getByLabel('Confirm new password', { exact: true })).toHaveValue('çğıöşü')
  await expect(button(page, 'Set new password')).toBeEnabled()
  expect(await page.evaluate(() => window.__mockTurnstile.resets.length)).toBe(0)

  // Immediate retry consumes the preserved token for V2.0.1 automatic fresh sign-in
  await button(page, 'Set new password').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
  await expect(page.getByText(/Access denied/)).toHaveCount(0)
  expect(seenCaptchaTokens).toEqual(['ts-tok-gate-login-1', 'ts-tok-unused-preserved'])

  // Case B: Token expiring WHILE complete_password_change is in flight is NEVER sent to GoTrue -> clean V2.0.1 manual fallback
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [
    member,
    freshUserId,
  ])
  authStore.get(freshUserId).password = 'temp66'

  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('temp66')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-case-b-login'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

  await page.getByLabel('New password', { exact: true }).fill('expire6')
  await page.getByLabel('Confirm new password', { exact: true }).fill('expire6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-expires-inflight'))

  let pwReqStarted
  const pwReqInFlight = new Promise((resolve) => {
    pwReqStarted = resolve
  })
  let releasePwReq
  const allowPwReqFinish = new Promise((resolve) => {
    releasePwReq = resolve
  })
  nextAdminPwChangeHook = async () => {
    pwReqStarted()
    await allowPwReqFinish
    return false // proceed with normal password update
  }

  await button(page, 'Set new password').click()
  await pwReqInFlight
  // Token expires while complete_password_change is still in flight!
  await page.evaluate(() => window.__mockTurnstile.emitExpired())
  releasePwReq()

  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Password updated. Sign in with your new password.')
  await expect(page.getByText(/Access denied/)).toHaveCount(0)
  // Expired token must NEVER have been forwarded to /auth/v1/token!
  expect(seenCaptchaTokens).not.toContain('ts-tok-expires-inflight')

  // Fresh Sign-In with new password and new Turnstile token succeeds
  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('expire6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-case-b-manual'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()

  // Case C: Consumed token rejected during automatic re-auth falls back cleanly to Sign-In
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [
    member,
    freshUserId,
  ])
  authStore.get(freshUserId).password = 'temp77'

  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('temp77')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-case-c-login'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

  nextAuthMode = 'fail_reauth_once'
  await page.getByLabel('New password', { exact: true }).fill('newpw6')
  await page.getByLabel('Confirm new password', { exact: true }).fill('newpw6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-consumed-rejected'))
  await button(page, 'Set new password').click()

  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('Password updated. Sign in with your new password.')
  await expect(page.getByText(/Access denied/)).toHaveCount(0)
  expect(seenCaptchaTokens).toContain('ts-tok-consumed-rejected')

  await page.getByLabel('Email', { exact: true }).fill('fresh-turnstile@example.test')
  await page.getByLabel('Password', { exact: true }).fill('newpw6')
  await page.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-case-c-manual'))
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
})

test('V2.2 F1: mixed-version Service Worker update waits without discarding unsaved drafts and activates on clean reopen', async ({
  browser,
}) => {
  test.setTimeout(90000)

  // Start by serving a distinct previous-version Service Worker shell (valid 64-hex version simulating v2.1 -> v2.2 transition)
  const v21SimVersion = '0'.repeat(64)
  const v22SwText = originalSwBuffer.toString('utf8')
  const v21SimSwText = v22SwText.replace(/(shellVersion\s*=\s*['"])([a-f0-9]{64})(['"])/, `$1${v21SimVersion}$3`)
  expect(v21SimSwText).not.toBe(v22SwText)
  files.set('/sw.js', Buffer.from(v21SimSwText, 'utf8'))

  const context = await browser.newContext()
  try {
    // Provide mock Turnstile via initScript so WebKit's real root SW (clients.claim) never
    // bypasses route interception to hit live challenges.cloudflare.com.
    await context.addInitScript(mockTurnstileScript)

    const page1 = await context.newPage()
    await page1.goto(origin)
    await expect(page1.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // Wait for initial SW (v21prev) to control the page
    await page1.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page1.reload()
    await expect(page1.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(page1.locator('[data-mock-turnstile-id]').first()).toBeVisible()

    await page1.getByLabel('Email', { exact: true }).fill('alex@example.test')
    await page1.getByLabel('Password', { exact: true }).fill('abcdef')
    await page1.evaluate(() => window.__mockTurnstile.emitToken('ts-tok-sw-f1-1'))
    await button(page1, 'Sign in').click()
    await expect(page1.getByRole('heading', { name: 'Glossary' })).toBeVisible()

    // Open Add Term and enter an unsaved draft before deploying the updated SW
    await button(page1, 'Add term').click()
    const dlg = page1.getByRole('dialog')
    const notesField = dlg.getByRole('textbox', { name: 'Notes', exact: true })
    await dlg.getByLabel(/^Source/).fill('Unsaved Source Draft')
    await dlg.getByLabel(/^Target/).fill('Kaydedilmemiş Hedef')
    await notesField.fill('Must survive waiting SW update')

    // Now switch server to the new V2.2 Service Worker and trigger browser update check
    files.set('/sw.js', originalSwBuffer)
    await page1.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration()
      await reg?.update()
    })

    // Waiting worker banner appears WITHOUT reloading or discarding the open unsaved draft!
    await expect(page1.locator('.updates')).toContainText(
      'Update available. Save your work, close all tabs and app windows for User Glossary, then reopen and sign in.',
    )
    await expect(dlg.getByLabel(/^Source/)).toHaveValue('Unsaved Source Draft')
    await expect(dlg.getByLabel(/^Target/)).toHaveValue('Kaydedilmemiş Hedef')
    await expect(notesField).toHaveValue('Must survive waiting SW update')

    // Close all tabs and reopen -> new V2.2 Service Worker activates cleanly and retires old cache
    await page1.close()
    const page2 = await context.newPage()
    await page2.goto(origin)
    await expect(page2.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(page2.locator('[data-mock-turnstile-id]').first()).toBeVisible()
    await expect
      .poll(() => page2.evaluate(() => caches.keys()), { timeout: 10000 })
      .not.toContain('user-glossary-shell-' + v21SimVersion)
    const cacheKeys = await page2.evaluate(() => caches.keys())
    expect(cacheKeys.length).toBeGreaterThanOrEqual(1)
    await page2.close()
  } finally {
    files.set('/sw.js', originalSwBuffer)
    await context.close()
  }
})
