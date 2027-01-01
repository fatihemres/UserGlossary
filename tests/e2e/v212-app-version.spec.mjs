import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { member, translator } from '../postgres.mjs'
import {
  button,
  db,
  expectWorkspaceReady,
  installRoutes,
  login,
  registerDatabase,
  selectScope,
} from './harness.mjs'

registerDatabase()

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const expectedVersion = pkg.version
const expectedLabel = `v${expectedVersion}`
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

async function setTheme(page, theme) {
  await page.getByLabel('Theme', { exact: true }).selectOption(theme)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }))
  expect(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `${label}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
  ).toBe(true)
}

test('V2.1.2: login screen displays centralized release version below the form across themes and responsive widths', async ({
  page,
  browserName,
}) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  await installRoutes(page, null)
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/transport-test/' })
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()

  const versionEl = page.locator('.app-version-login')
  await expect(versionEl).toBeVisible()
  await expect(versionEl).toHaveText(expectedLabel)
  await expect(versionEl).toHaveAttribute('data-app-version', expectedVersion)
  await expect(versionEl).toHaveAttribute('aria-label', `Application version ${expectedLabel}`)
  await expect(page.getByRole('contentinfo', { name: 'Application version' })).toHaveCount(0)

  const themeColors = {}
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme)
    themeColors[theme] = await versionEl.evaluate((el) => getComputedStyle(el).color)

    for (const [label, size] of [
      ['desktop', { width: 1360, height: 900 }],
      ['tablet', { width: 820, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
      ['narrow320', { width: 320, height: 640 }],
    ]) {
      await page.setViewportSize(size)
      await assertNoHorizontalOverflow(page, `login-${theme}-${label}`)

      const geom = await page.evaluate(() => {
        const card = document.querySelector('.card.login').getBoundingClientRect()
        const ver = document.querySelector('.app-version-login').getBoundingClientRect()
        return {
          cardBottom: card.bottom,
          verTop: ver.top,
          verLeft: ver.left,
          verRight: ver.right,
          verHeight: ver.height,
          vw: window.innerWidth,
        }
      })
      expect(geom.verTop, `login-${theme}-${label} version must sit below login card`).toBeGreaterThanOrEqual(
        geom.cardBottom - 0.5,
      )
      expect(geom.verLeft).toBeGreaterThanOrEqual(0)
      expect(geom.verRight).toBeLessThanOrEqual(geom.vw + 1)
      expect(geom.verHeight).toBeGreaterThan(10)

      if (label === 'desktop' || label === 'mobile') {
        await capture(page, browserName, `login-${theme}-${label}`)
      }
    }
  }

  expect(themeColors.light).not.toBe(themeColors.dark)
  expect(errors).toEqual([])
})

test('V2.1.2: authenticated pages display centralized release version consistently in the footer across views, roles, themes, and widths', async ({
  page,
  browser,
  browserName,
}) => {
  test.setTimeout(90000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })

  const c = await db.connect(member)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `Version Display Co ${Date.now().toString(36)}`, notes: '' },
    ])
  ).rows[0].id
  await c.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Version',
      target: 'Sürüm',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Release display check',
      examples: [],
    },
  ])

  await login(page, member)
  await expectWorkspaceReady(page)
  await selectScope(page, 'Account', accountId)

  async function expectFooterBelowMain(contextLabel) {
    const footer = page.getByRole('contentinfo', { name: 'Application version' })
    await expect(footer, `${contextLabel} footer visible`).toBeVisible()
    const ver = footer.locator('.app-version')
    await expect(ver, `${contextLabel} version text`).toHaveText(expectedLabel)
    await expect(ver).toHaveAttribute('data-app-version', expectedVersion)
    await assertNoHorizontalOverflow(page, contextLabel)

    const geom = await page.evaluate(() => {
      const header = document.querySelector('header').getBoundingClientRect()
      const main = document.querySelector('main:not([hidden])')?.getBoundingClientRect()
      const footerEl = document.querySelector('footer.app-footer').getBoundingClientRect()
      const verEl = document.querySelector('footer.app-footer .app-version').getBoundingClientRect()
      return {
        headerBottom: header.bottom,
        mainBottom: main ? main.bottom : header.bottom,
        footerTop: footerEl.top,
        footerLeft: footerEl.left,
        footerRight: footerEl.right,
        verLeft: verEl.left,
        verRight: verEl.right,
        verHeight: verEl.height,
        vw: window.innerWidth,
      }
    })
    expect(geom.footerTop, `${contextLabel} footer below header`).toBeGreaterThanOrEqual(
      geom.headerBottom - 0.5,
    )
    expect(geom.footerTop, `${contextLabel} footer below main`).toBeGreaterThanOrEqual(
      geom.mainBottom - 1,
    )
    expect(geom.verLeft).toBeGreaterThanOrEqual(0)
    expect(geom.verRight).toBeLessThanOrEqual(geom.vw + 1)
    expect(geom.verHeight).toBeGreaterThan(10)
  }

  // Verify consistent footer across all authenticated Admin pages
  await expectFooterBelowMain('glossary-desktop-light')

  await page.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()
  await expectFooterBelowMain('users-desktop-light')
  await capture(page, browserName, 'users-light-desktop')

  await page.getByRole('link', { name: 'Terminology Log', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Terminology Log', exact: true })).toBeVisible()
  await expectFooterBelowMain('terminology-log-desktop-light')

  await page.getByRole('link', { name: 'Administrator Log', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Administrator Log', exact: true })).toBeVisible()
  await expectFooterBelowMain('admin-log-desktop-light')

  await page.getByRole('link', { name: 'Glossary', exact: true }).click()
  await expectWorkspaceReady(page)

  // Verify Light & Dark themes + desktop, tablet, mobile, and 320px widths on Glossary
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme)
    for (const [label, size] of [
      ['desktop', { width: 1360, height: 900 }],
      ['tablet', { width: 820, height: 900 }],
      ['mobile', { width: 390, height: 844 }],
      ['narrow320', { width: 320, height: 640 }],
    ]) {
      await page.setViewportSize(size)
      await expectFooterBelowMain(`glossary-${theme}-${label}`)
      if (label === 'desktop' || label === 'tablet' || label === 'mobile') {
        await capture(page, browserName, `glossary-${theme}-${label}`)
      }
    }
  }

  // Sign out returns to login version without authenticated footer
  await page.setViewportSize({ width: 1360, height: 900 })
  await setTheme(page, 'light')
  await button(page, 'Sign out').click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.locator('.app-version-login')).toHaveText(expectedLabel)
  await expect(page.getByRole('contentinfo', { name: 'Application version' })).toHaveCount(0)

  // Verify non-admin (Translator) sees footer consistently on Glossary and unauthorized Admin route
  const tCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } })
  const tPage = await tCtx.newPage()
  tPage.on('pageerror', (e) => errors.push(e.message))
  tPage.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  try {
    await login(tPage, translator)
    await expect(tPage.locator('header')).toBeVisible()
    await expect(tPage.getByRole('contentinfo', { name: 'Application version' })).toBeVisible()
    await expect(
      tPage.getByRole('contentinfo', { name: 'Application version' }).locator('.app-version'),
    ).toHaveText(expectedLabel)
    await tPage.evaluate(() => {
      location.hash = '#/admin/users'
    })
    await expect(tPage.getByRole('heading', { name: 'Administrator access required' })).toBeVisible()
    await expect(
      tPage.getByRole('contentinfo', { name: 'Application version' }).locator('.app-version'),
    ).toHaveText(expectedLabel)
    await assertNoHorizontalOverflow(tPage, 'translator-access-denied')
  } finally {
    await tCtx.close()
  }

  expect(errors).toEqual([])
})
