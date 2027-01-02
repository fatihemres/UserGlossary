import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as X from 'xlsx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { colleague } from '../postgres.mjs'
import {
  button,
  db,
  expectWorkspaceReady,
  login,
  modal,
  registerDatabase,
  selectScope,
} from './harness.mjs'

registerDatabase()

const captureDir = process.env.UG_CAPTURE_V213 ? resolve(process.env.UG_CAPTURE_V213) : null

async function capture(page, browserName, name) {
  if (!captureDir) return
  await mkdir(captureDir, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: resolve(captureDir, `${browserName}-${name}.png`),
    fullPage: true,
    animations: 'disabled',
  })
}

function createSyntheticMultiSheetWorkbook({
  includeTrash = true,
  includeSharePointCustomXml = true,
  maliciousCustomXmlPi = false,
  allHidden = false,
  referenceTrashInRels = false,
} = {}) {
  const book = X.utils.book_new()
  const hiddenOld = X.utils.aoa_to_sheet([
    ['Term', 'Target', 'notes'],
    ['Obsolete Alpha', 'Eski Alfa', 'noun'],
    ['Obsolete Beta', 'Eski Beta', 'noun'],
  ])
  hiddenOld['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }]

  const visibleCurrent = X.utils.aoa_to_sheet([
    ['en_US', 'tr_TR', 'part of speach', 'definition', 'remarks'],
    [
      'Calibration Frame',
      'Kalibrasyon Çerçevesi',
      'noun',
      'Alignment reference\nTürkçe · Αθήνα · مرحبا',
      'Translate',
    ],
    ['Beam Alignment', 'Işın Hizalama', 'noun', 'Standard workflow', 'Approved'],
    ['Untranslated Placeholder', '', 'adjective', 'Missing target should be flagged', ''],
  ])

  const hiddenRef = X.utils.aoa_to_sheet([
    ['Code', 'Guidance'],
    ['DNT-01', 'Internal reference only'],
  ])

  X.utils.book_append_sheet(book, hiddenOld, 'Legacy Terms OLD')
  X.utils.book_append_sheet(book, visibleCurrent, 'Current Terms Sept 2025')
  X.utils.book_append_sheet(book, hiddenRef, 'DNT_Ref_97')

  const base = new Uint8Array(
    X.write(book, { bookType: 'xlsx', type: 'array', bookSST: true, compression: true }),
  )
  const files = unzipSync(base)

  let wbXml = strFromU8(files['xl/workbook.xml'])
  wbXml = wbXml
    .replace(
      /(<sheet\b[^>]*name="Legacy Terms OLD"[^>]*?)(\/?>)/,
      '$1 state="hidden"$2',
    )
    .replace(
      /(<sheet\b[^>]*name="DNT_Ref_97"[^>]*?)(\/?>)/,
      '$1 state="veryHidden"$2',
    )
  if (allHidden) {
    wbXml = wbXml.replace(
      /(<sheet\b[^>]*name="Current Terms Sept 2025"[^>]*?)(\/?>)/,
      '$1 state="hidden"$2',
    )
  }
  files['xl/workbook.xml'] = strToU8(wbXml)

  if (includeSharePointCustomXml) {
    files['[Content_Types].xml'] = strToU8(
      strFromU8(files['[Content_Types].xml']).replace(
        '</Types>',
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
          '<Override PartName="/customXml/itemProps2.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
          '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' +
          '</Types>',
      ),
    )
    files['xl/_rels/workbook.xml.rels'] = strToU8(
      strFromU8(files['xl/_rels/workbook.xml.rels']).replace(
        '</Relationships>',
        '<Relationship Id="rIdCxml1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/>' +
          '<Relationship Id="rIdCxml2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item2.xml"/>' +
          '</Relationships>',
      ),
    )
    files['customXml/item1.xml'] = strToU8(
      '<?xml version="1.0" encoding="utf-8"?><ct:contentTypeSchema xmlns:ct="http://schemas.microsoft.com/office/2006/metadata/contentType"/>',
    )
    files['customXml/item2.xml'] = strToU8(
      (maliciousCustomXmlPi
        ? '<?xml-stylesheet type="text/xsl" href="evil.xsl"?>'
        : '<?mso-contentType?>') +
        '<FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"><Display>DocumentLibraryForm</Display><Edit>DocumentLibraryForm</Edit><New>DocumentLibraryForm</New></FormTemplates>',
    )
    files['customXml/itemProps1.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{11111111-1111-4111-8111-111111111111}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>',
    )
    files['customXml/itemProps2.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{22222222-2222-4222-8222-222222222222}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>',
    )
    files['customXml/_rels/item1.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>',
    )
    files['customXml/_rels/item2.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps2.xml"/></Relationships>',
    )
    files['docProps/custom.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ContentTypeId"><vt:lpwstr>0x010100TEST</vt:lpwstr></property></Properties>',
    )
  }

  if (includeTrash) {
    // Unreferenced OPC trash binary tombstone (never passed to SheetJS)
    files['[trash]/0000.dat'] = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x42, 0x00])
  }

  if (referenceTrashInRels) {
    files['xl/_rels/workbook.xml.rels'] = strToU8(
      strFromU8(files['xl/_rels/workbook.xml.rels']).replace(
        '</Relationships>',
        '<Relationship Id="rIdTrash" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../[trash]/0000.dat"/></Relationships>',
      ),
    )
  }

  return Buffer.from(zipSync(files, { level: 6 }))
}

test('V2.1.3: XLSX import handles SharePoint customXml + unreferenced [trash]/0000.dat, skips hidden sheets, reaches manual column mapping, and rejects unsafe workbooks', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  const c = await db.connect(colleague)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `Synthetic XLSX V213 ${Date.now().toString(36)}`, notes: '' },
    ])
  ).rows[0].id

  await login(page, colleague)
  await expectWorkspaceReady(page)
  await selectScope(page, 'Account', accountId)

  await button(page, 'Import').click()
  const dialog = modal(page)
  const picker = dialog.locator('input[type=file]')

  // 1. All-hidden workbook must fail closed (never silently import hidden obsolete sheet)
  await picker.setInputFiles({
    name: 'all_hidden_obsolete.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook({ allHidden: true }),
  })
  await expect(dialog.getByRole('alert')).toContainText('Workbook contains only hidden worksheets')

  // 2. Referenced [trash]/0000.dat must fail closed
  await picker.setInputFiles({
    name: 'referenced_trash_attack.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook({ referenceTrashInRels: true }),
  })
  await expect(dialog.getByRole('alert')).toContainText('discarded package content')

  // 3. Non-SharePoint XML processing instruction inside customXml/item2.xml must fail closed
  await picker.setInputFiles({
    name: 'unsafe_customxml_pi.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook({ maliciousCustomXmlPi: true }),
  })
  await expect(dialog.getByRole('alert')).toContainText('processing instruction')

  // 4. Valid SharePoint/Office workbook with [trash]/0000.dat + customXml <?mso-contentType?> + hidden/visible/veryHidden sheets
  await picker.setInputFiles({
    name: 'synthetic_sept_2025.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook(),
  })

  await expect(dialog).toContainText('Imported worksheet "Current Terms Sept 2025" (2 hidden sheets skipped).')
  await expect(dialog.getByRole('heading', { name: 'Column mapping', exact: true })).toBeVisible()

  // Verify existing manual mapping behavior is preserved and all 5 raw columns are selectable
  const sourceSelect = dialog.getByRole('combobox', { name: 'Source', exact: true })
  const targetSelect = dialog.getByRole('combobox', { name: 'Target', exact: true })
  const posSelect = dialog.getByRole('combobox', { name: 'Part of Speech', exact: true })
  const notesSelect = dialog.getByRole('combobox', { name: 'Notes', exact: true })

  await expect(sourceSelect).toHaveValue('-1')
  await expect(targetSelect).toHaveValue('-1')
  await expect(posSelect).toHaveValue('-1')
  await expect(notesSelect).toHaveValue('3')
  const columnOptions = await sourceSelect
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => o.textContent?.trim()))
  expect(columnOptions).toEqual([
    'Required',
    '1. en_US',
    '2. tr_TR',
    '3. part of speach',
    '4. definition',
    '5. remarks',
  ])

  // Manually map columns in the UI (preserving raw column values verbatim)
  await sourceSelect.selectOption('0')
  await targetSelect.selectOption('1')
  await posSelect.selectOption('2')
  await notesSelect.selectOption('3')

  await expect(dialog).toContainText('3 rows · 1 errors')
  await expect(dialog.locator('.preview')).toContainText('Calibration Frame')
  await expect(dialog.locator('.preview')).toContainText('Kalibrasyon Çerçevesi')
  await expect(dialog.locator('.preview')).toContainText('Target is required')
  await expect(dialog.locator('.preview')).not.toContainText('Obsolete Alpha')
  await expect(dialog.locator('.preview')).not.toContainText('DNT-01')

  // Capture sanitized Light responsive screenshots when requested
  if (captureDir) {
    await capture(page, browserName, 'import-preview-light-desktop')
    await page.setViewportSize({ width: 820, height: 900 })
    await capture(page, browserName, 'import-preview-light-tablet')
    await page.setViewportSize({ width: 390, height: 844 })
    await capture(page, browserName, 'import-preview-light-mobile')
    await page.setViewportSize({ width: 1360, height: 900 })
  }

  // Opt in to exclude the blank-target invalid row and commit valid visible-sheet rows to PostgreSQL
  await dialog.getByRole('checkbox', { name: /Exclude 1 invalid row/i }).check()
  await button(dialog, 'Import valid entries (2)').click()
  await expect(dialog).toHaveCount(0)

  await expect(page.locator('tbody tr.term-row')).toHaveCount(2)
  await expect(page.locator('tbody')).toContainText('Calibration Frame')
  await expect(page.locator('tbody')).toContainText('Beam Alignment')
  await expect(page.locator('tbody')).not.toContainText('Obsolete Alpha')
  await expect(page.locator('tbody')).not.toContainText('DNT-01')

  // Verify Dark theme rendering via real UI Theme control + capture sanitized Dark preview screenshot if requested
  if (captureDir) {
    await page.getByLabel('Theme', { exact: true }).selectOption('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await button(page, 'Import').click()
    await modal(page)
      .locator('input[type=file]')
      .setInputFiles({
        name: 'synthetic_sept_2025.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: createSyntheticMultiSheetWorkbook(),
      })
    await expect(modal(page)).toContainText(
      'Imported worksheet "Current Terms Sept 2025" (2 hidden sheets skipped).',
    )
    await capture(page, browserName, 'import-preview-dark-desktop')
    await page.setViewportSize({ width: 390, height: 844 })
    await capture(page, browserName, 'import-preview-dark-mobile')
    await page.setViewportSize({ width: 1360, height: 900 })
    await button(modal(page), 'Close').click()
    await expect(modal(page)).toHaveCount(0)
  }

  // Verify exact PostgreSQL persistence
  const rows = (
    await c.query(
      'select source, target, part_of_speech, notes from public.glossary_entries where account_id = $1 and archived_at is null order by source',
      [accountId],
    )
  ).rows
  expect(rows).toEqual([
    {
      source: 'Beam Alignment',
      target: 'Işın Hizalama',
      part_of_speech: 'noun',
      notes: 'Standard workflow',
    },
    {
      source: 'Calibration Frame',
      target: 'Kalibrasyon Çerçevesi',
      part_of_speech: 'noun',
      notes: 'Alignment reference\nTürkçe · Αθήνα · مرحبا',
    },
  ])

  expect(errors).toEqual([])
})
