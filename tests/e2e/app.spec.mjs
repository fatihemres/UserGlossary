import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { startDatabase, member, outsider, colleague } from '../postgres.mjs'

// Intercept only the SDK's HTTP transport. Run the actual migration and RPCs.
let db
test.beforeAll(async () => {
  db = await startDatabase()
})
test.afterAll(async () => {
  await db?.stop()
})
const button = (page, name) => page.getByRole('button', { name, exact: true })
const modal = (page) => page.getByRole('dialog')
const field = (page, name) => page.getByLabel(name, { exact: true })
async function login(page, id = member) {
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
    const body = request.postDataJSON()
    const snapshot = request.url().endsWith('/glossary_snapshot')
    const batch = request.url().endsWith('/glossary_batch')
    const records = request.url().endsWith('/glossary_records')
    const sql = batch
      ? 'select glossary_batch($1,$2,$3) result'
      : records
        ? 'select glossary_records($1) result'
        : snapshot
          ? 'select glossary_snapshot($1,$2,$3) result'
          : 'select glossary_write($1,$2,$3) result'
    try {
      const result = await client.query(
        sql,
        batch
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
  await page.goto('/')
  await field(page, 'Email').fill(email)
  await field(page, 'Password').fill('synthetic-only')
  await button(page, 'Sign in').click()
}
async function create(page, kind, values) {
  for (const [key, value] of Object.entries(values)) await modal(page).getByLabel(key).fill(value)
  await button(modal(page), 'Add ' + kind).click()
  await expect(modal(page)).toHaveCount(0)
}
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
    Source: 'Workspace',
    Target: 'Çalışma alanı',
    Notes: 'Studio navigation',
  })
  await field(page, 'Product').selectOption('')
  await button(page, 'Add term').click()
  await create(page, 'term', { Source: 'Search', Target: 'Ara', Notes: 'Action label' })
  await button(page, 'Add term').click()
  await modal(page).getByLabel('Source').fill('Search')
  await modal(page).getByLabel('Target').fill('Ara')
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
  await field(page, 'Product').selectOption({ label: 'Studio' })
  await expect(field(page, 'Product').locator('option:checked')).toHaveText('Studio')
  await expect(page.getByText('Workspace', { exact: true })).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(field(page, 'Search terms')).toBeFocused()
  await field(page, 'Search terms').fill('ara')
  await field(page, 'Exact match').check()
  await expect(page.locator('tbody tr')).toHaveCount(1)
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
  await button(page, 'Copy target').click()
  await expect.poll(() => page.evaluate(() => window.copied)).toBe('Ara')
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('3 terms')
  await expect(modal(page)).toContainText('General + Studio')
  await button(page, 'Copy as Markdown').click()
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
  await button(page, 'Edit term').click()
  await modal(page).getByLabel('Target').fill('Bul')
  await modal(page)
    .getByRole('checkbox', { name: /reviewed/ })
    .check()
  await button(page, 'Save changes').click()
  await button(page, 'Clear search').click()
  await expect(page.getByText('Bul', { exact: true })).toBeVisible()
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await button(page, 'Copy target').first().click()
  await expect(field(page, 'Text to copy')).toBeVisible()
  await button(page, 'Close').click()
  await page.getByRole('row').filter({ hasText: 'Workspace' }).getByTitle('Edit term').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await button(page, 'Edit product').click()
  await modal(page).getByRole('textbox', { name: 'Name' }).fill('Studio Pro')
  await button(page, 'Save changes').click()
  await expect(field(page, 'Product').locator('option:checked')).toHaveText('Studio Pro')
  await field(page, 'Account').selectOption('add')
  await create(page, 'account', { Name: 'Other' })
  await expect(field(page, 'Product')).toHaveValue('')
  await expect(page.locator('tbody tr')).toHaveCount(0)
  await page.getByTitle('Change languages').click()
  await field(page, 'Target locale').fill('ar-SA')
  await button(page, 'Apply').click()
  await button(page, 'Add term').click()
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
    (await c.query("select glossary_write($1,'create',$2) id", [kind, item])).rows[0].id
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
      notes,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
    })
  const other = await browser.newPage()
  try {
    await login(page)
    await login(other, colleague)
    for (const p of [page, other]) {
      await field(p, 'Account').selectOption(accountId)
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
      await page.keyboard.press('Meta+k')
      await expect(field(page, 'Search terms')).toBeFocused()
    }
    for (const p of [page, other]) await button(p, 'Edit term').first().click()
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
  } = await c.query("select glossary_write('account','create',$1) id", [{ name: 'Reconnect' }])
  await login(page)
  await field(page, 'Account').selectOption(id)
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('0 terms')
  await page.context().setOffline(true)
  await expect(modal(page)).toHaveCount(0)
  await expect(button(page, 'Export')).toBeDisabled()
  await c.query("select glossary_write('term','create',$1)", [
    { accountId: id, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: 'New', target: 'Yeni' },
  ])
  await page.context().setOffline(false)
  await expect(button(page, 'Export')).toBeEnabled()
  await expect(modal(page)).toHaveCount(0)
  const refresh = page.waitForRequest('**/rpc/glossary_snapshot')
  await button(page, 'Export').click()
  await refresh
  await expect(modal(page)).toContainText('1 term')
  await expect(button(page, 'Download .md')).toBeEnabled()
  await expect(button(page, 'Copy as Markdown')).toBeEnabled()
})

async function fixture(page, name) {
  const c = await db.connect(colleague)
  const create = async (kind, item) =>
    (await c.query("select glossary_write($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await create('account', { name })
  const productId = await create('product', { accountId, name: 'Mobile' })
  await login(page)
  await field(page, 'Account').selectOption(accountId)
  await expect(field(page, 'Account')).toHaveValue(accountId)
  return { c, create, accountId, productId }
}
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
  await button(page, 'Change scope').click()
  await modal(page).getByLabel('Destination').selectOption({ label: 'Mobile' })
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
      await button(page, 'Apply').click()
      await expect(page.locator('tbody tr')).toHaveCount(1)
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
            const { writeFile } = await import('node:fs/promises')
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
        ['large.txt', Buffer.alloc(4194305)],
      ]) {
        await picker.setInputFiles({ name, mimeType: 'text/plain', buffer })
        await expect(modal(page).getByRole('alert')).toBeVisible()
        await expect(modal(page).locator('.preview')).toHaveCount(0)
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
  await c.query("select glossary_batch('create',$1,$2)", [{ ...ctx, revision }, JSON.stringify(entries)])
  await button(page, 'Refresh glossary').click()
  await expect(page.locator('tbody tr')).toHaveCount(100)
  await field(page, 'Search terms').fill('Term')
  await page.getByLabel('Select all 101 matching terms across all pages').check()
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('101 terms')
  await modal(page).getByLabel('Entries').selectOption('all')
  await expect(modal(page)).toContainText('102 terms')
  await button(page, 'Close').click()
  await field(page, 'Product').selectOption(productId)
  await button(page, 'Edit product').click()
  await button(page, 'Archive').click()
  await button(page, 'Confirm archive').click()
  await expect(field(page, 'Product')).toHaveValue('')
  await button(page, 'Recycle bin').click()
  await button(page, 'Archived accounts and products').click()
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
  await expect(page.getByText('Ara', { exact: true })).toBeVisible()
  async function selectBoth() {
    await expect(rows).toHaveCount(2)
    for (const box of await page.locator('tbody input[type=checkbox]').all()) await box.check()
  }
  await selectBoth()
  await button(page, 'Change scope').click()
  await modal(page).getByLabel('Destination').selectOption({ label: 'Mobile' })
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
