import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { colleague, member, translator } from '../postgres.mjs'
import {
  button,
  create,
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
  const initialAccountName = (await trigger.locator('.account-trigger-label').innerText()).trim()
  await page.keyboard.press('Escape')
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-account-id', initialAccountId)
  await expect(trigger.locator('.account-trigger-label')).toHaveText(initialAccountName)
  await expect(trigger).toBeFocused()

  // Verify outside-click dismissal closes dropdown without changing selection
  await trigger.click()
  await expect(listbox).toBeVisible()
  await page.getByRole('heading', { name: 'Glossary', exact: true }).click()
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-account-id', initialAccountId)
  await expect(trigger.locator('.account-trigger-label')).toHaveText(initialAccountName)

  // Verify Tab dismissal closes dropdown once focus leaves the Account combobox without changing selection
  await trigger.click()
  await expect(listbox).toBeVisible()
  await expect(searchBox).toBeFocused()
  for (let step = 0; step < 3; step++) {
    await page.keyboard.press('Tab')
    if ((await listbox.count()) === 0) break
  }
  await expect(listbox).toHaveCount(0)
  expect(
    await page.evaluate(() => !document.querySelector('.account-combobox')?.contains(document.activeElement)),
  ).toBe(true)
  await expect(trigger).toHaveAttribute('data-account-id', initialAccountId)
  await expect(trigger.locator('.account-trigger-label')).toHaveText(initialAccountName)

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

  // 4b. Scroll to the very last account (beyond initial 10 visible rows) and select it via click
  const lastOptionInfo = await page.evaluate(() => {
    const list = document.querySelector('.account-listbox')
    const opts = Array.from(list.querySelectorAll('[role="option"]'))
    const last = opts[opts.length - 1]
    const listRect = list.getBoundingClientRect()
    const lastRect = last.getBoundingClientRect()
    return {
      id: last.getAttribute('data-account-id'),
      name: last.querySelector('.account-option-name').textContent.trim(),
      initiallyBelowViewport: lastRect.bottom > listRect.bottom + 1,
    }
  })
  expect(lastOptionInfo.initiallyBelowViewport).toBe(true)
  await page.evaluate(() => {
    const list = document.querySelector('.account-listbox')
    list.scrollTop = list.scrollHeight
  })
  const lastAfterScroll = await page.evaluate(() => {
    const list = document.querySelector('.account-listbox')
    const opts = Array.from(list.querySelectorAll('[role="option"]'))
    const last = opts[opts.length - 1]
    const listRect = list.getBoundingClientRect()
    const lastRect = last.getBoundingClientRect()
    return {
      inViewport: lastRect.top >= listRect.top - 1 && lastRect.bottom <= listRect.bottom + 1,
    }
  })
  expect(lastAfterScroll.inViewport).toBe(true)
  await listbox.locator(`[role="option"][data-account-id="${lastOptionInfo.id}"]`).click()
  await expectWorkspaceReady(page)
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-account-id', lastOptionInfo.id)
  await expect(trigger.locator('.account-trigger-label')).toHaveText(lastOptionInfo.name)

  // 4c. Keyboard selection beyond the initially visible 10 rows (ArrowDown past row 10 + Enter)
  await trigger.focus()
  await page.keyboard.press('ArrowDown')
  await expect(listbox).toBeVisible()
  await expect(searchBox).toBeFocused()
  const beyondTen = await page.evaluate(() => {
    const list = document.querySelector('.account-listbox')
    const opts = Array.from(list.querySelectorAll('[role="option"]'))
    const targetIdx = Math.min(12, opts.length - 1)
    const target = opts[targetIdx]
    const listRect = list.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const activeId = document.querySelector('.account-search-input')?.getAttribute('aria-activedescendant')
    const startIdx = opts.findIndex((o) => o.id === activeId)
    return {
      startIdx,
      targetIdx,
      id: target.getAttribute('data-account-id'),
      name: target.querySelector('.account-option-name').textContent.trim(),
      initiallyBelowViewport: targetRect.bottom > listRect.bottom + 1,
    }
  })
  expect(beyondTen.startIdx).toBe(0)
  expect(beyondTen.targetIdx).toBeGreaterThanOrEqual(11)
  expect(beyondTen.initiallyBelowViewport).toBe(true)

  for (let i = 0; i < beyondTen.targetIdx; i++) {
    await page.keyboard.press('ArrowDown')
  }
  const keyboardTargetState = await page.evaluate((targetIdx) => {
    const list = document.querySelector('.account-listbox')
    const opts = Array.from(list.querySelectorAll('[role="option"]'))
    const target = opts[targetIdx]
    const activeId = document.querySelector('.account-search-input')?.getAttribute('aria-activedescendant')
    const listRect = list.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    return {
      activeMatchesTarget: activeId === target.id,
      scrolledIntoViewport:
        targetRect.top >= listRect.top - 1 && targetRect.bottom <= listRect.bottom + 1,
    }
  }, beyondTen.targetIdx)
  expect(keyboardTargetState.activeMatchesTarget).toBe(true)
  expect(keyboardTargetState.scrolledIntoViewport).toBe(true)

  await page.keyboard.press('Enter')
  await expectWorkspaceReady(page)
  await expect(listbox).toHaveCount(0)
  await expect(trigger).toHaveAttribute('data-account-id', beyondTen.id)
  await expect(trigger.locator('.account-trigger-label')).toHaveText(beyondTen.name)
  await expect(trigger).toBeFocused()

  // 5. Capture responsive Light & Dark screenshots with Account dropdown open and verify zero horizontal overflow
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

test('V2.1.2: recent accounts clear departing user on normal logout while preserving theme & other users, prune revoked grants on both refresh and open-editor Refresh & review latest, and clear on membership withdrawal', async ({
  browser,
}) => {
  test.setTimeout(90000)
  const runTag = Date.now().toString(36).slice(-4)
  const otherUserId = '00000000-0000-4000-8000-000000000099'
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
  const acctC = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `ScopeC ${runTag}`, notes: '' },
    ])
  ).rows[0].id

  // Grant Translator access to ScopeA (with add-term permission), ScopeB, and ScopeC
  await db.admin.query(
    `insert into public.member_grants(user_id, account_id, product_id, source_locale, target_locale, permissions)
     values
       ($1, $2, null, 'en-US', 'tr-TR', '{"viewGlossary":true,"createUserEntry":true}'::jsonb),
       ($1, $3, null, 'en-US', 'tr-TR', '{"viewGlossary":true}'::jsonb),
       ($1, $4, null, 'en-US', 'tr-TR', '{"viewGlossary":true}'::jsonb)`,
    [translator, acctA, acctB, acctC],
  )

  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } })
  const page = await ctx.newPage()
  try {
    // 1. R1: User A (Admin) switches theme to Dark via UI, selects ScopeB, and another user's preferences exist ->
    //    normal logout clears ONLY User A's recent-account storage while preserving theme and other users' preferences!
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
    await field(page, 'Theme').selectOption('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await selectAccount(page, acctB)
    await page.evaluate(
      ({ colId, othId, aId }) => {
        localStorage.setItem('ug-recent-accounts:' + colId, JSON.stringify([aId]))
        localStorage.setItem('ug-recent-accounts:' + othId, JSON.stringify([aId]))
      },
      { colId: colleague, othId: otherUserId, aId: acctA },
    )
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), member),
    ).toContain(acctB)

    await button(page, 'Sign out').click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    const afterAdminLogout = await page.evaluate(
      ({ admId, colId, othId }) => ({
        adminRecent: localStorage.getItem('ug-recent-accounts:' + admId),
        colleagueRecent: JSON.parse(localStorage.getItem('ug-recent-accounts:' + colId) || 'null'),
        otherRecent: JSON.parse(localStorage.getItem('ug-recent-accounts:' + othId) || 'null'),
        theme: localStorage.getItem('ug-theme'),
      }),
      { admId: member, colId: colleague, othId: otherUserId },
    )
    expect(afterAdminLogout.adminRecent).toBeNull()
    expect(afterAdminLogout.theme).toBe('dark')
    expect(afterAdminLogout.colleagueRecent).toEqual([acctA])
    expect(afterAdminLogout.otherRecent).toEqual([acctA])
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    // Colleague logs in on the same shared browser -> keeps own preference [acctA], never sees Admin's departed acctB
    await field(page, 'Email').fill('deniz@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expectWorkspaceReady(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    const colleagueRecentIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.account-listbox [data-account-group="recent"]')).map((o) =>
        o.getAttribute('data-account-id'),
      ),
    )
    expect(colleagueRecentIds).toEqual([acctA])
    expect(colleagueRecentIds).not.toContain(acctB)
    await page.keyboard.press('Escape')
    await field(page, 'Theme').selectOption('light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await button(page, 'Sign out').click()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    // Colleague's normal logout clears Colleague's recent-account storage while preserving theme & third-party user key
    expect(
      await page.evaluate((u) => localStorage.getItem('ug-recent-accounts:' + u), colleague),
    ).toBeNull()
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || 'null'), otherUserId),
    ).toEqual([acctA])
    expect(await page.evaluate(() => localStorage.getItem('ug-theme'))).toBe('light')

    // 2. Translator signs in (clean MRU), verifies single-Tab dismissal with no footer button,
    //    then selects ScopeB -> ScopeC -> ScopeA (MRU = [acctA, acctC, acctB])
    await field(page, 'Email').fill('elena@example.test')
    await field(page, 'Password').fill('synthetic-only')
    await button(page, 'Sign in').click()
    await expectWorkspaceReady(page)
    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    await expect(page.locator('.account-listbox [data-account-group="recent"]')).toHaveCount(0)
    await page.keyboard.press('Tab')
    await expect(page.getByRole('listbox', { name: 'Account options', exact: true })).toHaveCount(0)

    await selectAccount(page, acctB)
    await selectAccount(page, acctC)
    await selectAccount(page, acctA)
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), translator),
    ).toEqual([acctA, acctC, acctB])

    // 2a. R2: Open Add term editor on ScopeA with an unsaved draft. While editor is open, revoke ScopeC
    //     and advance revision in PostgreSQL -> Refresh & review latest adopts snapshot & prunes ScopeC immediately!
    await button(page, 'Add term').click()
    const addDlg = page.getByRole('dialog', { name: 'Add term', exact: true })
    await expect(addDlg).toBeVisible()
    await addDlg.getByLabel(/^Source ·/).fill(`DraftR2 ${runTag}`)
    await addDlg.getByLabel(/^Target ·/).fill(`TaslakR2 ${runTag}`)

    await db.admin.query(
      'delete from public.member_grants where user_id = $1 and account_id = $2',
      [translator, acctC],
    )
    await c.query("select glossary_write_v2('term','create',$1)", [
      {
        accountId: acctA,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: `ConcurrentR2 ${runTag}`,
        target: `EsZamanliR2 ${runTag}`,
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: '',
        examples: [],
      },
    ])
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(button(addDlg, 'Refresh & review latest')).toBeVisible()
    await button(addDlg, 'Refresh & review latest').click()
    await expect(addDlg.getByText(/Loaded latest glossary state/)).toBeVisible()

    // While editor is STILL open, ScopeC MUST already be pruned from MRU storage and draft MUST survive!
    expect(
      await page.evaluate((u) => JSON.parse(localStorage.getItem('ug-recent-accounts:' + u) || '[]'), translator),
    ).toEqual([acctA, acctB])
    await expect(addDlg.getByLabel(/^Source ·/)).toHaveValue(`DraftR2 ${runTag}`)
    await expect(addDlg.getByLabel(/^Target ·/)).toHaveValue(`TaslakR2 ${runTag}`)

    await button(addDlg, 'Cancel').click()
    await expect(addDlg).toHaveCount(0)
    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    const idsAfterEditorAdopt = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.account-listbox [role="option"]')).map((o) =>
        o.getAttribute('data-account-id'),
      ),
    )
    expect(idsAfterEditorAdopt).toContain(acctA)
    expect(idsAfterEditorAdopt).toContain(acctB)
    expect(idsAfterEditorAdopt).not.toContain(acctC)
    await page.keyboard.press('Escape')

    // 2b. Normal workspace Refresh glossary also prunes newly revoked ScopeB!
    await db.admin.query(
      'delete from public.member_grants where user_id = $1 and account_id = $2',
      [translator, acctB],
    )
    await button(page, 'Refresh glossary').click()
    await expectWorkspaceReady(page)

    await page.getByRole('combobox', { name: 'Account', exact: true }).click()
    const visibleIds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.account-listbox [role="option"]')).map((o) =>
        o.getAttribute('data-account-id'),
      ),
    )
    expect(visibleIds).toContain(acctA)
    expect(visibleIds).not.toContain(acctB)
    expect(visibleIds).not.toContain(acctC)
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
      'delete from public.member_grants where user_id = $1 and account_id in ($2, $3, $4)',
      [translator, acctA, acctB, acctC],
    )
    await ctx.close()
  }
})

test('V2.1.2 (R4): overlapping account names resolve exact UUID and exact label without substring ambiguity', async ({
  page,
}) => {
  test.setTimeout(90000)
  const runTag = Date.now().toString(36).slice(-4)
  const shortName = `Atlas${runTag}`
  const baseName = `${shortName} Core`
  const corpName = `${baseName} Corp`
  const cloudName = `${baseName} Cloud`

  await login(page, member)
  await expectWorkspaceReady(page)

  const trigger = page.getByRole('combobox', { name: 'Account', exact: true })
  async function openAddAccount() {
    if ((await trigger.count()) > 0) {
      await selectAccount(page, 'add', { waitReady: false })
    } else {
      await button(page, 'Add account').click()
    }
  }

  // Create overlapping accounts through the real UI (verifies exact label + UUID assertion in create())
  await openAddAccount()
  await create(page, 'account', { Name: corpName, Notes: '' })
  const corpId = await trigger.getAttribute('data-account-id')

  await openAddAccount()
  await create(page, 'account', { Name: cloudName, Notes: '' })
  const cloudId = await trigger.getAttribute('data-account-id')

  await openAddAccount()
  await create(page, 'account', { Name: baseName, Notes: '' })
  const baseId = await trigger.getAttribute('data-account-id')

  await openAddAccount()
  await create(page, 'account', { Name: shortName, Notes: '' })
  const shortId = await trigger.getAttribute('data-account-id')

  expect(new Set([shortId, baseId, corpId, cloudId]).size).toBe(4)

  // Seed one unique term in each overlapping account to verify exact account scoping
  const c = await db.connect(member)
  for (const [id, src, tgt] of [
    [shortId, `ShortTerm ${runTag}`, 'KisaTerim'],
    [baseId, `BaseTerm ${runTag}`, 'TemelTerim'],
    [corpId, `CorpTerm ${runTag}`, 'KurumTerim'],
    [cloudId, `CloudTerm ${runTag}`, 'BulutTerim'],
  ]) {
    await c.query("select glossary_write_v2('term','create',$1)", [
      {
        accountId: id,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: src,
        target: tgt,
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: '',
        examples: [],
      },
    ])
  }

  // Search overlapping prefix -> all 4 variants appear for shortName, 3 for baseName, distinct UUIDs, zero duplicates
  await trigger.click()
  const listbox = page.getByRole('listbox', { name: 'Account options', exact: true })
  const searchBox = page.getByRole('searchbox', { name: 'Search accounts', exact: true })
  await searchBox.fill(shortName)
  const allFour = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.account-listbox [role="option"]')).map((o) => ({
      id: o.getAttribute('data-account-id'),
      name: o.querySelector('.account-option-name').textContent.trim(),
    })),
  )
  expect(allFour.map((m) => m.name).sort()).toEqual([shortName, baseName, cloudName, corpName].sort())
  expect(new Set(allFour.map((m) => m.id)).size).toBe(4)

  await searchBox.fill(baseName)
  const threeCore = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.account-listbox [role="option"]')).map((o) => ({
      id: o.getAttribute('data-account-id'),
      name: o.querySelector('.account-option-name').textContent.trim(),
    })),
  )
  expect(threeCore.map((m) => m.name).sort()).toEqual([baseName, cloudName, corpName].sort())
  expect(new Set(threeCore.map((m) => m.id)).size).toBe(3)
  await page.keyboard.press('Escape')
  await expect(listbox).toHaveCount(0)

  // Exact label selection distinguishes baseName, corpName, cloudName, and shortName (with exact UUID + scoped term)
  for (const [label, expectedId, expectedTerm, absentTerm] of [
    [baseName, baseId, `BaseTerm ${runTag}`, `CorpTerm ${runTag}`],
    [corpName, corpId, `CorpTerm ${runTag}`, `BaseTerm ${runTag}`],
    [cloudName, cloudId, `CloudTerm ${runTag}`, `CorpTerm ${runTag}`],
    [shortName, shortId, `ShortTerm ${runTag}`, `BaseTerm ${runTag}`],
  ]) {
    const picked = await selectAccount(page, { label })
    expect(picked).toBe(expectedId)
    await expect(trigger).toHaveAttribute('data-account-id', expectedId)
    await expect(trigger.locator('.account-trigger-label')).toHaveText(label)
    await expect(page.locator('tbody')).toContainText(expectedTerm)
    await expect(page.locator('tbody')).not.toContainText(absentTerm)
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
