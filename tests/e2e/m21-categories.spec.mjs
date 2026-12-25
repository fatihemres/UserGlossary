import { test, expect } from '@playwright/test'
import { db, registerDatabase, button, modal, login, create } from './harness.mjs'
import { member } from '../postgres.mjs'

registerDatabase()

test('M2.1 Categories management UI: create, rename, atomic reassign archive and restore', async ({
  page,
}, testInfo) => {
  const capture = process.env.UG_CAPTURE_M21 === '1' && testInfo.project.name === 'chromium'
  const shot = async (name) => {
    if (capture) {
      await page.screenshot({
        path: `../v2_planning/m21_screenshots/${name}.png`,
        fullPage: false,
      })
    }
  }
  const consoleErrors = []
  const pageErrors = []
  let allowedExpected400 = 0
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const txt = m.text()
      if (allowedExpected400 > 0 && /status of 400|Failed to load resource/i.test(txt)) {
        allowedExpected400--
        return
      }
      consoleErrors.push(txt)
    }
  })
  page.on('pageerror', (e) => pageErrors.push(e.message))

  await login(page)
  await button(page, 'Add account').click()
  await create(page, 'account', { Name: 'CatCo' })

  // Open Categories management via Recycle bin -> Manage categories (standalone toolbar button removed in V2.1)
  async function openCategories() {
    await page.getByTitle('Recycle bin').click()
    await button(modal(page), 'Manage categories').click()
    await expect(modal(page).getByRole('heading', { name: 'Categories' })).toBeVisible()
  }

  // Open Categories dialog and verify immutable default General
  await openCategories()
  await expect(modal(page).getByRole('article').getByText('General', { exact: true })).toBeVisible()
  await expect(modal(page).getByRole('article').getByText('Default', { exact: true })).toBeVisible()
  await expect(modal(page).getByRole('button', { name: 'Edit category General' })).toHaveCount(0)
  await expect(modal(page).getByRole('button', { name: 'Archive category General' })).toHaveCount(0)

  // Create a custom category
  await button(modal(page), 'Add category').click()
  await modal(page).getByLabel('Name').fill('Legal')
  await modal(page).getByLabel('Notes').fill('Contract terms')
  await button(modal(page), 'Add category').click()
  await expect(modal(page)).toHaveCount(0)

  // Reopen Categories and rename Legal -> Legal & Privacy
  await openCategories()
  await expect(modal(page).getByText('Legal', { exact: true })).toBeVisible()
  await modal(page).getByRole('button', { name: 'Edit category Legal' }).click()
  await modal(page).getByLabel('Name').fill('Legal & Privacy')
  await button(modal(page), 'Save changes').click()
  await expect(modal(page)).toHaveCount(0)

  // Attach an active term to Legal & Privacy via real DB RPC so we exercise atomic reassignment UX
  const c = await db.connect(member)
  const snap = (await c.query("select public.glossary_snapshot_v2(null,'en-US','tr-TR') data")).rows[0]
    .data
  const legal = snap.categories.find((cat) => cat.name === 'Legal & Privacy')
  expect(legal).toBeTruthy()
  await c.query("select public.glossary_write_v2('term','create',$1)", [
    {
      accountId: snap.accountId,
      productId: null,
      categoryId: legal.id,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Liability',
      target: 'Sorumluluk',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: '',
    },
  ])
  await button(page, 'Refresh glossary').click()
  await expect(page.getByText('Liability')).toBeVisible()

  // Archive Legal & Privacy -> blocked by active term -> confirm audited atomic reassignment to General
  await openCategories()
  await shot('categories-list-light-desktop')
  await modal(page).getByRole('button', { name: 'Archive category Legal & Privacy' }).click()
  allowedExpected400 = 1
  const blockedResPromise = page.waitForResponse(
    (r) => r.url().endsWith('/glossary_write_v2') && r.status() === 400,
  )
  await button(modal(page), 'Confirm archive').click()
  await blockedResPromise
  await expect(modal(page).getByText('Active terms use this category')).toBeVisible()
  await shot('categories-reassign-warning-light')
  await expect(button(modal(page), 'Reassign & archive')).toBeDisabled()
  await modal(page)
    .getByLabel('Reassign active terms in this category to General and archive')
    .check()
  await button(modal(page), 'Reassign & archive').click()
  await expect(modal(page)).toHaveCount(0)

  // Restore Legal & Privacy from Recycle Bin -> Archived accounts, products and categories
  await button(page, 'Recycle bin').click()
  await button(modal(page), 'Archived accounts, products and categories').click()
  await expect(modal(page).getByText('Legal & Privacy')).toBeVisible()
  await button(modal(page), 'Restore').click()
  await button(modal(page), 'Confirm restore (1)').click()
  await expect(modal(page)).toHaveCount(0)

  // Confirm Legal & Privacy is active again (also inspect Dark theme & narrow layout if capturing)
  if (capture) {
    await page.getByLabel('Theme').selectOption('dark')
    await openCategories()
    await expect(
      modal(page).getByRole('article').getByText('Legal & Privacy', { exact: true }),
    ).toBeVisible()
    await shot('categories-list-dark-desktop')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('categories-list-dark-narrow')
    await page.setViewportSize({ width: 1280, height: 720 })
    await modal(page).locator('footer').getByRole('button', { name: 'Close', exact: true }).click()
  } else {
    await openCategories()
    await expect(
      modal(page).getByRole('article').getByText('Legal & Privacy', { exact: true }),
    ).toBeVisible()
    await modal(page).locator('footer').getByRole('button', { name: 'Close', exact: true }).click()
  }

  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})
