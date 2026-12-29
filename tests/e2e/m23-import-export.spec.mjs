import { test, expect } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as X from 'xlsx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { colleague } from '../postgres.mjs'
import {
  applyLanguagePair,
  button,
  db,
  expectBatchResponse,
  field,
  login,
  modal,
  registerDatabase,
} from './harness.mjs'

registerDatabase()

const previewDir =
  process.env.UG_CAPTURE_M23 === '1'
    ? resolve(process.cwd(), '../v2_planning/m23_export_previews')
    : null

function createExternalExcelBytes() {
  const book = X.utils.book_new()
  const ws = X.utils.aoa_to_sheet([
    ['Term ID', 'en-US', 'tr-TR', 'POS', 'Domain', 'Comment', 'Status'],
    [
      'EX-1',
      'Deploy',
      'Dağıt',
      'Verb',
      'UI & Navigation',
      'See https://docs.example.test/ui\nMultiline Türkçe · Αθήνα',
      'OK',
    ],
    ['EX-2', '15" screen', '15" ekran', 'n.', '', 'Literal quote in Excel cell', 'OK'],
  ])
  ws['!autofilter'] = { ref: 'A1:G3' }
  ws.F2.l = { Target: 'https://docs.example.test/ui' }
  X.utils.book_append_sheet(book, ws, 'ClientGlossary')
  X.utils.book_append_sheet(
    book,
    X.utils.aoa_to_sheet([['Instructions'], ['Ignore this tab']]),
    'Instructions',
  )

  const base = new Uint8Array(X.write(book, { bookType: 'xlsx', type: 'array', bookSST: true }))
  const files = unzipSync(base)
  files['xl/worksheets/sheet1.xml'] = strToU8(
    strFromU8(files['xl/worksheets/sheet1.xml'])
      .replace(/<dimension ref="[^"]+"\/>/, '<dimension ref="A1:XFD1048576"/>')
      .replace(
        '</worksheet>',
        '<dataValidations count="1"><dataValidation type="list" sqref="D2:D50"><formula1>"Noun,Verb"</formula1></dataValidation></dataValidations></worksheet>',
      ),
  )
  files['xl/printerSettings/printerSettings1.bin'] = new Uint8Array([1, 2, 3])
  files['docProps/thumbnail.jpeg'] = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
  return Buffer.from(zipSync(files, { level: 6 }))
}

test('M2.3: real-world external Excel & Xbench TXT imports plus V2 multilingual export/reimport round trips', async ({
  page,
  browserName,
}) => {
  test.setTimeout(120000)
  const c = await db.connect(colleague)
  const add = async (kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await add('account', {
    name: 'Acme Localization',
    notes: 'Follow client terminology first. Türkçe · Ελληνικά · العربية.',
  })
  const studioId = await add('product', {
    accountId,
    name: 'Studio',
    notes: 'Web workspace product guidance.',
  })
  const catUi = await add('category', { name: 'UI & Navigation', notes: 'UI labels' })

  await login(page, colleague)
  await field(page, 'Account').selectOption(accountId)

  // 1. Real-world external Excel (.xlsx) through actual browser Web Worker
  await button(page, 'Import').click()
  const picker = modal(page).locator('input[type=file]')
  await picker.setInputFiles({
    name: 'client_glossary_excel.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: createExternalExcelBytes(),
  })
  await expect(modal(page)).toContainText('Imported worksheet "ClientGlossary"')
  await expect(modal(page)).toContainText('2 rows · 0 errors')
  await expect(modal(page).locator('.preview')).toContainText('UI & Navigation')
  await button(modal(page), 'Confirm import (2)').click()
  await expect(modal(page)).toHaveCount(0)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(2)

  // 2. Real-world headerless Xbench .txt with literal quotes, BOM, CRLF and ragged optional column
  await button(page, 'Import').click()
  const xbenchTxt = Buffer.from(
    '\uFEFFClick "Save"\t"Kaydet" düğmesine tıklayın\tKeep literal quotes · Αθήνα\r\n' +
      'Settings\tAyarlar\r\n',
    'utf8',
  )
  await picker.setInputFiles({
    name: 'xbench_glossary.txt',
    mimeType: 'text/plain',
    buffer: xbenchTxt,
  })
  await expect(modal(page)).toContainText('2 rows · 0 errors')
  await expect(
    modal(page).getByRole('checkbox', { name: 'Uploaded file: first row has headings' }),
  ).not.toBeChecked()
  await expect(modal(page).locator('.preview')).toContainText('"Kaydet" düğmesine tıklayın')
  await button(modal(page), 'Confirm import (2)').click()
  await expect(modal(page)).toHaveCount(0)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(4)

  // Add rich V2 multilingual terms (homographs + bilingual/target-only examples + Studio product + Arabic/Greek sample)
  await add('term', {
    accountId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kaydet',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Click "Save" before closing the project.',
        target: 'Projeyi kapatmadan önce "Kaydet" düğmesine tıklayın.',
      },
      {
        mode: 'target_only',
        target: 'Tüm değişiklikler kaydedildi.',
      },
    ],
    notes: 'Authoritative customer CTA verb. Do not substitute with "Sakla".',
  })
  await add('term', {
    accountId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kayıt',
    partOfSpeech: 'noun',
    provenance: 'user_contribution',
    examples: [
      {
        mode: 'bilingual',
        source: 'Restore the previous save.',
        target: 'Önceki kaydı geri yükleyin.',
      },
    ],
    notes: 'Noun homograph coexisting with Save (Verb).',
  })
  await add('term', {
    accountId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'ar-SA',
    source: 'Publish',
    target: 'نشر',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Publish the updated glossary to Athens (Αθήνα) and Istanbul (İstanbul) teams.',
        target: 'انشر المسرد المحدث لفرق أثينا وإسطنبول.',
      },
      {
        mode: 'target_only',
        target: 'تم نشر المصطلحات المعتمدة بنجاح.',
      },
    ],
    notes: 'RTL Arabic + Greek/Turkish multilingual sample.',
  })
  await add('term', {
    accountId,
    productId: null,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'el-GR',
    source: 'Workspace',
    target: 'Χώρος εργασίας',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Switch to another workspace from the account menu.',
        target: 'Μεταβείτε σε άλλον χώρο εργασίας από το μενού λογαριασμού.',
      },
    ],
    notes: 'Greek localization sample.',
  })

  await button(page, 'Refresh glossary').click()
  await expect(page.locator('tbody tr.term-row')).toHaveCount(6)

  // Verify literal quotes & V2 metadata stored verbatim in PostgreSQL
  const stored = (
    await c.query(
      'select source, target, part_of_speech, notes from public.glossary_entries where account_id = $1 and target_locale = $2 and archived_at is null',
      [accountId, 'tr-TR'],
    )
  ).rows
  expect(stored).toContainEqual({
    source: 'Click "Save"',
    target: '"Kaydet" düğmesine tıklayın',
    part_of_speech: null,
    notes: 'Keep literal quotes · Αθήνα',
  })

  // 3. Export all V2 formats for en-US -> tr-TR and verify TBX disclosure & real browser XML/TBX/JSON/MD/XLSX round-trips
  await button(page, 'Export').click()
  await modal(page).getByLabel('Format').selectOption('tbx')
  await expect(modal(page)).toContainText('partially lossy')

  const exported = {}
  for (const ext of ['md', 'xlsx', 'json', 'xml', 'tbx', 'html', 'pdf', 'txt', 'csv']) {
    await modal(page).getByLabel('Format').selectOption(ext)
    const dl = page.waitForEvent('download')
    await button(modal(page), 'Download .' + ext).click()
    const path = await (await dl).path()
    exported[ext] = await readFile(path)
  }
  await button(modal(page), 'Close').click()

  const mdText = exported.md.toString('utf8')
  expect(mdText).toContain('## Account-wide (All products)')
  expect(mdText).toContain('## Product: Studio')
  expect(mdText).toContain('| Save | Verb | Kaydet | UI &amp; Navigation | Customer glossary |')
  expect(mdText).toContain('"Kaydet" düğmesine tıklayın')
  expect(mdText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)

  // Re-import exported V2 XML, TBX, JSON, XLSX, MD through real browser parsers (verifying zero structural errors & duplicate detection)
  await button(page, 'Import').click()
  for (const ext of ['xml', 'tbx', 'json', 'xlsx', 'md', 'txt', 'csv']) {
    await picker.setInputFiles({
      name: 'roundtrip.' + ext,
      mimeType: 'application/octet-stream',
      buffer: exported[ext],
    })
    await expect(modal(page).locator('.preview'), ext + ' preview').toContainText('Duplicate in this scope')
    await expect(modal(page).locator('.preview')).toContainText('Kaydet')
  }
  await button(modal(page), 'Close').click()

  // Optional multilingual preview capture for M2.3 acceptance evidence (EN/TR, EN/AR RTL, EN/EL)
  if (previewDir && browserName === 'chromium') {
    await mkdir(previewDir, { recursive: true })
    for (const [ext, buf] of Object.entries(exported)) {
      await writeFile(resolve(previewDir, `en-US_tr-TR_preview.${ext}`), buf)
    }
    for (const targetLocale of ['ar-SA', 'el-GR']) {
      // Fresh page resets Chromium's per-document 10-download rate limit
      const extraPage = await page.context().newPage()
      try {
        await login(extraPage, colleague)
        await field(extraPage, 'Account').selectOption(accountId)
        await extraPage.getByTitle('Change languages').click()
        await field(extraPage, 'Target locale').fill(targetLocale)
        await applyLanguagePair(extraPage, `en-US->${targetLocale}`)
        await expect(extraPage.locator('tbody tr.term-row')).toHaveCount(1)
        await button(extraPage, 'Export').click()
        for (const ext of ['md', 'html', 'pdf', 'xlsx', 'tbx', 'json']) {
          await modal(extraPage).getByLabel('Format').selectOption(ext)
          const dl = extraPage.waitForEvent('download')
          await button(modal(extraPage), 'Download .' + ext).click()
          const buf = await readFile(await (await dl).path())
          await writeFile(resolve(previewDir, `en-US_${targetLocale}_preview.${ext}`), buf)
        }
        await button(modal(extraPage), 'Close').click()
      } finally {
        await extraPage.close()
      }
    }
  }
})

test('M2.3: large multi-batch import (2,200 rows) validates upfront, cancels cleanly mid-way, and safely resumes without duplicates', async ({
  page,
}) => {
  test.setTimeout(120000)
  const c = await db.connect(colleague)
  const add = async (kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await add('account', { name: 'Large Import Co', notes: '' })
  await login(page, colleague)
  await field(page, 'Account').selectOption(accountId)

  // Build 2,200-row external Xbench TXT (9 batches: 8*250 + 200) with literal quotes
  // AND a noted alternative on row 1 paired with its blank-note base on row 2,200 (cross-batch!).
  const lines = ['CrossBatch\tAlternatif\tContext note for alternative']
  for (let i = 1; i < 2199; i++) {
    lines.push(`Term "${i}"\t"Terim" ${i}\t${i % 4 === 0 ? 'Note ' + i : ''}`)
  }
  lines.push('CrossBatch\tTemel\t')
  const txtBuffer = Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8')

  await button(page, 'Import').click()
  const picker = modal(page).locator('input[type=file]')
  await picker.setInputFiles({
    name: 'large_xbench_2200.txt',
    mimeType: 'text/plain',
    buffer: txtBuffer,
  })

  // Upfront validation across all 2,200 rows + responsive windowed preview (100 DOM rows, not 2,200!)
  await expect(modal(page)).toContainText('Preview · 2200 rows · 0 errors · 1 warnings')
  await expect(modal(page)).toContainText('9 bounded batches')
  await expect(modal(page).locator('.preview > div')).toHaveCount(101) // 1 header + 100 windowed rows
  await modal(page).getByRole('button', { name: 'Warnings (1)' }).click()
  await expect(modal(page).locator('.preview')).toContainText('CrossBatch')
  await modal(page).getByRole('button', { name: 'All (2200)' }).click()

  // Review cross-batch contextual alternative upfront
  await modal(page).getByRole('checkbox', { name: /reviewed/ }).check()

  // Intercept Batch 2 to pause briefly so user can click "Stop after current batch" mid-import,
  // and intercept Batch 3 (after resume) to commit on server then return 502 (ambiguous timeout!)
  let batchCalls = 0
  let releaseBatch2
  const batch2Reached = new Promise((r) => {
    releaseBatch2 = r
  })
  let holdBatch2
  const batch2Gate = new Promise((r) => {
    holdBatch2 = r
  })

  await page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
    batchCalls++
    if (batchCalls === 2) {
      releaseBatch2()
      await batch2Gate
      return route.fallback()
    }
    if (batchCalls === 3) {
      // Ambiguous network failure: actually commit Batch 3 in DB, then return 502 to browser!
      const body = route.request().postDataJSON()
      await c.query("select glossary_batch_v2($1,$2,$3)", [
        body.op,
        body.context,
        JSON.stringify(body.items),
      ])
      return route.fulfill({
        status: 502,
        json: { code: '502', message: 'Simulated gateway drop after commit' },
      })
    }
    return route.fallback()
  })

  await button(modal(page), 'Confirm import (2200)').click()
  await batch2Reached
  await button(modal(page), 'Stop after current batch').click()
  await expectBatchResponse(page, 200, holdBatch2)

  async function expectCommitted(count) {
    const { rows } = await c.query(
      `select count(*)::int entries, count(distinct (source, target))::int distinct_terms,
         (select count(*)::int from public.entry_history h
          join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1) history
       from public.glossary_entries where account_id = $1 and archived_at is null`,
      [accountId],
    )
    expect(rows[0]).toEqual({ entries: count, distinct_terms: count, history: count })
  }

  // Verify clean partial cancellation after Batch 2 (500 saved, 1,700 remaining)
  await expect(modal(page)).toContainText('Import stopped')
  await expect(modal(page)).toContainText('Saved: 500 of 2,200')
  await expect(modal(page)).toContainText('Remaining: 1,700')
  expect(batchCalls).toBe(2)
  await expectCommitted(500)

  // Resume remaining -> Batch 3 commits on server but drops response (502) -> partial error reported
  await expectBatchResponse(page, 502, () => button(modal(page), 'Resume remaining (1,700)').click())
  await expect(modal(page)).toContainText('Import interrupted')
  await expect(modal(page)).toContainText('Batch 1 of 7 failed')
  expect(batchCalls).toBe(3)
  await expectCommitted(750)

  // Second Resume reconciles against fresh snapshot: automatically skips all 750 already-saved rows
  // (including ambiguous Batch 3!) and commits the final 1,450 rows with ZERO duplicates!
  await button(modal(page), 'Resume remaining (1,700)').click()
  await expect(modal(page)).toHaveCount(0, { timeout: 30000 })

  expect(batchCalls).toBe(9)
  await expectCommitted(2200)
  await expect(page.locator('.totals')).toContainText('100 of 2200 terms')
})

test('M2.3: explicit invalid-row exclusion distinguishes missing source/target, exports rejected CSV, revalidates conflicts, and imports valid entries', async ({
  page,
}) => {
  test.setTimeout(90000)
  const c = await db.connect(colleague)
  const add = async (kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id
  const accountId = await add('account', { name: 'Partial Valid Co', notes: '' })
  await login(page, colleague)
  await field(page, 'Account').selectOption(accountId)

  const mixedTxt = Buffer.from(
    '\uFEFF' +
      'Source\tTarget\tNotes\r\n' +
      'Save\tKaydet\tPrimary CTA\r\n' +
      '\tEksik kaynak\tRow 2 missing source\r\n' +
      'Missing target\t\tRow 3 missing target\r\n' +
      '   \t   \tRow 4 both missing\r\n' +
      'Save\tSakla\tAlternative verb\r\n' +
      '=SUM(A1)\t\tFormula-like rejected row\r\n' +
      'Deploy\tDağıt\tClean valid term\r\n',
    'utf8',
  )

  await button(page, 'Import').click()
  await modal(page)
    .locator('input[type=file]')
    .setInputFiles({ name: 'mixed_client.txt', mimeType: 'text/plain', buffer: mixedTxt })

  // Strict default: invalid rows block import and are never silently skipped
  await expect(modal(page).locator('.import-counts')).toContainText('Valid: 3')
  await expect(modal(page).locator('.import-counts')).toContainText('Invalid: 4')
  await expect(modal(page).locator('.import-counts')).toContainText('Skipped: 0')
  await expect(button(modal(page), 'Confirm import (7)')).toBeDisabled()

  // Distinct missing Source vs Target errors visible via Errors filter
  await modal(page).getByRole('button', { name: 'Errors (4)' }).click()
  await expect(modal(page).locator('.preview')).toContainText('Source is required')
  await expect(modal(page).locator('.preview')).toContainText('Target is required')
  await expect(modal(page).locator('.preview')).toContainText('Source and target are required')

  // Download rejected rows CSV with original row numbers, original values, reasons, and formula guard
  const dl = page.waitForEvent('download')
  await button(modal(page), 'Download rejected rows (.csv)').click()
  const rejectedFile = await dl
  expect(rejectedFile.suggestedFilename()).toMatch(/^rejected_glossary_rows_.*\.csv$/)
  const rejectedCsv = await readFile(await rejectedFile.path(), 'utf8')
  expect(rejectedCsv.startsWith('\uFEFF')).toBe(true)
  expect(rejectedCsv).toContain('"Original row","Rejection reason","Source","Target","Notes"')
  expect(rejectedCsv).toContain('"2","Source is required","","Eksik kaynak","Row 2 missing source"')
  expect(rejectedCsv).toContain('"3","Target is required","Missing target","","Row 3 missing target"')
  expect(rejectedCsv).toContain('"4","Source and target are required","   ","   ","Row 4 both missing"')
  expect(rejectedCsv).toContain('"6","Target is required","\'=SUM(A1)","","Formula-like rejected row"')

  // Explicitly opt in to exclude invalid rows -> revalidates remaining 3 valid entries & enforces conflict review
  await modal(page)
    .getByRole('checkbox', { name: /Exclude 4 invalid rows and import 3 valid entries/ })
    .check()
  await expect(modal(page).locator('.import-counts')).toContainText('Skipped: 4')
  await expect(modal(page)).toContainText('Revalidated 3 remaining valid entries')
  const importValidBtn = button(modal(page), 'Import valid entries (3)')
  await expect(importValidBtn).toBeDisabled() // Contextual conflict between Save->Kaydet and Save->Sakla still requires review!

  await modal(page).getByRole('checkbox', { name: /reviewed/ }).check()
  await expect(importValidBtn).toBeEnabled()
  await importValidBtn.click()
  await expect(modal(page)).toHaveCount(0)

  // Verify PostgreSQL committed ONLY the 3 valid entries and zero invalid/blank rows
  const rows = (
    await c.query(
      'select source, target, notes from public.glossary_entries where account_id = $1 and archived_at is null order by source, target',
      [accountId],
    )
  ).rows
  expect(rows).toEqual([
    { source: 'Deploy', target: 'Dağıt', notes: 'Clean valid term' },
    { source: 'Save', target: 'Kaydet', notes: 'Primary CTA' },
    { source: 'Save', target: 'Sakla', notes: 'Alternative verb' },
  ])
})
