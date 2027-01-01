import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { member, translator } from '../postgres.mjs'
import {
  button,
  db,
  expectWorkspaceReady,
  field,
  installRoutes,
  login,
  registerDatabase,
  selectAccount,
  selectScope,
} from './harness.mjs'

registerDatabase()

const captureDir = process.env.UG_CAPTURE_V212 ? resolve(process.env.UG_CAPTURE_V212) : null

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

test('V2.1.2: searchable Account dropdown limits height to 10 rows, prioritizes 5 recent then alphabetical without duplicates, supports keyboard/Escape/focus, and adapts to themes & viewports', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  const runTag = Date.now().toString(36).slice(-4)
  const c = await db.connect(member)
  const accounts = []
  const names = [
    `Zeta ${runTag}`,
    `Alpha ${runTag}`,
    `Beta ${runTag}`,
    `Gamma ${runTag}`,
    `Delta ${runTag}`,
    `Epsilon ${runTag}`,
    `Eta ${runTag}`,
    `Theta ${runTag}`,
    `Iota ${runTag}`,
    `Kappa ${runTag}`,
    `Lambda ${runTag}`,
    `Mu ${runTag}`,
    `Nu ${runTag}`,
    `Xi ${runTag}`,
    `Omega ${runTag}`,
  ]
  for (const name of names) {
    const id = (await c.query("select glossary_write_v2('account','create',$1) id", [{ name, notes: '' }]))
      .rows[0].id
    accounts.push({ id, name })
  }
  const byName = Object.fromEntries(accounts.map((a) => [a.name.split(' ')[0], a]))

  // Add a product and distinct terms to confirm account switching resets product & syncs workspace cleanly
  const alphaProdId = (
    await c.query("select glossary_write_v2('product','create',$1) id", [
      { accountId: byName.Alpha.id, name: 'Core App', notes: '' },
    ])
  ).rows[0].id
  await c.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId: byName.Alpha.id,
      productId: alphaProdId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'AlphaScopedTerm',
      target: 'AlfaTerim',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: '',
      examples: [],
    },
  ])
  await c.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId: byName.Omega.id,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'OmegaAccountTerm',
      target: 'OmegaTerim',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: '',
      examples: [],
    },
  ])

  await login(page, member)
  await expectWorkspaceReady(page)

  const trigger = page.getByRole('combobox', { name: 'Account', exact: true })
  const listbox = page.getByRole('listbox', { name: 'Account options', exact: true })
  const searchBox = page.getByRole('searchbox', { name: 'Search accounts', exact: true })

  // 1. Open dropdown and verify placement below trigger + 10-row visible limit + scrollable access to all accounts
  await trigger.click()
  await expect(listbox).toBeVisible()
  await expect(searchBox).toBeFocused()

  const openMetrics = await page.evaluate(() => {
    const trig = document.querySelector('button.account-trigger').getBoundingClientRect()
    const drop = document.querySelector('.account-dropdown').getBoundingClientRect()
    const list = document.querySelector('.account-listbox')
    const listRect = list.getBoundingClientRect()
    const options = Array.from(list.querySelectorAll('[role="option"]'))
    const rowHeight = options[0]?.getBoundingClientRect().height || 36
    const searchIcon = document.querySelector('.account-search-wrap > svg').getBoundingClientRect()
    const searchInputEl = document.querySelector('.account-search-input')
    const searchInputRect = searchInputEl.getBoundingClientRect()
    const searchPaddingLeft = parseFloat(getComputedStyle(searchInputEl).paddingLeft)
    return {
      trigBottom: trig.bottom,
      dropTop: drop.top,
      listHeight: listRect.height,
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
      rowHeight,
      optionCount: options.length,
      ids: options.map((o) => o.getAttribute('data-account-id')),
      searchIconRight: searchIcon.right,
      searchTextStart: searchInputRect.left + searchPaddingLeft,
      searchPaddingLeft,
    }
  })
  expect(openMetrics.dropTop).toBeGreaterThanOrEqual(openMetrics.trigBottom - 1)
  expect(openMetrics.searchPaddingLeft).toBeGreaterThanOrEqual(32)
  expect(openMetrics.searchIconRight).toBeLessThanOrEqual(openMetrics.searchTextStart - 4)
  expect(openMetrics.listHeight).toBeLessThanOrEqual(openMetrics.rowHeight * 10 + 12)
  expect(openMetrics.scrollHeight).toBeGreaterThan(openMetrics.clientHeight)
  expect(openMetrics.optionCount).toBeGreaterThanOrEqual(15)
  expect(new Set(openMetrics.ids).size).toBe(openMetrics.ids.length)

  // Verify Escape closes dropdown without changing selection and restores focus to trigger
  const initialAccountId = await trigger.getAttribute('data-account-id')
  await page.keyboard.press('Escape')
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-account-id', initialAccountId)
  await expect(trigger).toBeFocused()

  // 2. Select 6 distinct accounts via click, search + Enter, and keyboard ArrowDown + Enter
  await selectAccount(page, byName.Alpha.id)
  await selectScope(page, 'Product', alphaProdId)
  await expect(page.locator('tbody')).toContainText('AlphaScopedTerm')

  // Switching to Omega via search + Enter must reset Product to All and load Omega's term
  await trigger.click()
  await searchBox.fill(byName.Omega.name)
  await expect(listbox.locator('[role="option"]')).toHaveCount(1)
  await expect(listbox.locator('[role="option"]')).toHaveText(byName.Omega.name)
  await page.keyboard.press('Enter')
  await expectWorkspaceReady(page)
  await expect(trigger).toHaveAttribute('data-account-id', byName.Omega.id)
  await expect(field(page, 'Product')).toHaveValue('')
  await expect(page.locator('tbody')).toContainText('OmegaAccountTerm')

  // Select 4 more accounts so 6 total have been chosen (Alpha -> Omega -> Zeta -> Theta -> Mu -> Beta)
  await selectAccount(page, byName.Zeta.id)
  await selectAccount(page, byName.Theta.id)
  await selectAccount(page, byName.Mu.id)

  // Use keyboard ArrowDown on trigger to open, type Beta, and press Enter
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  await expect(listbox).toBeVisible()
  await expect(searchBox).toBeFocused()
  await searchBox.fill(`Beta ${runTag}`)
  await expect(listbox.locator('[role="option"]')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expectWorkspaceReady(page)
  await expect(trigger).toHaveAttribute('data-account-id', byName.Beta.id)

  // 3. Reopen dropdown and verify: top 5 Recent in MRU order, remaining alphabetical, ZERO duplicates
  await trigger.click()
  await expect(listbox).toBeVisible()
  const groups = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('.account-listbox [role="option"]'))
    const recent = opts
      .filter((o) => o.getAttribute('data-account-group') === 'recent')
      .map((o) => ({ id: o.getAttribute('data-account-id'), name: o.textContent.trim() }))
    const alpha = opts
      .filter((o) => o.getAttribute('data-account-group') === 'alphabetical')
      .map((o) => ({ id: o.getAttribute('data-account-id'), name: o.textContent.trim() }))
    return {
      recent,
      alpha,
      allIds: opts.map((o) => o.getAttribute('data-account-id')),
    }
  })
  expect(groups.recent.map((x) => x.id)).toEqual([
    byName.Beta.id,
    byName.Mu.id,
    byName.Theta.id,
    byName.Zeta.id,
    byName.Omega.id,
  ])
  // 6th-oldest selection (Alpha) dropped out of Recent and returned to alphabetical section
  expect(groups.alpha.some((x) => x.id === byName.Alpha.id)).toBe(true)
  expect(groups.recent.some((x) => x.id === byName.Alpha.id)).toBe(false)
  // Zero duplicate entries across entire list
  expect(new Set(groups.allIds).size).toBe(groups.allIds.length)
  // Remaining accounts strictly alphabetical
  const alphaNames = groups.alpha.map((x) => x.name)
  const expectedAlpha = [...alphaNames].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  expect(alphaNames).toEqual(expectedAlpha)

  // Verify keyboard ArrowDown / ArrowUp moves aria-activedescendant cleanly
  const firstActive = await searchBox.getAttribute('aria-activedescendant')
  await page.keyboard.press('ArrowDown')
  const secondActive = await searchBox.getAttribute('aria-activedescendant')
  expect(secondActive).not.toBe(firstActive)
  await page.keyboard.press('ArrowUp')
  expect(await searchBox.getAttribute('aria-activedescendant')).toBe(firstActive)

  // Verify empty search state & clear search button
  await searchBox.fill('NoSuchCustomer9999')
  await expect(listbox).toContainText('No matching accounts')
  await page.getByRole('button', { name: 'Clear account search', exact: true }).click()
  await expect(listbox.locator('[role="option"]')).toHaveCount(groups.allIds.length)

  // 4. Verify minimal UUID-only localStorage persistence & zero cookies
  const storageCheck = await page.evaluate((uid) => {
    const raw = localStorage.getItem('ug-recent-accounts:' + uid)
    return {
      raw,
      parsed: raw ? JSON.parse(raw) : null,
      fullStorage: JSON.stringify(localStorage),
      cookies: document.cookie,
    }
  }, member)
  expect(storageCheck.cookies).toBe('')
  expect(storageCheck.parsed).toEqual([
    byName.Beta.id,
    byName.Mu.id,
    byName.Theta.id,
    byName.Zeta.id,
    byName.Omega.id,
  ])
  expect(storageCheck.raw).not.toContain(runTag)
  expect(storageCheck.fullStorage).not.toContain('OmegaAccountTerm')

  // 5. Capture responsive Light & Dark screenshots with Account dropdown open and verify zero horizontal overflow
  await page.keyboard.press('Escape')
  for (const theme of ['light', 'dark']) {
    await field(page, 'Theme').selectOption(theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const [label, size] of [
      ['desktop', { width: 1360, height: 900 }],
      ['tablet', { width: 820, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
      ['narrow320', { width: 320, height: 640 }],
    ]) {
      await page.setViewportSize(size)
      await trigger.click()
      await expect(listbox).toBeVisible()
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      )
      expect(overflow, `account-dropdown-${theme}-${label} overflow`).toBe(false)
      if (label === 'desktop' || label === 'tablet' || label === 'mobile') {
        await capture(page, browserName, `account-dropdown-${theme}-${label}`)
      }
      await page.keyboard.press('Escape')
      await expect(listbox).toHaveCount(0)
    }
  }

  expect(errors).toEqual([])
})

test('V2.1.2: recent accounts enforce user isolation, prune revoked account grants, and clear on membership withdrawal', async ({
  browser,
}) => {
  test.setTimeout(90000)
  const runTag = Date.now().toString(36).slice(-4)
  const c = await db.connect(member)
  const acctA = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `ScopeA ${runTag}`, notes: '' },
    ])
  ).rows[0].id
  const acctB = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `ScopeB ${runTag}`, notes: '' },
    ])
  ).rows[0].id

  // Grant Translator access to both ScopeA and ScopeB
  await db.admin.query(
    `insert into public.member_grants(user_id, account_id, product_id, source_locale, target_locale, permissions)
     values
       ($1, $2, null, 'en-US', 'tr-TR', '{"viewGlossary":true}'::jsonb),
       ($1, $3, null, 'en-US', 'tr-TR', '{"viewGlossary":true}'::jsonb)`,
    [translator, acctA, acctB],
  )

  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } })
  const page = await ctx.newPage()
  try {
    // 1. User A (Admin) selects ScopeB -> signs out -> User B (Colleague) logs in on same browser context
    await installRoutes(page, null)
    await page.addInitScript(() => {
      const sw = navigator.serviceWorker
      const register = sw.register.bind(sw)
      sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
    })
    await page.goto('/')
    await field(page, 'Email').fill('alex@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expectWorkspaceReady(page)
    await selectAccount(page, acctB)
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), member),
    ).toContain(acctB)

    await button(page, 'Sign out').click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()

    // Colleague logs in on the same shared browser -> must NOT see Admin's recent accounts
    await field(page, 'Email').fill('deniz@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expectWorkspaceReady(page)
    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    await expect(page.locator('.account-listbox [data-account-group="recent"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await button(page, 'Sign out').click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()

    // 2. Translator signs in, selects ScopeA then ScopeB -> both recorded under Translator's key
    await field(page, 'Email').fill('elena@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expectWorkspaceReady(page)
    await selectAccount(page, acctA)
    await selectAccount(page, acctB)
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), translator),
    ).toEqual([acctB, acctA])

    // Admin revokes Translator's grant to ScopeB in PostgreSQL!
    await db.admin.query(
      'delete from public.member_grants where user_id = $1 and account_id = $2',
      [translator, acctB],
    )
    await button(page, 'Refresh glossary').click()
    await expectWorkspaceReady(page)

    // ScopeB MUST NEVER be displayed in the Account dropdown AND must be pruned from localStorage
    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    const visibleIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.account-listbox [role="option"]')).map((o) =>
        o.getAttribute('data-account-id'),
      ),
    )
    expect(visibleIds).toContain(acctA)
    expect(visibleIds).not.toContain(acctB)
    await page.keyboard.press('Escape')
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), translator),
    ).toEqual([acctA])

    // 3. Admin withdraws Translator's membership -> access-denied clears Translator's recent accounts key!
    await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
      translator,
    ])
    await button(page, 'Refresh glossary').click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    expect(
      await page.evaluate((u) => localStorage.getItem('ug-recent-accounts:' + u), translator),
    ).toBeNull()
  } finally {
    await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
      translator,
    ])
    await db.admin.query(
      'delete from public.member_grants where user_id = $1 and account_id in ($2, $3)',
      [translator, acctA, acctB],
    )
    await ctx.close()
  }
})

test('V2.1.2: Appearance retains Light and Dark only, migrates legacy System preference to effective theme, and persists selection', async ({
  browser,
}) => {
  for (const [osScheme, expected] of [
    ['dark', 'dark'],
    ['light', 'light'],
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: 1360, height: 900 },
      colorScheme: osScheme,
    })
    const page = await ctx.newPage()
    try {
      await installRoutes(page, null)
      await page.addInitScript(() => {
        const sw = navigator.serviceWorker
        const register = sw.register.bind(sw)
        sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
        if (!window.__ugSeededSystemTheme) {
          window.__ugSeededSystemTheme = true
          if (localStorage.getItem('ug-theme') === null) {
            localStorage.setItem('ug-theme', 'system')
          }
        }
      })
      await page.goto('/')
      await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()

      // Only Light and Dark options exist (System is removed)
      const themeSelect = field(page, 'Theme')
      await expect(themeSelect.locator('option')).toHaveText(['Light', 'Dark'])
      await expect(themeSelect).toHaveValue(expected)
      await expect(page.locator('html')).toHaveAttribute('data-theme', expected)
      expect(await page.evaluate(() => localStorage.getItem('ug-theme'))).toBe(expected)

      // Changing OS color scheme afterward does NOT override migrated explicit theme
      await page.emulateMedia({ colorScheme: osScheme === 'dark' ? 'light' : 'dark' })
      await expect(page.locator('html')).toHaveAttribute('data-theme', expected)

      // Selecting the opposite theme persists across reload and into authenticated header
      const opposite = expected === 'dark' ? 'light' : 'dark'
      await themeSelect.selectOption(opposite)
      await expect(page.locator('html')).toHaveAttribute('data-theme', opposite)
      expect(await page.evaluate(() => localStorage.getItem('ug-theme'))).toBe(opposite)

      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-theme', opposite)
      await expect(field(page, 'Theme')).toHaveValue(opposite)
      await expect(field(page, 'Theme').locator('option')).toHaveText(['Light', 'Dark'])

      // Sign in and confirm authenticated header ThemePicker also offers Light & Dark only and keeps opposite
      await field(page, 'Email').fill('alex@example.test')
      await field(page, 'Password').fill('synthetic-only')
      await button(page, 'Sign in').click()
      await expect(page.locator('header')).toBeVisible()
      await expect(field(page, 'Theme').locator('option')).toHaveText(['Light', 'Dark'])
      await expect(field(page, 'Theme')).toHaveValue(opposite)
      await expect(page.locator('html')).toHaveAttribute('data-theme', opposite)
    } finally {
      await ctx.close()
    }
  }
})
