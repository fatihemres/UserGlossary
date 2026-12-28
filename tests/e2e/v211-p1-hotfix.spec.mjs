import { test, expect } from '@playwright/test'
import { colleague, member } from '../postgres.mjs'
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

function deferred() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function openIsolatedPage(browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await installRoutes(page, null)
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    const register = sw.register.bind(sw)
    sw.register = (url, options) => register(url, { ...options, scope: '/v211-p1-test/' })
  })
  return { context, page, pageErrors }
}

test('A01: concurrent Customer Glossary merge edit cannot be silently overwritten via resume', async ({
  page,
}) => {
  const cAdmin = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const accountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: 'A01 Merge Co', notes: '' },
    ])
  ).rows[0].id
  const entryId = (
    await cAdmin.query("select glossary_write_v2('term','create',$1) id", [
      {
        accountId,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Billing cycle',
        target: 'Fatura dönemi',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: 'Original guidance',
        examples: [],
      },
    ])
  ).rows[0].id

  await login(page, member)
  await field(page, 'Account').selectOption(accountId)

  await button(page, 'Import').click()
  const dlg = modal(page)
  await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
  await expect(dlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()

  const tsv =
    'Source\tTarget\tProduct\tPart of Speech\tNotes\n' +
    'Billing cycle\tImported override\tAll\tNoun\t'
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'a01_customer_merge.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + tsv, 'utf8'),
  })

  await expect(dlg).toContainText('Updated: 1')

  // Colleague concurrently edits the exact same Customer Glossary entry before User A commits
  await cColleague.query("select glossary_write_v2('term','edit',$1)", [
    {
      id: entryId,
      revision: 1,
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Billing cycle',
      target: 'Colleague concurrent edit',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Colleague critical note',
      examples: [],
    },
  ])

  let mergeBatchCalls = 0
  await page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
    const body = route.request().postDataJSON()
    if (body?.op === 'merge_customer') mergeBatchCalls += 1
    await route.fallback()
  })

  // First commit attempt fails cleanly on Stale revision
  await button(dlg, 'Confirm import (1)').click()
  await expect(dlg).toContainText('Import interrupted')
  await expect(dlg).toContainText(/record or scope changed/i)
  expect(mergeBatchCalls).toBe(1)

  // Clicking Resume remaining MUST detect the concurrent entry revision change and block
  // without issuing a rebased merge_customer write (even when remaining.length === 0)!
  await button(dlg, 'Resume remaining (1)').click()
  await expect(dlg.getByRole('alert')).toContainText(/conflict or stale record/i)
  expect(mergeBatchCalls).toBe(1)

  // Verify PostgreSQL still holds the colleague's exact concurrent edit untouched
  const dbRow = (
    await db.admin.query(
      'select target, notes, revision from public.glossary_entries where id = $1',
      [entryId],
    )
  ).rows[0]
  expect(dbRow).toEqual({
    target: 'Colleague concurrent edit',
    notes: 'Colleague critical note',
    revision: 2,
  })

  await button(dlg, 'Done (refresh workspace)').click()
  await expect(dlg).toHaveCount(0)
  await expect(page.locator('tbody')).toContainText('Colleague concurrent edit')
})

test('A02: explicit sign-out during in-flight password change or re-authentication is never reversed', async ({
  page,
  browser,
}) => {
  test.setTimeout(90000)
  await login(page, member)
  const nav = page.getByRole('navigation', { name: 'Primary navigation' })
  await nav.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible()

  async function createTempUser(fullName, email) {
    await button(page, 'Add user').click()
    const dlg = modal(page)
    await dlg.getByLabel('Full name').fill(fullName)
    await dlg.getByLabel('Email').fill(email)
    await dlg.getByLabel('Role').selectOption('project_manager')
    const tempPw = await dlg.getByLabel(/Temporary password/).inputValue()
    await button(dlg, 'Create user').click()
    await expect(dlg).toHaveCount(0)
    return tempPw
  }

  // Case 1: Sign out while complete_password_change Edge Function request is still in flight
  const tempPw1 = await createTempUser('A02 Early Signout', 'a02-early@example.test')
  const run1 = await openIsolatedPage(browser)
  try {
    const completeReached = deferred()
    const releaseComplete = deferred()
    let tokenCallsAfterGate = 0
    let gateArmed = false

    await run1.page.route('**/functions/v1/admin-users', async (route) => {
      const body = route.request().postDataJSON()
      if (body?.action === 'complete_password_change') {
        gateArmed = true
        completeReached.resolve()
        await releaseComplete.promise
      }
      await route.fallback()
    })
    await run1.page.route('**/auth/v1/token**', async (route) => {
      if (gateArmed) tokenCallsAfterGate += 1
      await route.fallback()
    })

    await run1.page.goto('/')
    await field(run1.page, 'Email').fill('a02-early@example.test')
    await field(run1.page, 'Password').fill(tempPw1)
    await button(run1.page, 'Sign in').click()
    await expect(run1.page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    await field(run1.page, 'New password').fill('NewPass2026a')
    await field(run1.page, 'Confirm new password').fill('NewPass2026a')
    await button(run1.page, 'Set new password').click()
    await completeReached.promise

    // User explicitly clicks header Sign out while password change is in flight
    await run1.page.getByRole('button', { name: 'Sign out', exact: true }).first().click()
    await expect(run1.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // Now the in-flight complete_password_change succeeds on the network
    const adminResponseDone = run1.page.waitForResponse((res) =>
      res.url().includes('/functions/v1/admin-users'),
    )
    releaseComplete.resolve()
    await adminResponseDone

    // Explicit sign-out MUST stay in effect: no re-auth token call, stays on Sign in screen
    await expect(run1.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(run1.page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0)
    await expect(run1.page.getByRole('alert')).toHaveCount(0)
    expect(tokenCallsAfterGate).toBe(0)
    expect(run1.pageErrors).toEqual([])
  } finally {
    await run1.context.close()
  }

  // Case 2: Sign out while automatic post-change signInWithPassword re-authentication is in flight
  const tempPw2 = await createTempUser('A02 Mid Reauth', 'a02-reauth@example.test')
  const run2 = await openIsolatedPage(browser)
  try {
    const reauthReached = deferred()
    const releaseReauth = deferred()
    let seenComplete = false
    let reauthIntercepted = false

    await run2.page.route('**/functions/v1/admin-users', async (route) => {
      const body = route.request().postDataJSON()
      if (body?.action === 'complete_password_change') seenComplete = true
      await route.fallback()
    })
    await run2.page.route('**/auth/v1/token**', async (route) => {
      if (seenComplete && !reauthIntercepted) {
        reauthIntercepted = true
        reauthReached.resolve()
        await releaseReauth.promise
      }
      await route.fallback()
    })

    await run2.page.goto('/')
    await field(run2.page, 'Email').fill('a02-reauth@example.test')
    await field(run2.page, 'Password').fill(tempPw2)
    await button(run2.page, 'Sign in').click()
    await expect(run2.page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    await field(run2.page, 'New password').fill('NewPass2026b')
    await field(run2.page, 'Confirm new password').fill('NewPass2026b')
    await button(run2.page, 'Set new password').click()
    await reauthReached.promise

    // User explicitly clicks header Sign out while automatic re-authentication is in flight
    await run2.page.getByRole('button', { name: 'Sign out', exact: true }).first().click()
    await expect(run2.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // Release the in-flight signInWithPassword response (which returns a valid HTTP 200 session!)
    const reauthRespDone = run2.page.waitForResponse((res) =>
      res.url().includes('/auth/v1/token'),
    )
    releaseReauth.resolve()
    await reauthRespDone

    // Wait a macrotask for any async cleanup/state notifications and confirm user remains signed out
    await expect(run2.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(run2.page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0)
    await expect(run2.page.getByText(/Access denied/)).toHaveCount(0)
    await expect(run2.page.getByText(/Password updated/)).toHaveCount(0)

    // Subsequent manual sign-in with the new password succeeds cleanly
    await field(run2.page, 'Email').fill('a02-reauth@example.test')
    await field(run2.page, 'Password').fill('NewPass2026b')
    await button(run2.page, 'Sign in').click()
    await expect(run2.page.locator('header')).toContainText('A02 Mid Reauth')
    await expect(run2.page.getByRole('heading', { name: 'Change your password' })).toHaveCount(0)
    expect(run2.pageErrors).toEqual([])
  } finally {
    await run2.context.close()
  }
})

test('A03: stale glossary_me responses and late errors never cross session boundaries', async ({
  browser,
}) => {
  test.setTimeout(90000)
  const run = await openIsolatedPage(browser)
  try {
    // Part 1: Slow Admin glossary_me resolves AFTER Admin signed out and Translator signed in
    const adminMeHeld = deferred()
    const releaseAdminMe = deferred()
    let heldAdminReq = false
    let meCalls = 0

    await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
      meCalls += 1
      if (meCalls === 1 && !heldAdminReq) {
        heldAdminReq = true
        // Capture real Admin profile response before holding it across session switch
        adminMeHeld.resolve()
        await releaseAdminMe.promise
        await route.fulfill({
          status: 200,
          json: {
            userId: member,
            displayName: 'Alex Morgan',
            role: 'admin',
            active: true,
            mustChangePassword: false,
            permissionOverrides: {},
            grants: [],
          },
        })
        return
      }
      await route.fallback()
    })

    await run.page.goto('/')
    await field(run.page, 'Email').fill('alex@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await adminMeHeld.promise
    await expect(run.page.getByText('Loading profile…')).toBeVisible()

    // Sign out Admin before Admin's glossary_me arrives
    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // Sign in as Translator (Elena Papadopoulou)
    await field(run.page, 'Email').fill('elena@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')
    await expect(run.page.locator('header .role-translator')).toHaveText('Translator')
    await expect(
      run.page.getByRole('navigation', { name: 'Primary navigation' }),
    ).toHaveCount(0)

    // Now release the stale Admin glossary_me 200 response
    const staleAdminDone = run.page.waitForResponse(
      (res) => res.url().includes('/rest/v1/rpc/glossary_me') && res.status() === 200,
    )
    releaseAdminMe.resolve()
    await staleAdminDone

    // Translator's identity and restricted UI MUST NOT be overwritten by Admin's stale response
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')
    await expect(run.page.locator('header')).not.toContainText('Alex Morgan')
    await expect(run.page.locator('header .role-translator')).toHaveText('Translator')
    await expect(run.page.locator('header .role-admin')).toHaveCount(0)
    await expect(
      run.page.getByRole('navigation', { name: 'Primary navigation' }),
    ).toHaveCount(0)

    // Part 2: Late 401 from an old session's glossary_me cannot sign out the newly signed-in user
    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    const staleErrHeld = deferred()
    const releaseStaleErr = deferred()
    let heldSecond = false
    await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
      if (!heldSecond) {
        heldSecond = true
        staleErrHeld.resolve()
        await releaseStaleErr.promise
        await route.fulfill({
          status: 401,
          json: { code: 'PGRST301', message: 'JWT required' },
        })
        return
      }
      await route.fallback()
    })

    await field(run.page, 'Email').fill('alex@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await staleErrHeld.promise

    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    await field(run.page, 'Email').fill('elena@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')

    const stale401Done = run.page.waitForResponse(
      (res) => res.url().includes('/rest/v1/rpc/glossary_me') && res.status() === 401,
    )
    releaseStaleErr.resolve()
    await stale401Done

    // Elena MUST remain signed in with zero Access denied alerts
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await expect(run.page.getByText(/Access denied/)).toHaveCount(0)
    expect(run.pageErrors).toEqual([])
  } finally {
    await run.context.close()
  }
})

test('A04: parent Workspace re-renders during active multi-batch import do not cancel remaining batches', async ({
  page,
}) => {
  test.setTimeout(90000)
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  const c = await db.connect(colleague)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: 'A04 MultiBatch Co', notes: '' },
    ])
  ).rows[0].id

  await login(page, colleague)
  await field(page, 'Account').selectOption(accountId)

  // 750 rows = 3 sequential bounded batches (250 each)
  const lines = []
  for (let i = 0; i < 750; i++) {
    lines.push(`BatchTerm_${i}\tTopluTerim_${i}\tNote ${i}`)
  }
  await button(page, 'Import').click()
  const dlg = modal(page)
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'a04_750_rows.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8'),
  })
  await expect(dlg).toContainText('Preview · 750 rows · 0 errors')
  await expect(dlg).toContainText('3 bounded batches')

  const batch1Reached = deferred()
  const releaseBatch1 = deferred()
  let batchCalls = 0
  await page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
    batchCalls += 1
    if (batchCalls === 1) {
      batch1Reached.resolve()
      await releaseBatch1.promise
    }
    await route.fallback()
  })

  await button(dlg, 'Confirm import (750)').click()
  await batch1Reached.promise
  await expect(dlg).toContainText('Importing batch 1 of 3')

  // Trigger multiple parent App + Workspace re-renders while Batch 1 is actively running:
  // 1) offline -> online state transitions (without dropping the held local TCP connection)
  // 2) focus event; verify Management actually received the re-rendered `online` prop transitions
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    window.dispatchEvent(new Event('offline'))
  })
  await expect(dlg.getByRole('alert')).toContainText(/Offline/i)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
  })
  await expect(dlg.getByRole('alert')).toContainText(/View may be out of date/i)
  await expect(button(dlg, 'Stop after current batch')).toBeVisible()

  // Release Batch 1 -> ALL 3 batches must complete without unintended cancellation!
  releaseBatch1.resolve()
  await expect(dlg).toHaveCount(0, { timeout: 30000 })
  expect(batchCalls).toBe(3)

  const savedCount = (
    await db.admin.query(
      'select count(*)::int n from public.glossary_entries where account_id = $1 and archived_at is null',
      [accountId],
    )
  ).rows[0].n
  expect(savedCount).toBe(750)
  await expect(page.locator('.totals')).toContainText('100 of 750 terms')
  expect(pageErrors).toEqual([])
})
