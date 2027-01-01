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

      // Check horizontal clipping on visible cards, pickers, dialogs and internal card children
      for (const el of root.querySelectorAll('.card, .picker, dialog, .admin-user-card, .audit-row')) {
        if (!isVisible(el)) continue
        const r = el.getBoundingClientRect()
        if (r.left < -1 || r.right > vw + 1) {
          issues.push(
            `container clipped [${el.tagName.toLowerCase()}.${el.className}] left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`,
          )
        }
        if (
          (el.classList.contains('admin-user-card') || el.classList.contains('audit-row')) &&
          el.scrollWidth > el.clientWidth + 1
        ) {
          issues.push(
            `internal card horizontal overflow [${el.className}] scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth} at vw=${vw}`,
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

// Arm the sampler before Playwright checks actionability. Hidden frames during
// scrolling or scheduling must not consume the three visible-frame assertions.
async function assertFirstFrameTooltipInViewport(page, triggerLocator, label) {
  const tipId = await triggerLocator.getAttribute('aria-describedby')
  expect(tipId, `${label}: missing aria-describedby`).toBeTruthy()
  const tip = page.locator(`[id="${tipId}"]`)
  await expect(tip).toBeHidden()
  const sampler = await tip.evaluateHandle((element) => {
    const frames = []
    let request
    const sample = () => {
      const style = getComputedStyle(element)
      if (style.visibility === 'visible' && Number(style.opacity) > 0) {
        const { left, right, top, bottom } = element.getBoundingClientRect()
        frames.push({
          left, right, top, bottom,
          vw: window.innerWidth,
          vh: window.innerHeight,
          transition: style.transitionProperty,
        })
      }
      if (frames.length < 3) request = requestAnimationFrame(sample)
    }
    request = requestAnimationFrame(sample)
    return { frames, stop: () => cancelAnimationFrame(request) }
  })
  let frames
  try {
    await triggerLocator.hover()
    await expect(tip).toBeVisible()
    await page.waitForFunction((s) => s.frames.length === 3, sampler)
    frames = await sampler.evaluate((s) => s.frames)
    await assertViewportGeometry(page, label)
  } finally {
    await sampler.evaluate((s) => s.stop())
    await sampler.dispose()
  }
  for (const f of frames) {
    expect(f.left, `${label} first-frame left clip (${f.left})`).toBeGreaterThanOrEqual(-0.5)
    expect(f.right, `${label} first-frame right clip (${f.right} > ${f.vw})`).toBeLessThanOrEqual(
      f.vw + 0.5,
    )
    expect(f.top, `${label} first-frame top clip (${f.top})`).toBeGreaterThanOrEqual(-0.5)
    expect(f.bottom, `${label} first-frame bottom clip (${f.bottom} > ${f.vh})`).toBeLessThanOrEqual(
      f.vh + 0.5,
    )
    expect(f.transition, `${label}: tooltip must not transition transform`).not.toContain('transform')
  }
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
  await selectScope(page, 'Account', acctId)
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

  const start = Date.now()
  await page.clock.install({ time: start })
  await login(page, member)
  await selectScope(page, 'Account', acctId)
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

  // Deliver both real key presses before any page timer can clear the first Escape's guard.
  await page.clock.pauseAt(start + 60_000)
  await page.keyboard.press('Escape')
  await expect(removeTip).not.toBeVisible()
  await expect(dlg).toBeVisible()
  await expect(dlg.getByLabel(/^Source ·/)).toHaveValue('Unsaved source term')
  await expect(dlg.getByLabel(/^Target ·/)).toHaveValue('Kaydedilmemiş hedef terim')
  await expect(dlg.getByLabel('Notes')).toHaveValue('Critical draft notes that must survive Escape')
  await expect(dlg.getByLabel('Example 1 source')).toHaveValue('Keep this example')
  await expect(dlg.getByLabel('Example 1 target')).toHaveValue('Bu örneği koru')

  // Case C: Next Escape (with no visible tooltip) closes the dialog cleanly
  await page.mouse.move(0, 0)
  await expect(dlg.locator('.tip-open')).toHaveCount(0)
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
  await selectScope(page, 'Account', acctId)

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
  await selectScope(page, 'Account', acctId)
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
      // Uses deterministic first-frame sampling (zero sleeps/retries) to verify zero transient clipping.
      if (width === 320 || width === 390) {
        const refreshBtn = page.getByRole('button', { name: 'Refresh glossary', exact: true })
        await assertFirstFrameTooltipInViewport(page, refreshBtn, `Refresh tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)

        const signOutBtn = page.getByRole('button', { name: 'Sign out', exact: true })
        await assertFirstFrameTooltipInViewport(page, signOutBtn, `Sign-out tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)

        const posBadge = page.locator('.pos-badge').first()
        await assertFirstFrameTooltipInViewport(page, posBadge, `POS tooltip ${theme} @${width}px`)
        await page.mouse.move(0, 0)
      }
    }
  }

  // Capture stress-test screenshots in Light & Dark at 320px, 768px, 1440px (including long product + unbroken string + expanded accordion)
  await page.getByRole('button', { name: /^Expand details for / }).first().click()
  await expect(page.locator('.term-details')).toBeVisible()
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
  await page.getByRole('button', { name: /^Expand details for / }).first().click()
  await expect(page.locator('.term-details')).toBeVisible()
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

  // Admin pages (Users, Terminology Log, Administrator Log) geometry & left-edge tooltip containment across ALL 8 widths
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  // Create a long stress-test user with long unbroken email + long assigned product scope for mobile Users clipping verification
  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()
  await button(page, 'Add user').click()
  const uDlg = modal(page)
  await uDlg.getByLabel('Full name').fill('Alexandria Konstantinos-Vandenberg-Schwarzenegger')
  await uDlg
    .getByLabel('Email')
    .fill('alexandria.konstantinos-vandenberg@intercontinental-enterprise.example.test')
  await uDlg.getByLabel('Role').selectOption('translator')
  const gRegion = uDlg.getByRole('region', { name: 'Translator scope assignments' })
  await gRegion.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctId)
  await expect(
    gRegion.getByRole('combobox', { name: 'Product', exact: true }).locator('option'),
  ).toContainText(['Enterprise Global Localization Suite — EMEA Cloud Platform'])
  await gRegion.getByRole('combobox', { name: 'Product', exact: true }).selectOption(prodLong)
  await gRegion.getByRole('combobox', { name: 'Language pair', exact: true }).selectOption('en-US->tr-TR')
  await button(gRegion, '+ Customer terms').click()
  await button(gRegion, 'Add scope assignment').click()
  await button(uDlg, 'Create user').click()
  await expect(uDlg).toHaveCount(0)

  for (const linkName of ['Users', 'Terminology Log', 'Administrator Log']) {
    await nav.getByRole('link', { name: linkName, exact: true }).click()
    await expect(page.getByRole('heading', { name: linkName, exact: true })).toBeVisible()
    for (const theme of ['light', 'dark']) {
      await page.getByLabel('Theme').selectOption(theme)
      for (const width of widths) {
        await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
        await page.mouse.move(0, 0)
        await assertViewportGeometry(page, `${linkName} ${theme} @${width}px`)
      }
      if (linkName === 'Users') {
        await page.setViewportSize({ width: 320, height: 844 })
        await capture(page, browserName, `remediation-users-${theme}-320`, true)
      }
    }
    if (linkName === 'Users') {
      await page.setViewportSize({ width: 320, height: 844 })
      const editBtn = page.getByRole('button', { name: /^Edit user / }).first()
      await assertFirstFrameTooltipInViewport(page, editBtn, 'Users Edit user tooltip @320px')
      await page.mouse.move(0, 0)
      // Also verify Edit User dialog geometry with long scope row at 320px & 768px
      await page
        .getByRole('button', { name: 'Edit user Alexandria Konstantinos-Vandenberg-Schwarzenegger' })
        .click()
      for (const width of [320, 768]) {
        await page.setViewportSize({ width, height: width < 700 ? 844 : 900 })
        await assertViewportGeometry(page, `Edit User dialog @${width}px`, {
          rootSelector: 'dialog[open]',
        })
      }
      await button(modal(page), 'Cancel').click()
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

test('Follow-up #1 & #3: export snapshots stay independent from workspace snapshots without spoofing workspace revision', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctId = await add(cAdmin, 'account', { name: 'ExportIso Co' })
  const term1Id = await add(cAdmin, 'term', {
    accountId: acctId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Konuşlandır',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Initial term',
  })
  const revAtLogin = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )

  await login(page, member)
  await selectScope(page, 'Account', acctId)
  await expect(page.locator('tbody tr.term-row')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Konuşlandır')

  // User B concurrently adds a second term (DB revision advances revAtLogin -> revAtLogin + 1)
  await add(cPm, 'term', {
    accountId: acctId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'Yayınla',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Concurrent PM alternative',
    reviewedRevision: revAtLogin,
  })

  // User A clicks Export -> exportRead fetches revAtLogin + 1 (2 terms) independently of Workspace data!
  await button(page, 'Export').click()
  const expDlg = modal(page)
  await expect(expDlg).toContainText('2 terms')

  // While Export is open at revAtLogin + 1, User B adds a third term -> Export detects drift and refuses stale download
  const revExport = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )
  await add(cPm, 'term', {
    accountId: acctId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Rollback',
    target: 'Geri al',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Added while export dialog was open',
  })
  await button(expDlg, 'Download .md').click()
  await expect(expDlg.getByRole('alert')).toContainText('Glossary changed')

  // Closing Export MUST resync Workspace cleanly with all 3 complete entries (never stuck at revAtLogin with spoofed revision!)
  await expDlg.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('tbody tr.term-row')).toHaveCount(3)
  await expect(page.locator('tbody')).toContainText('Yayınla')
  await expect(page.locator('tbody')).toContainText('Geri al')
  expect(revExport).toBe(revAtLogin + 1)

  // Verify failed selected Export (selection archived concurrently) also never spoofs workspace revision
  await page.getByLabel('Select Deploy').first().check()
  const row1Rev = (
    await db.admin.query('select revision from public.glossary_entries where id = $1', [term1Id])
  ).rows[0].revision
  await cPm.query("select public.glossary_write_v2('term','archive',$1)", [
    { id: term1Id, revision: Number(row1Rev) },
  ])
  await button(page, 'Export').click()
  await expect(page.getByRole('alert')).toContainText(/Selection changed/)
  await expect(modal(page)).toHaveCount(0)
  // Triggering focus heartbeat still detects Workspace is behind DB and reloads complete data cleanly!
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('tbody tr.term-row')).toHaveCount(2)
  await expect(page.locator('tbody')).not.toContainText('Konuşlandır')
})

test('Follow-up #2: delayed and out-of-order async responses cannot corrupt a closed editor or switched account', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctA = await add(cAdmin, 'account', { name: 'AsyncAlpha' })
  const acctB = await add(cAdmin, 'account', { name: 'AsyncBeta' })
  const acctC = await add(cAdmin, 'account', { name: 'AsyncGamma' })
  await add(cAdmin, 'product', { accountId: acctB, name: 'BetaProd' })
  const gammaProd = await add(cAdmin, 'product', { accountId: acctC, name: 'GammaProd' })

  await add(cAdmin, 'term', {
    accountId: acctA,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'AlphaTerm',
    target: 'AlfaTerim',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: '',
  })
  await add(cAdmin, 'term', {
    accountId: acctB,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'BetaOnly',
    target: 'SadeceBeta',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: '',
  })

  await login(page, member)
  await selectScope(page, 'Account', acctA)
  await expect(page.locator('tbody')).toContainText('AlphaTerm')

  // --- Sub-case 2A: Late Refresh & review latest response after closing Editor & switching Workspace to Account B ---
  let releaseLateAlpha = null
  let holdNextAlphaRead = false
  let heldAlphaStartedResolve = null
  const heldAlphaStarted = new Promise((r) => {
    heldAlphaStartedResolve = r
  })

  await page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
    const post = route.request().postDataJSON?.() ?? {}
    if (holdNextAlphaRead && post.p_account === acctA) {
      holdNextAlphaRead = false
      heldAlphaStartedResolve()
      await new Promise((resolve) => {
        releaseLateAlpha = resolve
      })
    }
    await route.fallback()
  })

  await button(page, 'Add term').click()
  const dlg1 = modal(page)
  // User B makes a change on Account A so focus triggers stale state -> Refresh & review latest appears
  await add(cPm, 'term', {
    accountId: acctA,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'AlphaSecond',
    target: 'AlfaIkinci',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: '',
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button(dlg1, 'Refresh & review latest')).toBeVisible()

  // Start Refresh & review latest (held on gate), then immediately close Editor and switch Workspace to Account B!
  holdNextAlphaRead = true
  await button(dlg1, 'Refresh & review latest').click()
  await heldAlphaStarted
  await dlg1.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(modal(page)).toHaveCount(0)
  await selectScope(page, 'Account', acctB)
  await expect(page.locator('tbody')).toContainText('BetaOnly')

  // Now release the late Account A response -> MUST NOT overwrite Account B in Workspace!
  releaseLateAlpha()
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveAttribute(
    'data-account-id',
    acctB,
  )
  await expect(page.locator('tbody')).toContainText('BetaOnly')
  await expect(page.locator('tbody')).not.toContainText('AlphaSecond')

  // --- Sub-case 2B: Out-of-order Account switching inside Add Term (Account B slow, Account C fast) ---
  await page.unroute('**/rest/v1/rpc/glossary_snapshot_v2')
  await selectScope(page, 'Account', acctA)
  await expect(page.locator('tbody')).toContainText('AlphaSecond')

  let releaseSlowBeta = null
  let betaStartedResolve = null
  const betaStarted = new Promise((r) => {
    betaStartedResolve = r
  })
  let holdNextBeta = false

  await page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
    const post = route.request().postDataJSON?.() ?? {}
    if (holdNextBeta && post.p_account === acctB) {
      holdNextBeta = false
      betaStartedResolve()
      await new Promise((resolve) => {
        releaseSlowBeta = resolve
      })
    }
    await route.fallback()
  })

  await button(page, 'Add term').click()
  const dlg2 = modal(page)
  const acctSelect = dlg2.getByRole('combobox', { name: 'Account', exact: true })
  const prodSelect = dlg2.getByRole('combobox', { name: 'Product', exact: true })

  holdNextBeta = true
  await acctSelect.selectOption(acctB)
  await betaStarted
  // Switch immediately to Account C (resolves immediately with GammaProd)
  await acctSelect.selectOption(acctC)
  await expect(prodSelect.locator('option')).toContainText(['GammaProd'])

  // Release slow Account B response LAST (out of order) -> MUST be discarded!
  releaseSlowBeta()
  await expect(acctSelect).toHaveValue(acctC)
  await expect(prodSelect.locator('option')).toContainText(['GammaProd'])
  await expect(prodSelect.locator('option')).not.toContainText(['BetaProd'])

  // Save term into GammaProd and verify actual PostgreSQL destination!
  await prodSelect.selectOption(gammaProd)
  await dlg2.getByLabel(/^Source ·/).fill('GammaTerm')
  await dlg2.getByLabel(/^Target ·/).fill('GamaTerim')
  await dlg2.getByLabel('Part of Speech').selectOption('noun')
  await button(dlg2, 'Add term').click()
  await expect(dlg2).toHaveCount(0)

  const dbCheck = (
    await db.admin.query(
      "select account_id, product_id, target from public.glossary_entries where source = 'GammaTerm' and archived_at is null",
    )
  ).rows
  expect(dbCheck).toEqual([{ account_id: acctC, product_id: gammaProd, target: 'GamaTerim' }])
})

test('Follow-up #4: cross-account category creation & Edit-term archived-category reassignment recovery preserve drafts without bypassing concurrency', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctA = await add(cAdmin, 'account', { name: 'CrossAlpha' })
  const acctB = await add(cAdmin, 'account', { name: 'CrossBeta' })
  const legalCatId = await add(cAdmin, 'category', { name: 'LegalTemp', notes: '' })

  // Seed Account A term in LegalTemp (for Edit-term category archive-reassign test)
  await add(cAdmin, 'term', {
    accountId: acctA,
    productId: null,
    categoryId: legalCatId,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Liability',
    target: 'Sorumluluk',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Original legal note',
  })
  // Seed Account B existing alternative for cross-account concurrency test
  await add(cAdmin, 'term', {
    accountId: acctB,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'BetaAlt1',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Existing Account B alternative',
  })

  await login(page, member)
  await selectScope(page, 'Account', acctA)
  await expect(page.locator('tbody')).toContainText('Liability')

  // --- Sub-case 4A: Cross-account category creation + concurrent PM write on Account B + heartbeat stale ---
  await button(page, 'Add term').click()
  const addDlg = modal(page)
  await addDlg.getByRole('combobox', { name: 'Account', exact: true }).selectOption(acctB)
  await addDlg.getByLabel(/^Source ·/).fill('Deploy')
  await addDlg.getByLabel(/^Target ·/).fill('BetaAlt2')
  await addDlg.getByLabel('Part of Speech').selectOption('verb')
  await addDlg.getByLabel('Notes').fill('Cross-account draft note')
  await expect(addDlg).toContainText('BetaAlt1')
  const revBox = addDlg.getByRole('checkbox', { name: 'I reviewed the contextual alternatives.' })
  await revBox.check()

  // User B concurrently adds another alternative on Account B
  const revCur = Number(
    (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
  )
  await add(cPm, 'term', {
    accountId: acctB,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Deploy',
    target: 'BetaAlt3',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    notes: 'Concurrent Account B alternative',
    reviewedRevision: revCur,
  })

  // User A creates a category inline while destination is Account B (cross-account!)
  await addDlg.getByRole('combobox', { name: 'Category', exact: true }).selectOption('__new__')
  const inlineBox = addDlg.getByRole('region', { name: 'New category' })
  await inlineBox.getByLabel('Category name').fill('CrossCat')
  await button(inlineBox, 'Create category').click()
  await expect(inlineBox).toHaveCount(0)

  // Trigger focus heartbeat too (Account A behind modal goes stale!)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  // Stale review MUST be cleared & Save disabled; clicking Refresh & review latest MUST recover Account B cleanly!
  await expect(revBox).not.toBeChecked()
  await expect(button(addDlg, 'Add term')).toBeDisabled()
  await button(addDlg, 'Refresh & review latest').click()
  await expect(addDlg).toContainText('BetaAlt1')
  await expect(addDlg).toContainText('BetaAlt3')
  await expect(addDlg.getByLabel('Notes')).toHaveValue('Cross-account draft note')
  const catLabel = await addDlg
    .getByRole('combobox', { name: 'Category', exact: true })
    .evaluate((el) => el.options[el.selectedIndex]?.text)
  expect(catLabel).toBe('CrossCat')

  // Explicitly review both Account B alternatives and save -> MUST succeed (NOT trapped by Account A stale flag!)
  await revBox.check()
  await expect(button(addDlg, 'Add term')).toBeEnabled()
  await button(addDlg, 'Add term').click()
  await expect(addDlg).toHaveCount(0)

  const crossSaved = (
    await db.admin.query(
      `select e.account_id, e.target, c.name as category_name
       from public.glossary_entries e
       join public.categories c on c.id = e.category_id
       where e.account_id = $1 and e.target = 'BetaAlt2' and e.archived_at is null`,
      [acctB],
    )
  ).rows
  expect(crossSaved).toEqual([{ account_id: acctB, target: 'BetaAlt2', category_name: 'CrossCat' }])

  // --- Sub-case 4B: Edit Term on "Liability" (in LegalTemp) -> Manage categories -> Archive LegalTemp with atomic reassign -> Recover & save! ---
  await expect(page.locator('tbody')).toContainText('Liability')
  await page.locator('tbody tr.term-row').filter({ hasText: 'Liability' }).getByTitle('Edit term').click()
  const editDlg = modal(page)
  await editDlg.getByLabel('Notes').fill('Preserved edit draft after category archival')

  await editDlg.getByRole('button', { name: 'Manage categories', exact: true }).click()
  const catDlg = page.locator('dialog[open]').last()
  await catDlg.getByRole('button', { name: 'Archive category LegalTemp' }).click()
  await button(catDlg, 'Confirm archive').click()
  await expect(catDlg.getByText('Active terms use this category')).toBeVisible()
  await catDlg
    .getByLabel('Reassign active terms in this category to General and archive')
    .check()
  await button(catDlg, 'Reassign & archive').click()
  await expect(page.locator('dialog[open]')).toHaveCount(1)

  // Archived category MUST NOT silently revert to General; Refresh & review latest recovers base revision without false content-conflict lockout!
  await expect(editDlg.getByRole('alert').filter({ hasText: /archived/i })).toBeVisible()
  await expect(button(editDlg, 'Save changes')).toBeDisabled()
  await button(editDlg, 'Refresh & review latest').click()
  await expect(editDlg.getByText(/Loaded latest glossary state/)).toBeVisible()
  await expect(editDlg.getByLabel('Notes')).toHaveValue('Preserved edit draft after category archival')
  // Still requires explicit active category choice!
  await expect(editDlg.getByRole('alert').filter({ hasText: /archived/i })).toBeVisible()
  await expect(button(editDlg, 'Save changes')).toBeDisabled()

  // User explicitly chooses General -> Save changes enables and saves preserved draft!
  await editDlg
    .getByRole('combobox', { name: 'Category', exact: true })
    .selectOption({ label: 'General' })
  await expect(button(editDlg, 'Save changes')).toBeEnabled()
  await button(editDlg, 'Save changes').click()
  await expect(editDlg).toHaveCount(0)

  const editedDb = (
    await db.admin.query(
      `select e.notes, c.name as category_name
       from public.glossary_entries e
       join public.categories c on c.id = e.category_id
       where e.account_id = $1 and e.source = 'Liability' and e.archived_at is null`,
      [acctA],
    )
  ).rows
  expect(editedDb).toEqual([
    { notes: 'Preserved edit draft after category archival', category_name: 'General' },
  ])
})

test('Final PR #15 #1: switching accounts while snapshot recovery is pending cancels busy state cleanly and preserves draft', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctA = await add(cAdmin, 'account', { name: 'RecCancelAlpha' })
  const acctB = await add(cAdmin, 'account', { name: 'RecCancelBeta' })
  const betaProd = await add(cAdmin, 'product', { accountId: acctB, name: 'BetaSuite' })

  await login(page, member)
  await selectScope(page, 'Account', acctA)
  await button(page, 'Add term').click()
  const dlg = modal(page)

  // Enter unsaved draft on Account A
  await dlg.getByLabel(/^Source ·/).fill('RecoveryCancelTerm')
  await dlg.getByLabel(/^Target ·/).fill('KurtarmaIptalTerim')
  await dlg.getByLabel('Part of Speech').selectOption('noun')
  await dlg.getByLabel('Notes').fill('Draft preserved across canceled recovery')

  // Trigger stale state on Account A so Refresh & review latest appears
  await add(cPm, 'term', {
    accountId: acctA,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'OtherAlphaTerm',
    target: 'DigerAlfa',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: '',
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button(dlg, 'Refresh & review latest')).toBeVisible()

  // Hold Account A recovery and Account B switch on deterministic Promise gates
  let releasePendingAlpha = null
  let alphaHeldResolve = null
  const alphaHeld = new Promise((r) => {
    alphaHeldResolve = r
  })
  let releasePendingBeta = null
  let betaHeldResolve = null
  const betaHeld = new Promise((r) => {
    betaHeldResolve = r
  })
  let holdNextAlpha = true
  let holdNextBeta = true

  await page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
    const post = route.request().postDataJSON?.() ?? {}
    if (holdNextAlpha && post.p_account === acctA) {
      holdNextAlpha = false
      alphaHeldResolve()
      await new Promise((resolve) => {
        releasePendingAlpha = resolve
      })
    } else if (holdNextBeta && post.p_account === acctB) {
      holdNextBeta = false
      betaHeldResolve()
      await new Promise((resolve) => {
        releasePendingBeta = resolve
      })
    }
    await route.fallback()
  })

  // Start recovery on Account A (now pending), then switch Account to Account B while pending!
  const acctSelect = dlg.getByRole('combobox', { name: 'Account', exact: true })
  const prodSelect = dlg.getByRole('combobox', { name: 'Product', exact: true })
  const catSelect = dlg.getByRole('combobox', { name: 'Category', exact: true })

  await button(dlg, 'Refresh & review latest').click()
  await alphaHeld
  await expect(button(dlg, 'Refreshing…')).toBeDisabled()
  await expect(catSelect).toBeDisabled()

  const alphaRespPromise = page.waitForResponse(
    (res) =>
      res.url().includes('/rest/v1/rpc/glossary_snapshot_v2') &&
      res.request().postDataJSON?.()?.p_account === acctA,
  )
  await acctSelect.selectOption(acctB)
  await betaHeld

  // Canceled Account A recovery MUST release recoveringSnapshot immediately while Account B loads!
  await expect(catSelect).toBeEnabled()
  await expect(dlg.getByText('Loading account products…')).toBeVisible()
  await expect(button(dlg, 'Add term')).toBeDisabled()

  // Settling the canceled Account A request MUST NOT clear Account B's busy state or clobber Account B!
  releasePendingAlpha()
  await alphaRespPromise
  await expect(acctSelect).toHaveValue(acctB)
  await expect(dlg.getByText('Loading account products…')).toBeVisible()
  await expect(catSelect).toBeEnabled()

  // Complete Account B switch -> busy state clears, draft is preserved, and saving works cleanly!
  releasePendingBeta()
  await expect(prodSelect.locator('option')).toContainText(['BetaSuite'])
  await expect(dlg.getByText('Loading account products…')).toHaveCount(0)
  await expect(catSelect).toBeEnabled()
  await expect(dlg.getByLabel(/^Source ·/)).toHaveValue('RecoveryCancelTerm')
  await expect(dlg.getByLabel(/^Target ·/)).toHaveValue('KurtarmaIptalTerim')
  await expect(dlg.getByLabel('Notes')).toHaveValue('Draft preserved across canceled recovery')
  await expect(button(dlg, 'Add term')).toBeEnabled()

  // Submit into Account B -> BetaSuite and confirm in PostgreSQL
  await prodSelect.selectOption(betaProd)
  await button(dlg, 'Add term').click()
  await expect(dlg).toHaveCount(0)

  const dbRow = (
    await db.admin.query(
      "select account_id, product_id, target, notes from public.glossary_entries where source = 'RecoveryCancelTerm' and archived_at is null",
    )
  ).rows
  expect(dbRow).toEqual([
    {
      account_id: acctB,
      product_id: betaProd,
      target: 'KurtarmaIptalTerim',
      notes: 'Draft preserved across canceled recovery',
    },
  ])
})

test('Final PR #15 #2: category archival recovery uses original persisted category, preserves valid draft selection & rejects unrelated concurrent edits', async ({
  page,
}) => {
  test.setTimeout(90000)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select public.glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const acctId = await add(cAdmin, 'account', { name: 'ArchivalCheck Co' })
  const oldCatId = await add(cAdmin, 'category', { name: 'OldPersistedCat', notes: '' })
  const keepCatId = await add(cAdmin, 'category', { name: 'KeepValidCat', notes: '' })
  const draftArchCatId = await add(cAdmin, 'category', { name: 'DraftArchivedCat', notes: '' })
  const generalCatId = (
    await db.admin.query('select id from public.categories where is_default = true')
  ).rows[0].id

  // Term 1: persisted under OldPersistedCat
  await add(cAdmin, 'term', {
    accountId: acctId,
    productId: null,
    categoryId: oldCatId,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Warranty',
    target: 'Garanti',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Original warranty note',
  })
  // Term 2: persisted under KeepValidCat (which remains active)
  const invoiceId = await add(cAdmin, 'term', {
    accountId: acctId,
    productId: null,
    categoryId: keepCatId,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Invoice',
    target: 'Fatura',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    notes: 'Original invoice note',
  })

  await login(page, member)
  await selectScope(page, 'Account', acctId)
  await expect(page.locator('tbody')).toContainText('Warranty')

  // --- Sub-case A: User selects valid KeepValidCat in draft while original OldPersistedCat is archived & reassigned ---
  await page.locator('tbody tr.term-row').filter({ hasText: 'Warranty' }).getByTitle('Edit term').click()
  const editDlg1 = modal(page)
  await editDlg1.getByLabel('Notes').fill('Updated warranty note with valid new category')
  await editDlg1.getByRole('combobox', { name: 'Category', exact: true }).selectOption(keepCatId)

  // Concurrently archive OldPersistedCat with atomic reassignment to General
  const oldCatRev = Number(
    (await db.admin.query('select revision from public.categories where id = $1', [oldCatId]))
      .rows[0].revision,
  )
  await cPm.query("select public.glossary_write_v2('category','archive',$1)", [
    { id: oldCatId, revision: oldCatRev, reassignToGeneral: true },
  ])

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button(editDlg1, 'Refresh & review latest')).toBeVisible()
  await button(editDlg1, 'Refresh & review latest').click()
  await expect(editDlg1.getByText(/Loaded latest glossary state/)).toBeVisible()

  // MUST NOT show false content conflict, MUST preserve KeepValidCat & Notes, and allow saving cleanly!
  await expect(editDlg1.getByRole('alert').filter({ hasText: /Another member edited/ })).toHaveCount(
    0,
  )
  await expect(editDlg1.getByRole('combobox', { name: 'Category', exact: true })).toHaveValue(
    keepCatId,
  )
  await expect(editDlg1.getByLabel('Notes')).toHaveValue(
    'Updated warranty note with valid new category',
  )
  await expect(button(editDlg1, 'Save changes')).toBeEnabled()
  await button(editDlg1, 'Save changes').click()
  await expect(editDlg1).toHaveCount(0)

  const warrantyDb = (
    await db.admin.query(
      `select e.notes, c.name as category_name
       from public.glossary_entries e
       join public.categories c on c.id = e.category_id
       where e.account_id = $1 and e.source = 'Warranty' and e.archived_at is null`,
      [acctId],
    )
  ).rows
  expect(warrantyDb).toEqual([
    { notes: 'Updated warranty note with valid new category', category_name: 'KeepValidCat' },
  ])

  // --- Sub-case B: Unrelated concurrent edit (KeepValidCat -> General) MUST NOT be silently accepted even if draft-selected DraftArchivedCat is archived ---
  await page.locator('tbody tr.term-row').filter({ hasText: 'Invoice' }).getByTitle('Edit term').click()
  const editDlg2 = modal(page)
  await editDlg2.getByRole('combobox', { name: 'Category', exact: true }).selectOption(draftArchCatId)

  // PM concurrently edits Invoice's category KeepValidCat -> General AND archives DraftArchivedCat
  const invRev = Number(
    (await db.admin.query('select revision from public.glossary_entries where id = $1', [invoiceId]))
      .rows[0].revision,
  )
  await cPm.query("select public.glossary_write_v2('term','edit',$1)", [
    {
      id: invoiceId,
      revision: invRev,
      accountId: acctId,
      productId: null,
      categoryId: generalCatId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Invoice',
      target: 'Fatura',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Original invoice note',
    },
  ])
  const draftArchRev = Number(
    (await db.admin.query('select revision from public.categories where id = $1', [draftArchCatId]))
      .rows[0].revision,
  )
  await cPm.query("select public.glossary_write_v2('category','archive',$1)", [
    { id: draftArchCatId, revision: draftArchRev, reassignToGeneral: false },
  ])

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button(editDlg2, 'Refresh & review latest')).toBeVisible()
  await button(editDlg2, 'Refresh & review latest').click()

  // MUST detect unrelated concurrent edit (persisted KeepValidCat is still active!) & block Save even after choosing an active category!
  await expect(editDlg2.getByRole('alert').filter({ hasText: /Another member edited/ })).toBeVisible()
  await expect(button(editDlg2, 'Save changes')).toBeDisabled()
  await editDlg2.getByRole('combobox', { name: 'Category', exact: true }).selectOption(keepCatId)
  await expect(button(editDlg2, 'Save changes')).toBeDisabled()
  await button(editDlg2, 'Cancel').click()

  // Confirm DB preserved PM's concurrent General category edit untouched
  const invoiceDb = (
    await db.admin.query(
      `select c.name as category_name
       from public.glossary_entries e
       join public.categories c on c.id = e.category_id
       where e.id = $1`,
      [invoiceId],
    )
  ).rows
  expect(invoiceDb).toEqual([{ category_name: 'General' }])
})
