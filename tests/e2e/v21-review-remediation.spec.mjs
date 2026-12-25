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

async function assertViewportGeometry(page, label, { rootSelector = 'body', checkMinTermWidth = false } = {}) {
  const report = await page.evaluate(
    ({ rootSelector, checkMinTermWidth }) => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      const issues = []
      const root = document.querySelector(rootSelector) ?? document.body

      if (document.documentElement.scrollWidth > vw + 1) {
        issues.push(`page horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} > vw=${vw}`)
      }

      const isVisible = (el) => {
        const s = getComputedStyle(el)
        if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false
        const r = el.getBoundingClientRect()
        return r.width > 0.5 && r.height > 0.5
      }

      // Check all visible controls, chips, headings and inputs stay inside the viewport horizontally
      const nodes = root.querySelectorAll('button, a, input, select, textarea, .chip, h1, h2')
      for (const el of nodes) {
        if (!isVisible(el)) continue
        const r = el.getBoundingClientRect()
        if (r.left < -1 || r.right > vw + 1) {
          issues.push(
            `element outside viewport [${el.tagName.toLowerCase()}.${el.className}] "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)}" left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`,
          )
        }
      }

      // Check horizontal clipping on visible chips and cards (no text overflowing hidden box)
      for (const el of root.querySelectorAll('.card, .picker, dialog')) {
        if (!isVisible(el)) continue
        const r = el.getBoundingClientRect()
        if (r.left < -1 || r.right > vw + 1) {
          issues.push(
            `container clipped [${el.tagName.toLowerCase()}.${el.className}] left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`,
          )
        }
      }

      // Check zero overlap between visible sibling controls inside header, actions, dialog footers & nav
      const checkNoOverlap = (containerSelector, itemSelector, name) => {
        for (const box of root.querySelectorAll(containerSelector)) {
          if (!isVisible(box)) continue
          const items = Array.from(box.querySelectorAll(itemSelector)).filter(isVisible)
          for (let i = 0; i < items.length; i++) {
            const a = items[i].getBoundingClientRect()
            for (let j = i + 1; j < items.length; j++) {
              if (items[i].contains(items[j]) || items[j].contains(items[i])) continue
              const b = items[j].getBoundingClientRect()
              const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
              const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
              if (overlapX > 2 && overlapY > 2) {
                issues.push(
                  `overlap in ${name}: "${(items[i].textContent || items[i].getAttribute('aria-label') || '').trim().slice(0, 20)}" & "${(items[j].textContent || items[j].getAttribute('aria-label') || '').trim().slice(0, 20)}" (${Math.round(overlapX)}x${Math.round(overlapY)}px)`,
                )
              }
            }
          }
        }
      }

      checkNoOverlap('header .header-bar', '.brand, .nav-link, .profile > *, .profile button', 'header')
      checkNoOverlap('.actions', 'button', 'actions')
      checkNoOverlap('footer', 'button', 'dialog-footer')

      // Check readable mobile term content width and zero overlap between term card cells
      if (checkMinTermWidth) {
        const firstRow = root.querySelector('tbody tr.term-row')
        if (firstRow && isVisible(firstRow)) {
          const cells = Array.from(firstRow.querySelectorAll(':scope > td')).filter(isVisible)
          for (let i = 0; i < cells.length; i++) {
            const a = cells[i].getBoundingClientRect()
            for (let j = i + 1; j < cells.length; j++) {
              const b = cells[j].getBoundingClientRect()
              const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
              const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
              if (overlapX > 2 && overlapY > 2) {
                issues.push(
                  `term-row cell overlap: ${cells[i].className} & ${cells[j].className} (${Math.round(overlapX)}x${Math.round(overlapY)}px)`,
                )
              }
            }
          }
          const srcCell = firstRow.querySelector('td.col-source')
          const tgtCell = firstRow.querySelector('td.col-target')
          if (vw <= 430 && srcCell && tgtCell) {
            const srcW = srcCell.getBoundingClientRect().width
            const tgtW = tgtCell.getBoundingClientRect().width
            if (srcW < 180) {
              issues.push(`mobile col-source too narrow at ${vw}px: ${Math.round(srcW)}px (< 180px)`)
            }
            if (tgtW < vw - 70) {
              issues.push(`mobile col-target too narrow at ${vw}px: ${Math.round(tgtW)}px`)
            }
          }
        }
      }

      // Verify any currently visible tooltip stays fully inside the viewport
      for (const tip of document.querySelectorAll('.ui-tooltip, .pos-tooltip')) {
        if (!isVisible(tip)) continue
        const r = tip.getBoundingClientRect()
        if (r.left < -0.5 || r.right > vw + 0.5 || r.top < -0.5 || r.bottom > vh + 0.5) {
          issues.push(
            `tooltip out of viewport "${tip.textContent?.trim()}" rect=(${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}) viewport=${vw}x${vh}`,
          )
        }
      }

      return issues
    },
    { rootSelector, checkMinTermWidth },
  )

  expect(report, `${label} geometry issues`).toEqual([])
}

test('Finding #1 (P1): two-user revision 3->4->5 bypass blocked — category creation never advances reviewedRevision', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctId = await add(cAdmin, 'account', { name: 'RevGuard Co' })
  await add(cAdmin, 'term', {
    accountId: acctId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Konuşlandır',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Existing translation at initial revision',
  })

  const revBefore = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )

  // User A opens Add term at initial revision, reviews existing alternative, and checks reviewed
  await login(page, member)
  await field(page, 'Account').selectOption(acctId)
  await expect(page.locator('tbody')).toContainText('Konuşlandır')
  await button(page, 'Add term').click()
  const dlg = modal(page)
  await dlg.getByLabel(/^Source ·/).fill('Deploy')
  await dlg.getByLabel(/^Target ·/).fill('Dağıt')
  await dlg.getByLabel('Part of Speech').selectOption('verb')
  await dlg.getByLabel('Notes').fill('Cloud release context')
  await expect(dlg).toContainText('Konuşlandır')
  const reviewCheckbox = dlg.getByRole('checkbox', {
    name: 'I reviewed the contextual alternatives.',
  })
  await reviewCheckbox.check()
  await expect(reviewCheckbox).toBeChecked()
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // User B concurrently adds another conflicting alternative (revision R -> R+1)
  await add(cPm, 'term', {
    accountId: acctId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Yayınla',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Concurrent PM alternative added while User A had form open',
    reviewedRevision: revBefore,
  })
  const revAfterB = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )
  expect(revAfterB).toBe(revBefore + 1)

  // User A creates a category inline (revision R+1 -> R+2, i.e., classic 3 -> 4 -> 5 bypass!)
  await dlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  const inlineBox = dlg.getByRole('region', { name: 'New category' })
  await inlineBox.getByLabel('Category name').fill('Operations')
  await button(inlineBox, 'Create category').click()
  await expect(inlineBox).toHaveCount(0)

  const revAfterCat = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )
  expect(revAfterCat).toBe(revBefore + 2)

  // MUST invalidate stale approval and block blind save — NO silent revision advancement!
  await expect(reviewCheckbox).not.toBeChecked()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Verify actual DB contents: User A's term MUST NOT be saved yet
  const dbMid = (
    await db.admin.query(
      "select target from public.glossary_entries where account_id = $1 and source = 'Deploy' and archived_at is null order by target",
      [acctId],
    )
  ).rows.map((r) => r.target)
  expect(dbMid).toEqual(['Konuşlandır', 'Yayınla'])

  // Explicit recovery workflow: User A clicks Refresh & review latest, keeping entire draft intact!
  await button(dlg, 'Refresh & review latest').click()
  await expect(dlg).toContainText('Konuşlandır')
  await expect(dlg).toContainText('Yayınla')
  await expect(dlg.getByLabel(/^Source ·/)).toHaveValue('Deploy')
  await expect(dlg.getByLabel(/^Target ·/)).toHaveValue('Dağıt')
  await expect(dlg.getByLabel('Notes')).toHaveValue('Cloud release context')
  const selectedCat = await dlg
    .getByRole('combobox', { name: 'Category', exact: true })
    .evaluate((el) => el.options[el.selectedIndex]?.text)
  expect(selectedCat).toBe('Operations')

  // Approval remains unchecked until User A explicitly reviews the newly loaded alternative
  await expect(reviewCheckbox).not.toBeChecked()
  await expect(button(dlg, 'Add term')).toBeDisabled()
  await reviewCheckbox.check()
  await expect(button(dlg, 'Add term')).toBeEnabled()
  await button(dlg, 'Add term').click()
  await expect(dlg).toHaveCount(0)

  // Verify actual DB contents after explicit review & save
  const dbFinal = (
    await db.admin.query(
      `select e.target, c.name as category_name
       from public.glossary_entries e
       join public.categories c on c.id = e.category_id
       where e.account_id = $1 and e.source = 'Deploy' and e.archived_at is null
       order by e.target`,
      [acctId],
    )
  ).rows
  expect(dbFinal).toEqual([
    { target: 'Dağıt', category_name: 'Operations' },
    { target: 'Konuşlandır', category_name: 'General' },
    { target: 'Yayınla', category_name: 'General' },
  ])
})

test('Finding #2 (P1): first Escape dismisses visible tooltip inside dialog without closing dialog or losing draft', async ({
  page,
}) => {
  const cAdmin = await db.connect(member)
  const acctId = (
    await cAdmin.query("select public.glossary_write_v2('account','create',$1) id", [
      { name: 'EscapeCo' },
    ])
  ).rows[0].id

  await login(page, member)
  await field(page, 'Account').selectOption(acctId)
  await button(page, 'Add term').click()
  const dlg = modal(page)

  // Fill unsaved draft data including an example
  await dlg.getByLabel(/^Source ·/).fill('Unsaved source term')
  await dlg.getByLabel(/^Target ·/).fill('Kaydedilmemiş hedef terim')
  await dlg.getByLabel('Notes').fill('Critical draft notes that must survive Escape')
  await button(dlg, 'Add example').click()
  await dlg.getByLabel('Example 1 source').fill('Keep this example')
  await dlg.getByLabel('Example 1 target').fill('Bu örneği koru')

  // Case A: Keyboard-focused icon button tooltip inside modal dialog
  const manageCatsBtn = dlg.getByRole('button', { name: 'Manage categories', exact: true })
  await page.keyboard.press('Tab')
  await manageCatsBtn.focus()
  const manageTipId = await manageCatsBtn.getAttribute('aria-describedby')
  const manageTip = page.locator(`[id="${manageTipId}"]`)
  await expect(manageTip).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(manageTip).not.toBeVisible()
  await expect(dlg).toBeVisible()
  await expect(dlg.getByLabel(/^Source ·/)).toHaveValue('Unsaved source term')
  await expect(dlg.getByLabel('Notes')).toHaveValue('Critical draft notes that must survive Escape')

  // Case B: Mouse-hovered icon button tooltip while keyboard focus is in Notes textarea!
  await dlg.getByLabel('Notes').focus()
  const removeExBtn = dlg.getByRole('button', { name: 'Remove example 1', exact: true })
  const removeTipId = await removeExBtn.getAttribute('aria-describedby')
  const removeTip = page.locator(`[id="${removeTipId}"]`)
  await removeExBtn.hover()
  await expect(removeTip).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(removeTip).not.toBeVisible()
  await expect(dlg).toBeVisible()
  await expect(dlg.getByLabel(/^Target ·/)).toHaveValue('Kaydedilmemiş hedef terim')
  await expect(dlg.getByLabel('Example 1 source')).toHaveValue('Keep this example')

  // Case C: Next Escape (with no visible tooltip) closes the dialog cleanly
  await page.mouse.move(0, 0)
  await page.keyboard.press('Escape')
  await expect(dlg).toHaveCount(0)
})

test('Findings #3 & #4 (P2): category refresh recovery, archived category guard & blocking unfinished inline category creation', async ({
  page,
}) => {
  const cAdmin = await db.connect(member)
  const add = async (kind, item) =>
    (await cAdmin.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item]))
      .rows[0].id

  const acctId = await add('account', { name: 'CatFlow Co' })
  const tempCatId = await add('category', { name: 'TemporaryCat', notes: '' })

  await login(page, member)
  await field(page, 'Account').selectOption(acctId)

  // --- Finding #4: Unfinished, pending, or failed inline category blocks term submission ---
  await button(page, 'Add term').click()
  const dlg = modal(page)
  await dlg.getByLabel(/^Source ·/).fill('DraftTerm')
  await dlg.getByLabel(/^Target ·/).fill('TaslakTerim')
  await dlg.getByLabel('Part of Speech').selectOption('noun')
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // Open inline category box -> Add term MUST immediately disable (never silently save under General!)
  await dlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  const inlineBox = dlg.getByRole('region', { name: 'New category' })
  await expect(inlineBox).toBeVisible()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Failed inline category creation (duplicate name "General") keeps box open & Add term disabled
  await inlineBox.getByLabel('Category name').fill('General')
  await button(inlineBox, 'Create category').click()
  await expect(inlineBox.getByRole('alert')).toBeVisible()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Cancelling inline creation restores previous category & re-enables Add term
  await button(inlineBox, 'Cancel').click()
  await expect(inlineBox).toHaveCount(0)
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // --- Finding #3A: Archived selected category MUST NOT silently revert to General ---
  await dlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption(tempCatId)
  await dlg.getByRole('button', { name: 'Manage categories', exact: true }).click()
  // CategoriesDialog opens as a nested modal; target the topmost dialog
  const catDlg = page.locator('dialog[open]').last()
  await catDlg.getByRole('button', { name: 'Archive category TemporaryCat' }).click()
  await button(catDlg, 'Confirm archive').click()

  // Wait for nested CategoriesDialog to close; parent Add term stays open with explicit archived warning!
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await expect(dlg).toContainText('TemporaryCat')
  await expect(dlg.getByRole('alert').filter({ hasText: /archived/i })).toBeVisible()
  await expect(button(dlg, 'Add term')).toBeDisabled()
  // Draft fields must remain completely preserved
  await expect(dlg.getByLabel(/^Source ·/)).toHaveValue('DraftTerm')
  await expect(dlg.getByLabel(/^Target ·/)).toHaveValue('TaslakTerim')

  // Trigger focus heartbeat so Workspace flags stale revision -> explicit Refresh & review latest recovers cleanly!
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button(dlg, 'Refresh & review latest')).toBeVisible()
  await button(dlg, 'Refresh & review latest').click()
  await expect(dlg.getByText(/Loaded latest glossary state/)).toBeVisible()
  // Even after refresh, archived category is STILL not silently replaced with General!
  await expect(dlg.getByRole('alert').filter({ hasText: /archived/i })).toBeVisible()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // User explicitly chooses General -> now Add term enables and saves cleanly!
  await dlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption({ label: 'General' })
  await expect(button(dlg, 'Add term')).toBeEnabled()
  await button(dlg, 'Add term').click()
  await expect(dlg).toHaveCount(0)
  await expect(page.locator('tbody')).toContainText('DraftTerm')
})

test('Finding #6 (P2): Unicode code-point (min 6) and UTF-8 byte-length (max 72) password validation aligned with Supabase Auth', async ({
  page,
  browser,
}) => {
  test.setTimeout(90000)
  await login(page, member)
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await nav.getByRole('link', { name: 'Users', exact: true }).click()

  await button(page, 'Add user').click()
  const dlg = modal(page)
  await dlg.getByLabel('Full name').fill('Unicode Policy User')
  await dlg.getByLabel('Email').fill('unicode-pw@example.test')
  await dlg.getByLabel('Role').selectOption('project_manager')

  const pwInput = dlg.getByLabel(/Temporary password/)
  const gen = await pwInput.inputValue()
  expect(Array.from(gen).length).toBeGreaterThanOrEqual(16)
  expect(new TextEncoder().encode(gen).length).toBeLessThanOrEqual(72)

  // 3 emoji = 3 code points, JS .length=6, 12 bytes -> MUST be rejected!
  await pwInput.fill('😀😀😀')
  await button(dlg, 'Create user').click()
  await expect(dlg.getByRole('alert')).toContainText('at least 6 characters')

  // 37 Turkish multi-byte chars = 74 UTF-8 bytes -> MUST be rejected (exceeds 72 bytes)!
  await pwInput.fill('ü'.repeat(37))
  await button(dlg, 'Create user').click()
  await expect(dlg.getByRole('alert')).toContainText('72')

  // 19 emoji = 76 UTF-8 bytes -> MUST be rejected!
  await pwInput.fill('😀'.repeat(19))
  await button(dlg, 'Create user').click()
  await expect(dlg.getByRole('alert')).toContainText('72')

  // 6 Turkish chars (12 UTF-8 bytes) -> MUST succeed!
  await pwInput.fill('çğıöşü')
  await button(dlg, 'Create user').click()
  await expect(dlg).toHaveCount(0)

  // Sign in with 6 Turkish chars -> verify Password Change Gate Unicode/byte boundaries!
  const ctx = await browser.newContext()
  const uPage = await ctx.newPage()
  try {
    await installRoutes(uPage, null)
    await uPage.addInitScript(() => {
      const sw = navigator.serviceWorker
      const register = sw.register.bind(sw)
      sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
    })
    await uPage.goto('/')
    await field(uPage, 'Email').fill('unicode-pw@example.test')
    await field(uPage, 'Password').fill('çğıöşü')
    await button(uPage, 'Sign in').click()
    await expect(uPage.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    // 3 emoji rejected
    await field(uPage, 'New password').fill('😀😀😀')
    await expect(uPage.getByRole('alert')).toContainText('at least 6 characters')
    await expect(button(uPage, 'Set new password')).toBeDisabled()

    // 73 ASCII bytes rejected
    await field(uPage, 'New password').fill('a'.repeat(73))
    await expect(uPage.getByRole('alert')).toContainText('72')
    await expect(button(uPage, 'Set new password')).toBeDisabled()

    // 37 Turkish chars (74 bytes) rejected
    await field(uPage, 'New password').fill('ü'.repeat(37))
    await expect(uPage.getByRole('alert')).toContainText('72')
    await expect(button(uPage, 'Set new password')).toBeDisabled()

    // 18 emoji (72 UTF-8 bytes exact boundary) -> ACCEPTED!
    const exact72Emoji = '😀'.repeat(18)
    await field(uPage, 'New password').fill(exact72Emoji)
    await field(uPage, 'Confirm new password').fill(exact72Emoji)
    await expect(button(uPage, 'Set new password')).toBeEnabled()
    await button(uPage, 'Set new password').click()
    await expect(uPage.locator('header .role-project_manager')).toHaveText('PM')
  } finally {
    await ctx.close()
  }
})

test('Findings #5 & #7 (P2): geometry, clipping, overlap, tooltip containment & extreme strings across 320..1920 px (Light & Dark)', async ({
  page,
  browser,
  browserName,
}) => {
  test.setTimeout(180000)
  const cAdmin = await db.connect(member)
  const add = async (kind, item) =>
    (await cAdmin.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item]))
      .rows[0].id

  const acctId = await add('account', { name: 'Intercontinental Enterprise Localization Group' })
  const prodLong = await add('product', {
    accountId: acctId,
    name: 'Enterprise Global Localization Suite — EMEA Cloud Platform',
  })
  const catLong = await add('category', {
    name: 'Compliance_Regulatory_Documentation_Category',
    notes: '',
  })

  await add('term', {
    accountId: acctId,
    productId: prodLong,
    categoryId: catLong,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'supercalifragilisticexpialidocious_localization_key_v2_2026',
    target: 'kesintisiz_cok_uzun_yerellestirme_anahtari_2026_dogrulama',
    partOfSpeech: 'abbreviation',
    provenance: 'customer_glossary',
    examples: [
      {
        mode: 'bilingual',
        source: 'Configure supercalifragilisticexpialidocious_localization_key_v2_2026 in production settings.',
        target: 'Üretim ayarlarında kesintisiz_cok_uzun_yerellestirme_anahtari_2026_dogrulama değerini yapılandırın.',
      },
    ],
    notes: 'Stress-test unbroken identifiers and long product names across all 8 viewports.',
  })
  await add('term', {
    accountId: acctId,
    productId: prodLong,
    categoryId: catLong,
    sourceLocale: 'en-US',
    targetLocale: 'ar-SA',
    source: 'Authentication certificate renewal policy',
    target: 'سياسة تجديد شهادة المصادقة للأجهزة المؤسسية السحابية',
    partOfSpeech: 'noun',
    provenance: 'user_contribution',
    examples: [
      {
        mode: 'bilingual',
        source: 'Review the authentication certificate renewal policy before deployment.',
        target: 'راجع سياسة تجديد شهادة المصادقة للأجهزة المؤسسية السحابية قبل النشر.',
      },
    ],
    notes: 'Long RTL Arabic entry for layout, clipping, and overlap verification.',
  })

  await db.admin.query(
    `insert into public.member_grants (user_id, account_id, product_id, source_locale, target_locale)
     values ($1, $2, $3, 'en-US', 'tr-TR')`,
    [translator, acctId, prodLong],
  )

  await login(page, member)
  await field(page, 'Account').selectOption(acctId)
  await expect(page.locator('tbody')).toContainText('supercalifragilisticexpialidocious')

  const widths = [320, 375, 390, 430, 768, 1024, 1440, 1920]

  for (const theme of ['light', 'dark']) {
    await page.getByLabel('Theme').selectOption(theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

    for (const width of widths) {
      const height = width < 700 ? 844 : 900
      await page.setViewportSize({ width, height })
      await page.mouse.move(0, 0)
      await assertViewportGeometry(page, `Workspace ${theme} @${width}px`, {
        checkMinTermWidth: true,
      })

      // Edge tooltip containment test at 320px & 390px: Refresh (far left on mobile!) + Sign out (far right!) + POS badge!
      if (width === 320 || width === 390) {
        const refreshBtn = page.getByRole('button', { name: 'Refresh glossary', exact: true })
        await refreshBtn.hover()
        await assertViewportGeometry(page, `Refresh tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)

        const signOutBtn = page.getByRole('button', { name: 'Sign out', exact: true })
        await signOutBtn.hover()
        await assertViewportGeometry(page, `Sign-out tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)

        const posBadge = page.locator('.pos-badge').first()
        await posBadge.hover()
        await assertViewportGeometry(page, `POS tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)
      }
    }
  }

  // Capture stress-test screenshots in Light & Dark at 320px, 768px, 1440px (including long product + unbroken string + expanded accordion)
  await page.locator('tbody tr.term-row').first().click()
  for (const [theme, width] of [
    ['light', 320],
    ['dark', 320],
    ['light', 768],
    ['dark', 1440],
  ]) {
    await page.getByLabel('Theme').selectOption(theme)
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
    await assertViewportGeometry(page, `Expanded stress ${theme} @${width}px`, {
      checkMinTermWidth: true,
    })
    await capture(page, browserName, `remediation-stress-${theme}-${width}`, width <= 768)
  }

  // RTL Arabic stress test at 320px & 390px
  await page.getByLabel('Theme').selectOption('light')
  await page.getByLabel('Language pair', { exact: true }).selectOption('en-US->ar-SA')
  await expect(page.locator('tbody')).toContainText('سياسة تجديد شهادة المصادقة')
  await page.locator('tbody tr.term-row').first().click()
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
    await assertViewportGeometry(page, `RTL Arabic stress @${width}px`, { checkMinTermWidth: true })
  }
  await page.setViewportSize({ width: 320, height: 844 })
  await capture(page, browserName, 'remediation-rtl-320', true)

  // Add Term dialog + inline category box geometry at 320px & 768px
  await page.getByLabel('Language pair', { exact: true }).selectOption('en-US->tr-TR')
  await button(page, 'Add term').click()
  await modal(page).getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
    await assertViewportGeometry(page, `Add term inline category @${width}px`, {
      rootSelector: 'dialog[open]',
    })
  }
  await button(modal(page), 'Cancel').last().click()

  // Admin pages (Users, Terminology Log, Administrator Log) geometry & left-edge tooltip containment at 320px & 390px
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  for (const linkName of ['Users', 'Terminology Log', 'Administrator Log']) {
    await nav.getByRole('link', { name: linkName, exact: true }).click()
    await expect(page.getByRole('heading', { name: linkName, exact: true })).toBeVisible()
    for (const theme of ['light', 'dark']) {
      await page.getByLabel('Theme').selectOption(theme)
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
        await page.mouse.move(0, 0)
        await assertViewportGeometry(page, `${linkName} ${theme} @${width}px`)
      }
    }
    if (linkName === 'Users') {
      await page.setViewportSize({ width: 320, height: 844 })
      const editBtn = page.getByRole('button', { name: /^Edit user / }).first()
      await editBtn.hover()
      await assertViewportGeometry(page, 'Users Edit user tooltip @320px')
      await page.mouse.move(0, 0)
    }
  }

  // Verify Translator header (longer "Translator" role chip!) has zero overlap/clipping at 320px
  const tCtx = await browser.newContext()
  const tPage = await tCtx.newPage()
  try {
    await login(tPage, translator)
    await expect(tPage.locator('tbody')).toContainText('supercalifragilisticexpialidocious')
    await tPage.setViewportSize({ width: 320, height: 844 })
    await assertViewportGeometry(tPage, 'Translator header & workspace @320px', {
      checkMinTermWidth: true,
    })
    await capture(tPage, browserName, 'remediation-translator-320', true)
  } finally {
    await tCtx.close()
  }
})
