import { test, expect } from '@playwright/test'
import { readFile, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { member, outsider, colleague } from '../postgres.mjs'

import {
  applyLanguagePair,
  button,
  create,
  db,
  expectWorkspaceReady,
  field,
  login,
  modal,
  registerDatabase,
  selectAccount,
  selectScope,
  setThemeForTest,
} from './harness.mjs'

registerDatabase()

async function screenshot(page, name) {
  if (process.env.UG_SCREENSHOTS === '1')
    await page.screenshot({ path: 'docs/screenshots/' + name + '.png' })
}
test('uninvited session fails closed', async ({ page }) => {
  await login(page, outsider)
  await expect(page.getByRole('alert')).toContainText('Access denied')
  await expect(page.getByRole('table')).toHaveCount(0)
})
test('create, revise, handle conflicts, export, change scope and archive', async ({ page }) => {
  test.setTimeout(60000)
  await login(page)
  await button(page, 'Add account').click()
  await create(page, 'account', { Name: 'Northstar', Notes: 'Use sentence case.' })
  await button(page, 'Add product').click()
  await create(page, 'product', { Name: 'Studio' })
  await button(page, 'Add term').click()
  await create(page, 'term', {
    Product: { label: 'Studio' },
    Source: 'Workspace',
    Target: 'Çalışma alanı',
    Notes: 'Studio navigation',
  })
  await selectScope(page, 'Product', '')
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: 'Search', Target: 'Ara', Notes: 'Action label' })
  await button(page, 'Add term').click()
  await modal(page).getByLabel('Source').fill('Search')
  await modal(page).getByLabel('Target').fill('Ara')
  await modal(page).getByLabel('Part of Speech').selectOption('noun')
  await modal(page).getByRole('textbox', { name: 'Notes' }).fill('Action label')
  await expect(modal(page).getByRole('alert')).toContainText('already exists')
  await modal(page).getByRole('textbox', { name: 'Notes' }).fill('')
  await modal(page).getByLabel('Target').fill('Arama')
  await expect(button(modal(page), 'Add term')).toBeDisabled()
  await modal(page).getByRole('textbox', { name: 'Notes' }).fill('Noun')
  await modal(page)
    .getByRole('checkbox', { name: /reviewed/ })
    .check()
  await button(modal(page), 'Add term').click()
  await expect(page.locator('tbody').getByText('Arama', { exact: true })).toBeVisible()
  await selectScope(page, 'Product', { label: 'Studio' })
  await expect(field(page, 'Product').locator('option:checked')).toHaveText('Studio')
  await expect(page.getByText('Workspace', { exact: true })).toBeVisible()
  await page.locator('h1').click()
  await page.keyboard.press(
    await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+k' : 'Control+k')),
  )
  await expect(field(page, 'Search terms')).toBeFocused()
  await expect(page.getByLabel('Exact match')).toHaveCount(0)
  await expect(page.getByLabel('Match case')).toHaveCount(0)
  await expect(field(page, 'Search field')).toHaveValue('source')
  await expect(field(page, 'Search field').locator('option')).toHaveText([
    'Source only',
    'Target only',
  ])
  await field(page, 'Search terms').fill('ara')
  await expect(page.locator('tbody tr')).toHaveCount(0)
  await field(page, 'Search field').selectOption('target')
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copied = value
        },
      },
      configurable: true,
    }),
  )
  await page.getByRole('button', { name: 'Copy target for Search · Ara · All' }).click()
  await expect.poll(() => page.evaluate(() => window.copied)).toBe('Ara')
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('3 terms')
  await expect(modal(page)).toContainText('All + Studio')
  await button(page, 'Copy as Markdown').click()
  await expect(button(page, 'Copied')).toBeVisible()
  const copied = await page.evaluate(() => window.copied)
  const pending = page.waitForEvent('download')
  await button(page, 'Download .md').click()
  const file = await pending
  expect(file.suggestedFilename()).toBe(
    'Northstar__PRODUCT-Studio__3787e803064b646e_USER_GLOSSARY_en-US_tr-TR.md',
  )
  expect(await readFile(await file.path(), 'utf8')).toBe(copied)
  expect(copied).toContain('Çalışma alanı')
  await button(page, 'Close').click()
  await page.getByRole('button', { name: 'Edit term for Search · Ara · All' }).click()
  await modal(page).getByLabel('Target').fill('Bul')
  await modal(page)
    .getByRole('checkbox', { name: /reviewed/ })
    .check()
  await button(page, 'Save changes').click()
  await expectWorkspaceReady(page)
  await button(page, 'Clear search').click()
  await expect(page.getByText('Bul', { exact: true })).toBeVisible()
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page
    .getByRole('button', { name: /^Copy target for / })
    .first()
    .click()
  await expect(field(page, 'Text to copy')).toBeVisible()
  await button(page, 'Close').click()
  await page.getByRole('row').filter({ hasText: 'Workspace' }).getByTitle('Edit term').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expectWorkspaceReady(page)
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await button(page, 'Edit product').click()
  await modal(page).getByRole('textbox', { name: 'Name' }).fill('Studio Pro')
  await button(page, 'Save changes').click()
  await expect(field(page, 'Product').locator('option:checked')).toHaveText('Studio Pro')
  await selectAccount(page, 'add', { waitReady: false })
  await create(page, 'account', { Name: 'Other' })
  await expect(field(page, 'Product')).toHaveValue('')
  await expect(page.locator('tbody tr')).toHaveCount(0)
  await page.getByTitle('Change languages').click()
  await field(page, 'Target locale').fill('ar-SA')
  await applyLanguagePair(page, 'en-US->ar-SA')
  await button(page, 'Add term').click()
  await expect(modal(page).getByRole('textbox', { name: 'Target · ar-SA' })).toBeEditable()
  await create(page, 'term', { Source: 'File', Target: 'ملف' })
  await expect(page.locator('[lang="ar-SA"]')).toHaveCSS('direction', 'rtl')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(
    /ملف|synthetic-session|Northstar/,
  )
  await button(page, 'Sign out').click()
  await expect(field(page, 'Email')).toBeVisible()
  await expect(page.getByText('ملف')).toHaveCount(0)
  await field(page, 'Email').fill('alex@example.test')
  await field(page, 'Password').fill('synthetic-only')
  await button(page, 'Sign in').click()
  await expect(page.locator('[lang="ar-SA"]')).toHaveText('ملف')
  await button(page, 'Edit account').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expect(modal(page).getByRole('alert')).toContainText('Move or archive')
  await button(page, 'Close').click()
  await page.context().setOffline(true)
  await expect(button(page, 'Add term')).toBeDisabled()
  await page.context().setOffline(false)
  await expect(button(page, 'Add term')).toBeEnabled()
})

test('two sessions share changes and reject a stale form', async ({ page, browser, browserName }) => {
  const c = await db.connect(member)
  const add = async (kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await add('account', { name: 'Atlas Goods' })
  const studio = await add('product', { accountId, name: 'Studio' })
  const mobile = await add('product', { accountId, name: 'Mobile' })
  for (const [source, target, productId, notes] of [
    ['Billing address', 'Fatura adresi', null, 'Checkout and invoices'],
    ['Canvas', 'Tuval', studio, 'Main editing surface'],
    ['Draft', 'Taslak', null, 'Unpublished content'],
    ['Export', 'Dışa aktar', studio, 'Action label'],
    ['Home', 'Ana sayfa', null, 'Navigation item'],
    ['Library', 'Kitaplık', mobile, 'Saved assets'],
    ['Notification', 'Bildirim', mobile, 'Push and in-app messages'],
    ['Share', 'Paylaş', null, 'Use the imperative'],
    ['Workspace', 'Çalışma alanı', studio, 'Project navigation'],
  ])
    await add('term', {
      accountId,
      productId,
      source,
      target,
      partOfSpeech: 'noun',
      notes,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
    })
  const other = await browser.newPage()
  try {
    await login(page)
    await login(other, colleague)
    for (const p of [page, other]) {
      await selectScope(p, 'Account', accountId)
      await expect(p.locator('tbody tr')).toHaveCount(9)
    }
    if (browserName === 'chromium') {
      await screenshot(page, 'glossary')
      await button(page, 'Export').click()
      await expect(modal(page)).toBeVisible()
      await screenshot(page, 'export')
      await button(page, 'Close').click()
    }
    if (browserName === 'webkit') {
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      await page.locator('h1').click()
      await page.keyboard.press(
        await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+k' : 'Control+k')),
      )
      await expect(field(page, 'Search terms')).toBeFocused()
    }
    for (const p of [page, other])
      await p
        .getByRole('button', { name: /^Edit term for / })
        .first()
        .click()
    await modal(other).getByLabel('Target').fill('Updated')
    await button(other, 'Save changes').click()
    await expect(other.getByText('Updated', { exact: true })).toBeVisible()
    await button(page, 'Save changes').click()
    await expect(modal(page).getByRole('alert')).toContainText('changed')
    await button(page, 'Close').click()
    await button(page, 'Refresh glossary').click()
    await expect(page.getByText('Updated', { exact: true })).toBeVisible()
  } finally {
    await other.close()
  }
})

test('disconnect discards the open export and reconnect requires a fresh snapshot', async ({ page }) => {
  const c = await db.connect(colleague)
  const {
    rows: [{ id }],
  } = await c.query("select glossary_write_v2('account','create',$1) id", [{ name: 'Reconnect' }])
  await login(page)
  await selectScope(page, 'Account', id)
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('0 terms')
  await page.context().setOffline(true)
  await expect(modal(page)).toHaveCount(0)
  await expect(button(page, 'Export')).toBeDisabled()
  await c.query("select glossary_write_v2('term','create',$1)", [
    { accountId: id, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: 'New', target: 'Yeni' },
  ])
  await page.context().setOffline(false)
  await expect(button(page, 'Export')).toBeEnabled()
  await expect(modal(page)).toHaveCount(0)
  const refresh = page.waitForRequest('**/rpc/glossary_export_snapshot_v2')
  await button(page, 'Export').click()
  await refresh
  await expect(modal(page)).toContainText('1 term')
  await expect(button(page, 'Download .md')).toBeEnabled()
  await expect(button(page, 'Copy as Markdown')).toBeEnabled()
})

async function fixture(page, name) {
  const c = await db.connect(colleague)
  const create = async (kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await create('account', { name })
  const productId = await create('product', { accountId, name: 'Mobile', notes: 'ملاحظات المنتج' })
  await login(page)
  await selectScope(page, 'Account', accountId)
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveAttribute(
    'data-account-id',
    accountId,
  )
  return { c, create, accountId, productId }
}

test('language change blocks editing until the requested snapshot is ready', async ({ page }) => {
  const { accountId, c } = await fixture(page, 'Delayed pair')
  await page.getByTitle('Change languages').click()
  await field(page, 'Target locale').fill('ar-SA')

  // Both pairs are empty. An empty table alone cannot identify the active scope.
  const release = Promise.withResolvers()
  await page.route('**/rpc/glossary_snapshot_v2', async (route) => {
    const body = route.request().postDataJSON()
    if (body.p_account === accountId && body.p_target === 'ar-SA') await release.promise
    await route.fallback()
  })
  try {
    await button(modal(page), 'Apply').click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('main .sync')).toHaveText('Syncing…')
    await expect(button(page, 'Add term')).toBeDisabled()
    await expect(field(page, 'Language pair')).toBeDisabled()
  } finally {
    release.resolve()
  }
  await expectWorkspaceReady(page)
  await expect(field(page, 'Language pair')).toHaveValue('en-US->ar-SA')
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: 'Delayed', Target: 'مؤجل' })
  await expect(page.locator('tbody')).toContainText('مؤجل')
  const { rows } = await c.query(
    'select source_locale, target_locale, source, target from glossary_entries where account_id = $1',
    [accountId],
  )
  expect(rows).toEqual([
    { source_locale: 'en-US', target_locale: 'ar-SA', source: 'Delayed', target: 'مؤجل' },
  ])
})

test('paste preview, move, archive, restore, history and scoped selection', async ({
  page,
  browserName,
}) => {
  await fixture(page, 'Pilot')
  await button(page, 'Import').click()
  const paste = modal(page).getByLabel('Paste spreadsheet rows')
  await paste.fill('Share\tPaylaş\tGeneral\tAction\nOpen\tAç\tMobile\tButton label')
  await button(page, 'Preview paste').click()
  await expect(modal(page)).toContainText('2 rows · 0 errors')
  if (browserName === 'chromium') await screenshot(page, 'import')
  await button(page, 'Confirm import (2)').click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByLabel('Select Share', { exact: true }).check()
  await button(page, 'Change product').click()
  await modal(page).getByLabel('Destination product').selectOption({ label: 'Mobile' })
  await button(page, 'Confirm move (1)').click()
  await expect(page.locator('tbody .chip').filter({ hasText: 'Mobile' })).toHaveCount(2)
  await page.getByLabel('Select Share', { exact: true }).check()
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('1 term')
  await modal(page).getByLabel('Entries').selectOption('all')
  await expect(modal(page)).toContainText('2 terms')
  await button(page, 'Close').click()
  await button(page, 'Archive selected').click()
  await button(page, 'Confirm archive (1)').click()
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await button(page, 'Recycle bin').click()
  await button(page, 'Restore').click()
  await button(page, 'Confirm restore (1)').click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByRole('row').filter({ hasText: 'Share' }).getByTitle('Term history').click()
  await expect(modal(page)).toContainText('restore · r4')
  await expect(modal(page)).toContainText('create · r1')
  if (browserName === 'chromium') await screenshot(page, 'history')
})
for (const portable of [true, false])
  test(
    portable
      ? 'PDF and HTML multilingual rendering'
      : 'all file adapters, Unicode picker and drop and hostile files',
    async ({ page, browserName }, info) => {
      test.setTimeout(90000)
      const { create, accountId, productId } = await fixture(
        page,
        portable ? 'Çay Αθήνα Print' : 'Çay Αθήνα',
      )
      await create('term', {
        accountId,
        productId,
        source: 'İstanbul Αθήνα',
        target: 'مرحبا بالعالم',
        notes: 'Turkish ığüşç · Ελλάδα | <tag>\nقهوة',
        sourceLocale: 'en-US',
        targetLocale: 'ar-SA',
      })
      await page.getByTitle('Change languages').click()
      await field(page, 'Target locale').fill('ar-SA')
      await applyLanguagePair(page, 'en-US->ar-SA')
      await expect(page.locator('tbody tr')).toHaveCount(1)
      if (portable)
        await page.evaluate(() => {
          const original = CanvasRenderingContext2D.prototype.fillText
          CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            if (text.includes('ملاحظات')) window.noteLayout = [this.direction, this.textAlign, text]
            return original.call(this, text, ...args)
          }
        })
      const files = []
      await button(page, 'Export').click()
      for (const ext of portable
        ? ['pdf', 'html']
        : ['md', 'xlsx', 'xls', 'csv', 'tsv', 'txt', 'json', 'xml', 'tbx']) {
        await modal(page).getByLabel('Format').selectOption(ext)
        const pending = page.waitForEvent('download', { timeout: 10000 })
        await button(page, 'Download .' + ext).click()
        const download = await pending.catch(async () => {
          throw new Error(ext + ' download failed. ' + (await modal(page).innerText()))
        })
        const name = download.suggestedFilename()
        expect(name.normalize()).toContain('Çay_Αθήνα')
        expect(name).toContain('en-US_ar-SA.' + ext)
        const buffer = await readFile(await download.path())
        if (ext === 'pdf') {
          expect(await page.evaluate(() => window.noteLayout)).toEqual([
            'rtl',
            'right',
            'ملاحظات المنتج',
          ])
          const { PDFDocument, PDFRawStream, PDFName } = await import('@cantoo/pdf-lib')
          const doc = await PDFDocument.load(buffer)
          const images = doc.context
            .enumerateIndirectObjects()
            .map(([, obj]) => obj)
            .filter(
              (o) =>
                o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype'))?.toString() === '/Image',
            )
          expect(images.length).toBe(doc.getPageCount())
          const image = images.at(-1).getContents()
          const ink = await page.evaluate(
            async (src) => {
              const img = new Image()
              img.src = src
              await img.decode()
              const canvas = document.createElement('canvas')
              canvas.width = img.width
              canvas.height = img.height
              const ctx = canvas.getContext('2d')
              ctx.drawImage(img, 0, 0)
              const { data } = ctx.getImageData(0, 0, img.width, img.height)
              // Find a right-aligned Arabic line with no left-hand value.
              let right = 0,
                left = 0
              for (let y = 0; y < img.height; y++) {
                let l = 0,
                  r = 0
                for (let x = 305; x < 1170; x++)
                  if (data[4 * (y * img.width + x)] < 140) {
                    if (x < 600) l++
                    if (x > 970) r++
                  }
                if (!l && r > 5) right += r
                if (!r && l > 5) left += l
              }
              return { right, left }
            },
            'data:image/jpeg;base64,' + Buffer.from(image).toString('base64'),
          )
          expect(ink.right).toBeGreaterThan(200)
          expect(ink.left).toBeGreaterThan(200)
          await info.attach('Multilingual PDF ' + browserName, {
            body: Buffer.from(image),
            contentType: 'image/jpeg',
          })
          if (process.env.UG_SCREENSHOTS === '1' && browserName === 'chromium') {
            await writeFile('docs/screenshots/pdf-page.jpg', image)
          }
        } else if (ext === 'html') {
          expect(buffer.toString()).toContain('&lt;tag&gt;')
          expect(buffer.toString()).toContain('dir="auto"')
        } else files.push({ name, buffer, mimeType: 'application/octet-stream' })
      }
      await button(page, 'Close').click()
      await button(page, 'Import').click()
      if (portable) return
      const picker = page.locator('input[type=file]')
      for (const file of files) {
        await picker.setInputFiles(file)
        await expect(picker).toBeEnabled()
        await expect(modal(page).locator('.preview'), file.name).toContainText('Duplicate in this scope')
        await expect(modal(page).locator('.preview')).toContainText('مرحبا بالعالم')
        await expect(button(page, 'Confirm import (1)')).toBeDisabled()
      }
      for (const [name, buffer] of [
        ['evil.xml', Buffer.from('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///invalid">]><x>&x;</x>')],
        ['wrong.tbx', Buffer.from('<tbx/>')],
        ['broken.xml', Buffer.from('<glossary>')],
        ['bad.csv', Buffer.from([255, 254, 255])],
      ]) {
        await picker.setInputFiles({ name, mimeType: 'text/plain', buffer })
        await expect(modal(page).getByRole('alert')).toBeVisible()
        await expect(modal(page).locator('.preview')).toHaveCount(0)
      }

      // Pass a path so Playwright doesn't serialize 16 MiB through the browser protocol.
      const oversized = info.outputPath('large.txt')
      const size = 16 * 1024 * 1024 + 1
      try {
        await writeFile(oversized, '')
        await truncate(oversized, size)
        // An empty file would produce the same alert.
        expect((await stat(oversized)).size).toBe(size)
        await picker.setInputFiles(oversized)
        const alert = modal(page).getByRole('alert')
        await expect(alert).toBeVisible()
        await expect(alert).toHaveText('Choose a nonempty file up to 16 MiB.')
        await expect(modal(page).locator('.preview')).toHaveCount(0)
      } finally {
        await rm(oversized, { force: true })
      }

      const transfer = await page.evaluateHandle(() => {
        const dt = new DataTransfer()
        dt.items.add(new File(['Translation,English\nكتاب,Book'], 'Ελληνικά.csv', { type: 'text/csv' }))
        return dt
      })
      await page.locator('.drop').dispatchEvent('drop', { dataTransfer: transfer })
      await modal(page).getByRole('combobox', { name: 'Source', exact: true }).selectOption('1')
      await modal(page).getByRole('combobox', { name: 'Target', exact: true }).selectOption('0')
      await button(page, 'Confirm import (1)').click()
      await expect(page.locator('tbody')).toContainText('كتاب')
    },
  )

test('select all includes undisplayed matches and archived parents can be restored', async ({
  page,
}) => {
  const { accountId, productId, c } = await fixture(page, 'Pagination')
  const ctx = { accountId, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' }
  const revision = (await c.query('select revision from glossary_state')).rows[0].revision
  const entries = Array.from({ length: 102 }, (_, i) => ({
    ...ctx,
    source: i === 101 ? 'Extra' : 'Term ' + i,
    target: 'Çay',
    notes: '',
  }))
  await c.query("select glossary_batch_v2('create',$1,$2)", [{ ...ctx, revision }, JSON.stringify(entries)])
  await button(page, 'Refresh glossary').click()
  await expect(page.locator('tbody tr')).toHaveCount(100)
  await field(page, 'Search terms').fill('Term')
  await page.getByLabel('Select all 101 matching terms across all pages').check()
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('101 terms')
  await modal(page).getByLabel('Entries').selectOption('all')
  await expect(modal(page)).toContainText('102 terms')
  await button(page, 'Close').click()
  await selectScope(page, 'Product', productId)
  await button(page, 'Edit product').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expect(field(page, 'Product')).toHaveValue('')
  await button(page, 'Recycle bin').click()
  await button(page, 'Archived accounts, products and categories').click()
  await modal(page)
    .locator('article')
    .filter({ hasText: 'Mobile' })
    .getByRole('button', { name: 'Restore' })
    .click()
  await button(page, 'Confirm restore (1)').click()
  await expect(field(page, 'Product').locator('option').filter({ hasText: 'Mobile' })).toHaveCount(1)
})

test('alternative-first paste retains literal text and requires review, then downloads a distinct selection', async ({
  page,
}) => {
  await fixture(page, 'Review')
  await button(page, 'Import').click()
  await modal(page)
    .getByLabel('Paste spreadsheet rows')
    .fill(
      "Call\tÇağrı\tMobile\tTechnical context\nCall\tArama\tGeneral\t\n'=literal\t'@handle\tGeneral\t",
    )
  await button(page, 'Preview paste').click()
  await expect(modal(page)).toContainText('3 rows · 0 errors')
  await expect(modal(page).locator('.preview>div').nth(1)).toContainText('1. Call')
  await expect(modal(page).locator('.preview>div').nth(1)).toContainText('Çağrı')
  await expect(button(page, 'Confirm import (3)')).toBeDisabled()
  await modal(page)
    .getByRole('checkbox', { name: /reviewed/ })
    .check()
  await button(page, 'Confirm import (3)').click()
  await expect(page.locator('tbody tr')).toHaveCount(3)
  await expect(page.locator('tbody')).toContainText("'@handle")
  await page.getByLabel("Select '=literal", { exact: true }).check()
  await button(page, 'Export').click()
  const name = modal(page).locator('code')
  await expect(name).toContainText('__SELECTED-')
  const selected = await name.innerText()
  const download = page.waitForEvent('download')
  await button(page, 'Download .md').click()
  expect((await download).suggestedFilename()).toBe(selected)
  await modal(page).getByLabel('Entries').selectOption('all')
  await expect(name).not.toContainText('SELECTED')
  await expect(modal(page)).toContainText('3 terms')
})

test('reviewed move, edit, base restore and exact XLSX reimport through the worker', async ({
  page,
}) => {
  test.setTimeout(90000)
  const { create, accountId, c } = await fixture(page, 'Revisions')
  const notes =
    'Context\r\nWindows\rStandalone _x000D_ _x000A_ TargetMode="External" spreadsheetml.sheet.macroEnabled'
  const term = {
    accountId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Call',
    target: 'Arama',
    partOfSpeech: 'noun',
    notes: '',
  }
  await create('term', term)
  const revision = (await c.query('select revision from glossary_state')).rows[0].revision
  await create('term', { ...term, target: 'Çağrı', notes, reviewedRevision: revision })
  await button(page, 'Refresh glossary').click()
  const rows = page.locator('tbody tr')
  const row = (name) => rows.filter({ hasText: name })
  const acknowledge = () =>
    modal(page)
      .getByRole('checkbox', { name: /reviewed/ })
      .check()
  await expect(rows).toHaveCount(2)
  await row('Çağrı').getByTitle('Edit term').click()
  await modal(page).getByRole('textbox', { name: 'Notes' }).fill('')
  await expect(button(page, 'Save changes')).toBeDisabled()
  await expect(modal(page)).toContainText('Add a note')
  await button(page, 'Cancel').click()
  await row('Arama').getByTitle('Edit term').click()
  await modal(page).getByLabel('Target').fill('Ara')
  await acknowledge()
  await button(page, 'Save changes').click()
  // Wait for the saved table value, not the same text in the closing editor.
  await expect(rows.getByText('Ara', { exact: true })).toBeVisible()
  async function selectBoth() {
    await expect(rows).toHaveCount(2)
    const boxes = rows.getByRole('checkbox')
    await expect(boxes).toHaveCount(2)
    await boxes.nth(0).check()
    await boxes.nth(1).check()
    await expect(rows.locator('input:checked')).toHaveCount(2)
  }
  await selectBoth()
  await button(page, 'Change product').click()
  await modal(page).getByLabel('Destination product').selectOption({ label: 'Mobile' })
  await expect(modal(page)).toContainText('0 errors')
  await acknowledge()
  await button(page, 'Confirm move (2)').click()
  await expect(page.locator('tbody .chip').filter({ hasText: 'Mobile' })).toHaveCount(2)
  await row('Ara').getByTitle('Edit term').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expect(rows).toHaveCount(1)
  await button(page, 'Recycle bin').click()
  await button(page, 'Restore').click()
  await expect(button(page, 'Confirm restore (1)')).toBeDisabled()
  await acknowledge()
  await button(page, 'Confirm restore (1)').click()
  await expect(rows).toHaveCount(2)
  await button(page, 'Export').click()
  await modal(page).getByLabel('Format').selectOption('xlsx')
  const pending = page.waitForEvent('download')
  await button(page, 'Download .xlsx').click()
  const buffer = await readFile(await (await pending).path())
  await button(page, 'Close').click()
  await selectBoth()
  await button(page, 'Archive selected').click()
  await button(page, 'Confirm archive (2)').click()
  await expect(page.getByText('Çağrı', { exact: true })).toHaveCount(0)
  await button(page, 'Import').click()
  const picker = page.locator('input[type=file]')
  const load = (bytes) =>
    picker.setInputFiles({
      name: 'Δ.xlsx',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    })
  const { unsafeWorkbooks, forged } = await import('../workbook-fixtures.ts')
  const corrupt = Buffer.from(buffer)
  const start = 30 + corrupt.readUInt16LE(26) + corrupt.readUInt16LE(28)
  corrupt[start] = 7
  await load(corrupt)
  await expect(modal(page).getByRole('alert')).toContainText(/damaged|Damaged/)
  for (const bad of [...Object.values(unsafeWorkbooks(buffer)), forged(buffer)]) {
    await load(bad)
    await expect(picker).toBeEnabled()
    await expect(modal(page).getByRole('alert')).toBeVisible()
    await expect(modal(page).locator('.preview')).toHaveCount(0)
  }
  await load(buffer)
  await expect(modal(page)).toContainText('2 rows · 0 errors')
  await acknowledge()
  await button(page, 'Confirm import (2)').click()
  await expect(rows).toHaveCount(2)
  const entries = (
    await c.query(
      'select target,notes from glossary_entries where account_id=$1 and archived_at is null',
      [accountId],
    )
  ).rows
  expect(entries).toEqual(
    expect.arrayContaining([
      { target: 'Çağrı', notes },
      { target: 'Ara', notes: '' },
    ]),
  )
})

test('M3C-01: Add term allows switching destination account, refreshes products, resets scope, preserves draft and validates/saves against destination', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const { create, accountId: alphaId, productId: alphaProductId, c } = await fixture(page, 'Alpha Corp')
  const betaId = await create('account', { name: 'Beta Labs', notes: '' })
  const betaProductId = await create('product', { accountId: betaId, name: 'Beta Suite', notes: '' })
  const gammaId = await create('account', { name: 'Gamma Archived', notes: '' })
  await create('term', {
    accountId: alphaId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Token',
    target: 'Jeton',
    partOfSpeech: 'noun',
    notes: '',
  })
  await create('term', {
    accountId: betaId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Widget',
    target: 'Araç',
    partOfSpeech: 'noun',
    notes: '',
  })
  await create('term', {
    accountId: betaId,
    productId: betaProductId,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Token',
    target: 'Belirteç',
    partOfSpeech: 'noun',
    notes: 'Beta context',
  })

  await button(page, 'Refresh glossary').click()
  await expectWorkspaceReady(page)
  await selectScope(page, 'Account', alphaId)
  await selectScope(page, 'Product', alphaProductId)
  await expect(page.locator('tbody')).toContainText('Jeton')

  // Edit term shows Account as read-only (cannot change account when editing)
  await page.locator('tbody tr').filter({ hasText: 'Jeton' }).getByTitle('Edit term').click()
  await expect(modal(page).getByRole('combobox', { name: 'Account', exact: true })).toHaveCount(0)
  const readonlyAccount = modal(page).getByRole('textbox', { name: 'Account', exact: true })
  await expect(readonlyAccount).toHaveValue('Alpha Corp')
  await expect(readonlyAccount).toHaveAttribute('readonly', '')
  await button(modal(page), 'Cancel').click()
  await expect(modal(page)).toHaveCount(0)

  // Open Add term on Alpha Corp -> Mobile product
  await button(page, 'Add term').click()
  const dlg = modal(page)
  const accountSelect = dlg.getByRole('combobox', { name: 'Account', exact: true })
  const productSelect = dlg.getByRole('combobox', { name: 'Product', exact: true })
  const posSelect = dlg.getByRole('combobox', { name: 'Part of Speech', exact: true })
  const sourceField = dlg.getByRole('textbox', { name: /^Source ·/ })
  const targetField = dlg.getByRole('textbox', { name: /^Target ·/ })
  const notesField = dlg.getByRole('textbox', { name: 'Notes', exact: true })

  // Account defaults to currently selected account, Product defaults to All, and Row 1 sits side-by-side on desktop
  await expect(accountSelect).toHaveValue(alphaId)
  await expect(productSelect).toHaveValue('')
  await accountSelect.focus()
  await expect(accountSelect).toBeFocused()
  const accountBox = await accountSelect.boundingBox()
  const productBox = await productSelect.boundingBox()
  expect(
    accountBox &&
      productBox &&
      accountBox.x + accountBox.width <= productBox.x + 1 &&
      Math.abs(accountBox.y - productBox.y) < 12,
  ).toBe(true)

  // Fill multilingual & RTL draft inputs before switching account
  await sourceField.fill('Token')
  await targetField.fill('Jeton')
  await posSelect.selectOption('noun')
  await notesField.fill('Cross-account draft note · Türkçe / ملاحظة عربية')
  await expect(dlg).toContainText('Jeton · All')
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Switch destination account to Beta Labs without closing dialog
  await accountSelect.selectOption(betaId)
  await expect(dlg).toBeVisible()
  await expect(accountSelect).toHaveValue(betaId)
  await expect(productSelect).toHaveValue('')
  await expect(productSelect.locator('option')).toHaveText(['All', 'Beta Suite'])

  // Source, Target, POS and Notes (including multilingual + RTL text) are preserved verbatim
  await expect(sourceField).toHaveValue('Token')
  await expect(targetField).toHaveValue('Jeton')
  await expect(posSelect).toHaveValue('noun')
  await expect(notesField).toHaveValue('Cross-account draft note · Türkçe / ملاحظة عربية')

  // Validation uses Beta Labs entries & products (not Alpha Corp)
  await expect(dlg).toContainText('Belirteç · Beta Suite — Beta context')
  await expect(dlg).not.toContainText('Jeton · All')
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Capture rendered UI evidence across desktop (Light/Dark), tablet, and narrow viewports with zero horizontal overflow
  const assertNoOverflow = async () => {
    const metrics = await dlg.evaluate((el) => ({
      docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      dlgOverflow: el.scrollWidth > el.clientWidth + 1,
    }))
    expect(metrics).toEqual({ docOverflow: false, dlgOverflow: false })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await assertNoOverflow()
  await page.screenshot({ path: info.outputPath('m3c-01-add-term-desktop-light.png'), fullPage: true })

  await page.setViewportSize({ width: 820, height: 900 })
  await assertNoOverflow()
  await page.screenshot({ path: info.outputPath('m3c-01-add-term-tablet-light.png'), fullPage: true })

  await page.setViewportSize({ width: 390, height: 844 })
  await assertNoOverflow()
  const narrowAccountBox = await accountSelect.boundingBox()
  const narrowProductBox = await productSelect.boundingBox()
  expect(
    narrowAccountBox &&
      narrowProductBox &&
      narrowAccountBox.y + narrowAccountBox.height <= narrowProductBox.y + 1,
  ).toBe(true)
  await page.screenshot({ path: info.outputPath('m3c-01-add-term-mobile-light.png'), fullPage: true })
  await page.setViewportSize({ width: 1280, height: 900 })

  // Offline state disables Account switching & saving while preserving the open draft
  await page.context().setOffline(true)
  await expect(accountSelect).toBeDisabled()
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await expect(sourceField).toHaveValue('Token')
  await expect(notesField).toHaveValue('Cross-account draft note · Türkçe / ملاحظة عربية')
  await page.context().setOffline(false)
  await expect(accountSelect).toBeEnabled()

  // Save reviewed contextual alternative directly into Beta Labs General
  await dlg.getByRole('checkbox', { name: /reviewed/ }).check()
  await expect(button(dlg, 'Add term')).toBeEnabled()
  await button(dlg, 'Add term').click()
  await expectWorkspaceReady(page)

  // Verify database persisted the reviewed term under Beta Labs All (product_id = null)
  const reviewedRows = (
    await c.query(
      "select account_id, product_id, source, target, notes from public.glossary_entries where notes=$1 and archived_at is null",
      ['Cross-account draft note · Türkçe / ملاحظة عربية'],
    )
  ).rows
  expect(reviewedRows).toEqual([
    {
      account_id: betaId,
      product_id: null,
      source: 'Token',
      target: 'Jeton',
      notes: 'Cross-account draft note · Türkçe / ملاحظة عربية',
    },
  ])

  // Reopen Add term from Alpha Corp, verify destination duplicate check, switch back, and save into Beta Suite
  await button(page, 'Add term').click()
  await accountSelect.selectOption(betaId)
  await expect(productSelect).toHaveValue('')
  await sourceField.fill('Widget')
  await targetField.fill('Araç')
  await posSelect.selectOption('noun')
  await notesField.fill('')
  await expect(dlg.getByRole('alert')).toContainText('already exists')
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Switching back to Alpha Corp clears Beta Labs duplicate and resets products
  await accountSelect.selectOption(alphaId)
  await expect(productSelect).toHaveValue('')
  await expect(productSelect.locator('option')).toHaveText(['All', 'Mobile'])
  await expect(dlg.getByRole('alert')).toHaveCount(0)
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // Switch back to Beta Labs, pick Beta Suite, and save a new product-scoped term
  await accountSelect.selectOption(betaId)
  await expect(productSelect).toHaveValue('')
  await productSelect.selectOption(betaProductId)
  await sourceField.fill('Release')
  await targetField.fill('Sürüm')
  await notesField.fill('Created from Alpha view')
  await button(dlg, 'Add term').click()
  await expectWorkspaceReady(page)

  const savedRows = (
    await c.query(
      "select account_id, product_id, source, target, notes from public.glossary_entries where source='Release' and archived_at is null",
    )
  ).rows
  expect(savedRows).toEqual([
    {
      account_id: betaId,
      product_id: betaProductId,
      source: 'Release',
      target: 'Sürüm',
      notes: 'Created from Alpha view',
    },
  ])

  // Remote-archived destination account cannot silently fall back to another account
  // Also exercise Add term dialog in Dark theme selected via actual UI before opening dialog
  await setThemeForTest(page, 'dark')
  await button(page, 'Add term').click()
  await assertNoOverflow()
  await page.screenshot({ path: info.outputPath('m3c-01-add-term-desktop-dark.png'), fullPage: true })
  const gammaRev = (await c.query('select revision from public.accounts where id=$1', [gammaId])).rows[0].revision
  await c.query("select glossary_write_v2('account','archive',$1)", [{ id: gammaId, revision: gammaRev }])
  await accountSelect.selectOption(gammaId)
  // The revision heartbeat may also report that the glossary changed.
  const accountAlert = dlg.getByRole('alert').filter({ hasText: /^This account / })
  await expect(accountAlert).toHaveText(
    'This account is no longer available. Close and refresh before trying again.',
  )
  await expect(productSelect).toBeDisabled()
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await button(dlg, 'Cancel').click()
  await expect(dlg).toHaveCount(0)
  await setThemeForTest(page, 'light')

  // Switch workspace to Beta Labs and confirm both cross-account saved terms render cleanly
  await selectScope(page, 'Account', betaId)
  await expect(page.locator('tbody')).toContainText('Release')
  await expect(page.locator('tbody')).toContainText('Sürüm')
  await expect(page.locator('tbody')).toContainText('Beta Suite')
  await page.locator('tbody tr.term-row').filter({ hasText: 'Jeton' }).click()
  await expect(page.locator('tbody')).toContainText('Cross-account draft note')
})
