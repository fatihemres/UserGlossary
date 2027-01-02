import { test as base, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, extname } from 'node:path'
import { build } from 'vite'
import { member } from '../postgres.mjs'
import { db, registerDatabase, field, button, modal, create } from './harness.mjs'

// Worker requests bypass page.route. Give each scenario its own loopback
// server, origin, bundles and request tracker so no retiring browser context
// can leak requests into another test's server state.
registerDatabase()
const marker = 'Private-Δ-قهوة'
let dbClient
let dbQueue = Promise.resolve()
let scenarioSeq = 0

function queryMember(sql, params) {
  const run = () => dbClient.query(sql, params)
  const queued = dbQueue.then(run, run)
  dbQueue = queued.then(
    () => undefined,
    () => undefined,
  )
  return queued
}

async function bundle(tag, origin) {
  const outDir = 'test-results/shell-' + tag
  const names = 'assets/[name]-' + tag + '-[hash].js'
  const previous = {
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  }
  try {
    process.env.VITE_SUPABASE_URL = origin
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_synthetic'
    await build({
      mode: 'e2e',
      logLevel: 'error',
      build: {
        outDir,
        emptyOutDir: true,
        rolldownOptions: { output: { entryFileNames: names, chunkFileNames: names } },
      },
      worker: { rolldownOptions: { output: { entryFileNames: names } } },
    })
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  const files = new Map()
  for (const name of [
    'index.html',
    'icon-192.png',
    'icon-512.png',
    'manifest.webmanifest',
    'sw.js',
    ...readdirSync(join(outDir, 'assets')).map((x) => 'assets/' + x),
  ])
    files.set(name === 'index.html' ? '/' : '/' + name, readFileSync(join(outDir, name)))
  const csp = readFileSync(join(outDir, '_headers'), 'utf8').match(/Content-Security-Policy: (.+)/)[1]
  const key =
    'user-glossary-shell-' +
    files
      .get('/sw.js')
      .toString()
      .match(/shellVersion = "([a-f0-9]+)"/)[1]
  return { files, csp, key, outDir }
}

async function createScenario(browserName, { withV2 = false } = {}) {
  const id = browserName + '-s' + ++scenarioSeq
  const state = {
    origin: '',
    v1: null,
    v2: null,
    current: null,
    fault: '',
    missing: [],
    async close() {},
  }
  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', state.current.csp)
    if (req.method === 'POST') {
      res.setHeader('Content-Type', 'application/json')
      if (path === '/auth/v1/token')
        return res.end(
          JSON.stringify({
            access_token: 'synthetic-session',
            refresh_token: 'synthetic-refresh',
            expires_in: 3600,
            token_type: 'bearer',
            user: {
              id: member,
              email: 'alex@example.test',
              role: 'authenticated',
              aud: 'authenticated',
            },
          }),
        )
      if (req.headers.authorization === 'Bearer synthetic-session') {
        if (path === '/auth/v1/logout') return res.writeHead(204).end()
        if (path.endsWith('/glossary_me'))
          return res.end(JSON.stringify((await queryMember('select glossary_me() data')).rows[0].data))
        if (path.endsWith('/glossary_write_v2')) {
          let json = ''
          req.setEncoding('utf8')
          for await (const chunk of req) json += chunk
          const { item } = JSON.parse(json)
          const result = await queryMember("select glossary_write_v2('term','create',$1) id", [item])
          return res.end(JSON.stringify(result.rows[0].id))
        }
        if (path.endsWith('/glossary_snapshot_v2'))
          return res.end(
            JSON.stringify(
              (await queryMember("select glossary_snapshot_v2(null,'en-US','tr-TR') data")).rows[0]
                .data,
            ),
          )
        if (path.endsWith('/glossary_export_snapshot_v2')) {
          let json = ''
          req.setEncoding('utf8')
          for await (const chunk of req) json += chunk
          const { p_account, p_product, p_source, p_target } = JSON.parse(json)
          return res.end(
            JSON.stringify(
              (
                await queryMember('select glossary_export_snapshot_v2($1,$2,$3,$4) data', [
                  p_account,
                  p_product ?? null,
                  p_source,
                  p_target,
                ])
              ).rows[0].data,
            ),
          )
        }
        if (path.endsWith('/glossary_revision'))
          return res.end((await queryMember('select glossary_revision() v')).rows[0].v)
      }
      return res.writeHead(403).end('{}')
    }
    if (path === '/favicon.ico') return res.writeHead(204).end()
    if (!state.current.files.has(path)) {
      state.missing.push(path)
      return res.writeHead(404).end()
    }
    res.setHeader(
      'Content-Type',
      {
        '.js': 'text/javascript',
        '.png': 'image/png',
        '.webmanifest': 'application/manifest+json',
        '.css': 'text/css',
      }[extname(path)] || 'text/html',
    )
    if (path === '/icon-512.png' && state.fault) {
      if (state.fault === 'http') return res.writeHead(503).end()
      return res.end('corrupt icon')
    }
    res.end(state.current.files.get(path))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  state.origin = 'http://127.0.0.1:' + server.address().port
  state.v1 = await bundle(id + '-v1', state.origin)
  state.current = state.v1
  if (withV2) {
    state.v2 = await bundle(id + '-v2', state.origin)
    for (const part of ['excel', 'pdf', 'workbook.worker']) {
      const path = [...state.v1.files.keys()].find((x) => x.startsWith('/assets/' + part + '-'))
      expect(path).toBeTruthy()
      expect(state.v2.files.has(path)).toBe(false)
    }
  }
  state.close = async () => {
    if (server.listening) {
      server.closeAllConnections?.()
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
    for (const b of [state.v1, state.v2]) {
      if (b?.outDir) rmSync(b.outDir, { recursive: true, force: true })
    }
  }
  return state
}

// Teardown runs after built-in `context`/`page` close, keeping each test's
// dedicated loopback server alive through failure screenshots and browser shutdown.
const test = base.extend({
  startScenario: async ({ browserName }, provide) => {
    const closers = []
    await provide(async (options) => {
      const scenario = await createScenario(browserName, options)
      closers.push(scenario.close)
      return scenario
    })
    for (const close of closers.reverse()) await close()
  },
})

test.beforeAll(async () => {
  test.setTimeout(120000)
  dbClient = await db.connect(member)
  const accountId = (
    await queryMember("select glossary_write_v2('account','create',$1) id", [
      { name: marker, notes: marker },
    ])
  ).rows[0].id
  await queryMember("select glossary_write_v2('term','create',$1)", [
    { accountId, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: marker, target: 'Kahve' },
  ])
})

const keys = (page) => page.evaluate(() => caches.keys())
const ready = (page) =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
const update = (page) =>
  page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update()
  })
const workerState = (page) =>
  page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration()
    const controller = navigator.serviceWorker.controller
    return {
      activeUrl: reg?.active?.scriptURL ?? null,
      activeState: reg?.active?.state ?? null,
      waitingUrl: reg?.waiting?.scriptURL ?? null,
      waitingState: reg?.waiting?.state ?? null,
      controllerUrl: controller?.scriptURL ?? null,
      controllerState: controller?.state ?? null,
      controllerMatchesActive: Boolean(controller && reg?.active && controller === reg.active),
    }
  })

async function privacy(page) {
  const state = await page.evaluate(async () => {
    const paths = []
    const keys = await caches.keys()
    for (const key of keys) {
      const cache = await caches.open(key)
      for (const req of await cache.keys()) {
        paths.push(new URL(req.url).pathname)
        const text = await (await cache.match(req)).text()
        if (/Private-Δ|synthetic-session|synthetic-refresh|alex@example\.test/.test(text))
          throw new Error('Private content in cache')
      }
    }
    return {
      paths,
      keys,
      local: JSON.stringify(localStorage),
      session: JSON.stringify(sessionStorage),
      dbs: await indexedDB.databases(),
    }
  })
  expect(state.paths).toContain('/')
  expect(state.paths).not.toContain('/index.html')
  expect(
    state.paths.every((path) =>
      /^\/(assets\/[\w.-]+\.(css|js)|manifest\.webmanifest|icon-\d+\.png)?$/.test(path),
    ),
  ).toBe(true)
  expect(state.dbs).toEqual([])
  expect(state.session).toBe('{}')
  expect(state.local).not.toMatch(/Private-Δ|synthetic-session|synthetic-refresh|alex@example\.test/)
  return state.keys
}

test('static-only shell, private storage, offline reload, headers and controlled update', async ({
  startScenario,
  page,
  context,
}, info) => {
  test.setTimeout(60000)
  const s = await startScenario()
  const response = await page.request.get('/')
  const headers = response.headers()
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(headers['content-security-policy']).toContain("script-src 'self';")
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['referrer-policy']).toBe('no-referrer')
  expect(headers['permissions-policy']).toContain('camera=()')
  expect(headers['cache-control']).toContain('no-cache')
  const manifest = await (await page.request.get('/manifest.webmanifest')).json()
  expect(manifest).toMatchObject({ display: 'standalone', scope: '/', start_url: '/' })
  for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok()).toBe(true)
  await page.goto(s.origin)
  await signIn(page)
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: marker + '-second', Target: 'اسم', Notes: marker })
  await expect(page.locator('tbody')).toContainText(marker + '-second')
  await expect
    .poll(() => workerState(page), { timeout: 12000 })
    .toMatchObject({
      activeUrl: s.origin + '/sw.js',
      activeState: 'activated',
      controllerUrl: s.origin + '/sw.js',
      controllerState: 'activated',
      controllerMatchesActive: true,
    })
  await button(page, 'Export').click()
  const downloaded = page.waitForEvent('download')
  await button(page, 'Download .md').click()
  await downloaded
  await button(page, 'Close').click()
  await privacy(page)
  await button(page, 'Sign out').click()
  await expect(field(page, 'Email')).toBeVisible()
  await expect(page.locator('body')).not.toContainText(marker)
  await privacy(page)
  // An offline reload from a *signed-in* workspace must also discard private state.
  await field(page, 'Email').fill('alex@example.test')
  await field(page, 'Password').fill('synthetic-only')
  await button(page, 'Sign in').click()
  await expect(page.locator('tbody')).toContainText(marker)
  await context.setOffline(true)
  await page.reload()
  await expect(button(page, 'Sign in')).toBeDisabled()
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await expect(page.locator('body')).not.toContainText(marker)
  await expect(page.getByRole('alert')).toContainText('Offline')
  await page.screenshot({ path: info.outputPath('offline-shell.png') })
  await privacy(page)
  await context.setOffline(false)
  await expect(button(page, 'Sign in')).toBeEnabled()
  await page.evaluate(async () => {
    await caches.open('unrelated-cache')
    await caches.open('user-glossary-shell-' + '0'.repeat(64))
    await navigator.serviceWorker.register('/sw.js?next')
  })
  await expect(page.getByText(/Update available.*close all tabs/)).toBeVisible({ timeout: 12000 })
  await expect
    .poll(() => workerState(page), { timeout: 12000 })
    .toEqual({
      activeUrl: s.origin + '/sw.js',
      activeState: 'activated',
      waitingUrl: s.origin + '/sw.js?next',
      waitingState: 'installed',
      controllerUrl: s.origin + '/sw.js',
      controllerState: 'activated',
      controllerMatchesActive: true,
    })
  await page.screenshot({ path: info.outputPath('update.png') })

  // Close the only tab so the waiting /sw.js?next worker activates, then reopen once.
  await page.goto('about:blank')
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto(s.origin)

  // Verify worker activation and controller identity separately from cache retirement.
  await expect
    .poll(() => workerState(reopened), { timeout: 12000 })
    .toMatchObject({
      activeUrl: s.origin + '/sw.js?next',
      activeState: 'activated',
      controllerUrl: s.origin + '/sw.js?next',
      controllerState: 'activated',
      controllerMatchesActive: true,
    })
  await expect
    .poll(() => keys(reopened), { timeout: 12000 })
    .not.toContain('user-glossary-shell-' + '0'.repeat(64))
  await expect(field(reopened, 'Email')).toBeVisible()
  const cacheKeys = await privacy(reopened)
  expect(cacheKeys).toContain('unrelated-cache')
  expect(cacheKeys).not.toContain('user-glossary-shell-' + '0'.repeat(64))
  expect(s.missing).toEqual([])
})

async function restart(context, page, s) {
  expect(await workerState(page)).toMatchObject({
    activeUrl: s.origin + '/sw.js',
    activeState: 'activated',
    waitingUrl: s.origin + '/sw.js',
    waitingState: 'installed',
    controllerUrl: s.origin + '/sw.js',
    controllerState: 'activated',
    controllerMatchesActive: true,
  })
  await page.goto('about:blank')
  await page.close()
  const next = await context.newPage()
  await next.goto(s.origin)
  await expect(next.locator('script[type=module]')).toHaveAttribute('src', /-v2-/, { timeout: 15000 })
  await expect
    .poll(() => workerState(next), { timeout: 15000 })
    .toEqual({
      activeUrl: s.origin + '/sw.js',
      activeState: 'activated',
      waitingUrl: null,
      waitingState: null,
      controllerUrl: s.origin + '/sw.js',
      controllerState: 'activated',
      controllerMatchesActive: true,
    })
  await expect.poll(() => keys(next), { timeout: 15000 }).not.toContain(s.v1.key)
  await expect(field(next, 'Email')).toBeVisible()
  expect(await keys(next)).toEqual(expect.arrayContaining([s.v2.key, 'unrelated-cache']))
  return next
}

test('failed shell, interrupted candidate, integrity rejection, clean retry and offline restart', async ({
  startScenario,
  page,
  context,
}) => {
  test.setTimeout(60000)
  const s = await startScenario({ withV2: true })
  s.fault = 'integrity'
  await page.goto(s.origin)
  await expect(page.getByText(/Offline shell unavailable/)).toBeVisible({ timeout: 15000 })
  expect(await keys(page)).toEqual([])
  s.fault = ''
  await page.reload()
  await ready(page)
  await page.reload()
  await page.evaluate(async (key) => {
    await caches.open('unrelated-cache')
    await (await caches.open(key)).put('/', new Response('partial'))
  }, s.v2.key)
  s.current = s.v2
  s.fault = 'http'
  await update(page)
  await expect
    .poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.ready).installing))
    .toBe(false)
  expect((await keys(page)).sort()).toEqual(['unrelated-cache', s.v1.key].sort())
  await context.setOffline(true)
  await page.reload()
  await expect(field(page, 'Email')).toBeVisible()
  s.fault = ''
  await context.setOffline(false)
  await update(page)
  await expect(page.getByText(/Update available/)).toBeVisible({ timeout: 15000 })
  const next = await restart(context, page, s)
  await context.setOffline(true)
  await next.reload()
  await expect(button(next, 'Sign in')).toBeDisabled()
  await expect(next.locator('body')).not.toContainText(marker)
  expect(s.missing).toEqual([])
})

async function signIn(page) {
  await field(page, 'Email').fill('alex@example.test')
  await field(page, 'Password').fill('synthetic-only')
  await button(page, 'Sign in').click()
  await expect(page.locator('tbody')).toContainText(marker)
}
async function roundTrip(page, format, importer = page) {
  await button(page, 'Export').click()
  await modal(page).getByLabel('Format').selectOption(format)
  const download = page.waitForEvent('download', { timeout: 12000 })
  await button(page, 'Download .' + format).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(new RegExp('\\.' + format + '$'))
  await button(page, 'Close').click()
  if (format === 'pdf') return
  await button(importer, 'Import').click()
  await importer.locator('input[type=file]').setInputFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/octet-stream',
    buffer: readFileSync(await file.path()),
  })
  await expect(modal(importer).locator('.preview')).toContainText('Duplicate in this scope')
  await button(importer, 'Close').click()
}

test('waiting update keeps old tabs, drafts and lazy modules usable across atomic replacement', async ({
  startScenario,
  context,
  page,
}, info) => {
  test.setTimeout(75000)
  const s = await startScenario({ withV2: true })
  const errors = []
  const revisions = new Set()
  const start = Date.now()
  await context.clock.install({ time: start })
  function observe(tab) {
    tab.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    tab.on('pageerror', (e) => errors.push(e.message))
    tab.on('request', (request) => {
      if (request.url() === s.origin + '/rest/v1/rpc/glossary_revision') revisions.add(request)
    })
    tab.on('requestfinished', (request) => revisions.delete(request))
    tab.on('requestfailed', (request) => {
      revisions.delete(request)
      errors.push(request.url() + ': ' + request.failure()?.errorText)
    })
    tab.on('response', (response) => {
      if (!response.ok() && revisions.has(response.request()))
        errors.push(response.status() + ' ' + response.url())
    })
  }
  observe(page)
  await page.goto(s.origin)
  await ready(page)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.evaluate(async () => {
    await caches.open('unrelated-cache')
  })
  const second = await context.newPage()
  observe(second)
  await second.goto(s.origin)
  for (const tab of [page, second]) {
    expect(await tab.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await signIn(tab)
  }
  // Exercise the import worker on the second tab while leaving its Excel
  // export module cold until after the server has removed the old files.
  await roundTrip(page, 'xlsx', second)
  await roundTrip(second, 'pdf')
  await button(second, 'Add term').click()
  await modal(second).getByLabel('Source').fill('Unsaved draft')
  s.current = s.v2
  await update(page)
  for (const tab of [page, second])
    await expect(tab.getByText(/Update available/)).toBeAttached({ timeout: 15000 })
  await page.screenshot({ path: info.outputPath('waiting.png') })
  await expect(button(page, 'Update and reload')).toHaveCount(0)
  // Pause page timers during the handoff so focus/interval heartbeats cannot
  // start between the last request finishing and WebKit unloading an old tab.
  await context.clock.pauseAt(start + info.timeout)
  await expect.poll(() => revisions.size).toBe(0)
  await page.close()
  await expect(modal(second).getByLabel('Source')).toHaveValue('Unsaved draft')
  await button(second, 'Close').click()
  await roundTrip(second, 'xlsx')
  expect(s.missing).toEqual([])
  await expect(second.getByText(/close all tabs/i)).toBeVisible()
  expect(await privacy(second)).toEqual(
    expect.arrayContaining([s.v1.key, s.v2.key, 'unrelated-cache']),
  )
  await expect.poll(() => revisions.size).toBe(0)
  const next = await restart(context, second, s)
  await context.clock.resume()
  observe(next)
  await signIn(next)
  await roundTrip(next, 'xlsx')
  await roundTrip(next, 'pdf')
  await privacy(next)
  expect(s.missing).toEqual([])
  expect(errors).toEqual([])
})
