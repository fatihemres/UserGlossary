import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import {
  applyLanguagePair,
  button,
  create,
  field,
  login,
  modal,
  registerDatabase,
  selectScope,
  setThemeForTest,
} from './harness.mjs'

registerDatabase()

// Observe just the happy path. Authorization denials and deliberate network
// failures in other scenarios have their own explicit expectations.
test('smoke: signed-in glossary lifecycle', async ({ page, context }, info) => {
  test.setTimeout(60000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('requestfailed', (request) =>
    errors.push(request.method() + ' ' + new URL(request.url()).pathname),
  )
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname)
  })

  async function inspect(name, { dialogOpen = false } = {}) {
    await page.evaluate(() => document.fonts.ready.then(() => true))
    // Wide tables scroll inside their own container. Page and dialog edges must fit.
    const overflow = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('dialog[open]')].some(
        (el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1,
      ),
    )
    expect(overflow, name + ' horizontal overflow').toBe(false)
    if (['desktop', 'tablet', 'mobile'].includes(name)) {
      const pickers = page.locator('.selectbox')
      await expect(pickers).toHaveCount(3)
      const aligned = await pickers.evaluateAll((boxes) =>
        boxes.every((box) => {
          const icon = box.querySelector('svg').getBoundingClientRect()
          const control = box.querySelector('select, button[role="combobox"]').getBoundingClientRect()
          return (
            icon.right <= control.left &&
            control.width > 0 &&
            Math.abs(icon.y + icon.height / 2 - control.y - control.height / 2) < 2
          )
        }),
      )
      expect(aligned, name + ' picker icons must be centered beside their fields').toBe(true)
    }
    if (dialogOpen) {
      await page.screenshot({
        path: info.outputPath(name + '.png'),
        caret: 'initial',
        animations: 'disabled',
        fullPage: true,
      })
      return
    }
    await setThemeForTest(page, 'dark')
    await page.screenshot({ path: info.outputPath(name + '-dark.png'), fullPage: true })
    await setThemeForTest(page, 'light')
    await page.screenshot({
      path: info.outputPath(name + '.png'),
      caret: 'initial',
      animations: 'disabled',
      fullPage: true,
    })
  }

  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  await login(page, undefined, async () => {
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await inspect('login')
    await page.route(
      '**/rpc/glossary_snapshot_v2',
      async (route) => {
        await gate
        await route.fallback()
      },
      { times: 1 },
    )
  })
  try {
    await expect(page.getByText('Loading glossary…')).toBeVisible()
    await inspect('loading')
  } finally {
    release()
  }
  await expect(page.getByText('Create your first account')).toBeVisible()
  await button(page, 'Add account').click()
  await create(page, 'account', { Name: 'Atlas' })
  await button(page, 'Add product').click()
  await create(page, 'product', { Name: 'Mobile' })
  const accountTrigger = page.getByRole('combobox', { name: 'Account', exact: true })
  await expect(accountTrigger).toHaveAttribute(
    'data-account-id',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  )
  await expect(accountTrigger.locator('.account-trigger-label')).toHaveText('Atlas')
  await selectScope(page, 'Product', '')
  await selectScope(page, 'Product', { label: 'Mobile' })
  await page.getByTitle('Change languages').click()
  await field(page, 'Target locale').fill('en-US')
  await button(page, 'Apply').click()
  await expect(modal(page).getByRole('alert')).toContainText('different full locales')
  await inspect('locale-error', { dialogOpen: true })
  await field(page, 'Target locale').fill('ar-SA')
  await applyLanguagePair(page, 'en-US->ar-SA')
  await expect(page.getByText('No terms in this scope')).toBeVisible()
  await inspect('empty')
  await button(page, 'Add term').click()
  await expect(button(modal(page), 'Add term')).toBeDisabled()
  await create(page, 'term', { Source: 'Coffee', Target: 'بن' })
  await setThemeForTest(page, 'dark')
  await page.getByRole('button', { name: /^Edit term for / }).click()
  await modal(page).getByLabel('Target').fill('قهوة')
  await inspect('editor-dark', { dialogOpen: true })
  await button(page, 'Save changes').click()
  await expect(modal(page)).toHaveCount(0)
  await setThemeForTest(page, 'light')
  await expect(page.locator('tbody').getByText('قهوة', { exact: true })).toHaveCSS('direction', 'rtl')
  await page.locator('h1').click()
  await page.keyboard.press(
    await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta+k' : 'Control+k')),
  )
  const search = field(page, 'Search terms')
  await expect(search).toBeFocused()
  await search.fill('nothing')
  await expect(page.getByText('No matches')).toBeVisible()
  await search.fill('coffee')
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.smokeCopy = text
        },
      },
    }),
  )
  await page.getByRole('button', { name: /^Copy target for / }).click()
  await expect.poll(() => page.evaluate(() => window.smokeCopy)).toBe('قهوة')
  await button(page, 'Clear search').click()
  await button(page, 'Import').click()
  await modal(page).getByLabel('Paste spreadsheet rows').fill('Tea\tشاي\tMobile\tİstanbul · Αθήνα')
  await button(page, 'Preview paste').click()
  await expect(modal(page)).toContainText('1 rows · 0 errors')
  await inspect('import', { dialogOpen: true })
  await button(page, 'Confirm import (1)').click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await inspect('desktop')
  await page.setViewportSize({ width: 820, height: 900 })
  await inspect('tablet')
  await page.setViewportSize({ width: 390, height: 844 })
  await inspect('mobile')
  await button(page, 'Export').click()
  await expect(modal(page)).toContainText('2 terms')
  await inspect('mobile-export', { dialogOpen: true })
  const pending = page.waitForEvent('download')
  await button(page, 'Download .md').click()
  const download = await pending
  expect(download.suggestedFilename()).toContain('en-US_ar-SA')
  const markdown = await readFile(await download.path(), 'utf8')
  expect(markdown).toContain('قهوة')
  expect(markdown).toContain('شاي')
  await button(page, 'Close').click()
  await page.setViewportSize({ width: 1360, height: 1020 })
  await page.getByLabel('Select Tea', { exact: true }).check()
  await button(page, 'Archive selected').click()
  await inspect('confirm', { dialogOpen: true })
  await button(page, 'Confirm archive (1)').click()
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await button(page, 'Recycle bin').click()
  await expect(button(page, 'Restore')).toBeVisible()
  await inspect('trash', { dialogOpen: true })
  await button(page, 'Restore').click()
  await button(page, 'Confirm restore (1)').click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await context.setOffline(true)
  await expect(button(page, 'Export')).toBeDisabled()
  await inspect('offline')
  await context.setOffline(false)
  await expect(button(page, 'Export')).toBeEnabled()
  await button(page, 'Sign out').click()
  await expect(field(page, 'Email')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  expect(errors, 'Unexpected browser, console or network failures').toEqual([])
})
