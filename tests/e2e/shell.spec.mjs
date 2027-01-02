import { test, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { join, extname } from 'node:path'
import { build } from 'vite'
import { member } from '../postgres.mjs'
import { db, registerDatabase, field, button, modal, create } from './harness.mjs'

// Worker requests bypass page.route. Serve two real builds on one loopback
// origin, with only the current build available from the network.
registerDatabase()
let server, origin, v1, v2, current, fault
const missing = []
const marker = 'Private-Δ-قهوة'
async function bundle(tag) {
  const outDir = 'test-results/shell-' + tag
  const names = 'assets/[name]-' + tag + '-[hash].js'
  await build({
    mode: 'e2e',
    logLevel: 'error',
    build: {
      outDir,
      rolldownOptions: { output: { entryFileNames: names, chunkFileNames: names } },
    },
    worker: { rolldownOptions: { output: { entryFileNames: names } } },
  })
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
  return { files, csp, key }
}

test.beforeAll(async () => {
  test.setTimeout(120000)
  const c = await db.connect(member)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [{ name: marker, notes: marker }])
  ).rows[0].id
  await c.query("select glossary_write_v2('term','create',$1)", [
    { accountId, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: marker, target: 'Kahve' },
  ])
  server = createServer(async (req, res) => {
    const path = req.url.split('?')[0]
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', current.csp)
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
          return res.end(JSON.stringify((await c.query('select glossary_me() data')).rows[0].data))
        if (path.endsWith('/glossary_write_v2')) {
          let json = ''
          req.setEncoding('utf8')
          for await (const chunk of req) json += chunk
          const { item } = JSON.parse(json)
          const result = await c.query("select glossary_write_v2('term','create',$1) id", [item])
          return res.end(JSON.stringify(result.rows[0].id))
        }
        if (path.endsWith('/glossary_snapshot_v2'))
          return res.end(
            JSON.stringify(
              (await c.query("select glossary_snapshot_v2(null,'en-US','tr-TR') data")).rows[0].data,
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
                await c.query('select glossary_export_snapshot_v2($1,$2,$3,$4) data', [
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
          return res.end((await c.query('select glossary_revision() v')).rows[0].v)
      }
      return res.writeHead(403).end('{}')
    }
    if (path === '/favicon.ico') return res.writeHead(204).end()
    if (!current.files.has(path)) {
      missing.push(path)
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
    if (path === '/icon-512.png' && fault) {
      if (fault === 'http') return res.writeHead(503).end()
      return res.end('corrupt icon')
    }
    res.end(current.files.get(path))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const previous = {
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_PUBLISHABLE_KEY: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  }
  try {
    process.env.VITE_SUPABASE_URL = origin
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_synthetic'
    v1 = await bundle('v1')
    v2 = await bundle('v2')
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  for (const part of ['excel', 'pdf', 'workbook.worker']) {
    const path = [...v1.files.keys()].find((x) => x.startsWith('/assets/' + part + '-'))
    expect(path).toBeTruthy()
    expect(v2.files.has(path)).toBe(false)
  }
})
test.afterAll(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
})
test.beforeEach(() => {
  current = v1
  fault = ''
  missing.length = 0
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
  page,
  context,
}, info) => {
  test.setTimeout(60000)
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
  await page.goto(origin)
  await signIn(page)
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: marker + '-second', Target: 'اسم', Notes: marker })
  await expect(page.locator('tbody')).toContainText(marker + '-second')
  await expect
    .poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active), {
      timeout: 12000,
    })
    .toBe(true)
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
  await page.screenshot({ path: info.outputPath('update.png') })
  await page.goto('about:blank')
  await page.close()
  const reopened = await context.newPage()
  // Closing the only tab releases the retiring worker so the waiting worker activates
  // and retires stale shell caches before reopening on a fresh tab.
  await expect
    .poll(
      async () => {
        await reopened.goto(origin)
        const cacheKeys = await reopened.evaluate(() => caches.keys())
        if (cacheKeys.includes('user-glossary-shell-' + '0'.repeat(64))) {
          await reopened.goto('about:blank')
        }
        return cacheKeys
      },
      { timeout: 12000 },
    )
    .not.toContain('user-glossary-shell-' + '0'.repeat(64))
  await expect
    .poll(
      () => reopened.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active),
      { timeout: 12000 },
    )
    .toBe(true)
  await expect(field(reopened, 'Email')).toBeVisible()
  const keys = await privacy(reopened)
  expect(keys).toContain('unrelated-cache')
  expect(keys).not.toContain('user-glossary-shell-' + '0'.repeat(64))
})

async function restart(context, page) {
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state)).toBe(
    'installed',
  )
  await page.goto('about:blank')
  await page.close()
  const next = await context.newPage()
  // An immediate reopen can still get the retiring controller. Release it
  // between attempts, and require the real v2 document and cache retirement.
  await expect
    .poll(
      async () => {
        await next.goto(origin)
        const script = await next.locator('script[type=module]').getAttribute('src')
        if (!script.includes('-v2-')) await next.goto('about:blank')
        return script
      },
      { timeout: 15000 },
    )
    .toContain('-v2-')
  await expect.poll(() => keys(next), { timeout: 15000 }).not.toContain(v1.key)
  await expect(field(next, 'Email')).toBeVisible()
  expect(await keys(next)).toEqual(expect.arrayContaining([v2.key, 'unrelated-cache']))
  return next
}

test('failed shell, interrupted candidate, integrity rejection, clean retry and offline restart', async ({
  page,
  context,
}) => {
  test.setTimeout(60000)
  fault = 'integrity'
  await page.goto(origin)
  await expect(page.getByText(/Offline shell unavailable/)).toBeVisible({ timeout: 15000 })
  expect(await keys(page)).toEqual([])
  fault = ''
  await page.reload()
  await ready(page)
  await page.reload()
  await page.evaluate(async (key) => {
    await caches.open('unrelated-cache')
    await (await caches.open(key)).put('/', new Response('partial'))
  }, v2.key)
  current = v2
  fault = 'http'
  await update(page)
  await expect
    .poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.ready).installing))
    .toBe(false)
  expect((await keys(page)).sort()).toEqual(['unrelated-cache', v1.key].sort())
  await context.setOffline(true)
  await page.reload()
  await expect(field(page, 'Email')).toBeVisible()
  fault = ''
  await context.setOffline(false)
  await update(page)
  await expect(page.getByText(/Update available/)).toBeVisible({ timeout: 15000 })
  const next = await restart(context, page)
  await context.setOffline(true)
  await next.reload()
  await expect(button(next, 'Sign in')).toBeDisabled()
  await expect(next.locator('body')).not.toContainText(marker)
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
  context,
  page,
}, info) => {
  test.setTimeout(75000)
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
      if (request.url() === origin + '/rest/v1/rpc/glossary_revision') revisions.add(request)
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
  await page.goto(origin)
  await ready(page)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.evaluate(async () => {
    await caches.open('unrelated-cache')
  })
  const second = await context.newPage()
  observe(second)
  await second.goto(origin)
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
  current = v2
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
  expect(missing).toEqual([])
  await expect(second.getByText(/close all tabs/i)).toBeVisible()
  expect(await privacy(second)).toEqual(expect.arrayContaining([v1.key, v2.key, 'unrelated-cache']))
  await expect.poll(() => revisions.size).toBe(0)
  const next = await restart(context, second)
  await context.clock.resume()
  observe(next)
  await signIn(next)
  await roundTrip(next, 'xlsx')
  await roundTrip(next, 'pdf')
  await privacy(next)
  expect(missing).toEqual([])
  expect(errors).toEqual([])
})
