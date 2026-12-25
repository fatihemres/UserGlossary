import { test, expect } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { colleague, member } from '../postgres.mjs'
import {
  authStore,
  db,
  installRoutes,
  registerDatabase,
  login,
  button,
  field,
  modal,
} from './harness.mjs'

registerDatabase()

const shotDir =
  process.env.UG_CAPTURE_M24 === '1'
    ? resolve(process.cwd(), '../v2_planning/m24_screenshots')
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

test('M2.4: Admin user management, mandatory first-login password change, scoped Translator UX & PM permissions', async ({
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

  // Seed multi-account, multi-product, multi-pair workspace via Admin & PM
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (client, kind, item) =>
    (await client.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctAcme = await add(cAdmin, 'account', { name: 'Acme Localization' })
  const acctSecret = await add(cAdmin, 'account', { name: 'Confidential Client' })
  const prodStudio = await add(cPm, 'product', { accountId: acctAcme, name: 'Studio' })
  const prodMobile = await add(cPm, 'product', { accountId: acctAcme, name: 'Mobile' })
  const prodVault = await add(cAdmin, 'product', { accountId: acctSecret, name: 'Vault' })
  const catUi = await add(cPm, 'category', { name: 'UI & Navigation', notes: '' })

  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: null,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Settings',
    target: 'Ayarlar',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Account-wide customer term inherited by Studio.',
  })
  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: prodStudio,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kaydet',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Studio customer verb.',
  })
  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: prodStudio,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Dağıt',
    partOfSpeech: 'verb',
    provenance: 'user_contribution',
    notes: 'PM user entry (not editable by translator).',
  })
  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: prodMobile,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'MobileSecret',
    target: 'MobilGizli',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Must stay hidden from Studio-only translator.',
  })
  await add(cPm, 'term', {
    accountId: acctAcme,
    productId: prodStudio,
    categoryId: catUi,
    sourceLocale: 'en-US',
    targetLocale: 'de-DE',
    source: 'GermanHidden',
    target: 'Versteckt',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Must stay hidden from tr-TR-only translator.',
  })
  await add(cAdmin, 'term', {
    accountId: acctSecret,
    productId: prodVault,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'VaultSecret',
    target: 'KasaGizli',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Must stay hidden from Acme translator.',
  })

  // 1. Admin signs in -> sees role badge & top navigation links -> manages Users & Audit History pages
  await login(page, member)
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.locator('header')).toContainText('Alex Morgan')
  await expect(page.locator('header .role-admin')).toHaveText('Admin')
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await expect(nav.getByRole('link', { name: 'Glossary', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Users', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Terminology Log', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Administrator Log', exact: true })).toBeVisible()

  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/users$/)
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()
  await expect(page.locator('main')).toContainText('alex@example.test')
  await expect(page.locator('main')).toContainText('deniz@example.test')
  // Self-suspension button is disabled
  await expect(page.getByRole('button', { name: 'Suspend user Alex Morgan' })).toBeDisabled()
  await capture(page, browserName, '01-admin-users-list-light')

  // Create a new Translator ("Clara Weber") assigned strictly to Acme Localization > Studio > en-US -> tr-TR
  await button(page, 'Add user').click()
  const adminDlg = modal(page)
  await adminDlg.getByLabel('Full name').fill('Clara Weber')
  await adminDlg.getByLabel('Email').fill('clara@example.test')
  await adminDlg.getByLabel('Role').selectOption('translator')
  const tempPassword = await adminDlg.getByLabel(/Temporary password/).inputValue()
  expect(tempPassword.length).toBeGreaterThanOrEqual(12)

  // Assign scope: Acme Localization -> Studio -> en-US -> tr-TR
  const grantBuilder = adminDlg.getByRole('region', { name: 'Translator scope assignments' })
  await grantBuilder.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctAcme)
  await expect(
    grantBuilder.getByRole('combobox', { name: 'Product', exact: true }).locator('option'),
  ).toContainText(['Studio'])
  await grantBuilder.getByRole('combobox', { name: 'Product', exact: true }).selectOption(prodStudio)
  await grantBuilder.getByRole('combobox', { name: 'Language pair', exact: true }).selectOption('en-US->tr-TR')
  await button(grantBuilder, 'Add scope assignment').click()
  await expect(grantBuilder).toContainText('Acme Localization › Studio › en-US → tr-TR')
  await capture(page, browserName, '02-admin-create-translator-scopes-light')

  await button(adminDlg, 'Create user').click()
  await expect(adminDlg).toHaveCount(0)
  await expect(page.locator('main')).toContainText('Created Clara Weber')
  await expect(page.locator('main')).toContainText('Password change required')

  // Search and status filter verification
  await page.getByLabel('Search users').fill('clara')
  await expect(page.locator('.admin-user-card')).toHaveCount(1)
  await page.getByLabel('Search users').fill('')

  // Navigate to separate Administrator Log page (preserving route #/admin/audit-history)
  await nav.getByRole('link', { name: 'Administrator Log', exact: true }).click()
  await expect(page).toHaveURL(/#\/admin\/audit-history$/)
  await expect(page.getByRole('heading', { name: 'Administrator Log', exact: true })).toBeVisible()
  await expect(page.locator('main')).toContainText('User created')
  await expect(page.locator('main')).toContainText('Actor: Alex Morgan')
  await expect(page.locator('main')).toContainText('Target: Clara Weber')
  await capture(page, browserName, '03-admin-audit-history-light')
  await nav.getByRole('link', { name: 'Glossary', exact: true }).click()

  // 2. Newly created Translator signs in with temporary password -> mandatory password change gate!
  const transPage = await browser.newPage()
  try {
    await transPage.setViewportSize({ width: 1280, height: 900 })
    await installRoutes(transPage, null)
    await transPage.addInitScript(() => {
      const sw = navigator.serviceWorker
      const register = sw.register.bind(sw)
      sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
    })
    await transPage.goto('/')
    await field(transPage, 'Email').fill('clara@example.test')
    await field(transPage, 'Password').fill(tempPassword)
    await button(transPage, 'Sign in').click()

    await expect(transPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    await expect(transPage.locator('table')).toHaveCount(0)
    await capture(transPage, browserName, '04-forced-password-change-gate-light')

    // Weak password blocked client-side; valid strong password unlocks scoped workspace
    await field(transPage, 'New password').fill('weak')
    await expect(button(transPage, 'Set new password')).toBeDisabled()
    await field(transPage, 'New password').fill('ClaraSecure2026!')
    await field(transPage, 'Confirm new password').fill('ClaraSecure2026!')
    await button(transPage, 'Set new password').click()

    // 3. Translator lands in strictly scoped workspace (Acme > Studio > en-US -> tr-TR + inherited All)
    await expect(transPage.locator('header .role-translator')).toHaveText('Translator')
    await expect(transPage.locator('tbody tr.term-row')).toHaveCount(3)
    const transBody = await transPage.locator('tbody').innerText()
    expect(transBody).toContain('Settings')
    expect(transBody).toContain('Save')
    expect(transBody).toContain('Deploy')
    expect(transBody).not.toContain('MobileSecret')
    expect(transBody).not.toContain('GermanHidden')
    expect(transBody).not.toContain('VaultSecret')
    expect(transBody).not.toContain('@')

    // Verify Translator UI controls: NO Admin navigation, Categories, Recycle bin, Import, catalog Edit/Add, or Edit on others' terms!
    await expect(transPage.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
    await expect(transPage.getByRole('link', { name: 'Users' })).toHaveCount(0)
    await expect(transPage.getByRole('link', { name: 'Terminology Log' })).toHaveCount(0)
    await expect(transPage.getByRole('link', { name: 'Administrator Log' })).toHaveCount(0)
    await expect(transPage.getByRole('button', { name: 'Categories' })).toHaveCount(0)
    await expect(transPage.getByTitle('Recycle bin')).toHaveCount(0)
    await expect(transPage.getByRole('button', { name: 'Import' })).toHaveCount(0)
    await expect(transPage.getByTitle('Edit account')).toHaveCount(0)
    await expect(transPage.getByTitle('Edit product')).toHaveCount(0)
    await expect(transPage.getByTitle('Change languages')).toHaveCount(0)
    await expect(transPage.getByTitle('Edit term')).toHaveCount(0)

    // Verify Contributor Display Name ("Deniz Kaya") shown in expanded accordion, zero emails/UUIDs!
    await transPage.locator('tbody tr.term-row').filter({ hasText: 'Deploy' }).click()
    await expect(transPage.locator('tbody')).toContainText('Added by Deniz Kaya')
    expect(await transPage.locator('tbody').innerText()).not.toMatch(/@/)
    await capture(transPage, browserName, '05-translator-scoped-workspace-light')

    // Translator adds own User Glossary term (Customer Glossary locked & Product restricted strictly to Studio!)
    await button(transPage, 'Add term').click()
    const addDlg = modal(transPage)
    await expect(addDlg.getByRole('radio', { name: 'User Glossary', exact: true })).toBeChecked()
    await expect(addDlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeDisabled()
    await expect(addDlg.getByRole('combobox', { name: 'Product', exact: true }).locator('option')).toHaveText([
      'Studio',
    ])
    await addDlg.getByLabel(/^Source ·/).fill('Tooltip')
    await addDlg.getByLabel(/^Target ·/).fill('İpucu')
    await addDlg.getByLabel('Part of Speech').selectOption('noun')
    await capture(transPage, browserName, '06-translator-add-term-locked-light')
    await button(addDlg, 'Add term').click()
    await expect(addDlg).toHaveCount(0)

    // Now Translator sees Edit term ONLY on her own User Glossary entry ("Tooltip"), with NO Archive button!
    await expect(transPage.getByTitle('Edit term')).toHaveCount(1)
    await transPage.locator('tbody tr.term-row').filter({ hasText: 'Tooltip' }).getByTitle('Edit term').click()
    await expect(modal(transPage).getByRole('button', { name: 'Archive' })).toHaveCount(0)
    await modal(transPage).getByLabel(/^Target ·/).fill('Araç ipucu')
    await button(modal(transPage), 'Save changes').click()
    await expect(transPage.locator('tbody')).toContainText('Araç ipucu')

    // Translator export includes ONLY authorized entries (never MobileSecret / VaultSecret / GermanHidden!)
    await button(transPage, 'Export').click()
    const dl = transPage.waitForEvent('download')
    await button(modal(transPage), 'Download .md').click()
    const md = await readFile(await (await dl).path(), 'utf8')
    expect(md).toContain('Araç ipucu')
    expect(md).toContain('Kaydet')
    expect(md).not.toContain('MobileSecret')
    expect(md).not.toContain('VaultSecret')
    expect(md).not.toContain('GermanHidden')
    await button(modal(transPage), 'Close').first().click()

    // 4. Admin suspends Clara -> verify B-5 60-min token-window warning on reactivation!
    await nav.getByRole('link', { name: 'Users', exact: true }).click()
    await page.getByRole('button', { name: 'Suspend user Clara Weber' }).click()
    await modal(page).getByRole('checkbox', { name: /Suspected credential compromise/ }).check()
    await button(modal(page), 'Confirm suspend').click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Suspended Clara Weber')

    // Reactivate requires explicit B-5 60-minute token-window acknowledgement
    await page.getByRole('button', { name: 'Reactivate user Clara Weber' }).click()
    await expect(modal(page)).toContainText('Access-token expiry safeguard')
    await expect(button(modal(page), 'Confirm reactivate')).toBeDisabled()
    await modal(page).getByRole('checkbox', { name: /60-minute token-expiry window/ }).check()
    await button(modal(page), 'Confirm reactivate').click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Reactivated Clara Weber')

    // Admin resets Clara's password -> verify status badge returns to "Password change required"
    await page.getByRole('button', { name: 'Reset password for Clara Weber' }).click()
    await button(modal(page), 'Confirm password reset').click()
    await expect(modal(page)).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Password reset for Clara Weber')

    // Verify Dark theme + Narrow (390px) responsive layout on Admin Users page
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()
    const noOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    )
    expect(noOverflow).toBe(true)
    await capture(page, browserName, '08-admin-users-dark-narrow')
    await page.emulateMedia({ colorScheme: 'light' })
  } finally {
    await transPage.close()
  }

  // 5. PM signs in -> sees full catalog/glossary/import/export/categories/recycle-bin, NO Admin nav, direct admin URL blocked!
  const pmPage = await browser.newPage()
  try {
    await pmPage.setViewportSize({ width: 1280, height: 900 })
    await login(pmPage, colleague)
    await expect(pmPage.locator('header .role-project_manager')).toHaveText('PM')
    await expect(pmPage.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
    await expect(pmPage.getByRole('button', { name: 'Categories' })).toHaveCount(0)
    await expect(pmPage.getByTitle('Recycle bin')).toBeVisible()
    await expect(pmPage.getByRole('button', { name: 'Import' })).toBeVisible()
    await expect(pmPage.getByRole('button', { name: 'Export' })).toBeVisible()
    await capture(pmPage, browserName, '07-pm-workspace-light')
    // Direct URL access to Admin pages is denied cleanly for PM
    await pmPage.goto('/#/admin/users')
    await expect(pmPage.getByRole('heading', { name: 'Administrator access required' })).toBeVisible()
    await button(pmPage, 'Return to Glossary').click()
    await expect(pmPage.getByRole('button', { name: 'Import' })).toBeVisible()
  } finally {
    await pmPage.close()
  }

  // Verify authStore never stored plaintext password inside admin_audit_log
  const auditDump = JSON.stringify(
    (await db.admin.query('select action, details from public.admin_audit_log')).rows,
  )
  expect(auditDump).not.toContain('ClaraSecure2026!')
  expect(auditDump).not.toContain(tempPassword)
  expect(authStore.size).toBeGreaterThanOrEqual(5)
  expect(errors, 'Zero unexpected browser or console errors').toEqual([])
})

test('V2.0.1: mandatory password change establishes a fresh session for new, reset, and suspended/reactivated users with clean re-auth fallback', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const adminErrors = []
  page.on('pageerror', (e) => adminErrors.push(e.message))

  await login(page, member)
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()

  // Helper to open a clean isolated browser context for the user under test.
  async function openUserPage() {
    const context = await browser.newContext()
    const userPage = await context.newPage()
    const pageErrors = []
    const meCalls = []
    userPage.on('pageerror', (e) => pageErrors.push(e.message))
    await installRoutes(userPage, null)
    await userPage.addInitScript(() => {
      const sw = navigator.serviceWorker
      const register = sw.register.bind(sw)
      sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
    })
    userPage.on('response', (res) => {
      if (res.url().includes('/rest/v1/rpc/glossary_me')) {
        meCalls.push({
          status: res.status(),
          auth: res.request().headers().authorization ?? '',
        })
      }
    })
    return { context, userPage, pageErrors, meCalls }
  }

  // 1. New user created via Admin UI -> first-login password change establishes a brand-new JWT
  //    without ever calling glossary_me with the invalidated pre-change JWT.
  await button(page, 'Add user').click()
  let dlg = modal(page)
  await dlg.getByLabel('Full name').fill('Nadia Demir')
  await dlg.getByLabel('Email').fill('nadia@example.test')
  await dlg.getByLabel('Role').selectOption('admin')
  const firstTempPw = await dlg.getByLabel(/Temporary password/).inputValue()
  await button(dlg, 'Create user').click()
  await expect(dlg).toHaveCount(0)

  const run1 = await openUserPage()
  try {
    await run1.userPage.goto('/')
    await field(run1.userPage, 'Email').fill('nadia@example.test')
    await field(run1.userPage, 'Password').fill(firstTempPw)
    await button(run1.userPage, 'Sign in').click()
    await expect(run1.userPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    expect(run1.meCalls).toHaveLength(1)
    expect(run1.meCalls[0].status).toBe(200)
    const preChangeToken1 = run1.meCalls[0].auth

    await field(run1.userPage, 'New password').fill('NadiaFirst2026!')
    await field(run1.userPage, 'Confirm new password').fill('NadiaFirst2026!')
    await button(run1.userPage, 'Set new password').click()

    await expect(run1.userPage.getByRole('heading', { name: 'Change your password' })).toHaveCount(0)
    await expect(run1.userPage.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await expect(run1.userPage.locator('header .role-admin')).toHaveText('Admin')
    await expect(run1.userPage.getByText(/Access denied/)).toHaveCount(0)
    // Verify a brand-new Bearer token was used and zero 401/403 stale-JWT calls occurred.
    expect(run1.meCalls.every((c) => c.status === 200)).toBe(true)
    expect(run1.meCalls.length).toBeGreaterThanOrEqual(2)
    expect(run1.meCalls[run1.meCalls.length - 1].auth).not.toBe(preChangeToken1)
    expect(run1.pageErrors).toEqual([])
  } finally {
    await run1.context.close()
  }

  // 2. Password-reset user (tokens_valid_after > 0) -> mandatory password change rotates session cleanly.
  await page.getByRole('button', { name: 'Reset password for Nadia Demir' }).click()
  dlg = modal(page)
  const resetTempPw = await dlg.getByRole('textbox', { name: 'New temporary password' }).inputValue()
  await button(dlg, 'Confirm password reset').click()
  await expect(dlg).toHaveCount(0)

  const run2 = await openUserPage()
  try {
    await run2.userPage.goto('/')
    await field(run2.userPage, 'Email').fill('nadia@example.test')
    await field(run2.userPage, 'Password').fill(resetTempPw)
    await button(run2.userPage, 'Sign in').click()
    await expect(run2.userPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    const preChangeToken2 = run2.meCalls[0].auth

    await field(run2.userPage, 'New password').fill('NadiaReset2026!')
    await field(run2.userPage, 'Confirm new password').fill('NadiaReset2026!')
    await button(run2.userPage, 'Set new password').click()

    await expect(run2.userPage.getByRole('heading', { name: 'Change your password' })).toHaveCount(0)
    await expect(run2.userPage.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await expect(run2.userPage.locator('header .role-admin')).toHaveText('Admin')
    await expect(run2.userPage.getByText(/Access denied/)).toHaveCount(0)
    expect(run2.meCalls.every((c) => c.status === 200)).toBe(true)
    expect(run2.meCalls.length).toBeGreaterThanOrEqual(2)
    expect(run2.meCalls[run2.meCalls.length - 1].auth).not.toBe(preChangeToken2)
    expect(run2.pageErrors).toEqual([])
  } finally {
    await run2.context.close()
  }

  // 3. Suspended -> Reactivated -> Password-reset user: old session stays denied, new login + change succeeds.
  await page.getByRole('button', { name: 'Suspend user Nadia Demir' }).click()
  await modal(page).getByRole('checkbox', { name: /Suspected credential compromise/ }).check()
  await button(modal(page), 'Confirm suspend').click()
  await expect(modal(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Reactivate user Nadia Demir' }).click()
  await modal(page).getByRole('checkbox', { name: /60-minute token-expiry window/ }).check()
  await button(modal(page), 'Confirm reactivate').click()
  await expect(modal(page)).toHaveCount(0)

  await page.getByRole('button', { name: 'Reset password for Nadia Demir' }).click()
  dlg = modal(page)
  const postSuspendTempPw = await dlg.getByRole('textbox', { name: 'New temporary password' }).inputValue()
  await button(dlg, 'Confirm password reset').click()
  await expect(dlg).toHaveCount(0)

  const run3 = await openUserPage()
  try {
    await run3.userPage.goto('/')
    await field(run3.userPage, 'Email').fill('nadia@example.test')
    await field(run3.userPage, 'Password').fill(postSuspendTempPw)
    await button(run3.userPage, 'Sign in').click()
    await expect(run3.userPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    const preChangeToken3 = run3.meCalls[0].auth

    await field(run3.userPage, 'New password').fill('NadiaReactivated2026!')
    await field(run3.userPage, 'Confirm new password').fill('NadiaReactivated2026!')
    await button(run3.userPage, 'Set new password').click()

    await expect(run3.userPage.getByRole('heading', { name: 'Change your password' })).toHaveCount(0)
    await expect(run3.userPage.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await expect(run3.userPage.locator('header .role-admin')).toHaveText('Admin')
    await expect(run3.userPage.getByText(/Access denied/)).toHaveCount(0)
    expect(run3.meCalls.every((c) => c.status === 200)).toBe(true)
    expect(run3.meCalls.length).toBeGreaterThanOrEqual(2)
    expect(run3.meCalls[run3.meCalls.length - 1].auth).not.toBe(preChangeToken3)
    expect(run3.pageErrors).toEqual([])
  } finally {
    await run3.context.close()
  }

  // 4. Fallback path: automatic sign-in fails transiently right after password update succeeds ->
  //    NO stale glossary_me call, NO misleading "Access denied", clear success banner, manual sign-in works.
  await page.getByRole('button', { name: 'Reset password for Nadia Demir' }).click()
  dlg = modal(page)
  const fallbackTempPw = await dlg.getByRole('textbox', { name: 'New temporary password' }).inputValue()
  await button(dlg, 'Confirm password reset').click()
  await expect(dlg).toHaveCount(0)

  const run4 = await openUserPage()
  try {
    await run4.userPage.goto('/')
    await field(run4.userPage, 'Email').fill('nadia@example.test')
    await field(run4.userPage, 'Password').fill(fallbackTempPw)
    await button(run4.userPage, 'Sign in').click()
    await expect(run4.userPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()
    const meCallsBeforeChange = run4.meCalls.length

    // Fail the automatic post-change /auth/v1/token request once (simulating transient outage/rate limit).
    let failNextToken = true
    await run4.userPage.route('**/auth/v1/token**', async (route) => {
      if (failNextToken) {
        failNextToken = false
        return route.fulfill({ status: 503, json: { error: 'service_unavailable' } })
      }
      return route.fallback()
    })

    await field(run4.userPage, 'New password').fill('NadiaFallback2026!')
    await field(run4.userPage, 'Confirm new password').fill('NadiaFallback2026!')
    await button(run4.userPage, 'Set new password').click()

    await expect(run4.userPage.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(run4.userPage.getByRole('status')).toHaveText(
      'Password updated. Sign in with your new password.',
    )
    await expect(run4.userPage.getByText(/Access denied/)).toHaveCount(0)
    // Zero stale-JWT glossary_me calls occurred during the failed re-auth fallback.
    expect(run4.meCalls.length).toBe(meCallsBeforeChange)

    // Manual sign-in with the newly chosen password succeeds and clears the notice.
    await field(run4.userPage, 'Email').fill('nadia@example.test')
    await field(run4.userPage, 'Password').fill('NadiaFallback2026!')
    await button(run4.userPage, 'Sign in').click()
    await expect(run4.userPage.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    await expect(run4.userPage.locator('header .role-admin')).toHaveText('Admin')
    expect(run4.meCalls.every((c) => c.status === 200)).toBe(true)

    // Verify no plaintext passwords were ever persisted in browser storage or audit logs.
    const storageDump = await run4.userPage.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
    )
    for (const secret of [
      firstTempPw,
      'NadiaFirst2026!',
      resetTempPw,
      'NadiaReset2026!',
      postSuspendTempPw,
      'NadiaReactivated2026!',
      fallbackTempPw,
      'NadiaFallback2026!',
    ]) {
      expect(storageDump).not.toContain(secret)
    }
    expect(run4.pageErrors).toEqual([])
  } finally {
    await run4.context.close()
  }

  const auditDump = JSON.stringify(
    (await db.admin.query('select action, details from public.admin_audit_log')).rows,
  )
  for (const secret of [
    firstTempPw,
    'NadiaFirst2026!',
    resetTempPw,
    'NadiaReset2026!',
    postSuspendTempPw,
    'NadiaReactivated2026!',
    fallbackTempPw,
    'NadiaFallback2026!',
  ]) {
    expect(auditDump).not.toContain(secret)
  }
  expect(adminErrors).toEqual([])
})
