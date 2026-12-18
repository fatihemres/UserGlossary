import { test, expect } from '@playwright/test'
import { member, colleague } from '../postgres.mjs'
import { db, registerDatabase, login, button, field, modal, create } from './harness.mjs'

registerDatabase()
const marker = 'Private-Δ-قهوة'
const wake = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))
const shot = (page, info, name) =>
  page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true })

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
  const c = await db.connect(member)
  const id = (
    await c.query("select glossary_write('account','create',$1) id", [{ name: marker, notes: marker }])
  ).rows[0].id
  await login(page)
  await field(page, 'Account').selectOption(id)
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: marker, Target: 'اسم', Notes: marker })
  await expect(page.locator('tbody')).toContainText(marker)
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
  await shot(page, info, 'offline-shell')
  await privacy(page)
  await context.setOffline(false)
  await expect(button(page, 'Sign in')).toBeEnabled()
  await page.evaluate(async () => {
    await caches.open('unrelated-cache')
    await caches.open('user-glossary-shell-obsolete')
    await navigator.serviceWorker.register('/sw.js?next')
  })
  await expect(button(page, 'Update and reload')).toBeVisible({ timeout: 12000 })
  await shot(page, info, 'update')
  await Promise.all([page.waitForEvent('load'), button(page, 'Update and reload').click()])
  const keys = await privacy(page)
  expect(keys).toContain('unrelated-cache')
  expect(keys).not.toContain('user-glossary-shell-obsolete')
})

async function openPair(page, name) {
  const c = await db.connect(member)
  const id = (await c.query("select glossary_write('account','create',$1) id", [{ name }])).rows[0].id
  await login(page)
  await field(page, 'Account').selectOption(id)
  await expect(field(page, 'Account')).toHaveValue(id)
  return id
}

test('two members sync without manual refresh, preserve stale drafts, and revoke access', async ({
  browser,
  page,
}, info) => {
  test.setTimeout(65000)
  const id = await openPair(page, 'Shared')
  const other = await browser.newPage()
  const row = (p, name) => p.locator('tbody tr').filter({ hasText: name })
  try {
    await login(other, colleague)
    await field(other, 'Account').selectOption(id)
    await expect(field(other, 'Account')).toHaveValue(id)
    await button(other, 'Add product').click()
    await create(other, 'product', { Name: 'Portal' })
    await field(other, 'Product').selectOption('')
    // Real interval, with no Refresh click or simulated change event.
    await expect(field(page, 'Product').locator('option')).toContainText(['Portal'], { timeout: 22000 })
    await Promise.all([page, other].map((p) => button(p, 'Add term').click()))
    await Promise.all([
      create(page, 'term', { Source: 'Alpha', Target: 'Bir' }),
      create(other, 'term', { Source: 'Beta', Target: 'İki' }),
    ])
    for (const p of [page, other]) {
      await wake(p)
      await expect(p.locator('tbody tr')).toHaveCount(2)
    }
    await field(page, 'Theme').selectOption('dark')
    await field(page, 'Search terms').fill('Alpha')
    await field(page, 'Select Alpha').check()
    for (const p of [page, other]) await row(p, 'Alpha').getByTitle('Edit term').click()
    await modal(page).getByLabel('Target').fill('Draft')
    await modal(other).getByLabel('Target').fill('Published')
    await button(other, 'Save changes').click()
    await expect(row(other, 'Published')).toBeVisible()
    await wake(page)
    await expect(modal(page)).toContainText('Glossary changed')
    await expect(page.locator('[role="alert"]').filter({ hasText: 'Glossary changed' })).toHaveCount(1)
    await expect(modal(page).getByLabel('Target')).toHaveValue('Draft')
    await expect(button(page, 'Save changes')).toBeDisabled()
    await shot(page, info, 'stale')
    await button(page, 'Close').click()
    await expect(row(page, 'Published')).toBeVisible()
    await expect(field(page, 'Search terms')).toHaveValue('Alpha')
    await expect(field(page, 'Select Alpha')).toBeChecked()
    await button(page, 'Archive selected').click()
    await button(other, 'Add term').click()
    await create(other, 'term', { Source: 'Gamma', Target: 'Üç' })
    await wake(page)
    await expect(modal(page)).toContainText('Glossary changed')
    await expect(page.locator('[role="alert"]').filter({ hasText: 'Glossary changed' })).toHaveCount(1)
    await expect(button(page, 'Confirm archive (1)')).toBeDisabled()
    await button(page, 'Close').click()
    await button(page, 'Import').click()
    await modal(page).getByLabel('Paste spreadsheet rows').fill('Delta\tDört')
    await button(page, 'Preview paste').click()
    await field(other, 'Select Alpha').check()
    await button(other, 'Archive selected').click()
    await button(other, 'Confirm archive (1)').click()
    await expect(row(other, 'Alpha')).toHaveCount(0)
    await wake(page)
    await expect(modal(page)).toContainText('Glossary changed')
    await expect(page.locator('[role="alert"]').filter({ hasText: 'Glossary changed' })).toHaveCount(1)
    await expect(button(page, 'Confirm import (1)')).toBeDisabled()
    await shot(page, info, 'import-stale')
    await button(page, 'Close').click()
    await expect(page.getByText('No matches')).toBeVisible()
    await page.context().setOffline(true)
    await button(other, 'Recycle bin').click()
    await button(other, 'Restore').click()
    await button(other, 'Confirm restore (1)').click()
    await expect(row(other, 'Alpha')).toBeVisible()
    await page.context().setOffline(false)
    await expect(row(page, 'Published')).toBeVisible()
    await expect(field(page, 'Select Alpha')).not.toBeChecked()
    await row(page, 'Published').getByTitle('Term history').click()
    await expect(modal(page)).toContainText('restore')
    await shot(page, info, 'history')
    await db.admin.query('update provisioned_members set active=false where user_id=$1', [member])
    const denial = page.waitForResponse(
      (r) => r.url().endsWith('/glossary_revision') && r.status() === 403,
    )
    await wake(page)
    await denial
    await expect(page.getByRole('alert')).toContainText('Access denied')
    await expect(page.locator('body')).not.toContainText('Published')
    await expect(page.locator('table, dialog')).toHaveCount(0)
    await expect(field(page, 'Email')).toBeVisible()
  } finally {
    await db.admin.query('update provisioned_members set active=true where user_id=$1', [member])
    await other.close()
  }
})

test('safe preferences, contrast, platform keyboard guards and offline controls', async ({
  page,
  context,
}, info) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  const c = await db.connect(member)
  const id = (
    await c.query("select glossary_write('account','create',$1) id", [{ name: 'Preferences' }])
  ).rows[0].id
  await c.query("select glossary_write('term','create',$1)", [
    { accountId: id, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: 'Sync', target: 'Eşle' },
  ])
  await login(page, member, async () => {
    await page.evaluate(
      (user) =>
        localStorage.setItem(
          'ug:' + user,
          JSON.stringify({
            accountId: 'bad uuid',
            productId: {},
            sourceLocale: 'TR-tr',
            targetLocale: 'tr-TR',
          }),
        ),
      member,
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await field(page, 'Theme').selectOption('dark')
  })
  await field(page, 'Account').selectOption(id)
  await expect(page.getByRole('button', { name: 'Edit term for Sync · Eşle · General' })).toBeVisible()
  for (const theme of ['dark', 'light']) {
    await field(page, 'Theme').selectOption(theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const result = await page.evaluate(() => {
      const rgb = (color) =>
        color.trim().startsWith('#')
          ? color
              .trim()
              .slice(1)
              .replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3')
              .match(/../g)
              .map((x) => parseInt(x, 16) / 255)
          : color
              .match(/\d+/g)
              .slice(0, 3)
              .map((x) => Number(x) / 255)
      const luminance = (color) =>
        rgb(color).reduce(
          (sum, x, i) =>
            sum +
            [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4),
          0,
        )
      const style = getComputedStyle(document.documentElement)
      return {
        dark: luminance(getComputedStyle(document.querySelector('.card')).backgroundColor) < 0.2,
        ratios: [
          ['ink', 'surface'],
          ['muted', 'page'],
          ['muted', 'subtle'],
          ['accent', 'good-bg'],
          ['danger', 'bad-bg'],
          ['warn-text', 'warn-bg'],
          ['chip-text', 'chip'],
        ].map((pair) => {
          const [a, b] = pair.map((key) => luminance(style.getPropertyValue('--' + key)))
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        }),
      }
    })
    expect(result.dark).toBe(theme === 'dark')
    expect(Math.min(...result.ratios)).toBeGreaterThanOrEqual(4.5)
  }
  const guarded = await page.evaluate(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform)
    const dispatch = (target, options) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          bubbles: true,
          cancelable: true,
          metaKey: mac,
          ctrlKey: !mac,
          ...options,
        }),
      )
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    document.body.append(editable)
    const checks = [
      { metaKey: !mac, ctrlKey: mac },
      { altKey: true },
      { shiftKey: true },
      { ctrlKey: true, metaKey: true },
      { isComposing: true },
    ].map((keys) => dispatch(document.body, keys))
    checks.push(dispatch(editable, {}), dispatch(document.querySelector('.search input'), {}))
    editable.remove()
    return checks
  })
  expect(guarded).toEqual(Array(7).fill(true))
  await field(page, 'Theme').selectOption('dark')
  await button(page, 'Add term').click()
  expect(
    await modal(page).evaluate((el) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          bubbles: true,
          cancelable: true,
          metaKey: /Mac/.test(navigator.platform),
          ctrlKey: !/Mac/.test(navigator.platform),
        }),
      ),
    ),
  ).toBe(true)
  await page.keyboard.press('Tab')
  await expect(modal(page).locator(':focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await context.setOffline(true)
  for (const control of [
    field(page, 'Account'),
    field(page, 'Product'),
    page.getByTitle('Edit account'),
    page.getByTitle('Change languages'),
    page.getByTitle('Term history'),
    page.getByTitle('Edit term'),
    button(page, 'Import'),
    button(page, 'Export'),
    button(page, 'Add term'),
    button(page, 'Recycle bin'),
  ])
    await expect(control).toBeDisabled()
  await expect(page.locator('tbody')).toContainText('Eşle')
  await context.setOffline(false)
  await expect(button(page, 'Export')).toBeEnabled()
  await button(page, 'Export').click()
  await c.query("select glossary_write('product','create',$1)", [{ name: 'Changed', accountId: id }])
  await button(page, 'Download .md').click()
  await expect(modal(page).getByRole('alert')).toContainText('reopen Export')
  await shot(page, info, 'export-error')
  await button(page, 'Close').click()
  await button(page, 'Sign out').click()
  await expect(field(page, 'Email')).toBeVisible()
  await expect(field(page, 'Theme')).toHaveValue('dark')
})

test('missing storage, invalid JSON and obsolete selections cannot brick startup', async ({
  browser,
}) => {
  const c = await db.connect(member)
  const id = (await c.query("select glossary_write('account','create',$1) id", [{ name: 'Recovery' }]))
    .rows[0].id
  for (const stored of [
    null,
    '{',
    JSON.stringify({
      accountId: id,
      productId: 'invalid',
      sourceLocale: 'EN-us',
      targetLocale: 'EL-gr',
    }),
  ]) {
    const page = await browser.newPage()
    try {
      await page.addInitScript(
        ({ stored, member }) => {
          if (stored === null)
            Object.defineProperty(window, 'localStorage', {
              get() {
                throw new DOMException('Unavailable', 'SecurityError')
              },
            })
          else localStorage.setItem('ug:' + member, stored)
        },
        { stored, member },
      )
      await login(page)
      await expect(page.locator('table')).toBeVisible()
      await expect(page.getByTitle('Change languages')).toContainText('en-US')
      if (stored?.length > 1) {
        await expect(field(page, 'Account')).toHaveValue(id)
        await expect(page.getByTitle('Change languages')).toContainText('el-GR')
        await expect(field(page, 'Product')).toHaveValue('')
      }
      await button(page, 'Refresh glossary').click()
      await expect(button(page, 'Refresh glossary')).toBeEnabled()
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally {
      await page.close()
    }
  }
})
