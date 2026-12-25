import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  button,
  db,
  field,
  login,
  modal,
  registerDatabase,
} from './harness.mjs'
import { member, colleague, translator } from '../postgres.mjs'

registerDatabase()

const captureDir = process.env.UG_CAPTURE_M24
  ? resolve(process.cwd(), '../v2_planning/m24_screenshots')
  : ''

async function capture(page, browserName, name) {
  if (!captureDir || browserName !== 'chromium') return
  await mkdir(captureDir, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: resolve(captureDir, `${name}.png`),
    fullPage: true,
    animations: 'disabled',
  })
}

test('M2.4 Review: granular permissions, separate Admin pages, detailed audit & permanent delete from Terminology Audit, grouped batch expansion, pagination, route protection & search modes', async ({
  page,
  browser,
  browserName,
}) => {
  test.setTimeout(120000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctUber = await add(cAdmin, 'account', { name: 'Uber' })
  const acctCisco = await add(cAdmin, 'account', { name: 'Cisco' })
  const prodDriver = await add(cPm, 'product', { accountId: acctUber, name: 'Driver App' })
  const prodEats = await add(cPm, 'product', { accountId: acctUber, name: 'Eats' })
  const prodWebex = await add(cPm, 'product', { accountId: acctCisco, name: 'Webex' })
  const catUi = await add(cPm, 'category', { name: 'UI & Navigation', notes: '' })

  await add(cPm, 'term', {
    accountId: acctUber,
    productId: prodDriver,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Trip',
    target: 'Yolculuk',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Primary Uber ride term',
  })
  await add(cPm, 'term', {
    accountId: acctCisco,
    productId: prodWebex,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Meeting',
    target: 'Toplantı',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Cisco Webex term',
  })

  // 1. Admin navigates to dedicated Users page (#/admin/users) and configures granular permissions for Elena:
  //    - Uber > Driver App (en-US -> tr-TR): + Create Customer Glossary + Soft-delete own
  //    - Cisco > Webex (en-US -> tr-TR): Default Translator permissions ONLY
  await login(page, member)
  await page.setViewportSize({ width: 1280, height: 900 })
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/users$/)
  await page.getByRole('button', { name: 'Edit user Elena Papadopoulou' }).click()
  const adminDlg = modal(page)

  const grantRegion = adminDlg.getByRole('region', { name: 'Translator scope assignments' })
  await grantRegion.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctUber)
  await expect(
    grantRegion.getByRole('combobox', { name: 'Product', exact: true }).locator('option'),
  ).toContainText(['Driver App'])
  await grantRegion
    .getByRole('combobox', { name: 'Product', exact: true })
    .selectOption(prodDriver)
  await grantRegion
    .getByRole('combobox', { name: 'Language pair', exact: true })
    .selectOption('en-US->tr-TR')
  await button(grantRegion, '+ Customer terms').click()
  await grantRegion
    .getByRole('checkbox', { name: 'Soft-delete own entries (archive)', exact: true })
    .check()
  await button(grantRegion, 'Add scope assignment').click()
  await expect(grantRegion).toContainText('+Create Customer')
  await expect(grantRegion).toContainText('+Soft-delete own')

  // Second scope: Cisco > Webex with default Translator permissions (no Customer Glossary writes)
  await grantRegion.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctCisco)
  await expect(
    grantRegion.getByRole('combobox', { name: 'Product', exact: true }).locator('option'),
  ).toContainText(['Webex'])
  await grantRegion
    .getByRole('combobox', { name: 'Product', exact: true })
    .selectOption(prodWebex)
  await grantRegion
    .getByRole('combobox', { name: 'Language pair', exact: true })
    .selectOption('en-US->tr-TR')
  await button(grantRegion, 'Add scope assignment').click()
  await expect(grantRegion).toContainText('Cisco › Webex › en-US → tr-TR')
  await capture(page, browserName, '09-admin-granular-permissions-light')

  await button(adminDlg, 'Save user').click()
  await expect(adminDlg).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Updated Elena Papadopoulou')
  await nav.getByRole('link', { name: 'Glossary', exact: true }).click()

  // 2. Translator Elena verifies scoped Customer Glossary creation, search filter simplification,
  //    accordion activity without revision numbers, direct unauthorized admin URL denial & own soft-delete!
  const transPage = await browser.newPage()
  const transAdminCalls = []
  transPage.on('request', (req) => {
    const u = req.url()
    if (
      u.includes('/functions/v1/admin-users') ||
      u.includes('glossary_admin_audit') ||
      u.includes('glossary_admin_access_audit')
    ) {
      transAdminCalls.push(u)
    }
  })
  try {
    await transPage.setViewportSize({ width: 1280, height: 900 })
    await login(transPage, translator)
    await field(transPage, 'Account').selectOption(acctUber)
    await expect(transPage.locator('tbody')).toContainText('Trip')

    // Search filter simplification: Source only (default) & Target only — NO "Source & target"!
    await expect(field(transPage, 'Search field')).toHaveValue('source')
    await expect(field(transPage, 'Search field').locator('option')).toHaveText([
      'Source only',
      'Target only',
    ])
    await field(transPage, 'Search terms').fill('Yolculuk')
    await expect(transPage.locator('tbody tr.term-row')).toHaveCount(0)
    await field(transPage, 'Search field').selectOption('target')
    await expect(transPage.locator('tbody tr.term-row')).toHaveCount(1)
    await expect(transPage.locator('tbody')).toContainText('Trip')
    await field(transPage, 'Search terms').fill('Trip')
    await expect(transPage.locator('tbody tr.term-row')).toHaveCount(0)
    await field(transPage, 'Search field').selectOption('source')
    await expect(transPage.locator('tbody tr.term-row')).toHaveCount(1)
    await button(transPage, 'Clear search').click()

    // Direct URL navigation to Admin pages is strictly blocked with zero Admin API calls!
    for (const restrictedHash of [
      '/#/admin/users',
      '/#/admin/terminology-audit',
      '/#/admin/audit-history',
    ]) {
      await transPage.goto(restrictedHash)
      await expect(
        transPage.getByRole('heading', { name: 'Administrator access required' }),
      ).toBeVisible()
    }
    expect(transAdminCalls).toEqual([])
    await button(transPage, 'Return to Glossary').click()
    await expect(transPage.locator('tbody')).toContainText('Trip')

    // Verify table footer hides technical revision numbers
    await expect(transPage.locator('.totals')).not.toContainText(/Revision \d+/)

    // In Add Term: Customer Glossary is ENABLED for Uber, LOCKED for Cisco!
    await button(transPage, 'Add term').click()
    const addDlg = modal(transPage)
    await expect(addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeEnabled()
    await addDlg.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctCisco)
    await expect(
      addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true }),
    ).toBeDisabled()
    await addDlg.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctUber)
    await expect(addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeEnabled()
    await addDlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
    await expect(addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()
    await addDlg.getByLabel(/^Source ·/).fill('Surge pricing')
    await addDlg.getByLabel(/^Target ·/).fill('Yoğunluk tarifesi')
    await addDlg.getByLabel('Part of Speech').selectOption('noun')
    await addDlg.getByLabel('Notes').fill('Official Uber term from Phrase')
    await button(addDlg, 'Add term').click()
    await expect(addDlg).toHaveCount(0)
    await expect(transPage.locator('tbody')).toContainText('Surge pricing')

    // Elena creates her own User Glossary entry on Uber, edits Target + Category + Notes + Examples,
    // checks clean Accordion Activity, and soft-deletes it
    await button(transPage, 'Add term').click()
    await modal(transPage).getByLabel(/^Source ·/).fill('Dropoff')
    await modal(transPage).getByLabel(/^Target ·/).fill('Bırakma')
    await modal(transPage).getByLabel('Part of Speech').selectOption('noun')
    await modal(transPage).getByLabel('Notes').fill('Initial dropoff note')
    await button(modal(transPage), 'Add term').click()
    await expect(modal(transPage)).toHaveCount(0)

    const dropoffRow = transPage.locator('tbody tr.term-row').filter({ hasText: 'Dropoff' })
    await dropoffRow.getByTitle('Edit term').click()
    await modal(transPage).getByLabel(/^Target ·/).fill('Varış noktası')
    await modal(transPage).getByRole('combobox', { name: 'Category', exact: true }).selectOption(catUi)
    await modal(transPage).getByLabel('Part of Speech').selectOption('phrase')
    await modal(transPage).getByLabel('Notes').fill('Updated arrival wording')
    await button(modal(transPage), 'Add example').click()
    await modal(transPage).getByLabel('Example 1 source').fill('Confirm dropoff location')
    await modal(transPage).getByLabel('Example 1 target').fill('Varış noktasını onayla')
    await button(modal(transPage), 'Save changes').click()
    await expect(transPage.locator('tbody')).toContainText('Varış noktası')

    // Expand Dropoff row -> readable Created/Updated with display name, ZERO technical "Revision N"!
    await transPage.locator('tbody tr.term-row').filter({ hasText: 'Dropoff' }).click()
    const details = transPage.locator('.term-details').first()
    await expect(details).toContainText('Created ')
    await expect(details).toContainText('by Elena Papadopoulou')
    await expect(details).toContainText('Updated ')
    await expect(details).not.toContainText(/Revision \d+/)
    await capture(transPage, browserName, '10-accordion-clean-activity-light')

    // Soft-delete own entry via Edit Term -> Archive (no permanent delete option for Translator!)
    await transPage
      .locator('tbody tr.term-row')
      .filter({ hasText: 'Dropoff' })
      .getByTitle('Edit term')
      .click()
    await button(modal(transPage), 'Archive').click()
    await button(modal(transPage), 'Confirm archive').click()
    await expect(transPage.locator('tbody')).not.toContainText('Dropoff')
    await expect(transPage.getByTitle('Recycle bin')).toHaveCount(0)

    // Admin also performs a 4-row Import on Uber so Terminology Audit showcases grouped batch summary + expansion + pagination!
    await field(page, 'Account').selectOption(acctUber)
    await field(page, 'Product').selectOption(prodDriver)
    await button(page, 'Import').click()
    const batchImpDlg = modal(page)
    await batchImpDlg.getByLabel('Paste spreadsheet rows').fill(
      [
        'Source\tTarget\tPart of Speech\tNotes',
        'Dispatch\tSevk\tNoun\tBatch row 1',
        'Driver\tSürücü\tNoun\tBatch row 2',
        'Fare\tÜcret\tNoun\tBatch row 3',
        'Rider\tYolcu\tNoun\tBatch row 4',
      ].join('\n'),
    )
    await batchImpDlg.getByLabel('First row has headings').check()
    await button(batchImpDlg, 'Preview paste').click()
    await button(batchImpDlg, 'Confirm import (4)').click()
    await expect(batchImpDlg).toHaveCount(0)

    // Also add 5 quick terms on Eats so Terminology Audit exceeds 10 items for real server-side pagination!
    for (let i = 1; i <= 5; i++) {
      await add(cPm, 'term', {
        accountId: acctUber,
        productId: prodEats,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: `EatsTerm${i}`,
        target: `EatsTerim${i}`,
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      })
    }

    // 3. Admin navigates to dedicated Terminology Log page (#/admin/terminology-audit):
    //    - Sees grouped Import card (4 entries) with expandable per-entry details
    //    - Tests server-side pagination (10 / page -> Next -> Previous)
    //    - Filters by Elena + Uber -> inspects complete field-level diffs (Target, Category, POS, Notes, Examples)
    //    - Restores Dropoff -> re-archives -> PERMANENTLY DELETES DIRECTLY FROM TERMINOLOGY LOG!
    await nav.getByRole('link', { name: 'Terminology Log', exact: true }).click()
    await expect(page).toHaveURL(/#\/admin\/terminology-audit$/)
    await expect(page.getByRole('heading', { name: 'Terminology Log', exact: true })).toBeVisible()

    // Grouped import summary card + inline per-entry expansion!
    const batchCard = page.locator('.batch-audit-row').first()
    await expect(batchCard).toContainText('Import')
    await expect(batchCard).toContainText('4 entries')
    await button(batchCard, 'Expand entries (4)').click()
    await expect(batchCard.locator('.term-audit-row.nested')).toHaveCount(4)
    await expect(batchCard).toContainText('Dispatch')
    await expect(batchCard).toContainText('Rider')
    await capture(page, browserName, '15-admin-terminology-audit-grouped-light')
    await button(batchCard, 'Collapse entries').click()

    // Server-side pagination check (10 / page -> Next -> Previous)
    await page.getByLabel('Terminology log items per page').selectOption('10')
    await expect(page.locator('.pagination-bar')).toContainText('Page 1 of 2')
    await button(page, 'Next').click()
    await expect(page.locator('.pagination-bar')).toContainText('Page 2 of 2')
    await button(page, 'Previous').click()
    await expect(page.locator('.pagination-bar')).toContainText('Page 1 of 2')
    await page.getByLabel('Terminology log items per page').selectOption('25')

    // Filter by Elena + Uber: verify complete multi-field diffs (Target, Category, POS, Notes, Examples)
    await page.getByLabel('Filter terminology log by user').selectOption(translator)
    await page.getByLabel('Filter terminology log by account').selectOption(acctUber)
    const auditMain = page.locator('main')
    await expect(auditMain).toContainText('Surge pricing')
    await expect(auditMain).toContainText('Dropoff')
    await expect(auditMain).toContainText('Bırakma')
    await expect(auditMain).toContainText('Varış noktası')
    await expect(auditMain).toContainText('UI & Navigation')
    await expect(auditMain).toContainText('Phrase (phr.)')
    await expect(auditMain).toContainText('Updated arrival wording')
    await expect(auditMain).toContainText('Confirm dropoff location')
    await expect(auditMain).toContainText('Soft-deleted')
    await capture(page, browserName, '11-admin-terminology-audit-light')

    // Restore Elena's soft-deleted entry directly from Terminology Audit!
    await button(auditMain, 'Restore entry').click()
    await expect(auditMain).toContainText('Restored "Dropoff"')

    // Return to Glossary, re-archive Dropoff, verify PM does NOT see Delete permanently in Recycle bin,
    // then Admin PERMANENTLY DELETES Dropoff DIRECTLY FROM TERMINOLOGY AUDIT!
    await nav.getByRole('link', { name: 'Glossary', exact: true }).click()
    await field(page, 'Account').selectOption(acctUber)
    await page.locator('tbody tr.term-row').filter({ hasText: 'Dropoff' }).getByTitle('Edit term').click()
    await button(modal(page), 'Archive').click()
    await button(modal(page), 'Confirm archive').click()

    const pmPage = await browser.newPage()
    try {
      await pmPage.setViewportSize({ width: 1280, height: 900 })
      await login(pmPage, colleague)
      await field(pmPage, 'Account').selectOption(acctUber)
      await pmPage.getByTitle('Recycle bin').click()
      await expect(modal(pmPage)).toContainText('Dropoff')
      await expect(modal(pmPage).getByRole('button', { name: 'Delete permanently' })).toHaveCount(0)
      await button(modal(pmPage), 'Close').first().click()
    } finally {
      await pmPage.close()
    }

    // Back to Terminology Log: click Delete permanently directly on the soft-deleted Dropoff record!
    await nav.getByRole('link', { name: 'Terminology Log', exact: true }).click()
    await page.getByLabel('Filter terminology log by action').selectOption('archive')
    await page.getByLabel('Search terminology log').fill('Dropoff')
    await expect(page.locator('.audit-restore-bar').first()).toContainText('Currently soft-deleted')
    await button(page.locator('main'), 'Delete permanently').first().click()
    const delDlg = modal(page)
    await expect(button(delDlg, 'Confirm permanent deletion')).toBeDisabled()
    await capture(page, browserName, '12-admin-permanent-delete-confirm-light')
    await delDlg
      .getByRole('checkbox', { name: /permanently removed while preserving its independent audit history/ })
      .check()
    await button(delDlg, 'Confirm permanent deletion').click()
    await expect(delDlg).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Permanently deleted "Dropoff"')

    // Confirm independent permanent-deletion audit record & preserved snapshot survive in Terminology Log!
    await page.getByLabel('Filter terminology log by action').selectOption('permanent_delete')
    await expect(page.locator('main')).toContainText('Permanently deleted')
    await expect(page.locator('main')).toContainText('Dropoff')
    await expect(page.locator('main')).toContainText('Preserved record snapshot')

    // Verify Dark theme + Narrow (390px) responsive layout on Terminology Audit page
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width: 390, height: 844 })
    const noAuditOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    )
    expect(noAuditOverflow).toBe(true)
    await capture(page, browserName, '16-admin-terminology-audit-dark-narrow')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1280, height: 900 })

    // Verify browser Back/Forward + hard page reload on separate Administration pages!
    await nav.getByRole('link', { name: 'Administrator Log', exact: true }).click()
    await expect(page).toHaveURL(/#\/admin\/audit-history$/)
    await expect(page.getByRole('heading', { name: 'Administrator Log', exact: true })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/#\/admin\/terminology-audit$/)
    await expect(page.getByRole('heading', { name: 'Terminology Log', exact: true })).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(/#\/admin\/audit-history$/)
    await page.reload()
    await expect(page).toHaveURL(/#\/admin\/audit-history$/)
    // Security control: persistSession: false clears in-memory auth on reload; signing back in resumes Administrator Log!
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await field(page, 'Email').fill('alex@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expect(page).toHaveURL(/#\/admin\/audit-history$/)
    await expect(page.getByRole('heading', { name: 'Administrator Log', exact: true })).toBeVisible()
    await expect(page.locator('main')).toContainText('User & permissions updated')

    // 4. Live permission change affecting existing open Translator session (revoke Customer create & Export)
    await nav.getByRole('link', { name: 'Users', exact: true }).click()
    await page.getByRole('button', { name: 'Edit user Elena Papadopoulou' }).click()
    const editRegion = modal(page).getByRole('region', { name: 'Translator scope assignments' })
    await editRegion.getByRole('button', { name: 'Edit scope assignment 1' }).click()
    await editRegion
      .getByRole('checkbox', { name: 'Create Customer Glossary entries', exact: true })
      .uncheck()
    await editRegion.getByRole('checkbox', { name: 'Export glossary', exact: true }).uncheck()
    await button(editRegion, 'Update scope assignment').click()
    await button(modal(page), 'Save user').click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Updated Elena Papadopoulou')
    await nav.getByRole('link', { name: 'Glossary', exact: true }).click()

    // Existing open transPage refreshes -> Export button disappears & Customer Glossary locks!
    await transPage.getByTitle('Refresh glossary').click()
    await expect(transPage.getByRole('button', { name: 'Export' })).toHaveCount(0)
    await button(transPage, 'Add term').click()
    await expect(
      modal(transPage).getByRole('radio', { name: 'Customer Glossary', exact: true }),
    ).toBeDisabled()
    await button(modal(transPage), 'Cancel').click()
  } finally {
    await transPage.close()
  }

  // 5. Searchable Language Dropdown (LocaleCombobox): click opens list, search by region/name, Escape & keyboard select
  await field(page, 'Account').selectOption(acctUber)
  await page.getByTitle('Change languages').click()
  const langDlg = modal(page)
  const targetCombo = langDlg.getByRole('combobox', { name: 'Target locale', exact: true })
  await targetCombo.click()
  const listbox = langDlg.getByRole('listbox', { name: 'Target locale options' })
  await expect(listbox).toBeVisible()
  await targetCombo.fill('Saudi')
  await expect(listbox).toContainText('Arabic (Saudi Arabia)')
  await expect(listbox).toContainText('ar-SA')
  await capture(page, browserName, '13-searchable-locale-combobox-light')
  // Escape closes listbox without closing dialog!
  await targetCombo.press('Escape')
  await expect(listbox).toHaveCount(0)
  await expect(langDlg).toBeVisible()
  // Type "german" and select via keyboard Enter -> sets de-DE
  await targetCombo.fill('german')
  await expect(listbox).toContainText('German (Germany)')
  await targetCombo.press('Enter')
  await expect(targetCombo).toHaveValue('de-DE')
  await button(langDlg, 'Cancel').click()

  // 6. Import Warning Clarity: distinguish Blocking Errors from Non-blocking Contextual Alternative Review Warnings
  await button(page, 'Import').click()
  const impDlg = modal(page)
  await impDlg.getByLabel('Paste spreadsheet rows').fill(
    [
      'Source\tTarget\tProduct\tPart of Speech\tNotes',
      'Trip\tYolculuk\tDriver App\tNoun\tPrimary Uber ride term', // exact duplicate -> blocking
      'MissingTgt\t\tDriver App\tNoun\t', // missing target -> blocking
      'Trip\tGezi\tDriver App\tNoun\tMarketing campaign wording', // contextual alternative -> non-blocking review warning
    ].join('\n'),
  )
  await impDlg.getByLabel('First row has headings').check()
  await button(impDlg, 'Preview paste').click()
  const guide = impDlg.getByRole('region', { name: 'Import validation summary' })
  await expect(guide).toContainText('Blocking errors')
  await expect(guide).toContainText('Missing required fields (1)')
  await expect(guide).toContainText('Exact duplicates (1)')
  await expect(guide).toContainText('Review warnings (1) — non-blocking contextual alternatives')
  await expect(impDlg.locator('.preview')).toContainText('Contextual alternative (Review required)')
  await guide.scrollIntoViewIfNeeded()
  await capture(page, browserName, '14-import-warning-clarity-light')
  await button(impDlg, 'Cancel').click()

  // Verify zero console/page errors throughout entire flow
  expect(errors).toEqual([])
})
