import { test, expect } from '@playwright/test'
import { startDatabase, member, colleague, translator, outsider } from '../postgres.mjs'
import { handleLocalAdminUsers } from '../admin-runtime.mjs'

// Intercept only the SDK's HTTP transport. Run the actual migrations, RLS and V2 RPCs.
export let db
export const authStore = new Map()
const activeTokens = new Map()

function seedAuthStore() {
  authStore.clear()
  activeTokens.clear()
  authStore.set(member, {
    id: member,
    email: 'alex@example.test',
    password: 'synthetic-only',
    displayName: 'Alex Morgan',
    lastSignInAt: null,
  })
  authStore.set(colleague, {
    id: colleague,
    email: 'deniz@example.test',
    password: 'synthetic-only',
    displayName: 'Deniz Kaya',
    lastSignInAt: null,
  })
  authStore.set(translator, {
    id: translator,
    email: 'elena@example.test',
    password: 'synthetic-only',
    displayName: 'Elena Papadopoulou',
    lastSignInAt: null,
  })
  authStore.set(outsider, {
    id: outsider,
    email: 'outsider@example.test',
    password: 'synthetic-only',
    displayName: 'Outsider',
    lastSignInAt: null,
  })
}

export function registerDatabase() {
  test.beforeAll(async () => {
    db = undefined
    db = await startDatabase()
    seedAuthStore()
  })
  test.afterAll(async () => {
    const current = db
    db = undefined
    activeTokens.clear()
    authStore.clear()
    await current?.stop()
  })
}

export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const modal = (page) => page.getByRole('dialog')
export const field = (page, name) => page.getByLabel(name, { exact: true })

// Give the real PostgreSQL batch the same bound as import completion. Start
// the separate UI assertion only after the expected response has finished.
export async function expectBatchResponse(page, status, trigger) {
  const [request] = await Promise.all([
    page.waitForEvent('requestfinished', {
      predicate: (req) =>
        req.method() === 'POST' && new URL(req.url()).pathname === '/rest/v1/rpc/glossary_batch_v2',
      timeout: 30000,
    }),
    trigger(),
  ])
  expect((await request.response()).status()).toBe(status)
}

export async function installRoutes(page, fixedUserId = null) {
  // A late request from a closing page must never connect to the next suite's cluster.
  const database = db
  const clientCache = new Map()
  const clientQueues = new Map()
  function queryFor(uid, sql, params) {
    const run = async () => {
      let client = clientCache.get(uid)
      if (!client) {
        client = await database.connect(uid)
        clientCache.set(uid, client)
      }
      return client.query(sql, params)
    }
    const queued = (clientQueues.get(uid) ?? Promise.resolve()).then(run, run)
    clientQueues.set(
      uid,
      queued.then(
        () => undefined,
        () => undefined,
      ),
    )
    return queued
  }

  await page.route('**/auth/v1/**', async (route) => {
    const req = route.request()
    const url = req.url()
    if (url.includes('/logout')) {
      const tok = (req.headers().authorization ?? '').replace(/^Bearer\s+/i, '')
      activeTokens.delete(tok)
      return route.fulfill({ status: 204 })
    }
    if (url.includes('/user')) {
      const tok = (req.headers().authorization ?? '').replace(/^Bearer\s+/i, '')
      const callerId = activeTokens.get(tok) ?? fixedUserId
      if (!callerId) return route.fulfill({ status: 401, json: { error: 'unauthorized' } })
      const rec = authStore.get(callerId)
      return route.fulfill({
        json: {
          id: callerId,
          email: rec?.email ?? 'alex@example.test',
          role: 'authenticated',
          aud: 'authenticated',
        },
      })
    }
    const body = req.postData() ? req.postDataJSON() : {}
    const isRefresh =
      url.includes('grant_type=refresh_token') ||
      (typeof body.refresh_token === 'string' && !body.email)
    if (isRefresh) {
      const refToken = String(body.refresh_token ?? '')
      const refreshUid = refToken.startsWith('synthetic-refresh-')
        ? refToken.slice('synthetic-refresh-'.length)
        : null
      const matchedRefresh = refreshUid ? authStore.get(refreshUid) : null
      if (!matchedRefresh) {
        return route.fulfill({
          status: 400,
          json: { error: 'invalid_grant', error_description: 'Invalid refresh token' },
        })
      }
      const nextToken =
        'synthetic-session-' + matchedRefresh.id + '-' + Math.random().toString(36).slice(2)
      activeTokens.set(nextToken, matchedRefresh.id)
      return route.fulfill({
        json: {
          access_token: nextToken,
          refresh_token: 'synthetic-refresh-' + matchedRefresh.id,
          token_type: 'bearer',
          expires_in: 3600,
          user: {
            id: matchedRefresh.id,
            email: matchedRefresh.email,
            role: 'authenticated',
            aud: 'authenticated',
          },
        },
      })
    }
    const email = String(body.email ?? '')
      .trim()
      .toLowerCase()
    const password = String(body.password ?? '')
    let matched = fixedUserId ? authStore.get(fixedUserId) : null
    if (!matched || (fixedUserId === null && matched.email !== email)) {
      matched = Array.from(authStore.values()).find((u) => u.email === email)
    }
    if (!fixedUserId && (!matched || matched.password !== password)) {
      return route.fulfill({
        status: 400,
        json: { error: 'invalid_grant', error_description: 'Invalid login credentials' },
      })
    }
    const userId = matched?.id ?? fixedUserId ?? member
    const token = 'synthetic-session-' + userId + '-' + Math.random().toString(36).slice(2)
    activeTokens.set(token, userId)
    if (matched) matched.lastSignInAt = new Date().toISOString()
    await route.fulfill({
      json: {
        access_token: token,
        refresh_token: 'synthetic-refresh-' + userId,
        token_type: 'bearer',
        expires_in: 3600,
        user: {
          id: userId,
          email: matched?.email ?? email ?? 'alex@example.test',
          role: 'authenticated',
          aud: 'authenticated',
        },
      },
    })
  })

  await page.route('**/functions/v1/admin-users', async (route) => {
    const req = route.request()
    const tok = (req.headers().authorization ?? '').replace(/^Bearer\s+/i, '')
    const callerId = activeTokens.get(tok)
    if (!callerId) return route.fulfill({ status: 401, json: { error: 'Session expired.' } })
    const body = req.postData() ? req.postDataJSON() : {}
    const res = await handleLocalAdminUsers({
      // The local admin handler issues concurrent reads. Use the same per-client
      // queue as the RPC transport, with a separate connection for its admin role.
      adminQuery: (sql, params) => queryFor(undefined, sql, params),
      callerId,
      authStore,
      body,
      onRevokeUserSessions: (uid) => {
        for (const [k, v] of activeTokens.entries()) {
          if (v === uid) activeTokens.delete(k)
        }
      },
    })
    await route.fulfill({ status: res.status, json: res.body })
  })

  await page.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request()
    const tok = (request.headers().authorization ?? '').replace(/^Bearer\s+/i, '')
    const callerId = activeTokens.get(tok)
    if (!callerId) return route.fulfill({ status: 401, json: { code: 'PGRST301', message: 'JWT required' } })
    const body = request.postData() ? request.postDataJSON() : {}
    const path = new URL(request.url()).pathname
    const rpc = path.slice(path.lastIndexOf('/') + 1)

    let sql
    let params
    if (rpc === 'glossary_revision') {
      sql = 'select to_jsonb(glossary_revision()) result'
      params = []
    } else if (rpc === 'glossary_me') {
      sql = 'select glossary_me() result'
      params = []
    } else if (rpc === 'glossary_snapshot_v2') {
      sql = 'select glossary_snapshot_v2($1,$2,$3) result'
      params = [body.p_account, body.p_source, body.p_target]
    } else if (rpc === 'glossary_export_snapshot_v2') {
      sql = 'select glossary_export_snapshot_v2($1,$2,$3,$4) result'
      params = [body.p_account, body.p_product ?? null, body.p_source, body.p_target]
    } else if (rpc === 'glossary_admin_audit_v2') {
      sql = 'select glossary_admin_audit_v2($1) result'
      params = [body.filters ?? {}]
    } else if (rpc === 'glossary_admin_audit_page_v2') {
      sql = 'select glossary_admin_audit_page_v2($1) result'
      params = [body.filters ?? {}]
    } else if (rpc === 'glossary_admin_audit_batch_v2') {
      sql = 'select glossary_admin_audit_batch_v2($1,$2,$3) result'
      params = [body.p_batch_id, body.p_page ?? 1, body.p_page_size ?? 25]
    } else if (rpc === 'glossary_admin_access_audit_v2') {
      sql = 'select glossary_admin_access_audit_v2($1) result'
      params = [body.filters ?? {}]
    } else if (rpc === 'glossary_write_v2') {
      sql = 'select glossary_write_v2($1,$2,$3) result'
      params = [body.kind, body.action, body.item]
    } else if (rpc === 'glossary_batch_v2') {
      sql = 'select glossary_batch_v2($1,$2,$3) result'
      params = [body.op, body.context, JSON.stringify(body.items)]
    } else if (rpc === 'glossary_records_v2') {
      sql = 'select glossary_records_v2($1) result'
      params = [body.context]
    } else {
      // Legacy V1 RPCs still route through PostgreSQL so cutover rejection is genuinely tested!
      sql =
        rpc === 'glossary_batch'
          ? 'select glossary_batch($1,$2,$3) result'
          : rpc === 'glossary_records'
            ? 'select glossary_records($1) result'
            : rpc === 'glossary_snapshot'
              ? 'select glossary_snapshot($1,$2,$3) result'
              : 'select glossary_write($1,$2,$3) result'
      params =
        rpc === 'glossary_batch'
          ? [body.op, body.context, JSON.stringify(body.items)]
          : rpc === 'glossary_records'
            ? [body.context]
            : rpc === 'glossary_snapshot'
              ? [body.p_account, body.p_source, body.p_target]
              : [body.kind, body.action, body.item]
    }
    let result
    try {
      result = await queryFor(callerId, sql, params)
    } catch (e) {
      return route.fulfill({
        status: e.code === '42501' ? 403 : 400,
        json: { code: e.code, message: e.message },
      })
    }
    await route.fulfill({ json: result.rows[0].result })
  })
}

export async function login(page, id = member, beforeSignIn) {
  const userRec = authStore.get(id)
  const email = userRec?.email ?? 'alex@example.test'
  const password = userRec?.password ?? 'synthetic-only'
  await installRoutes(page, id)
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
  await field(page, 'Password').fill(password)
  await button(page, 'Sign in').click()
}

// Closing a dialog and adopting the next snapshot are separate renders.
// A button behind a native dialog can pass an early actionability check.
export async function expectWorkspaceReady(page) {
  await expect(modal(page)).toHaveCount(0)
  await expect(page.locator('main .sync')).toHaveText('Auto-sync on')
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function selectAccount(page, option, { waitReady = true } = {}) {
  const trigger = page.getByRole('combobox', { name: 'Account', exact: true })
  await trigger.click()
  if (option === 'add') {
    await page.getByRole('button', { name: 'Add account…', exact: true }).click()
    return 'add'
  }
  const listbox = page.getByRole('listbox', { name: 'Account options', exact: true })
  await expect(listbox).toBeVisible()
  const item =
    typeof option === 'string'
      ? listbox.locator(`[role="option"][data-account-id="${option}"]`)
      : listbox.locator('[role="option"]').filter({
          has: page.locator('.account-option-name', { hasText: new RegExp(`^${option.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }),
        })
  const selectedId = await item.getAttribute('data-account-id')
  const expectedName = (await item.locator('.account-option-name').innerText()).trim()
  await item.click()
  if (waitReady) {
    await expectWorkspaceReady(page)
  }
  if (selectedId) {
    await expect(trigger).toHaveAttribute('data-account-id', selectedId)
  }
  if (expectedName) {
    await expect(trigger.locator('.account-trigger-label')).toHaveText(expectedName)
  }
  return selectedId
}

export async function setThemeForTest(page, theme) {
  await field(page, 'Theme').selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}

export async function selectScope(page, name, option) {
  if (name === 'Account') {
    await selectAccount(page, option)
    return
  }
  const picker = field(page, name)
  const [selected] = await picker.selectOption(option)
  await expectWorkspaceReady(page)
  await expect(picker).toHaveValue(selected)
}

export async function applyLanguagePair(page, expectedPair) {
  const dialog = page.getByRole('dialog', { name: 'Language pair', exact: true })
  await button(dialog, 'Apply').click()
  await expectWorkspaceReady(page)
  // A failed read can leave the old table visible, even for two empty pairs.
  await expect(field(page, 'Language pair')).toHaveValue(expectedPair)
}

export async function create(page, kind, values) {
  const dlg = page.getByRole('dialog', { name: 'Add ' + kind, exact: true })
  await expect(dlg).toBeVisible()
  for (const [key, value] of Object.entries(values)) {
    const control = dlg.getByLabel(key)
    if (await control.evaluate((el) => el.tagName === 'SELECT')) await control.selectOption(value)
    else await control.fill(value)
  }
  if (kind === 'term' && !Object.hasOwn(values, 'Part of Speech')) {
    await dlg.getByLabel('Part of Speech').selectOption('noun')
  }
  await button(dlg, 'Add ' + kind).click()
  await expectWorkspaceReady(page)
  if (kind === 'account') {
    const trigger = page.getByRole('combobox', { name: 'Account', exact: true })
    await expect(trigger).toHaveAttribute('data-account-id', UUID_RE)
    await expect(trigger.locator('.account-trigger-label')).toHaveText(values.Name)
  } else if (kind === 'product') {
    const picker = field(page, 'Product')
    await expect(picker.locator('option:checked')).toHaveText(values.Name)
  }
}
