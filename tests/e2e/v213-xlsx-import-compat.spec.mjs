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
    ['en_US', 'tr_TR', 'Part of Speech', 'definition', 'remarks'],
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

test('V2.1.3: XLSX import strips unreferenced [trash]/0000.dat, skips hidden sheets, imports intended visible sheet, and blocks unsafe/all-hidden workbooks', async ({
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
    buffer: createSyntheticMultiSheetWorkbook({ includeTrash: true, allHidden: true }),
  })
  await expect(dialog.getByRole('alert')).toContainText('Workbook contains only hidden worksheets')

  // 2. Referenced [trash]/0000.dat must fail closed
  await picker.setInputFiles({
    name: 'referenced_trash_attack.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook({ includeTrash: true, referenceTrashInRels: true }),
  })
  await expect(dialog.getByRole('alert')).toContainText('discarded package content')

  // 3. Valid workbook with unreferenced [trash]/0000.dat + hidden sheet 1 + visible sheet 2 + veryHidden sheet 3
  await picker.setInputFiles({
    name: 'synthetic_sept_2025.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createSyntheticMultiSheetWorkbook({ includeTrash: true }),
  })

  await expect(dialog).toContainText('Imported worksheet "Current Terms Sept 2025" (2 hidden sheets skipped).')
  await expect(dialog).toContainText('3 rows · 1 errors')
  await expect(dialog.locator('.preview')).toContainText('Calibration Frame')
  await expect(dialog.locator('.preview')).toContainText('Kalibrasyon Çerçevesi')
  await expect(dialog.locator('.preview')).toContainText('Target is required')
  await expect(dialog.locator('.preview')).not.toContainText('Obsolete Alpha')
  await expect(dialog.locator('.preview')).not.toContainText('DNT-01')

  // Capture sanitized Light/Dark responsive screenshots when requested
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
        buffer: createSyntheticMultiSheetWorkbook({ includeTrash: true }),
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
