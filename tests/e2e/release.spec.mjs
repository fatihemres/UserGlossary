import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { member, colleague } from '../postgres.mjs'
import {
  button,
  create,
  db,
  expectWorkspaceReady,
  field,
  login,
  modal,
  registerDatabase,
  selectScope,
} from './harness.mjs'

registerDatabase()
// Add a second active Admin so revoking `member` exercises live revocation without tripping last-admin guard.
test.beforeAll(async () => {
  const secondAdmin = randomUUID()
  await db.admin.query('insert into auth.users(id) values($1)', [secondAdmin])
  await db.admin.query(
    "insert into public.provisioned_members(user_id, active, role, display_name) values($1, true, 'admin', 'Backup Admin')",
    [secondAdmin],
  )
})
const wake = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))
const shot = (page, info, name) =>
  page.screenshot({ path: info.outputPath(name + '.png'), fullPage: true })

async function openPair(page, name) {
  const c = await db.connect(member)
  const id = (await c.query("select glossary_write_v2('account','create',$1) id", [{ name }])).rows[0].id
  await login(page)
  await selectScope(page, 'Account', id)
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveAttribute(
    'data-account-id',
    id,
  )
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
    await selectScope(other, 'Account', id)
    await expect(other.getByRole('combobox', { name: 'Account', exact: true })).toHaveAttribute(
      'data-account-id',
      id,
    )
    await button(other, 'Add product').click()
    await create(other, 'product', { Name: 'Portal' })
    await selectScope(other, 'Product', '')
    // Wait for both tabs' real 15 s heartbeats to finish processing before opening
    // concurrent dialogs so other's scheduled tick cannot land mid-submit.
    const otherHeartbeat = other.waitForEvent('requestfinished', {
      predicate: (req) =>
        req.method() === 'POST' && new URL(req.url()).pathname === '/rest/v1/rpc/glossary_revision',
      timeout: 22000,
    })
    // Real interval, with no Refresh click or simulated change event.
    await expect(field(page, 'Product').locator('option')).toContainText(['Portal'], { timeout: 22000 })
    await expectWorkspaceReady(page)
    const heartbeatReq = await otherHeartbeat
    expect((await heartbeatReq.response())?.status()).toBe(200)
    await other.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    await expectWorkspaceReady(other)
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
    await c.query("select glossary_write_v2('account','create',$1) id", [{ name: 'Preferences' }])
  ).rows[0].id
  await c.query("select glossary_write_v2('term','create',$1)", [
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
    await expect(field(page, 'Theme').locator('option')).toHaveText(['Light', 'Dark'])
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await field(page, 'Theme').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await field(page, 'Theme').selectOption('dark')
  })
  await selectScope(page, 'Account', id)
  await expect(page.getByRole('button', { name: 'Edit term for Sync · Eşle · All' })).toBeVisible()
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
  await expect(modal(page)).toHaveCount(0)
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
  // The competing write must follow the export read or it becomes part of the export.
  await expect(page.getByRole('dialog', { name: 'Export glossary' })).toBeVisible()
  await c.query("select glossary_write_v2('product','create',$1)", [{ name: 'Changed', accountId: id }])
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
  const id = (await c.query("select glossary_write_v2('account','create',$1) id", [{ name: 'Recovery' }]))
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
      await expect(field(page, 'Language pair').locator('option:checked')).toContainText('en-US')
      if (stored?.length > 1) {
        await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveAttribute(
          'data-account-id',
          id,
        )
        await expect(field(page, 'Language pair').locator('option:checked')).toContainText('el-GR')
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

async function sharing(page, browser, name) {
  const id = await openPair(page, name)
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: 'Coffee', Target: 'قهوة' })
  const other = await browser.newPage()
  await login(other, colleague)
  await selectScope(other, 'Account', id)
  await expect(other.locator('tbody')).toContainText('Coffee')
  return other
}

async function publish(other, target) {
  await other.getByTitle('Edit term').click()
  await modal(other).getByLabel('Target').fill(target)
  await button(other, 'Save changes').click()
  await expect(other.locator('tbody')).toContainText(target)
}

async function changedOnce(page, title) {
  await expect(page.getByRole('dialog', { name: title })).toContainText('Glossary changed')
  await expect(page.locator('[role=alert]').filter({ hasText: 'Glossary changed' })).toHaveCount(1)
}

test('remote save freezes selected export without losing format or allowing stale delivery', async ({
  page,
  browser,
}, info) => {
  const other = await sharing(page, browser, 'Export review')
  try {
    await field(page, 'Select Coffee').check()
    await button(page, 'Export').click()
    await modal(page).getByLabel('Format').selectOption('xlsx')
    await publish(other, 'Kahve')
    await wake(page)
    await changedOnce(page, 'Export glossary')
    await expect(modal(page).getByLabel('Entries')).toHaveValue('selected')
    await expect(modal(page).getByLabel('Format')).toHaveValue('xlsx')
    await expect(button(page, 'Download .xlsx')).toBeDisabled()
    await shot(page, info, 'export-frozen')
    await modal(page).getByLabel('Format').selectOption('md')
    await expect(button(page, 'Copy as Markdown')).toBeDisabled()
    await button(page, 'Close').click()
    await expect(page.locator('tbody')).toContainText('Kahve')
    await expect(field(page, 'Select Coffee')).toBeChecked()
  } finally {
    await other.close()
  }
})

test('remote save invalidates manual row and Markdown text with one visible warning', async ({
  page,
  browser,
}, info) => {
  const other = await sharing(page, browser, 'Copy review')
  try {
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
    await field(page, 'Theme').selectOption('dark')
    await page.getByTitle('Copy target').click()
    await expect(field(page, 'Text to copy')).toHaveValue('قهوة')
    await publish(other, 'Kahve')
    await wake(page)
    await changedOnce(page, 'Copy manually')
    await expect(field(page, 'Text to copy')).toHaveValue('')
    await expect(field(page, 'Text to copy')).toBeDisabled()
    await shot(page, info, 'manual-frozen')
    await button(page, 'Close').click()
    await expect(page.locator('tbody')).toContainText('Kahve')
    await button(page, 'Export').click()
    await button(page, 'Copy as Markdown').click()
    await expect(field(page, 'Text to copy')).toHaveValue(/Kahve/)
    await publish(other, 'Καφές')
    await wake(page)
    await changedOnce(page, 'Copy manually')
    await expect(field(page, 'Text to copy')).toHaveValue('')
    await button(page.getByRole('dialog', { name: 'Copy manually' }), 'Close').click()
    await changedOnce(page, 'Export glossary')
    await expect(button(page, 'Copy as Markdown')).toBeDisabled()
    await db.admin.query('update provisioned_members set active=false where user_id=$1', [member])
    await wake(page)
    await expect(field(page, 'Email')).toBeVisible()
    await expect(page.locator('table, dialog')).toHaveCount(0)
  } finally {
    await db.admin.query('update provisioned_members set active=true where user_id=$1', [member])
    await other.close()
  }
})

test('a late clipboard check cannot override a newer heartbeat', async ({ page, browser }) => {
  const other = await sharing(page, browser, 'Delayed response')
  const pending = Promise.withResolvers()
  const release = Promise.withResolvers()
  try {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (text) => { window.copied = text } },
      })
    })
    await button(page, 'Export').click()
    const client = await db.connect(member)
    await page.route('**/rpc/glossary_revision', async (route) => {
      const { rows } = await client.query('select to_jsonb(glossary_revision()) rev')
      pending.resolve()
      await release.promise
      await route.fulfill({ json: rows[0].rev })
    }, { times: 1 })
    await button(page, 'Copy as Markdown').click()
    await pending.promise
    await publish(other, 'Café')
    await wake(page)
    await changedOnce(page, 'Export glossary')
    const response = page.waitForResponse((r) => r.url().endsWith('/glossary_revision'))
    release.resolve()
    await response
    await expect(button(page, 'Download .md')).toBeDisabled()
    expect(await page.evaluate(() => window.copied)).toBeUndefined()
  } finally {
    release.resolve()
    await other.close()
  }
})

test('remote changes during PDF and spreadsheet preparation prevent delivery even before polling', async ({
  page,
  browser,
}) => {
  const other = await sharing(page, browser, 'During generation')
  const downloads = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  try {
    for (const [format, chunk, target] of [
      ['pdf', 'pdf', 'Kahve'],
      ['xlsx', 'excel', 'Καφές'],
    ]) {
      await button(page, 'Export').click()
      await modal(page).getByLabel('Format').selectOption(format)
      const gate = Promise.withResolvers()
      const started = Promise.withResolvers()
      await page.route(
        '**/assets/' + chunk + '-*.js',
        async (route) => {
          started.resolve()
          await gate.promise
          await route.continue()
        },
        { times: 1 },
      )
      await button(page, 'Download .' + format).click()
      try {
        await started.promise
        await publish(other, target)
        if (format === 'pdf') {
          await wake(page)
          await changedOnce(page, 'Export glossary')
        }
      } finally {
        gate.resolve()
      }
      await expect(button(page, 'Download .' + format)).toBeDisabled()
      await changedOnce(page, 'Export glossary')
      await expect(modal(page).getByLabel('Format')).toHaveValue(format)
      await button(page, 'Close').click()
      await expect(page.locator('tbody')).toContainText(target)
    }
    expect(downloads).toEqual([])
  } finally {
    await other.close()
  }
})
