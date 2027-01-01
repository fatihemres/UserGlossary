import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { colleague, member, translator } from '../postgres.mjs'
import {
  button,
  db,
  field,
  installRoutes,
  login,
  modal,
  registerDatabase,
  selectScope,
} from './harness.mjs'

registerDatabase()

const captureDir =
  process.env.UG_CAPTURE_V21 === '1'
    ? resolve(process.cwd(), '../v2_1_visual_evidence')
    : null

async function capture(page, browserName, name, fullPage = false) {
  if (!captureDir || browserName !== 'chromium') return
  await mkdir(captureDir, { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: resolve(captureDir, `${name}.png`),
    fullPage,
    animations: 'disabled',
  })
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow (${metrics.scrollWidth}px > ${metrics.innerWidth}px)`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1)
}

test('V2.1: accessible tooltips, inline category creation in Add/Edit Term, Admin log renaming & simplified 6-character password policy', async ({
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

  // Seed representative multilingual workspace (en-US -> tr-TR and en-US -> ar-SA RTL)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctAcme = await add(cAdmin, 'account', { name: 'Atlas Mobility' })
  const prodApp = await add(cPm, 'product', { accountId: acctAcme, name: 'Rider App' })
  const catUi = await add(cPm, 'category', { name: 'UI & Navigation', notes: 'Interface labels' })

  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: prodApp,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Checkout',
    target: 'Ödeme adımı',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Complete checkout before the timer expires.',
        target: 'Süre dolmadan ödeme adımını tamamlayın.',
      },
      {
        mode: 'target_only',
        target: 'Ödeme adımı başarıyla doğrulandı.',
      },
    ],
    notes: 'Use lowercase "adımı" in sentence mid-position.',
  })
  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: null,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'ar-SA',
    source: 'Settings',
    target: 'الإعدادات',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Open Settings to update language preferences.',
        target: 'افتح الإعدادات لتحديث تفضيلات اللغة.',
      },
    ],
    notes: 'Standard Arabic UI label for RTL verification.',
  })

  // Grant Translator Elena read/write access on Atlas Mobility > Rider App (without manageCategories)
  await db.admin.query(
    `insert into public.member_grants (user_id, account_id, product_id, source_locale, target_locale)
     values ($1, $2, $3, 'en-US', 'tr-TR')`,
    [translator, acctAcme, prodApp],
  )

  await login(page, member)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('tbody')).toContainText('Checkout')

  // 1. Standalone Categories button is removed from main toolbar
  await expect(page.locator('.actions').getByRole('button', { name: 'Categories' })).toHaveCount(0)

  // 2. Accessible tooltips on Refresh glossary, Recycle bin, and other icon-only buttons
  const refreshBtn = page.getByRole('button', { name: 'Refresh glossary', exact: true })
  const trashBtn = page.getByRole('button', { name: 'Recycle bin', exact: true })
  await expect(refreshBtn).toHaveAttribute('aria-describedby', /.+/)
  await expect(trashBtn).toHaveAttribute('aria-describedby', /.+/)

  const refreshTipId = await refreshBtn.getAttribute('aria-describedby')
  const trashTipId = await trashBtn.getAttribute('aria-describedby')
  const refreshTip = page.locator(`[id="${refreshTipId}"]`)
  const trashTip = page.locator(`[id="${trashTipId}"]`)
  await expect(refreshTip).toHaveAttribute('role', 'tooltip')
  await expect(refreshTip).toHaveText('Refresh glossary')
  await expect(trashTip).toHaveAttribute('role', 'tooltip')
  await expect(trashTip).toHaveText('Recycle bin')

  // Hover reveals Recycle bin tooltip cleanly; moving pointer away hides it
  await trashBtn.hover()
  await expect(trashTip).toBeVisible()
  await capture(page, browserName, '01-workspace-tooltip-light-1440')
  await page.mouse.move(0, 0)
  await expect(trashTip).not.toBeVisible()

  // Keyboard focus reveals Refresh glossary tooltip; Escape dismisses it cleanly
  await page.keyboard.press('Tab')
  await refreshBtn.focus()
  await expect(refreshTip).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(refreshTip).not.toBeVisible()

  // Other icon-only buttons carry accessible tooltips too (Sign out, Copy target, Term history, Edit term)
  for (const btn of [
    page.getByRole('button', { name: 'Sign out', exact: true }),
    page.getByTitle('Copy target').first(),
    page.getByTitle('Term history').first(),
    page.getByTitle('Edit term').first(),
  ]) {
    const tipId = await btn.getAttribute('aria-describedby')
    expect(tipId).toBeTruthy()
    await expect(page.locator(`[id="${tipId}"]`)).toHaveAttribute('role', 'tooltip')
  }

  // 3. Inline category creation inside Add Term (auto-selects & preserves full unsaved draft)
  await button(page, 'Add term').click()
  const addDlg = modal(page)
  await addDlg.getByLabel(/^Source ·/).fill('Consent banner')
  await addDlg.getByLabel(/^Target ·/).fill('Onay başlığı')
  await addDlg.getByLabel('Part of Speech').selectOption('noun')
  await addDlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
  await button(addDlg, 'Add example').click()
  await addDlg.getByLabel('Example 1 source').fill('Dismiss the consent banner.')
  await addDlg.getByLabel('Example 1 target').fill('Onay başlığını kapatın.')
  await addDlg.getByLabel('Notes').fill('Preserve this unsaved draft during inline category creation.')

  // Trigger inline category creation via Category selector
  await addDlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  const inlineBox = addDlg.getByRole('region', { name: 'New category' })
  await expect(inlineBox).toBeVisible()
  await inlineBox.getByLabel('Category name').fill('Regulatory')
  await inlineBox.getByLabel('Category notes (optional)').fill('Privacy & compliance copy')
  await capture(page, browserName, '02-add-term-inline-category-light-1440')

  // Press Enter inside inline category input -> creates category, NEVER submits outer Add Term form!
  await inlineBox.getByLabel('Category name').press('Enter')
  await expect(inlineBox).toHaveCount(0)
  await expect(addDlg).toBeVisible()
  await expect(addDlg.getByText('Category "Regulatory" created and selected.')).toBeVisible()

  // Verify newly created category is auto-selected AND every unsaved draft field is intact
  const selectedAddCat = await addDlg
    .getByRole('combobox', { name: 'Category', exact: true })
    .evaluate((el) => el.options[el.selectedIndex]?.text)
  expect(selectedAddCat).toBe('Regulatory')
  await expect(addDlg.getByLabel(/^Source ·/)).toHaveValue('Consent banner')
  await expect(addDlg.getByLabel(/^Target ·/)).toHaveValue('Onay başlığı')
  await expect(addDlg.getByLabel('Part of Speech')).toHaveValue('noun')
  await expect(addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()
  await expect(addDlg.getByLabel('Example 1 source')).toHaveValue('Dismiss the consent banner.')
  await expect(addDlg.getByLabel('Example 1 target')).toHaveValue('Onay başlığını kapatın.')
  await expect(addDlg.getByLabel('Notes')).toHaveValue(
    'Preserve this unsaved draft during inline category creation.',
  )

  await button(addDlg, 'Add term').click()
  await expect(addDlg).toHaveCount(0)
  const createdRow = page.locator('tbody tr.term-row').filter({ hasText: 'Consent banner' })
  await expect(createdRow).toContainText('Regulatory')

  // 4. Inline category creation inside Edit Term (auto-selects & preserves unsaved edits)
  await createdRow.getByTitle('Edit term').click()
  const editDlg = modal(page)
  await editDlg.getByLabel('Notes').fill('Updated note preserved across inline category creation.')
  await editDlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  const editInlineBox = editDlg.getByRole('region', { name: 'New category' })
  await editInlineBox.getByLabel('Category name').fill('Compliance')
  await button(editInlineBox, 'Create category').click()
  await expect(editInlineBox).toHaveCount(0)
  await expect(editDlg).toBeVisible()

  const selectedEditCat = await editDlg
    .getByRole('combobox', { name: 'Category', exact: true })
    .evaluate((el) => el.options[el.selectedIndex]?.text)
  expect(selectedEditCat).toBe('Compliance')
  await expect(editDlg.getByLabel('Notes')).toHaveValue(
    'Updated note preserved across inline category creation.',
  )
  await button(editDlg, 'Save changes').click()
  await expect(editDlg).toHaveCount(0)
  await expect(
    page.locator('tbody tr.term-row').filter({ hasText: 'Consent banner' }),
  ).toContainText('Compliance')

  // 5. Translator without manageCategories does NOT see inline Add category option or Manage categories button
  const transCtx = await browser.newContext()
  const transPage = await transCtx.newPage()
  try {
    await login(transPage, translator)
    await button(transPage, 'Add term').click()
    const tDlg = modal(transPage)
    await expect(
      tDlg.getByRole('combobox', { name: 'Category', exact: true }).locator('option[value="__new__"]'),
    ).toHaveCount(0)
    await expect(tDlg.getByRole('button', { name: 'Manage categories' })).toHaveCount(0)
    await button(tDlg, 'Cancel').click()
  } finally {
    await transCtx.close()
  }

  // 6. Admin page renaming ("Terminology Log" and "Administrator Log") with preserved routes
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await expect(nav.getByRole('link', { name: 'Terminology Log', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Administrator Log', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Terminology Audit' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Audit History' })).toHaveCount(0)

  await nav.getByRole('link', { name: 'Terminology Log', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/terminology-audit$/)
  await expect(page.getByRole('heading', { name: 'Terminology Log', exact: true })).toBeVisible()
  await expect(page.locator('main')).toContainText('Consent banner')
  await capture(page, browserName, '03-terminology-log-light-1440')

  await nav.getByRole('link', { name: 'Administrator Log', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/audit-history$/)
  await expect(page.getByRole('heading', { name: 'Administrator Log', exact: true })).toBeVisible()

  // 7. Simplified 6-character password policy across Create User, Reset Password & First-Login Change
  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/users$/)
  await button(page, 'Add user').click()
  let userDlg = modal(page)
  await userDlg.getByLabel('Full name').fill('Samira Al-Mansoor')
  await userDlg.getByLabel('Email').fill('samira@example.test')
  await userDlg.getByLabel('Role').selectOption('project_manager')

  // Default generated temporary password stays strong (>= 16 chars mixed classes)
  const generatedPw = await userDlg.getByLabel(/Temporary password/).inputValue()
  expect(generatedPw.length).toBeGreaterThanOrEqual(16)
  expect(/[A-Z]/.test(generatedPw) && /[a-z]/.test(generatedPw) && /[0-9]/.test(generatedPw)).toBe(
    true,
  )

  // 5-char password rejected; simple 6-char lowercase password accepted
  await userDlg.getByLabel(/Temporary password/).fill('12345')
  await button(userDlg, 'Create user').click()
  await expect(userDlg.getByRole('alert')).toContainText('at least 6 characters')

  await userDlg.getByLabel(/Temporary password/).fill('abcdef')
  await button(userDlg, 'Create user').click()
  await expect(userDlg).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Created Samira Al-Mansoor')

  // Sign in as Samira -> Password Change Gate enforces 6-char minimum without complexity classes
  const userCtx = await browser.newContext()
  const userPage = await userCtx.newPage()
  try {
    await userPage.setViewportSize({ width: 1280, height: 840 })
    await installRoutes(userPage, null)
    await userPage.addInitScript(() => {
      const sw = navigator.serviceWorker
      const register = sw.register.bind(sw)
      sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
    })
    await userPage.goto('/')
    await capture(userPage, browserName, '04-signin-light-1280')

    await field(userPage, 'Email').fill('samira@example.test')
    await field(userPage, 'Password').fill('abcdef')
    await button(userPage, 'Sign in').click()

    await expect(userPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    await expect(userPage.getByText(/Use at least 6 characters/)).toBeVisible()
    await field(userPage, 'New password').fill('12345')
    await expect(userPage.getByRole('alert')).toContainText('at least 6 characters')
    await expect(button(userPage, 'Set new password')).toBeDisabled()
    await capture(userPage, browserName, '05-password-gate-light-1280')

    // 6 simple lowercase letters succeed and establish a fresh authenticated session!
    await field(userPage, 'New password').fill('simple')
    await field(userPage, 'Confirm new password').fill('simple')
    await expect(button(userPage, 'Set new password')).toBeEnabled()
    await button(userPage, 'Set new password').click()
    await expect(userPage.locator('header .role-project_manager')).toHaveText('PM')
    await expect(userPage.locator('tbody')).toContainText('Checkout')
  } finally {
    await userCtx.close()
  }

  // Admin password reset also supports simple 6-character passwords
  await page.getByRole('button', { name: 'Reset password for Samira Al-Mansoor' }).click()
  userDlg = modal(page)
  const resetGenerated = await userDlg
    .getByRole('textbox', { name: 'New temporary password' })
    .inputValue()
  expect(resetGenerated.length).toBeGreaterThanOrEqual(16)
  await userDlg.getByRole('textbox', { name: 'New temporary password' }).fill('12345')
  await button(userDlg, 'Confirm password reset').click()
  await expect(userDlg.getByRole('alert')).toContainText('at least 6 characters')
  await userDlg.getByRole('textbox', { name: 'New temporary password' }).fill('reset6')
  await button(userDlg, 'Confirm password reset').click()
  await expect(userDlg).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Password reset for Samira Al-Mansoor')

  expect(errors, 'Zero console/page errors during V2.1 functional checks').toEqual([])
})

test('V2.1: responsive zero-overflow audit across 320..1920 px in Light & Dark themes with RTL rendering', async ({
  page,
  browserName,
}) => {
  test.setTimeout(150000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  // Seed multilingual + RTL dataset
  const cAdmin = await db.connect(member)
  const add = async (kind, item) =>
    (await cAdmin.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item]))
      .rows[0].id

  const acct = await add('account', { name: 'Global Horizons' })
  const prod = await add('product', { accountId: acct, name: 'Localization Suite' })
  const cat = await add('category', { name: 'Navigation', notes: '' })

  await add('term', {
    accountId: acct,
    productId: prod,
    categoryId: cat,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Billing cycle',
    target: 'Faturalandırma dönemi',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Your billing cycle renews on the first of each month.',
        target: 'Faturalandırma döneminiz her ayın ilk günü yenilenir.',
      },
      {
        mode: 'target_only',
        target: 'Yeni faturalandırma dönemi başladı.',
      },
    ],
    notes: 'Use consistently across invoices and account settings.',
  })
  await add('term', {
    accountId: acct,
    productId: null,
    categoryId: cat,
    sourceLocale: 'en-US',
    targetLocale: 'ar-SA',
    source: 'Notification preferences',
    target: 'تفضيلات الإشعارات',
    partOfSpeech: 'noun',
    provenance: 'user_contribution',
    examples: [
      {
        mode: 'bilingual',
        source: 'Review your notification preferences anytime.',
        target: 'راجع تفضيلات الإشعارات في أي وقت.',
      },
    ],
    notes: 'RTL Arabic entry for responsive readability verification.',
  })

  await login(page, member)
  await selectScope(page, 'Account', acct)
  await expect(page.locator('tbody')).toContainText('Billing cycle')

  // Verify zero unintended horizontal overflow across ALL 8 required representative widths
  const widths = [320, 375, 390, 430, 768, 1024, 1440, 1920]
  for (const width of widths) {
    const height = width < 700 ? 844 : 900
    await page.setViewportSize({ width, height })
    await expect(page.locator('tbody tr.details-row')).toHaveCount(0)
    await assertNoHorizontalOverflow(page, `Glossary collapsed @${width}px`)

    // Expand the first row and verify expanded accordion fits without horizontal overflow
    // The center of a row may be an action button at tablet widths.
    const firstRow = page.locator('tbody tr.term-row').first()
    await firstRow.getByRole('button', { name: /^Expand details for / }).click()
    await expect(page.locator('.term-details')).toBeVisible()
    await assertNoHorizontalOverflow(page, `Glossary expanded @${width}px`)

    if ([320, 390, 768, 1440].includes(width)) {
      await capture(page, browserName, `06-workspace-expanded-light-${width}`, width <= 768)
    }
    await firstRow.getByRole('button', { name: /^Collapse details for / }).click()
    await expect(page.locator('.term-details')).toHaveCount(0)
  }

  // Verify RTL Arabic view at desktop (1440px) and mobile (390px)
  await page.getByLabel('Language pair', { exact: true }).selectOption('en-US->ar-SA')
  await expect(page.locator('tbody')).toContainText('تفضيلات الإشعارات')
  await page.getByRole('button', { name: /^Expand details for / }).first().click()
  await expect(page.locator('.term-details')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await assertNoHorizontalOverflow(page, 'RTL Arabic mobile @390px')
  await capture(page, browserName, '07-workspace-rtl-arabic-light-390', true)

  // Verify Dark theme across mobile (320px, 390px), tablet (768px), desktop (1440px) + dialogs + Admin pages
  await page.getByLabel('Theme').selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByLabel('Language pair', { exact: true }).selectOption('en-US->tr-TR')
  await expect(page.locator('tbody')).toContainText('Billing cycle')
  await page.getByRole('button', { name: /^Expand details for / }).first().click()
  await expect(page.locator('.term-details')).toBeVisible()

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
    await assertNoHorizontalOverflow(page, `Glossary dark @${width}px`)
    await capture(page, browserName, `08-workspace-dark-${width}`, width <= 768)
  }

  // Inspect Add Term dialog at 390px mobile (Dark) — verify Close tooltip does NOT auto-open on mount
  await page.mouse.move(0, 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, 'Add term').click()
  await expect(modal(page)).toBeVisible()
  await expect(modal(page).getByRole('tooltip', { name: 'Close' })).not.toBeVisible()
  await assertNoHorizontalOverflow(page, 'Add term dialog @390px')
  await capture(page, browserName, '09-add-term-dark-390')
  await button(modal(page), 'Cancel').click()

  // Inspect Import Preview & Export Dialog & Recycle Bin at 390px (Light) and 1440px (Light)
  await page.getByLabel('Theme').selectOption('light')
  await page.setViewportSize({ width: 1440, height: 900 })
  await button(page, 'Export').click()
  await expect(modal(page)).toBeVisible()
  await expect(modal(page).getByRole('tooltip', { name: 'Close' })).not.toBeVisible()
  await capture(page, browserName, '10-export-dialog-light-1440')
  await modal(page).getByRole('button', { name: 'Close', exact: true }).click()

  await button(page, 'Import').click()
  await modal(page)
    .getByLabel('Paste spreadsheet rows')
    .fill('Source\tTarget\tPart of Speech\nInvoice\tFatura\tNoun\nReceipt\tMakbuz\tNoun')
  await modal(page).getByLabel('First row has headings').check()
  await button(modal(page), 'Preview paste').click()
  await assertNoHorizontalOverflow(page, 'Import preview @1440px')
  await capture(page, browserName, '11-import-preview-light-1440')
  await page.setViewportSize({ width: 390, height: 844 })
  await assertNoHorizontalOverflow(page, 'Import preview @390px')
  await capture(page, browserName, '12-import-preview-light-390')
  await button(modal(page), 'Cancel').click()

  await page.getByTitle('Recycle bin').click()
  await expect(modal(page).getByText('Loading…')).toHaveCount(0)
  await assertNoHorizontalOverflow(page, 'Recycle bin @390px')
  await capture(page, browserName, '13-recycle-bin-light-390')
  await modal(page).getByRole('button', { name: 'Close', exact: true }).click()

  // Inspect Users, Terminology Log, and Administrator Log across 320px, 390px, 768px, 1440px (Light & Dark)
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  for (const [linkName, slug] of [
    ['Users', 'users'],
    ['Terminology Log', 'terminology-log'],
    ['Administrator Log', 'administrator-log'],
  ]) {
    await nav.getByRole('link', { name: linkName, exact: true }).click()
    await expect(page.getByRole('heading', { name: linkName, exact: true })).toBeVisible()
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
      await assertNoHorizontalOverflow(page, `${linkName} @${width}px`)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await capture(page, browserName, `14-admin-${slug}-light-1440`)
    await page.getByLabel('Theme').selectOption('dark')
    await page.setViewportSize({ width: 390, height: 844 })
    await assertNoHorizontalOverflow(page, `${linkName} dark @390px`)
    await capture(page, browserName, `15-admin-${slug}-dark-390`, true)
    await page.getByLabel('Theme').selectOption('light')
  }

  expect(errors, 'Zero console/page errors during responsive audit').toEqual([])
})
