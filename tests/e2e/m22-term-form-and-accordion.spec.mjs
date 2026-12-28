import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { colleague, member } from '../postgres.mjs'
import { db, registerDatabase, login, button, field, modal } from './harness.mjs'

registerDatabase()

const captureDir =
  process.env.UG_CAPTURE_M22 === '1'
    ? resolve(process.cwd(), '../v2_planning/m22_screenshots')
    : null

async function snap(page, browserName, name) {
  if (!captureDir || browserName !== 'chromium') return
  await mkdir(captureDir, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: resolve(captureDir, name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

test('M2.2: 6-row Add/Edit Term form, zero-discard examples, compact table, POS tooltip, accordion and legacy V1 safety', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('requestfailed', (r) => errors.push(r.method() + ' ' + r.url()))

  // Seed realistic V2 + legacy V1 data using two provisioned actors
  const cMember = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const add = async (client, kind, item) =>
    (await client.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctAlpha = await add(cMember, 'account', { name: 'Acme Localization' })
  const acctBeta = await add(cMember, 'account', { name: 'Nordic Cloud' })
  const prodStudio = await add(cMember, 'product', { accountId: acctAlpha, name: 'Studio' })
  await add(cMember, 'product', { accountId: acctBeta, name: 'Console' })
  const catUi = await add(cMember, 'category', { name: 'UI & Navigation', notes: 'Interface labels' })

  // Legacy V1 row: part_of_speech = NULL, provenance = NULL, created_by = NULL
  const legacyId = (
    await db.admin.query(
      `insert into public.glossary_entries
         (account_id, product_id, source_locale, target_locale, source, target, notes, updated_by, part_of_speech, provenance, created_by)
       values ($1, null, 'en-US', 'tr-TR', 'Dashboard', 'Pano', 'Legacy V1 entry before M2.1', $2, null, null, null)
       returning id`,
      [acctAlpha, colleague],
    )
  ).rows[0].id

  // Colleague user-contributed entry (to verify "Team member" non-PII attribution)
  await add(cColleague, 'term', {
    accountId: acctAlpha,
    productId: prodStudio,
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
        source: 'Click Deploy to publish the release.',
        target: 'Sürümü yayımlamak için Dağıt düğmesine tıklayın.',
      },
      {
        mode: 'target_only',
        target: 'Üretim ortamına dağıtım tamamlandı.\nİkinci satır örneği — مرحبا بالعالم',
      },
    ],
    notes: 'Use imperative verb form for CTA buttons.',
  })

  await login(page, member)
  await page.setViewportSize({ width: 1280, height: 900 })
  await field(page, 'Account').selectOption(acctAlpha)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(2)

  // Search controls: Exact match and Match case removed; case-insensitive substring retained
  await expect(page.getByLabel('Exact match')).toHaveCount(0)
  await expect(page.getByLabel('Match case')).toHaveCount(0)

  // Verify exact primary table headers: Source | Target | Category | Product (no Account column in single-account view)
  const headerTexts = await page
    .locator('thead th')
    .evaluateAll((ths) => ths.map((th) => th.textContent.trim()).filter(Boolean))
  expect(headerTexts).toEqual(['Source', 'Target', 'Category', 'Product'])

  // Open Add Term and verify exact 6-row vertical order and defaults
  await button(page, 'Add term').click()
  const dlg = modal(page)
  const accountSelect = dlg.getByRole('combobox', { name: 'Account', exact: true })
  const productSelect = dlg.getByRole('combobox', { name: 'Product', exact: true })
  const sourceInput = dlg.getByRole('textbox', { name: /^Source ·/ })
  const targetInput = dlg.getByRole('textbox', { name: /^Target ·/ })
  const categorySelect = dlg.getByRole('combobox', { name: 'Category', exact: true })
  const posSelect = dlg.getByRole('combobox', { name: 'Part of Speech', exact: true })
  const provenanceGroup = dlg.getByRole('radiogroup', { name: 'Glossary type' })
  const userGlossaryRadio = dlg.getByRole('radio', { name: 'User Glossary', exact: true })
  const customerGlossaryRadio = dlg.getByRole('radio', { name: 'Customer Glossary', exact: true })
  const examplesSection = dlg.getByRole('region', { name: 'Example sentences' })
  const notesInput = dlg.getByRole('textbox', { name: 'Notes', exact: true })

  // Defaults
  await expect(accountSelect).toHaveValue(acctAlpha)
  await expect(productSelect).toHaveValue('')
  await expect(productSelect.locator('option')).toHaveText(['All', 'Studio'])
  await expect(categorySelect.locator('option:checked')).toHaveText('General')
  await expect(posSelect).toHaveValue('')
  await expect(userGlossaryRadio).toBeChecked()
  await expect(customerGlossaryRadio).not.toBeChecked()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Verify exact 6-row vertical & horizontal geometry on desktop
  const [bAcct, bProd, bSrc, bTgt, bCat, bPos, bProv, bEx, bNotes] = await Promise.all(
    [
      accountSelect,
      productSelect,
      sourceInput,
      targetInput,
      categorySelect,
      posSelect,
      provenanceGroup,
      examplesSection,
      notesInput,
    ].map((loc) => loc.boundingBox()),
  )
  // Rows 1, 2, 3 are side-by-side pairs
  expect(bAcct.x + bAcct.width).toBeLessThanOrEqual(bProd.x + 2)
  expect(Math.abs(bAcct.y - bProd.y)).toBeLessThan(12)
  expect(bSrc.x + bSrc.width).toBeLessThanOrEqual(bTgt.x + 2)
  expect(Math.abs(bSrc.y - bTgt.y)).toBeLessThan(12)
  expect(bCat.x + bCat.width).toBeLessThanOrEqual(bPos.x + 2)
  expect(Math.abs(bCat.y - bPos.y)).toBeLessThan(12)
  // Strict vertical ordering: Row 1 < Row 2 < Row 3 < Row 4 < Row 5 < Row 6
  expect(bAcct.y + bAcct.height).toBeLessThanOrEqual(bSrc.y + 2)
  expect(bSrc.y + bSrc.height).toBeLessThanOrEqual(bCat.y + 2)
  expect(bCat.y + bCat.height).toBeLessThanOrEqual(bProv.y + 2)
  expect(bProv.y + bProv.height).toBeLessThanOrEqual(bEx.y + 2)
  expect(bEx.y + bEx.height).toBeLessThanOrEqual(bNotes.y + 2)

  // Fill term fields (POS still unselected -> Save must stay disabled!)
  await sourceInput.fill('Save')
  await targetInput.fill('Kaydet')
  await categorySelect.selectOption(catUi)
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await posSelect.selectOption('verb')
  await customerGlossaryRadio.check({ force: true })
  await expect(dlg).toContainText('Classified as Customer Glossary.')

  // Add examples (bilingual + target-only), verify zero-silent-discard protection, and 4-example cap
  await button(dlg, 'Add example').click()
  const ex1Source = dlg.getByLabel('Example 1 source · en-US')
  const ex1Target = dlg.getByLabel('Example 1 target · tr-TR')
  await ex1Source.fill('Save your changes before closing.')
  await ex1Target.fill('Kapatmadan önce değişikliklerinizi kaydedin.')

  // Switch Example 1 to Target only -> must NOT silently discard source text and must block save
  await dlg.getByLabel('Example 1 mode').selectOption('target_only')
  await expect(dlg).toContainText('Source text entered for Example 1 cannot be saved in Target-only mode.')
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await button(dlg, 'Keep as Source & Target').click()
  await expect(ex1Source).toHaveValue('Save your changes before closing.')
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // Test explicit Discard source text flow on Example 2
  await button(dlg, 'Add example').click()
  await dlg.getByLabel('Example 2 source · en-US').fill('Temporary draft source')
  await dlg.getByLabel('Example 2 target · tr-TR').fill('Dosya başarıyla kaydedildi.')
  await dlg.getByLabel('Example 2 mode').selectOption('target_only')
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await button(dlg, 'Discard source text').click()
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // Verify cap at 4 examples and empty-example validation
  await button(dlg, 'Add example').click()
  await button(dlg, 'Add example').click()
  await expect(button(dlg, 'Add example')).toBeDisabled()
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await expect(dlg).toContainText('Complete or remove empty example fields before saving.')
  await dlg.getByRole('button', { name: 'Remove example 4' }).click()
  await dlg.getByRole('button', { name: 'Remove example 3' }).click()
  await expect(button(dlg, 'Add example')).toBeEnabled()

  await notesInput.fill('Authoritative customer UI label. Do not substitute with "Sakla".')

  // Account switch refreshes products, resets Product to All, preserves Source/Target/Category/POS/Provenance/Examples/Notes
  await productSelect.selectOption(prodStudio)
  await accountSelect.selectOption(acctBeta)
  await expect(productSelect).toHaveValue('')
  await expect(productSelect.locator('option')).toHaveText(['All', 'Console'])
  await expect(sourceInput).toHaveValue('Save')
  await expect(targetInput).toHaveValue('Kaydet')
  await expect(categorySelect).toHaveValue(catUi)
  await expect(posSelect).toHaveValue('verb')
  await expect(customerGlossaryRadio).toBeChecked()
  await expect(ex1Source).toHaveValue('Save your changes before closing.')
  await expect(notesInput).toHaveValue('Authoritative customer UI label. Do not substitute with "Sakla".')
  await accountSelect.selectOption(acctAlpha)
  await expect(productSelect).toHaveValue('')
  await productSelect.selectOption(prodStudio)

  // Capture Add Term form screenshots (Light & Dark + Narrow)
  await dlg.evaluate((el) => el.scrollTo(0, 0))
  await snap(page, browserName, '01-add-term-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await snap(page, browserName, '02-add-term-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.setViewportSize({ width: 390, height: 844 })
  await dlg.evaluate((el) => el.scrollTo(0, 0))
  const narrowOverflow = await dlg.evaluate(
    (el) =>
      document.documentElement.scrollWidth > window.innerWidth + 1 ||
      el.scrollWidth > el.clientWidth + 1,
  )
  expect(narrowOverflow).toBe(false)
  await snap(page, browserName, '03-add-term-narrow-390')
  await page.setViewportSize({ width: 1280, height: 900 })

  // Save Save (Verb) -> Kaydet
  await button(dlg, 'Add term').click()
  await expect(dlg).toHaveCount(0)

  // Add homograph Save (Noun) -> Kayıt with blank notes -> allowed without conflict!
  await button(page, 'Add term').click()
  await sourceInput.fill('Save')
  await targetInput.fill('Kayıt')
  await posSelect.selectOption('noun')
  await expect(dlg.getByRole('alert')).toHaveCount(0)
  await expect(dlg.locator('.warning')).toHaveCount(0)
  await expect(button(dlg, 'Add term')).toBeEnabled()
  await button(dlg, 'Add term').click()
  await expect(dlg).toHaveCount(0)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(4)

  // Collapsed table + POS badge tooltip on hover AND keyboard focus (without toggling accordion!)
  const saveVerbRow = page.locator('tbody tr.term-row').filter({ hasText: 'Kaydet' })
  const posBadge = saveVerbRow.locator('.pos-badge')
  await expect(posBadge).toHaveText('v.')
  const posTip = saveVerbRow.locator('.pos-tooltip')
  await expect(posTip).toHaveText('Verb')
  await expect(posTip).toHaveCSS('visibility', 'hidden')
  await posBadge.hover()
  await expect(posTip).toHaveCSS('visibility', 'visible')
  await expect(posTip).toHaveCSS('opacity', '1')
  await page.mouse.move(0, 0)
  await expect(posTip).toHaveCSS('visibility', 'hidden')
  await posBadge.focus()
  await expect(posTip).toHaveCSS('visibility', 'visible')
  await expect(posTip).toHaveCSS('opacity', '1')
  // Capture collapsed table with visible POS tooltip
  await snap(page, browserName, '04-table-collapsed-pos-tooltip-light')
  // Pressing Escape dismisses focused POS tooltip; clicking POS badge never expands the accordion
  await page.keyboard.press('Escape')
  await expect(posTip).toHaveCSS('visibility', 'hidden')
  await posBadge.click()
  await expect(page.locator('tbody tr.details-row')).toHaveCount(0)
  await page.mouse.move(0, 0)

  // Strict action isolation: Copy, Checkbox, History, Edit never toggle accordion
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (v) => {
          window.__m22Copied = v
        },
      },
      configurable: true,
    }),
  )
  await saveVerbRow.getByTitle('Copy target').click()
  await expect.poll(() => page.evaluate(() => window.__m22Copied)).toBe('Kaydet')
  await expect(page.locator('tbody tr.details-row')).toHaveCount(0)

  await saveVerbRow.getByRole('checkbox').check()
  await expect(page.locator('tbody tr.details-row')).toHaveCount(0)
  await saveVerbRow.getByRole('checkbox').uncheck()

  await saveVerbRow.getByTitle('Term history').click()
  await expect(modal(page)).toContainText('Term history')
  // Privacy check in History dialog: zero raw UUIDs or email addresses
  const historyText = await modal(page).innerText()
  expect(historyText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  expect(historyText).not.toMatch(/@/)
  await button(modal(page), 'Close').click()
  await expect(page.locator('tbody tr.details-row')).toHaveCount(0)

  // Expand Save (Verb, Customer glossary) via row click, Deploy (Colleague User contribution + bilingual & RTL target-only) via keyboard Enter, and Legacy V1 row
  await saveVerbRow.click()
  const deployRow = page.locator('tbody tr.term-row').filter({ hasText: 'Deploy' })
  const deployChevron = deployRow.getByRole('button', { name: 'Expand details for Deploy' })
  await deployChevron.focus()
  await page.keyboard.press('Enter')
  const legacyRow = page.locator('tbody tr.term-row').filter({ hasText: 'Dashboard' })
  await expect(legacyRow.locator('.pos-badge')).toHaveCount(0)
  await legacyRow.click()

  await expect(page.locator('tbody tr.details-row')).toHaveCount(3)

  // Verify expanded accordion content & privacy (zero UUIDs, zero emails)
  const tbodyText = await page.locator('tbody').innerText()
  expect(tbodyText).toContain('Customer Glossary')
  expect(tbodyText).toContain('User Glossary')
  expect(tbodyText).toContain('Added by Deniz Kaya')
  expect(tbodyText).toContain('Not recorded (legacy V1 entry)')
  expect(tbodyText).toContain('Unclassified (legacy V1 entry)')
  expect(tbodyText).toContain('Save your changes before closing.')
  expect(tbodyText).toContain('Dosya başarıyla kaydedildi.')
  expect(tbodyText).toContain('مرحبا بالعالم')
  expect(tbodyText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  expect(tbodyText).not.toMatch(/@/)

  // Capture expanded accordion screenshots (Light, Dark, Narrow)
  await snap(page, browserName, '05-table-expanded-accordion-light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await snap(page, browserName, '06-table-expanded-accordion-dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391)
  const detailsClipped = await page.locator('.term-details').evaluateAll((els) =>
    els.some((el) => el.getBoundingClientRect().right > window.innerWidth + 1),
  )
  expect(detailsClipped, 'Expanded accordion details must fit within 390px viewport').toBe(false)
  await snap(page, browserName, '07-table-expanded-narrow-390')
  await page.setViewportSize({ width: 1280, height: 900 })

  // After reflow the pointer can hover an icon. A visible tooltip owns Escape,
  // so start the keyboard-only collapse with the pointer clear of the table.
  await page.mouse.move(0, 0)
  const deployDetails = page
    .locator('tbody tr.details-row')
    .filter({ hasText: 'Üretim ortamına dağıtım' })
  await deployDetails.evaluate((el) => {
    el.setAttribute('tabindex', '-1')
    el.focus()
  })
  await expect(deployDetails).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  const collapseDeploy = deployRow.getByRole('button', { name: 'Collapse details for Deploy' })
  await expect(collapseDeploy).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(deployDetails).toHaveCount(0)
  await expect(page.locator('tbody tr.details-row')).toHaveCount(2)
  await expect(deployChevron).toBeFocused()
  await expect(deployChevron).toHaveAttribute('aria-expanded', 'false')

  // Edit Term on Legacy V1 row: Account read-only, POS explicitly required, untouched legacy provenance preserved as NULL in DB!
  await legacyRow.getByTitle('Edit term').click()
  await expect(dlg.getByRole('textbox', { name: 'Account', exact: true })).toHaveAttribute(
    'readonly',
    '',
  )
  await expect(posSelect).toHaveValue('')
  await expect(dlg).toContainText('Legacy V1 entry has no Part of Speech.')
  await expect(dlg).toContainText('Not recorded (legacy V1 entry).')
  await expect(userGlossaryRadio).not.toBeChecked()
  await expect(customerGlossaryRadio).not.toBeChecked()
  await expect(button(dlg, 'Save changes')).toBeDisabled()
  await snap(page, browserName, '08-edit-term-legacy-light')

  await posSelect.selectOption('noun')
  await targetInput.fill('Kontrol paneli')
  await expect(button(dlg, 'Save changes')).toBeEnabled()
  await button(dlg, 'Save changes').click()
  await expect(dlg).toHaveCount(0)

  const legacyAfter = (
    await db.admin.query(
      'select part_of_speech, provenance, created_by from public.glossary_entries where id = $1',
      [legacyId],
    )
  ).rows[0]
  expect(legacyAfter).toEqual({
    part_of_speech: 'noun',
    provenance: null,
    created_by: null,
  })

  // Edit Term on V2 Customer glossary entry (captures full Edit Term with examples)
  await saveVerbRow.getByTitle('Edit term').click()
  await expect(dlg.getByRole('textbox', { name: 'Account', exact: true })).toHaveValue(
    'Acme Localization',
  )
  await expect(customerGlossaryRadio).toBeChecked()
  await expect(dlg.getByLabel('Example 1 source · en-US')).toHaveValue(
    'Save your changes before closing.',
  )
  await snap(page, browserName, '09-edit-term-populated-light')
  await button(dlg, 'Cancel').click()

  expect(errors, 'Zero unexpected browser, console or network errors').toEqual([])
})
