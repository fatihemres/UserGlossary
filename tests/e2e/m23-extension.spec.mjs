import { test, expect } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { colleague, member } from '../postgres.mjs'
import { db, registerDatabase, login, button, field, modal } from './harness.mjs'

registerDatabase()

const shotDir =
  process.env.UG_CAPTURE_M23_EXT === '1'
    ? resolve(process.cwd(), '../v2_planning/m23_ext_screenshots')
    : null

async function capture(page, browserName, name) {
  if (!shotDir || browserName !== 'chromium') return
  await mkdir(shotDir, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: resolve(shotDir, name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

test('M2.3 Ext: customer glossary merge, ambiguous review, auto-categories, per-row V2 provenance, two-column accordion & Account > Product > Language pair hierarchy', async ({
  page,
  browserName,
}) => {
  test.setTimeout(120000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  const cMember = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const add = async (client, kind, item) =>
    (await client.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctId = await add(cMember, 'account', { name: 'Global Localization' })
  const studioId = await add(cMember, 'product', { accountId: acctId, name: 'Studio' })
  const mobileId = await add(cMember, 'product', { accountId: acctId, name: 'Mobile' })
  const catUi = await add(cMember, 'category', { name: 'UI & Navigation', notes: '' })
  const catArch = await add(cMember, 'category', { name: 'Legacy Hardware', notes: '' })
  await cMember.query("select glossary_write_v2('category','archive',$1)", [
    { id: catArch, revision: 1 },
  ])

  // Seed existing Customer Glossary terms (including homographs, untouched absent term, and a User Glossary term)
  const custBillingId = await add(cMember, 'term', {
    accountId: acctId,
    productId: null,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Billing cycle',
    target: 'Fatura dönemi',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Changes apply on the next billing cycle.',
        target: 'Değişiklikler sonraki fatura döneminde geçerli olur.',
      },
      {
        mode: 'target_only',
        target: 'Fatura dönemi her ayın ilk günü başlar.\nİkinci satır — مرحبا بالعالم',
      },
    ],
    notes: 'Preserved customer note.',
  })
  const custApiId = await add(cMember, 'term', {
    accountId: acctId,
    productId: null,
    categoryId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'API',
    target: 'API',
    partOfSpeech: 'abbreviation',
    provenance: 'customer_glossary',
    notes: 'Unchanged',
  })
  const custAbsentId = await add(cMember, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'KeepMe',
    target: 'BeniKoru',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Absent from update file',
  })
  const custSaveVerbId = await add(cMember, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kaydet',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'CTA verb',
  })
  await add(cMember, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kayıt',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Noun homograph',
  })
  const userDeployId = await add(cColleague, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Dağıt',
    partOfSpeech: 'verb',
    provenance: 'user_contribution',
    examples: [
      {
        mode: 'bilingual',
        source: 'Click Deploy to publish.',
        target: 'Yayımlamak için Dağıt düğmesine tıklayın.',
      },
      {
        mode: 'target_only',
        target: 'Dağıtım tamamlandı.\nYeni sürüm yayında.',
      },
    ],
    notes: 'User-contributed entry must never be overwritten.',
  })

  // Seed multilingual pairs on the SAME account & product (ar-SA, el-GR) + All in de-DE
  await add(cMember, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'ar-SA',
    source: 'Publish',
    target: 'نشر',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Arabic Studio term',
  })
  await add(cMember, 'term', {
    accountId: acctId,
    productId: studioId,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'el-GR',
    source: 'Workspace',
    target: 'Χώρος εργασίας',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Greek Studio term',
  })
  await add(cMember, 'term', {
    accountId: acctId,
    productId: null,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'de-DE',
    source: 'Settings',
    target: 'Einstellungen',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Account-wide German All entry',
  })

  await login(page, colleague)
  await page.setViewportSize({ width: 1280, height: 900 })
  await field(page, 'Account').selectOption(acctId)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(6)

  // 1. Inspect Add Term & Edit Term segmented provenance control screenshots
  await button(page, 'Add term').click()
  await expect(modal(page).getByRole('radio', { name: 'User Glossary', exact: true })).toBeChecked()
  await capture(page, browserName, '01-add-term-segmented-light')
  await button(modal(page), 'Cancel').click()

  const billingRow = page.locator('tbody tr.term-row').filter({ hasText: 'Billing cycle' })
  await billingRow.getByTitle('Edit term').click()
  await expect(
    modal(page).getByRole('radio', { name: 'Customer Glossary', exact: true }),
  ).toBeChecked()
  await capture(page, browserName, '02-edit-term-segmented-light')
  await button(modal(page), 'Cancel').click()

  // 2. Inspect redesigned two-column expanded accordion (Desktop Light, Dark, and Narrow stacked)
  await billingRow.click()
  const deployRow = page.locator('tbody tr.term-row').filter({ hasText: 'Deploy' })
  await deployRow.click()
  await expect(page.locator('tbody tr.details-row')).toHaveCount(2)

  // Verify strict two-column layout on desktop (left meta column strictly left of right examples column)
  const firstDetails = page.locator('.term-details').first()
  const [metaBox, exBox] = await Promise.all([
    firstDetails.locator('.detail-meta-col').boundingBox(),
    firstDetails.locator('.detail-examples-col').boundingBox(),
  ])
  expect(metaBox.x + metaBox.width).toBeLessThanOrEqual(exBox.x + 2)
  expect(Math.abs(metaBox.y - exBox.y)).toBeLessThan(8)
  await expect(firstDetails.locator('.detail-examples-col .detail-example-card')).toHaveCount(2)
  await expect(firstDetails.locator('.detail-examples-col')).toContainText('Target only')
  await capture(page, browserName, '03-accordion-two-column-light')

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await capture(page, browserName, '04-accordion-two-column-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  // Narrow viewport stacks left & right columns vertically with zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 })
  const [narrowMetaBox, narrowExBox] = await Promise.all([
    firstDetails.locator('.detail-meta-col').boundingBox(),
    firstDetails.locator('.detail-examples-col').boundingBox(),
  ])
  expect(narrowMetaBox.y + narrowMetaBox.height).toBeLessThanOrEqual(narrowExBox.y + 4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391)
  await capture(page, browserName, '05-accordion-stacked-narrow-390')
  await page.setViewportSize({ width: 1280, height: 900 })
  await billingRow.click()
  await deployRow.click()

  // 3. Account -> Product -> Language pair hierarchy & multilingual isolation
  await field(page, 'Product').selectOption(studioId)
  const pairSelect = field(page, 'Language pair')
  // Studio sees tr-TR, ar-SA, el-GR, de-DE (inherited All)
  await expect(pairSelect.locator('option')).toContainText([
    'en-US → ar-SA',
    'en-US → de-DE (All)',
    'en-US → el-GR',
    'en-US → tr-TR',
  ])
  // Switch to el-GR -> strictly isolated to Greek Studio term
  await pairSelect.selectOption('en-US->el-GR')
  await expect(page.locator('tbody tr.term-row')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Χώρος εργασίας')

  // Switch to de-DE -> shows account-wide All German term only, never Turkish terms
  await pairSelect.selectOption('en-US->de-DE')
  await expect(page.locator('tbody tr.term-row')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Einstellungen')

  // Select Mobile product -> add a new en-US -> de-DE language pair specifically on Mobile without duplicating product
  await field(page, 'Product').selectOption(mobileId)
  await page.getByTitle('Change languages').click()
  await expect(modal(page)).toContainText('Global Localization › Mobile')
  await capture(page, browserName, '06-language-pair-hierarchy-light')
  await modal(page).getByRole('button', { name: 'en-US → de-DE' }).last().click()
  await button(modal(page), 'Apply').click()
  await expect(modal(page)).toHaveCount(0)
  await expect(pairSelect).toHaveValue('en-US->de-DE')
  // Verify Account & Product were NOT duplicated in DB
  expect(
    (await cMember.query('select count(*)::int n from public.products where account_id=$1', [acctId]))
      .rows[0].n,
  ).toBe(2)

  // Switch back to All products + en-US -> tr-TR for Customer Glossary Merge test
  await field(page, 'Product').selectOption('')
  await pairSelect.selectOption('en-US->tr-TR')
  await expect(page.locator('tbody tr.term-row')).toHaveCount(6)

  // 4. Customer Glossary Update / Merge + Auto-Categories + Ambiguous Review + Invalid Exclusion
  const customerUpdateTxt = Buffer.from(
    '\uFEFF' +
      'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\r\n' +
      // Update existing Billing cycle (omits Category/POS/Notes/Examples -> preserves all existing metadata!)
      'Billing cycle\tFaturalama dönemi\tAll\t\t\t\r\n' +
      // Unchanged API
      'API\tAPI\tAll\tGeneral\tAbbreviation\tUnchanged\r\n' +
      // New term with brand new category (plus normalized duplicate at row 4)
      'Zero trust\tSıfır güven\tStudio\tCloud Security\tNoun\tNew customer term\r\n' +
      'Audit trail\tDenetim izi\tStudio\t  cloud security \tNoun\tSame new category\r\n' +
      // Invalid missing target referencing GhostCat (GhostCat MUST NOT be proposed/created!)
      'MissingTarget\t\tAll\tGhostCat\tNoun\tInvalid row\r\n' +
      // Archived category Legacy Hardware (MUST fail, never silently reactivate)
      'Modem\tModem\tAll\tlegacy hardware\tNoun\tArchived category\r\n' +
      // Attempt matching existing User Glossary term Deploy (blocked, never overwritten!)
      'Deploy\tDağıt\tStudio\tUI & Navigation\tVerb\tUser-contributed entry must never be overwritten.\r\n' +
      // Ambiguous homograph Save without POS (requires explicit resolution!)
      'Save\tKaydetmek\tStudio\t\t\t\r\n',
    'utf8',
  )

  await button(page, 'Import').click()
  const dlg = modal(page)
  await dlg.getByRole('radio', { name: 'Customer Glossary', exact: true }).check({ force: true })
  await expect(
    dlg.getByRole('radio', { name: 'Update existing & add new (Merge)' }),
  ).toBeChecked()

  await dlg.locator('input[type=file]').setInputFiles({
    name: 'customer_update_q4.txt',
    mimeType: 'text/plain',
    buffer: customerUpdateTxt,
  })

  // Verify Added, Updated, Unchanged, Conflicts, Invalid counts and Before -> After diff
  await expect(dlg.locator('.import-counts')).toContainText('Added: 2')
  await expect(dlg.locator('.import-counts')).toContainText('Updated: 1')
  await expect(dlg.locator('.import-counts')).toContainText('Unchanged: 1')
  await expect(dlg.locator('.import-counts')).toContainText('Conflicts: 1')
  await expect(dlg.locator('.import-counts')).toContainText('Invalid: 3')
  await expect(dlg.locator('.diff-list')).toContainText('Fatura dönemi')
  await expect(dlg.locator('.diff-list')).toContainText('Faturalama dönemi')

  // Verify proposed categories lists ONLY Cloud Security (2), NOT GhostCat or Legacy Hardware
  await expect(dlg.locator('.new-categories-panel')).toContainText('Cloud Security (2)')
  await expect(dlg.locator('.new-categories-panel')).not.toContainText('GhostCat')
  await expect(dlg.locator('.new-categories-panel')).not.toContainText('Legacy Hardware')

  await capture(page, browserName, '07-customer-merge-preview-light')
  await dlg.locator('.import-counts').scrollIntoViewIfNeeded()
  await capture(page, browserName, '08-customer-merge-diffs-and-categories-light')

  // Commit must remain blocked while ambiguous match, invalid rows, and new-category approval are pending
  await expect(button(dlg, 'Confirm import (3)')).toBeDisabled()

  // Download rejected CSV and verify it captures the 3 invalid rows
  const rejDl = page.waitForEvent('download')
  await button(dlg, 'Download rejected rows (.csv)').click()
  const rejCsv = await readFile(await (await rejDl).path(), 'utf8')
  expect(rejCsv).toContain('Target is required')
  expect(rejCsv).toContain('archived')
  expect(rejCsv).toContain('User Glossary')

  // Explicitly resolve ambiguous row 8 -> Update Save (Verb)
  await dlg
    .getByRole('combobox', { name: 'Resolve ambiguous match for row 8' })
    .selectOption('update:' + custSaveVerbId)
  await expect(dlg.locator('.import-counts')).toContainText('Updated: 2')
  await expect(dlg.locator('.import-counts')).toContainText('Conflicts: 0')

  // Exclude 3 invalid rows and approve creating the 1 proposed category
  await dlg.getByRole('checkbox', { name: /Exclude 3 invalid rows/ }).check()
  const importBtn = button(dlg, 'Import valid entries (4)')
  await expect(importBtn).toBeDisabled() // Still requires explicit approval of new category!
  await dlg.getByRole('checkbox', { name: 'Create 1 new category during import' }).check()
  await expect(importBtn).toBeEnabled()
  await importBtn.click()
  await expect(dlg).toHaveCount(0)

  // Verify exact PostgreSQL final state
  const afterEntries = (
    await cMember.query(
      `select id, source, target, category_id, part_of_speech, provenance, examples, notes, revision, created_by, updated_by
       from public.glossary_entries
       where account_id=$1 and target_locale='tr-TR' and archived_at is null`,
      [acctId],
    )
  ).rows
  expect(afterEntries).toHaveLength(8) // 6 original + 2 added (Zero trust, Audit trail)

  const billingAfter = afterEntries.find((e) => e.id === custBillingId)
  expect(billingAfter.target).toBe('Faturalama dönemi')
  expect(billingAfter.category_id).toBe(catUi) // Preserved!
  expect(billingAfter.part_of_speech).toBe('noun') // Preserved!
  expect(billingAfter.examples).toHaveLength(2) // Preserved!
  expect(billingAfter.notes).toBe('Preserved customer note.') // Preserved!
  expect(billingAfter.revision).toBe(2)
  expect(billingAfter.created_by).toBe(member) // Immutable creator preserved!
  expect(billingAfter.updated_by).toBe(colleague)

  expect(afterEntries.find((e) => e.id === custApiId).revision).toBe(1) // Unchanged untouched!
  expect(afterEntries.find((e) => e.id === custAbsentId).revision).toBe(1) // Absent never deleted!
  expect(afterEntries.find((e) => e.id === custSaveVerbId).target).toBe('Kaydetmek')
  expect(afterEntries.find((e) => e.id === userDeployId).target).toBe('Dağıt') // User Glossary untouched!

  const catsAfter = (
    await cMember.query('select name, archived_at from public.categories order by name')
  ).rows
  expect(catsAfter.some((c) => c.name === 'Cloud Security' && c.archived_at === null)).toBe(true)
  expect(catsAfter.some((c) => c.name === 'GhostCat')).toBe(false)
  expect(catsAfter.some((c) => c.name === 'Legacy Hardware' && c.archived_at !== null)).toBe(true)

  // 5. Re-importing clean updated customer file produces 0 Added, 0 Updated, all Unchanged (zero duplicates/updates)
  const cleanReimport = Buffer.from(
    '\uFEFF' +
      'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\r\n' +
      'Billing cycle\tFaturalama dönemi\tAll\t\t\t\r\n' +
      'API\tAPI\tAll\tGeneral\tAbbreviation\tUnchanged\r\n' +
      'Zero trust\tSıfır güven\tStudio\tCloud Security\tNoun\tNew customer term\r\n' +
      'Audit trail\tDenetim izi\tStudio\tcloud security\tNoun\tSame new category\r\n',
    'utf8',
  )
  await button(page, 'Import').click()
  await modal(page).getByRole('radio', { name: 'Customer Glossary', exact: true }).check({ force: true })
  await modal(page).locator('input[type=file]').setInputFiles({
    name: 'customer_update_reimport.txt',
    mimeType: 'text/plain',
    buffer: cleanReimport,
  })
  await expect(modal(page).locator('.import-counts')).toContainText('Added: 0')
  await expect(modal(page).locator('.import-counts')).toContainText('Updated: 0')
  await expect(modal(page).locator('.import-counts')).toContainText('Unchanged: 4')
  await expect(modal(page)).toContainText('No changes to import.')
  await expect(button(modal(page), 'Confirm import (0)')).toBeDisabled()
  await button(modal(page), 'Cancel').click()

  // 6. Native V2 file preserves per-row provenance (mixed Customer + User + legacy null)
  const nativeV2Json = Buffer.from(
    JSON.stringify({
      format: 'User Glossary 2',
      entries: [
        {
          source: 'NativeCust',
          target: 'YerelMüşteri',
          product: 'All',
          category: 'General',
          partOfSpeech: 'noun',
          provenance: 'customer_glossary',
          examples: [],
          notes: '',
          account: 'Global Localization',
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
        },
        {
          source: 'NativeUser',
          target: 'YerelKullanıcı',
          product: 'All',
          category: 'General',
          partOfSpeech: 'noun',
          provenance: 'user_contribution',
          examples: [],
          notes: '',
          account: 'Global Localization',
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
        },
        {
          source: 'NativeLegacy',
          target: 'YerelEski',
          product: 'All',
          category: 'General',
          partOfSpeech: null,
          provenance: null,
          examples: [],
          notes: '',
          account: 'Global Localization',
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
        },
      ],
    }),
    'utf8',
  )
  await button(page, 'Import').click()
  await expect(modal(page).getByRole('radio', { name: 'User Glossary', exact: true })).toBeChecked()
  await modal(page).locator('input[type=file]').setInputFiles({
    name: 'native_v2_mixed.json',
    mimeType: 'application/json',
    buffer: nativeV2Json,
  })
  await expect(
    modal(page).getByRole('checkbox', { name: 'Preserve per-row provenance from file' }),
  ).toBeChecked()
  await button(modal(page), 'Confirm import (3)').click()
  await expect(modal(page)).toHaveCount(0)

  const nativeStored = (
    await cMember.query(
      "select source, provenance from public.glossary_entries where account_id=$1 and source in ('NativeCust','NativeLegacy','NativeUser') order by source",
      [acctId],
    )
  ).rows
  expect(nativeStored).toEqual([
    { source: 'NativeCust', provenance: 'customer_glossary' },
    { source: 'NativeLegacy', provenance: null },
    { source: 'NativeUser', provenance: 'user_contribution' },
  ])

  expect(errors, 'Zero unexpected browser, console or network errors').toEqual([])
})
