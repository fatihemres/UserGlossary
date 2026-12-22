import { test, expect } from '@playwright/test'
import { startDatabase, member } from '../postgres.mjs'

// Intercept only the SDK's HTTP transport. Run the actual migration and RPCs.
export let db
export function registerDatabase() {
  test.beforeAll(async () => {
    db = await startDatabase()
  })
  test.afterAll(async () => db?.stop())
}
export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const modal = (page) => page.getByRole('dialog')
export const field = (page, name) => page.getByLabel(name, { exact: true })
export async function login(page, id = member, beforeSignIn) {
  const client = await db.connect(id)
  const email = 'alex@example.test'
  await page.route('**/auth/v1/**', async (route) => {
    if (route.request().url().includes('/logout')) return route.fulfill({ status: 204 })
    await route.fulfill({
      json: {
        access_token: 'synthetic-session',
        refresh_token: 'synthetic-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user: { id, email, role: 'authenticated', aud: 'authenticated' },
      },
    })
  })
  await page.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request()
    if (request.headers().authorization !== 'Bearer synthetic-session')
      return route.fulfill({ status: 401 })
    const body = request.postData() ? request.postDataJSON() : {}
    const snapshot = request.url().endsWith('/glossary_snapshot')
    const batch = request.url().endsWith('/glossary_batch')
    const records = request.url().endsWith('/glossary_records')
    const heartbeat = request.url().endsWith('/glossary_revision')
    const sql = heartbeat
      ? 'select to_jsonb(glossary_revision()) result'
      : batch
        ? 'select glossary_batch($1,$2,$3) result'
        : records
          ? 'select glossary_records($1) result'
          : snapshot
            ? 'select glossary_snapshot($1,$2,$3) result'
            : 'select glossary_write($1,$2,$3) result'
    try {
      const result = await client.query(
        sql,
        heartbeat
          ? []
          : batch
            ? [body.op, body.context, JSON.stringify(body.items)]
            : records
              ? [body.context]
              : snapshot
                ? [body.p_account, body.p_source, body.p_target]
                : [body.kind, body.action, body.item],
      )
      await route.fulfill({ json: result.rows[0].result })
    } catch (e) {
      await route.fulfill({
        status: e.code === '42501' ? 403 : 400,
        json: { code: e.code, message: e.message },
      })
    }
  })
  // Keep the routed SDK transport outside worker control. WebKit bypasses
  // page.route after clients.claim(). shell.spec runs the real root scope
  // with a loopback HTTP server, including signed-in and offline coverage.
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
  })
  await page.goto('/')
  await beforeSignIn?.()
  await field(page, 'Email').fill(email)
  await field(page, 'Password').fill('synthetic-only')
  await button(page, 'Sign in').click()
}
export async function create(page, kind, values) {
  const dlg = modal(page)
  for (const [key, value] of Object.entries(values)) {
    const control = dlg.getByLabel(key)
    const tag = await control.evaluate((el) => el.tagName.toLowerCase())
    if (tag === 'select') await control.selectOption(value)
    else await control.fill(value)
  }
  if (kind === 'term' && !Object.hasOwn(values, 'Part of Speech')) {
    await dlg.getByLabel('Part of Speech').selectOption('noun')
  }
  await button(dlg, 'Add ' + kind).click()
  await expect(dlg).toHaveCount(0)
}
