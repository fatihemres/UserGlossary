import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { colleague, member } from '../postgres.mjs'
import {
  authStore,
  button,
  db,
  expectBatchResponse,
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
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const accountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: `A01 Merge Co ${runTag}`, notes: '' },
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

test('A01 (conflict renewal & lost-ack): resume invalidates stale approval when new or edited conflicts appear while preserving already-committed rows', async ({
  page,
}) => {
  test.setTimeout(90000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const accountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: `A01 Conflict Renewal Co ${runTag}`, notes: '' },
    ])
  ).rows[0].id

  // Seed User Glossary entry for Alpha so initial preview has a contextual conflict ONLY on Alpha
  await cAdmin.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Alpha',
      target: 'Alfa kullanıcı',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Existing User Alpha note',
      examples: [],
    },
  ])

  await login(page, member)
  await field(page, 'Account').selectOption(accountId)

  await button(page, 'Import').click()
  const dlg = modal(page)
  await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
  await expect(dlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()

  const tsv =
    'Source\tTarget\tProduct\tPart of Speech\tNotes\n' +
    'Alpha\tAlfa müşteri\tAll\tNoun\tCustomer Alpha note\n' +
    'Beta\tBeta müşteri\tAll\tNoun\tCustomer Beta note'
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'a01_conflict_renewal.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + tsv, 'utf8'),
  })

  // Approve ONLY Alpha's initial conflict
  const initialReviewBox = dlg.getByRole('checkbox', { name: 'I reviewed the contextual alternatives.' })
  await expect(initialReviewBox).toBeVisible()
  await initialReviewBox.check()

  // Colleague concurrently adds a brand-new contextual conflict on Beta before commit!
  const betaColleagueId = (
    await cColleague.query("select glossary_write_v2('term','create',$1) id", [
      {
        accountId,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Beta',
        target: 'Beta rakip v1',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: 'Colleague Beta context v1',
        examples: [],
      },
    ])
  ).rows[0].id

  let mergeCalls = 0
  await page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
    const body = route.request().postDataJSON()
    if (body?.op === 'merge_customer') mergeCalls += 1
    await route.fallback()
  })

  // Initial commit fails cleanly on Stale revision
  await button(dlg, 'Confirm import (2)').click()
  await expect(dlg).toContainText('Import interrupted')
  expect(mergeCalls).toBe(1)

  // Resume #1 MUST invalidate the old approval, list Beta's new conflict, and NOT commit!
  await button(dlg, 'Resume remaining (2)').click()
  await expect(dlg.getByRole('alert')).toContainText(/New or changed contextual alternatives/i)
  const renewedBox = dlg.getByRole('checkbox', {
    name: 'I reviewed the updated contextual alternatives.',
  })
  await expect(renewedBox).toBeVisible()
  await expect(renewedBox).not.toBeChecked()
  await expect(dlg.getByRole('list', { name: 'Updated contextual conflicts' })).toContainText(
    'Beta rakip v1',
  )
  expect(mergeCalls).toBe(1)

  // Clicking Resume again without re-checking MUST remain blocked
  await button(dlg, 'Resume remaining (2)').click()
  await expect(renewedBox).not.toBeChecked()
  expect(mergeCalls).toBe(1)

  // User approves the updated conflicts, then BEFORE clicking Resume, colleague edits Beta conflict v1 -> v2!
  await renewedBox.check()
  await expect(renewedBox).toBeChecked()
  await cColleague.query("select glossary_write_v2('term','edit',$1)", [
    {
      id: betaColleagueId,
      revision: 1,
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Beta',
      target: 'Beta rakip v2',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Colleague Beta context v2',
      examples: [],
    },
  ])

  // Resume #2 MUST invalidate approval AGAIN because Beta's conflicting entry changed revision/target!
  await button(dlg, 'Resume remaining (2)').click()
  await expect(renewedBox).not.toBeChecked()
  await expect(dlg.getByRole('list', { name: 'Updated contextual conflicts' })).toContainText(
    'Beta rakip v2',
  )
  expect(mergeCalls).toBe(1)

  // Also simulate lost acknowledgment for Alpha (Alpha already committed while Beta remains)
  const currentRev = (await cAdmin.query('select glossary_revision() r')).rows[0].r
  await cAdmin.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Alpha',
      target: 'Alfa müşteri',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Customer Alpha note',
      examples: [],
      reviewedRevision: currentRev,
    },
  ])

  // User explicitly approves the latest conflict set and clicks Resume -> skips Alpha (already saved) and commits Beta!
  await renewedBox.check()
  await button(dlg, 'Resume remaining (2)').click()
  await expect(dlg).toHaveCount(0)
  expect(mergeCalls).toBe(2)

  // Verify PostgreSQL holds Alpha (1 customer copy, zero duplicate), Beta customer, and Beta colleague v2 intact
  const rows = (
    await db.admin.query(
      "select source, target, provenance, revision from public.glossary_entries where account_id = $1 and archived_at is null order by source, target",
      [accountId],
    )
  ).rows
  expect(rows).toEqual([
    { source: 'Alpha', target: 'Alfa kullanıcı', provenance: 'user_contribution', revision: 1 },
    { source: 'Alpha', target: 'Alfa müşteri', provenance: 'customer_glossary', revision: 1 },
    { source: 'Beta', target: 'Beta müşteri', provenance: 'customer_glossary', revision: 1 },
    { source: 'Beta', target: 'Beta rakip v2', provenance: 'customer_glossary', revision: 2 },
  ])
})

test('A02: explicit sign-out during in-flight password change or re-authentication is never reversed', async ({
  page,
  browser,
}) => {
  test.setTimeout(90000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  // R3: Seed a dedicated synthetic account so A02 is 100% self-contained when executed standalone or reordered
  const cAdmin = await db.connect(member)
  const a02AccountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: `A02 Session Isolation Co ${runTag}`, notes: '' },
    ])
  ).rows[0].id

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
  const email1 = `a02-early-${runTag}@example.test`
  const tempPw1 = await createTempUser('A02 Early Signout', email1)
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
    await field(run1.page, 'Email').fill(email1)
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
  const email2 = `a02-reauth-${runTag}@example.test`
  const tempPw2 = await createTempUser('A02 Mid Reauth', email2)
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
    await field(run2.page, 'Email').fill(email2)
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
    await field(run2.page, 'Email').fill(email2)
    await field(run2.page, 'Password').fill('NewPass2026b')
    await button(run2.page, 'Sign in').click()
    await expect(run2.page.locator('header')).toContainText('A02 Mid Reauth')
    await expect(run2.page.getByRole('heading', { name: 'Change your password' })).toHaveCount(0)
    expect(run2.pageErrors).toEqual([])
  } finally {
    await run2.context.close()
  }

  // Case 3 (Ordering A): User A signs out during re-auth -> User B signs in FIRST -> User A's delayed HTTP 200 arrives
  // User B's session MUST NOT be replaced or terminated, and User B's subsequent authenticated RPC must succeed!
  const email3 = `a02-cross-late-${runTag}@example.test`
  const tempPw3 = await createTempUser('A02 CrossUser Late', email3)
  const run3 = await openIsolatedPage(browser)
  try {
    const reauthHeld = deferred()
    const releaseReauth = deferred()
    let seenComplete = false
    let heldOnce = false

    await run3.page.route('**/functions/v1/admin-users', async (route) => {
      if (route.request().postDataJSON()?.action === 'complete_password_change') seenComplete = true
      await route.fallback()
    })
    await run3.page.route('**/auth/v1/token**', async (route) => {
      const body = route.request().postDataJSON()
      if (seenComplete && !heldOnce && body?.email === email3) {
        heldOnce = true
        reauthHeld.resolve()
        await releaseReauth.promise
      }
      await route.fallback()
    })

    await run3.page.goto('/')
    await field(run3.page, 'Email').fill(email3)
    await field(run3.page, 'Password').fill(tempPw3)
    await button(run3.page, 'Sign in').click()
    await expect(run3.page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    await field(run3.page, 'New password').fill('NewPass2026c')
    await field(run3.page, 'Confirm new password').fill('NewPass2026c')
    await button(run3.page, 'Set new password').click()
    await reauthHeld.promise

    await run3.page.getByRole('button', { name: 'Sign out', exact: true }).first().click()
    await expect(run3.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // User B (Deniz Kaya) signs in while User A's automatic re-auth is still pending
    await field(run3.page, 'Email').fill('deniz@example.test')
    await field(run3.page, 'Password').fill('synthetic-only')
    await button(run3.page, 'Sign in').click()
    await expect(run3.page.locator('header')).toContainText('Deniz Kaya')

    // Release User A's delayed /auth/v1/token HTTP 200 response
    const staleReauthResp = run3.page.waitForResponse(
      (res) =>
        res.url().includes('/auth/v1/token') &&
        res.request().postDataJSON()?.email === email3,
    )
    releaseReauth.resolve()
    await staleReauthResp

    // User B MUST remain authenticated and able to execute a live authenticated write in our seeded account!
    await expect(run3.page.locator('header')).toContainText('Deniz Kaya')
    await expect(run3.page.locator('header')).not.toContainText('A02 CrossUser Late')
    await expect(run3.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await expect(run3.page.getByText(/Access denied/)).toHaveCount(0)
    const acctSelect = field(run3.page, 'Account')
    await expect(acctSelect).toBeVisible()
    await acctSelect.selectOption(a02AccountId)
    await expect(acctSelect).toHaveValue(a02AccountId)
    const createdSource = `A02Intact_${runTag}`
    await button(run3.page, 'Add term').click()
    const termDlg = modal(run3.page)
    await termDlg.getByLabel(/^Source ·/).fill(createdSource)
    await termDlg.getByLabel(/^Target ·/).fill('Deniz oturumu sağlam')
    await termDlg.getByLabel('Part of Speech').selectOption('noun')
    await button(termDlg, 'Add term').click()
    await expect(termDlg).toHaveCount(0)
    await expect(run3.page.locator('header')).toContainText('Deniz Kaya')
    const written = (
      await db.admin.query(
        `select e.source, h.actor_id
         from public.glossary_entries e
         join public.entry_history h on h.entry_id = e.id
         where e.account_id = $1 and e.source = $2`,
        [a02AccountId, createdSource],
      )
    ).rows
    expect(written).toEqual([{ source: createdSource, actor_id: colleague }])
    expect(run3.pageErrors).toEqual([])
  } finally {
    await run3.context.close()
  }

  // Case 4 (Ordering B): User A signs out during re-auth -> User B starts login -> User A's delayed re-auth resolves BEFORE User B's login completes
  const email4 = `a02-cross-race-${runTag}@example.test`
  const tempPw4 = await createTempUser('A02 CrossUser Race', email4)
  const run4 = await openIsolatedPage(browser)
  try {
    const userAReauthHeld = deferred()
    const releaseUserAReauth = deferred()
    const userBLoginHeld = deferred()
    const releaseUserBLogin = deferred()
    let seenComplete = false
    let heldA = false
    let heldB = false

    await run4.page.route('**/functions/v1/admin-users', async (route) => {
      if (route.request().postDataJSON()?.action === 'complete_password_change') seenComplete = true
      await route.fallback()
    })
    await run4.page.route('**/auth/v1/token**', async (route) => {
      const body = route.request().postDataJSON()
      if (seenComplete && !heldA && body?.email === email4) {
        heldA = true
        userAReauthHeld.resolve()
        await releaseUserAReauth.promise
      } else if (heldA && !heldB && body?.email === 'deniz@example.test') {
        heldB = true
        userBLoginHeld.resolve()
        await releaseUserBLogin.promise
      }
      await route.fallback()
    })

    await run4.page.goto('/')
    await field(run4.page, 'Email').fill(email4)
    await field(run4.page, 'Password').fill(tempPw4)
    await button(run4.page, 'Sign in').click()
    await expect(run4.page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    await field(run4.page, 'New password').fill('NewPass2026d')
    await field(run4.page, 'Confirm new password').fill('NewPass2026d')
    await button(run4.page, 'Set new password').click()
    await userAReauthHeld.promise

    await run4.page.getByRole('button', { name: 'Sign out', exact: true }).first().click()
    await expect(run4.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    await field(run4.page, 'Email').fill('deniz@example.test')
    await field(run4.page, 'Password').fill('synthetic-only')
    await button(run4.page, 'Sign in').click()
    await userBLoginHeld.promise

    // Release User A's stale re-auth FIRST while User B's manual login is still pending
    const userAResp = run4.page.waitForResponse(
      (res) =>
        res.url().includes('/auth/v1/token') &&
        res.request().postDataJSON()?.email === email4,
    )
    releaseUserAReauth.resolve()
    await userAResp
    // Must STILL be on Sign in waiting for User B, never logged into User A
    await expect(run4.page.locator('header')).toHaveCount(0)

    // Release User B's login SECOND -> User B signs in cleanly
    releaseUserBLogin.resolve()
    await expect(run4.page.locator('header')).toContainText('Deniz Kaya')
    await expect(run4.page.locator('header')).not.toContainText('A02 CrossUser Race')
    expect(run4.pageErrors).toEqual([])
  } finally {
    await run4.context.close()
  }

  // Case 5: Same-user re-login while old re-auth is still in flight
  const email5 = `a02-sameuser-${runTag}@example.test`
  const tempPw5 = await createTempUser('A02 SameUser Relogin', email5)
  const run5 = await openIsolatedPage(browser)
  try {
    const oldReauthHeld = deferred()
    const releaseOldReauth = deferred()
    let seenComplete = false
    let heldFirst = false

    await run5.page.route('**/functions/v1/admin-users', async (route) => {
      if (route.request().postDataJSON()?.action === 'complete_password_change') seenComplete = true
      await route.fallback()
    })
    await run5.page.route('**/auth/v1/token**', async (route) => {
      const body = route.request().postDataJSON()
      if (seenComplete && !heldFirst && body?.email === email5) {
        heldFirst = true
        oldReauthHeld.resolve()
        await releaseOldReauth.promise
      }
      await route.fallback()
    })

    await run5.page.goto('/')
    await field(run5.page, 'Email').fill(email5)
    await field(run5.page, 'Password').fill(tempPw5)
    await button(run5.page, 'Sign in').click()
    await expect(run5.page.getByRole('heading', { name: 'Change your password' })).toBeVisible()

    await field(run5.page, 'New password').fill('NewPass2026e')
    await field(run5.page, 'Confirm new password').fill('NewPass2026e')
    await button(run5.page, 'Set new password').click()
    await oldReauthHeld.promise

    await run5.page.getByRole('button', { name: 'Sign out', exact: true }).first().click()
    await expect(run5.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    // Same user manually signs in with the new password before old re-auth completes
    await field(run5.page, 'Email').fill(email5)
    await field(run5.page, 'Password').fill('NewPass2026e')
    await button(run5.page, 'Sign in').click()
    await expect(run5.page.locator('header')).toContainText('A02 SameUser Relogin')

    // Now old re-auth resolves late -> new manual session MUST stay intact and working!
    const oldResp = run5.page.waitForResponse((res) => res.url().includes('/auth/v1/token'))
    releaseOldReauth.resolve()
    await oldResp

    await expect(run5.page.locator('header')).toContainText('A02 SameUser Relogin')
    await expect(run5.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await run5.page.getByRole('button', { name: 'Refresh glossary', exact: true }).click()
    await expect(run5.page.locator('header')).toContainText('A02 SameUser Relogin')
    expect(run5.pageErrors).toEqual([])
  } finally {
    await run5.context.close()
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

test('A03 (workspace & admin RPCs): stale 401/403 from obsolete sessions never sign out a newer user, while current-session denials still sign out', async ({
  browser,
}) => {
  test.setTimeout(90000)
  const run = await openIsolatedPage(browser)
  try {
    // 1. Delayed workspace glossary_snapshot_v2 401 from Alex arriving AFTER Elena signs in
    const snapHeld = deferred()
    const releaseSnap = deferred()
    let heldSnap = false
    await run.page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
      if (!heldSnap) {
        heldSnap = true
        snapHeld.resolve()
        await releaseSnap.promise
        await route.fulfill({
          status: 401,
          json: { code: 'PGRST301', message: 'JWT required' },
        })
        return
      }
      await route.fallback()
    })

    await run.page.goto('/')
    await field(run.page, 'Email').fill('alex@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await snapHeld.promise

    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    await field(run.page, 'Email').fill('elena@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')

    const snap401Done = run.page.waitForResponse(
      (res) => res.url().includes('/rest/v1/rpc/glossary_snapshot_v2') && res.status() === 401,
    )
    releaseSnap.resolve()
    await snap401Done

    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await expect(run.page.getByText(/Access denied/)).toHaveCount(0)

    // 2. Delayed workspace glossary_revision 403 (Membership required) from Elena arriving AFTER Deniz signs in
    const revHeld = deferred()
    const releaseRev = deferred()
    let heldRev = false
    await run.page.route('**/rest/v1/rpc/glossary_revision', async (route) => {
      if (!heldRev) {
        heldRev = true
        revHeld.resolve()
        await releaseRev.promise
        await route.fulfill({
          status: 403,
          json: { code: '42501', message: 'Membership required' },
        })
        return
      }
      await route.fallback()
    })

    // Trigger Elena's heartbeat via focus event
    await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await revHeld.promise

    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    await field(run.page, 'Email').fill('deniz@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Deniz Kaya')

    const rev403Done = run.page.waitForResponse(
      (res) => res.url().includes('/rest/v1/rpc/glossary_revision') && res.status() === 403,
    )
    releaseRev.resolve()
    await rev403Done

    await expect(run.page.locator('header')).toContainText('Deniz Kaya')
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await expect(run.page.getByText(/Access denied/)).toHaveCount(0)

    // 3. Delayed admin-users 401 from Alex arriving AFTER Elena signs in
    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    const adminHeld = deferred()
    const releaseAdmin = deferred()
    let heldAdmin = false
    await run.page.route('**/functions/v1/admin-users', async (route) => {
      if (!heldAdmin && route.request().postDataJSON()?.action === 'list_users') {
        heldAdmin = true
        adminHeld.resolve()
        await releaseAdmin.promise
        await route.fulfill({ status: 401, json: { error: 'Session expired.' } })
        return
      }
      await route.fallback()
    })

    await field(run.page, 'Email').fill('alex@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await run.page
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Users', exact: true })
      .click()
    await adminHeld.promise

    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

    await field(run.page, 'Email').fill('elena@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')

    const admin401Done = run.page.waitForResponse(
      (res) => res.url().includes('/functions/v1/admin-users') && res.status() === 401,
    )
    releaseAdmin.resolve()
    await admin401Done

    await expect(run.page.locator('header')).toContainText('Elena Papadopoulou')
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
    await expect(run.page.getByText(/Ask your administrator to check membership/)).toHaveCount(0)

    // 4. Genuine CURRENT-session 403 (Membership required) on workspace refresh MUST STILL sign out!
    await run.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await run.page.goto('/')
    await field(run.page, 'Email').fill('deniz@example.test')
    await field(run.page, 'Password').fill('synthetic-only')
    await button(run.page, 'Sign in').click()
    await expect(run.page.locator('header')).toContainText('Deniz Kaya')
    const refreshBtn = run.page.getByRole('button', { name: 'Refresh glossary', exact: true })
    await expect(refreshBtn).toBeVisible()

    let denyCurrent = true
    await run.page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
      if (denyCurrent) {
        denyCurrent = false
        await route.fulfill({
          status: 403,
          json: { code: '42501', message: 'Membership required' },
        })
        return
      }
      await route.fallback()
    })
    await refreshBtn.click()
    await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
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

  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const c = await db.connect(colleague)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `A04 MultiBatch Co ${runTag}`, notes: '' },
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

test('A04 (251 rows, history, intentional Stop and Resume): commits 250 rows on Stop then completes all 251 distinct rows and history on Resume', async ({
  page,
}) => {
  test.setTimeout(90000)
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const c = await db.connect(colleague)
  const accountId = (
    await c.query("select glossary_write_v2('account','create',$1) id", [
      { name: `A04 StopResume 251 Co ${runTag}`, notes: '' },
    ])
  ).rows[0].id

  await login(page, colleague)
  await field(page, 'Account').selectOption(accountId)

  const lines = []
  for (let i = 1; i <= 251; i++) {
    lines.push(`StopResumeTerm_${i}\tDurdurDevam_${i}\tRow ${i}`)
  }

  await button(page, 'Import').click()
  const dlg = modal(page)
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'a04_251_rows.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8'),
  })
  await expect(dlg).toContainText('Preview · 251 rows · 0 errors')
  await expect(dlg).toContainText('2 bounded batches')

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

  await button(dlg, 'Confirm import (251)').click()
  await batch1Reached.promise
  await expect(dlg).toContainText('Importing batch 1 of 2')

  // Intentionally request Stop after current batch
  await button(dlg, 'Stop after current batch').click()
  await expect(dlg).toContainText(/Stopping safely after the current batch finishes/i)
  await expectBatchResponse(page, 200, () => releaseBatch1.resolve())

  await expect(dlg).toContainText('Import stopped')
  await expect(dlg).toContainText('Saved: 250 of 251')
  await expect(dlg).toContainText('Remaining: 1')
  expect(batchCalls).toBe(1)

  const midStats = (
    await db.admin.query(
      `select
         (select count(distinct source)::int from public.glossary_entries where account_id = $1 and archived_at is null) entries,
         (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1) history`,
      [accountId],
    )
  ).rows[0]
  expect(midStats).toEqual({ entries: 250, history: 250 })

  // Resume remaining 1 row -> commits exact 251st row without duplicating the first 250
  await button(dlg, 'Resume remaining (1)').click()
  await expect(dlg).toHaveCount(0, { timeout: 30000 })
  expect(batchCalls).toBe(2)

  const finalStats = (
    await db.admin.query(
      `select
         (select count(*)::int from public.glossary_entries where account_id = $1 and archived_at is null) total_entries,
         (select count(distinct source)::int from public.glossary_entries where account_id = $1 and archived_at is null) distinct_entries,
         (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1) history`,
      [accountId],
    )
  ).rows[0]
  expect(finalStats).toEqual({ total_entries: 251, distinct_entries: 251, history: 251 })
  await expect(page.locator('.totals')).toContainText('100 of 251 terms')
  expect(pageErrors).toEqual([])
})

test('R1: delayed resume, category creation, same-user re-login, and logout never execute writes under a newer session, while legitimate token refresh succeeds', async ({
  browser,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  async function openWithFetchHold() {
    const run = await openIsolatedPage(browser)
    await run.page.addInitScript(() => {
      const original = window.fetch.bind(window)
      window.__ugHoldPattern = null
      window.__ugHeld = false
      window.__ugRelease = null
      window.__ugDropPattern = null
      window.fetch = async (...args) => {
        const response = await original(...args)
        const url = response.url || String(args[0]?.url ?? args[0])
        if (window.__ugDropPattern && url.includes(window.__ugDropPattern) && response.ok) {
          window.__ugDropPattern = null
          return new Response(
            JSON.stringify({ message: 'Synthetic lost acknowledgment after commit' }),
            {
              status: 502,
              statusText: 'Bad Gateway',
              headers: { 'content-type': 'application/json' },
            },
          )
        }
        if (window.__ugHoldPattern && url.includes(window.__ugHoldPattern) && response.ok) {
          window.__ugHoldPattern = null
          window.__ugHeld = true
          await new Promise((resolve) => {
            window.__ugRelease = () => resolve()
          })
        }
        return response
      }
    })
    return run
  }

  // 1 & 2: Distinct-user switch after current-session 403 denial during Resume (both create and merge_customer)
  for (const kind of ['create', 'merge_customer']) {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R1 Switch ${kind} ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openWithFetchHold()
    try {
      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)
      await expect(button(run.page, 'Add term')).toBeEnabled()

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      if (kind === 'merge_customer') {
        await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
        await expect(dlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()
      }
      const tsv = 'Source\tTarget\tProduct\tPart of Speech\tNotes\nPendingR1\tDelayedR1\tAll\tNoun\tPrivate draft'
      await dlg.locator('input[type=file]').setInputFiles({
        name: `r1_${kind}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + tsv, 'utf8'),
      })

      let batchCalls = 0
      await run.page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
        batchCalls += 1
        if (batchCalls === 1) {
          return route.fulfill({ status: 502, json: { message: 'Synthetic interruption before commit' } })
        }
        await route.fallback()
      })

      await button(dlg, 'Confirm import (1)').click()
      await expect(dlg).toContainText('Import interrupted')
      expect(batchCalls).toBe(1)

      const revSeen = deferred()
      const revRelease = deferred()
      await run.page.route(
        '**/rest/v1/rpc/glossary_revision',
        async (route) => {
          revSeen.resolve()
          await revRelease.promise
          await route.fulfill({ status: 403, json: { code: '42501', message: 'Membership required' } })
        },
        { times: 1 },
      )
      await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await revSeen.promise

      await run.page.evaluate(() => {
        window.__ugHoldPattern = '/rpc/glossary_snapshot_v2'
      })
      await button(dlg, 'Resume remaining (1)').click()
      await run.page.waitForFunction(() => window.__ugHeld === true)

      // Current-session membership denial signs A out cleanly
      revRelease.resolve()
      await expect(field(run.page, 'Email')).toBeEnabled()
      await expect(run.page.getByRole('alert')).toContainText(/Access denied/)

      // User B (Deniz) signs in; verify clean DB before releasing A's delayed snapshot
      await field(run.page, 'Email').fill('deniz@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Deniz Kaya')
      await expect(field(run.page, 'Account')).toBeVisible()

      const dbCounts = async () =>
        (
          await db.admin.query(
            `select
               (select count(*)::int from public.glossary_entries where account_id = $1) entries,
               (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1) history`,
            [accountId],
          )
        ).rows[0]
      expect(await dbCounts()).toEqual({ entries: 0, history: 0 })

      // Release A's delayed successful Resume snapshot -> MUST NOT issue any batch write under B!
      await run.page.evaluate(() => window.__ugRelease?.())
      await settle(run.page)
      await expect(run.page.locator('header')).toContainText('Deniz Kaya')
      expect(batchCalls).toBe(1)
      expect(await dbCounts()).toEqual({ entries: 0, history: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 3: Same-user re-login after explicit logout while Resume snapshot is delayed -> MUST NOT write!
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R1 SameUser Relogin ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openWithFetchHold()
    try {
      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      const tsv = 'Source\tTarget\tProduct\tPart of Speech\tNotes\nSameUserSrc\tSameUserTgt\tAll\tNoun\tNote'
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r1_same_user.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + tsv, 'utf8'),
      })

      let batchCalls = 0
      await run.page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
        batchCalls += 1
        if (batchCalls === 1) {
          return route.fulfill({ status: 502, json: { message: 'Interrupted' } })
        }
        await route.fallback()
      })

      await button(dlg, 'Confirm import (1)').click()
      await expect(dlg).toContainText('Import interrupted')

      await run.page.evaluate(() => {
        window.__ugHoldPattern = '/rpc/glossary_snapshot_v2'
      })
      await button(dlg, 'Resume remaining (1)').click()
      await run.page.waitForFunction(() => window.__ugHeld === true)

      // Sign out and sign back in as the SAME user (Alex Morgan) in a new session epoch
      await run.page.evaluate(() => window.dispatchEvent(new Event('access-denied')))
      await expect(field(run.page, 'Email')).toBeEnabled()
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')

      // Release old session's held Resume snapshot -> MUST NOT issue batch under the new session!
      await run.page.evaluate(() => window.__ugRelease?.())
      await settle(run.page)
      expect(batchCalls).toBe(1)
      const rows = (
        await db.admin.query(
          'select count(*)::int n from public.glossary_entries where account_id = $1',
          [accountId],
        )
      ).rows[0].n
      expect(rows).toBe(0)
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 4: Logout without re-login during category creation in import submit -> MUST NOT submit batch!
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R1 Category Logout ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openWithFetchHold()
    try {
      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      const catName = `R1Cat_${runTag}`
      const tsv = `Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\nCatTerm\tCatHedef\tAll\t${catName}\tNoun\tNote`
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r1_category.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + tsv, 'utf8'),
      })
      await dlg.getByRole('checkbox', { name: /Create 1 new category during import/ }).check()

      let batchCalls = 0
      await run.page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
        batchCalls += 1
        await route.fallback()
      })

      const revSeen = deferred()
      const revRelease = deferred()
      await run.page.route(
        '**/rest/v1/rpc/glossary_revision',
        async (route) => {
          revSeen.resolve()
          await revRelease.promise
          await route.fulfill({ status: 403, json: { code: '42501', message: 'Membership required' } })
        },
        { times: 1 },
      )
      await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await revSeen.promise

      await run.page.evaluate(() => {
        window.__ugHoldPattern = '/rpc/glossary_write_v2'
      })
      await button(dlg, 'Confirm import (1)').click()
      await run.page.waitForFunction(() => window.__ugHeld === true)

      // Session ends via current-session membership denial WITHOUT re-logging in while category create response is delayed
      revRelease.resolve()
      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(run.page.getByRole('alert')).toContainText(/Access denied/)

      await run.page.evaluate(() => window.__ugRelease?.())
      await settle(run.page)

      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      expect(batchCalls).toBe(0)
      const count = (
        await db.admin.query(
          'select count(*)::int n from public.glossary_entries where account_id = $1',
          [accountId],
        )
      ).rows[0].n
      expect(count).toBe(0)
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 5: Legitimate token refresh (TOKEN_REFRESHED) during active multi-batch import & normal same-session Resume
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R1 TokenRefresh ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openIsolatedPage(browser)
    try {
      let refreshRequests = 0
      const batchAuthHeaders = []

      // Keep token expires_in = 60 (< GoTrue's 90s expiry margin) until Batch 2 rotates the token
      // so GoTrue performs genuine grant_type=refresh_token rotations during the active import!
      await run.page.addInitScript(() => {
        const original = window.fetch.bind(window)
        window.__ugShortenToken = true
        window.fetch = async (...args) => {
          const response = await original(...args)
          const url = response.url || String(args[0]?.url ?? args[0])
          if (window.__ugShortenToken && url.includes('/auth/v1/token') && response.ok) {
            const body = await response.json()
            body.expires_in = 60
            return new Response(JSON.stringify(body), {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers,
            })
          }
          return response
        }
      })

      await run.page.route('**/auth/v1/token**', async (route) => {
        if (route.request().url().includes('grant_type=refresh_token')) {
          refreshRequests += 1
        }
        await route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      // 251 rows -> 2 batches; first attempt interrupted with 502, then normal same-session Resume
      // executes Batch 1 and Batch 2 across genuine TOKEN_REFRESHED rotations!
      const lines = Array.from({ length: 251 }, (_, i) => `RefTerm_${i + 1}\tRefHedef_${i + 1}\tRow ${i + 1}`)
      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r1_refresh_251.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8'),
      })
      await expect(dlg).toContainText('Preview · 251 rows · 0 errors')

      let failedOnce = false
      await run.page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
        batchAuthHeaders.push(route.request().headers().authorization ?? '')
        if (!failedOnce) {
          failedOnce = true
          return route.fulfill({ status: 502, json: { message: 'Transient 502 before commit' } })
        }
        await route.fallback()
      })

      await button(dlg, 'Confirm import (251)').click()
      await expect(dlg).toContainText('Import interrupted')

      // Normal same-session Resume across genuine token rotations completes all 251 rows under Alex Morgan
      const refreshesBeforeResume = refreshRequests
      await button(dlg, 'Resume remaining (251)').click()
      await expect(dlg).toHaveCount(0, { timeout: 30000 })
      expect(refreshRequests).toBeGreaterThan(refreshesBeforeResume)
      expect(batchAuthHeaders.length).toBe(3)
      // Batch 1 (index 1) and Batch 2 (index 2) both executed in the same session across a real token rotation!
      expect(batchAuthHeaders[1]).toMatch(/^Bearer synthetic-session-/)
      expect(batchAuthHeaders[2]).toMatch(/^Bearer synthetic-session-/)
      expect(batchAuthHeaders[2]).not.toBe(batchAuthHeaders[1])

      const stats = (
        await db.admin.query(
          `select
             (select count(distinct source)::int from public.glossary_entries where account_id = $1 and archived_at is null) entries,
             (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1 and h.actor_id = $2) actor_history`,
          [accountId, member],
        )
      ).rows[0]
      expect(stats).toEqual({ entries: 251, actor_history: 251 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }
})

test('R2: every contextual conflict is inspectable with scope and notes across 8, 9, and multi-page sets, including identical targets and notes-only invalidation', async ({
  page,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const cColleague = await db.connect(colleague)
  const accountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: `R2 Complete Conflicts ${runTag}`, notes: '' },
    ])
  ).rows[0].id
  const mobileProductId = (
    await cAdmin.query("select glossary_write_v2('product','create',$1) id", [
      { accountId, name: 'Mobile App', notes: '' },
    ])
  ).rows[0].id

  // Part 1: Initial preview (create) with 12 multi-page conflicts, including identical target with different notes and distinct product scope
  for (let i = 0; i < 12; i++) {
    await cColleague.query("select glossary_write_v2('term','create',$1)", [
      {
        accountId,
        productId: i === 11 ? mobileProductId : null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: `InitSrc_${i}`,
        target: i === 11 ? 'Ücret' : `InitAlt_${i}`,
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: i === 11 ? 'Existing billing scope note' : `Existing init note ${i}`,
        examples: [],
      },
    ])
  }

  await login(page, member)
  await field(page, 'Account').selectOption(accountId)

  await button(page, 'Import').click()
  let dlg = modal(page)
  const initLines = [
    'Source\tTarget\tProduct\tPart of Speech\tNotes',
    ...Array.from({ length: 12 }, (_, i) =>
      i === 11
        ? 'InitSrc_11\tÜcret\tAll\tNoun\tIncoming battery context'
        : `InitSrc_${i}\tInitIncoming_${i}\tAll\tNoun\tIncoming init note ${i}`,
    ),
  ]
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'r2_initial_12.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + initLines.join('\n'), 'utf8'),
  })

  const initList = dlg.getByRole('list', { name: 'Contextual conflicts to review' })
  await expect(initList).toBeVisible()
  await expect(dlg).toContainText('Contextual alternatives to review (12)')
  await expect(dlg).toContainText('Showing 1–10 of 12 (Page 1 of 2)')
  const initBox = dlg.getByRole('checkbox', { name: 'I reviewed the contextual alternatives.' })
  // Hidden conflicts on Page 2 MUST block approval until inspected!
  await expect(initBox).toBeDisabled()
  await expect(button(dlg, 'Confirm import (12)')).toBeDisabled()

  // Navigate to Page 2 -> inspect identical-target conflict #12 with its scope (Mobile App) and distinct notes
  await button(dlg, 'Next').click()
  await expect(dlg).toContainText('Showing 11–12 of 12 (Page 2 of 2)')
  await expect(initList).toContainText('InitSrc_11')
  await expect(initList).toContainText('Ücret')
  await expect(initList).toContainText('Scope: Mobile App')
  await expect(initList).toContainText('Existing billing scope note')
  await expect(initList).toContainText('Incoming battery context')
  await expect(initBox).toBeEnabled()

  await initBox.check()
  await button(dlg, 'Confirm import (12)').click()
  await expect(dlg).toHaveCount(0)

  const initCommitted = (
    await db.admin.query(
      "select count(*)::int n from public.glossary_entries where account_id = $1 and source like 'InitSrc_%' and notes like 'Incoming%'",
      [accountId],
    )
  ).rows[0].n
  expect(initCommitted).toBe(12)

  // Part 2: Renewed Resume (merge_customer) with 8 conflicts (single page) and 9 conflicts (all 9 displayed)
  for (const count of [8, 9]) {
    const prefix = `Res${count}Item_`
    await button(page, 'Import').click()
    dlg = modal(page)
    await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
    const rows = [
      'Source\tTarget\tProduct\tPart of Speech\tNotes',
      ...Array.from(
        { length: count },
        (_, i) => `${prefix}${i}\tIncoming${count}_${i}\tAll\tNoun\tIncoming note ${i}`,
      ),
    ]
    await dlg.locator('input[type=file]').setInputFiles({
      name: `r2_resume_${count}.txt`,
      mimeType: 'text/plain',
      buffer: Buffer.from('\uFEFF' + rows.join('\n'), 'utf8'),
    })
    await expect(dlg).toContainText(`Added: ${count}`)

    for (let i = 0; i < count; i++) {
      await cColleague.query("select glossary_write_v2('term','create',$1)", [
        {
          accountId,
          productId: null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          source: `${prefix}${i}`,
          target: `Alt${count}_${i}`,
          partOfSpeech: 'noun',
          provenance: 'user_contribution',
          notes: `Colleague note ${count}_${i}`,
          examples: [],
        },
      ])
    }

    await button(dlg, `Confirm import (${count})`).click()
    await expect(dlg).toContainText('Import interrupted')
    await button(dlg, `Resume remaining (${count})`).click()

    const list = dlg.getByRole('list', { name: 'Updated contextual conflicts' })
    await expect(list).toBeVisible()
    await expect(dlg).toContainText(`Updated contextual conflicts (${count})`)
    await expect(list).toContainText(`Alt${count}_${count - 1}`)
    await expect(list).toContainText(`Colleague note ${count}_${count - 1}`)
    const box = dlg.getByRole('checkbox', {
      name: 'I reviewed the updated contextual alternatives.',
    })
    await expect(box).toBeEnabled()
    await box.check()
    await button(dlg, `Resume remaining (${count})`).click()
    await expect(dlg).toHaveCount(0)

    const savedCount = (
      await db.admin.query(
        "select count(*)::int n from public.glossary_entries where account_id = $1 and target like $2",
        [accountId, `Incoming${count}_%`],
      )
    ).rows[0].n
    expect(savedCount).toBe(count)
  }

  // Part 3: Multi-page Resume (12 conflicts) with Show all, identical target + notes-only invalidation, and lost-ack skip
  await button(page, 'Import').click()
  dlg = modal(page)
  await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
  const multiRows = [
    'Source\tTarget\tProduct\tPart of Speech\tNotes',
    ...Array.from({ length: 12 }, (_, i) =>
      i === 11
        ? 'MultiItem_11\tSameTarget\tAll\tNoun\tIncoming distinct note 11'
        : `MultiItem_${i}\tMultiIncoming_${i}\tAll\tNoun\tIncoming multi note ${i}`,
    ),
  ]
  await dlg.locator('input[type=file]').setInputFiles({
    name: 'r2_multi_12.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('\uFEFF' + multiRows.join('\n'), 'utf8'),
  })
  await expect(dlg).toContainText('Added: 12')

  let item11ExistingId = ''
  for (let i = 0; i < 12; i++) {
    const insertedId = (
      await cColleague.query("select glossary_write_v2('term','create',$1) id", [
        {
          accountId,
          productId: i === 11 ? mobileProductId : null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          source: `MultiItem_${i}`,
          target: i === 11 ? 'SameTarget' : `MultiAlt_${i}`,
          partOfSpeech: 'noun',
          provenance: 'user_contribution',
          notes: i === 11 ? 'Colleague note v1' : `Multi alt note ${i}`,
          examples: [],
        },
      ])
    ).rows[0].id
    if (i === 11) item11ExistingId = insertedId
  }

  let mergeCalls = 0
  await page.route('**/rest/v1/rpc/glossary_batch_v2', async (route) => {
    if (route.request().postDataJSON()?.op === 'merge_customer') mergeCalls += 1
    await route.fallback()
  })

  await button(dlg, 'Confirm import (12)').click()
  await expect(dlg).toContainText('Import interrupted')
  expect(mergeCalls).toBe(1)

  await button(dlg, 'Resume remaining (12)').click()
  const updatedList = dlg.getByRole('list', { name: 'Updated contextual conflicts' })
  await expect(updatedList).toBeVisible()
  await expect(dlg).toContainText('Showing 1–10 of 12 (Page 1 of 2)')
  const updatedBox = dlg.getByRole('checkbox', {
    name: 'I reviewed the updated contextual alternatives.',
  })
  // Hidden conflicts on Page 2 MUST keep checkbox disabled!
  await expect(updatedBox).toBeDisabled()

  // Expand all 12 via Show all -> identical target + scope + note v1 visible, checkbox enables
  await button(dlg, 'Show all (12)').click()
  await expect(dlg).toContainText('Showing all 12 of 12')
  await expect(updatedList).toContainText('MultiItem_11')
  await expect(updatedList).toContainText('SameTarget')
  await expect(updatedList).toContainText('Scope: Mobile App')
  await expect(updatedList).toContainText('Colleague note v1')
  await expect(updatedBox).toBeEnabled()
  await updatedBox.check()

  // Colleague makes a NOTES-ONLY edit on existing alternative #12 (identical target 'SameTarget')
  await cColleague.query("select glossary_write_v2('term','edit',$1)", [
    {
      id: item11ExistingId,
      revision: 1,
      accountId,
      productId: mobileProductId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'MultiItem_11',
      target: 'SameTarget',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Colleague note v2',
      examples: [],
    },
  ])

  // Resume MUST invalidate prior approval on the notes-only change (zero new batch write!)
  await button(dlg, 'Resume remaining (12)').click()
  expect(mergeCalls).toBe(1)
  await expect(updatedBox).not.toBeChecked()
  await expect(updatedBox).toBeDisabled()
  await expect(dlg).toContainText('Showing 1–10 of 12 (Page 1 of 2)')
  await button(dlg, 'Show all (12)').click()
  await expect(updatedList).toContainText('Colleague note v2')
  await expect(updatedBox).toBeEnabled()

  // Simulate lost-ack for MultiItem_0 already committed before final Resume
  const revNow = (await cAdmin.query('select glossary_revision() r')).rows[0].r
  await cAdmin.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'MultiItem_0',
      target: 'MultiIncoming_0',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Incoming multi note 0',
      examples: [],
      reviewedRevision: revNow,
    },
  ])

  await updatedBox.check()
  await button(dlg, 'Resume remaining (12)').click()
  await expect(dlg).toHaveCount(0)
  expect(mergeCalls).toBe(2)

  // Verify exact 12 customer glossary entries committed (zero duplicate on MultiItem_0!)
  const finalMulti = (
    await db.admin.query(
      "select count(*)::int n from public.glossary_entries where account_id = $1 and source like 'MultiItem_%' and provenance = 'customer_glossary'",
      [accountId],
    )
  ).rows[0].n
  expect(finalMulti).toBe(12)
})

test('R4 (editor & categories): transient token refresh outage preserves drafts, clears busy controls, and recovers cleanly while enforcing revocation and ownership loss', async ({
  browser,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  async function openClockedRun() {
    const run = await openIsolatedPage(browser)
    const t0 = Date.now()
    await run.page.clock.install({ time: t0 })
    await run.page.addInitScript(() => {
      const original = window.fetch.bind(window)
      window.__ugHoldPattern = null
      window.__ugHeld = false
      window.__ugRelease = null
      window.__ugDropPattern = null
      window.fetch = async (...args) => {
        const response = await original(...args)
        const url = response.url || String(args[0]?.url ?? args[0])
        if (window.__ugDropPattern && url.includes(window.__ugDropPattern) && response.ok) {
          window.__ugDropPattern = null
          return new Response(
            JSON.stringify({ message: 'Synthetic lost acknowledgment after commit' }),
            {
              status: 502,
              statusText: 'Bad Gateway',
              headers: { 'content-type': 'application/json' },
            },
          )
        }
        if (window.__ugHoldPattern && url.includes(window.__ugHoldPattern) && response.ok) {
          window.__ugHoldPattern = null
          window.__ugHeld = true
          await new Promise((resolve) => {
            window.__ugRelease = () => resolve()
          })
        }
        return response
      }
    })
    return { ...run, t0 }
  }

  // Case 1: Add term editor recovers after transient 503 refresh outage -> Cancel works AND explicit Save commits 1 row under Alex
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Editor Recovery ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedRun()
    try {
      let writeRequests = 0
      let refreshCalls = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_write_v2')) writeRequests += 1
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (!route.request().url().includes('grant_type=refresh_token')) {
          return route.fallback()
        }
        refreshCalls += 1
        if (refreshCalls === 1 || refreshCalls === 3) {
          // Advance clock 50s to exhaust GoTrue's 30s backoff budget on sustained 503
          const curNow = await run.page.evaluate(() => Date.now())
          await run.page.clock.setSystemTime(curNow + 50_000)
          return route.fulfill({
            status: 503,
            json: { message: 'Synthetic auth service interruption' },
          })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Add term').click()
      const dlg = modal(run.page)
      const draftSource = `R4EditorTerm_${runTag}`
      await dlg.getByLabel(/^Source ·/).fill(draftSource)
      await dlg.getByLabel(/^Target ·/).fill('Kurtarılan taslak')
      await dlg.getByLabel('Part of Speech').selectOption('noun')

      // Expire the 3,600s access token and trigger Save during 503 outage
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      const failedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await button(dlg, 'Add term').click()
      await (await failedRefresh).finished()
      await settle(run.page)

      // Zero unverified write dispatched; busy cleared; recoverable alert shown; draft intact; Cancel & Save enabled
      expect(writeRequests).toBe(0)
      await expect(dlg.getByRole('alert')).toContainText(/Authentication service temporarily unavailable/i)
      await expect(button(dlg, 'Saving…')).toHaveCount(0)
      await expect(dlg.getByLabel(/^Source ·/)).toHaveValue(draftSource)
      await expect(button(dlg, 'Cancel')).toBeEnabled()
      await expect(button(dlg, 'Add term')).toBeEnabled()

      // Advance past GoTrue's 60s failure cooldown, restore normal refresh, and verify heartbeat recovery
      await run.page.clock.setSystemTime(run.t0 + 3860_000)
      const okRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 200,
      )
      const okHeartbeat = run.page.waitForResponse(
        (res) => res.url().includes('/rest/v1/rpc/glossary_revision') && res.status() === 200,
      )
      await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await (await okRefresh).finished()
      await (await okHeartbeat).finished()
      await settle(run.page)

      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await expect(dlg.getByLabel(/^Source ·/)).toHaveValue(draftSource)
      await expect(button(dlg, 'Cancel')).toBeEnabled()
      await expect(button(dlg, 'Add term')).toBeEnabled()
      const preSaveCount = (
        await db.admin.query(
          'select count(*)::int n from public.glossary_entries where account_id = $1',
          [accountId],
        )
      ).rows[0].n
      expect(preSaveCount).toBe(0)

      // Explicit retry Save commits exact 1 row and 1 history record authored by Alex Morgan
      await button(dlg, 'Add term').click()
      await expect(dlg).toHaveCount(0)
      expect(writeRequests).toBe(1)
      const saved = (
        await db.admin.query(
          `select e.source, e.target, h.actor_id
           from public.glossary_entries e
           join public.entry_history h on h.entry_id = e.id
           where e.account_id = $1`,
          [accountId],
        )
      ).rows
      expect(saved).toEqual([{ source: draftSource, target: 'Kurtarılan taslak', actor_id: member }])

      // Verify Cancel also dismisses cleanly after a recoverable outage
      await button(run.page, 'Add term').click()
      const dlg2 = modal(run.page)
      await dlg2.getByLabel(/^Source ·/).fill(`R4Cancel_${runTag}`)
      await dlg2.getByLabel(/^Target ·/).fill('İptal testi')
      await dlg2.getByLabel('Part of Speech').selectOption('noun')
      await button(dlg2, 'Cancel').click()
      await expect(dlg2).toHaveCount(0)

      // Equivalent path: CategoriesDialog transient 503 outage clears busy, preserves draft, and recovers cleanly
      await run.page.getByRole('button', { name: 'Recycle bin', exact: true }).click()
      await button(modal(run.page), 'Manage categories').click()
      const catDlg = modal(run.page)
      await button(catDlg, 'Add category').click()
      const catName = `R4Cat_${runTag}`
      await catDlg.getByLabel('Name').fill(catName)
      const nowBeforeCat = await run.page.evaluate(() => Date.now())
      await run.page.clock.setSystemTime(nowBeforeCat + 3700_000)
      const catFailedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await button(catDlg, 'Add category').click()
      await (await catFailedRefresh).finished()
      await settle(run.page)

      expect(writeRequests).toBe(1)
      await expect(catDlg.getByRole('alert')).toContainText(
        /Authentication service temporarily unavailable/i,
      )
      await expect(button(catDlg, 'Saving…')).toHaveCount(0)
      await expect(catDlg.getByLabel('Name')).toHaveValue(catName)
      await expect(button(catDlg, 'Back')).toBeEnabled()
      await expect(button(catDlg, 'Add category')).toBeEnabled()

      const nowAfterCatFail = await run.page.evaluate(() => Date.now())
      await run.page.clock.setSystemTime(nowAfterCatFail + 110_000)
      const catOkRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 200,
      )
      await button(catDlg, 'Add category').click()
      await (await catOkRefresh).finished()
      await expect(catDlg).toHaveCount(0)
      expect(writeRequests).toBe(2)
      const savedCat = (
        await db.admin.query('select name from public.categories where name = $1 and archived_at is null', [
          catName,
        ])
      ).rows
      expect(savedCat).toEqual([{ name: catName }])
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // Case 2: Pre-wire ownership loss (logout & switch to User B) during editor token refresh still blocks write (R1 intact)
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Ownership Loss ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedRun()
    try {
      let writeRequests = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_write_v2')) writeRequests += 1
      })
      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Add term').click()
      const dlg = modal(run.page)
      await dlg.getByLabel(/^Source ·/).fill(`R4PreWire_${runTag}`)
      await dlg.getByLabel(/^Target ·/).fill('Engellenmeli')
      await dlg.getByLabel('Part of Speech').selectOption('noun')

      await run.page.evaluate(() => {
        window.__ugHoldPattern = '/auth/v1/token'
      })
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      await button(dlg, 'Add term').click()
      await run.page.waitForFunction(() => window.__ugHeld === true)

      // Session invalidated while refresh is in flight; User B signs in
      await run.page.evaluate(() => window.dispatchEvent(new Event('access-denied')))
      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await run.page.evaluate(() => window.__ugRelease?.())
      await expect(field(run.page, 'Email')).toBeEnabled()

      await field(run.page, 'Email').fill('deniz@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Deniz Kaya')
      await settle(run.page)

      const historyCount = (
        await db.admin.query(
          `select count(*)::int n
           from public.entry_history h
           join public.glossary_entries e on e.id = h.entry_id
           where e.account_id = $1`,
          [accountId],
        )
      ).rows[0].n
      expect({ writeRequests, historyCount }).toEqual({ writeRequests: 0, historyCount: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // Case 3: Non-retryable refresh revocation (HTTP 400 invalid_grant) signs out cleanly with zero writes
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Genuine Revocation ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedRun()
    try {
      let writeRequests = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_write_v2')) writeRequests += 1
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (route.request().url().includes('grant_type=refresh_token')) {
          return route.fulfill({
            status: 400,
            json: { error: 'invalid_grant', error_description: 'Refresh token revoked' },
          })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Add term').click()
      const dlg = modal(run.page)
      await dlg.getByLabel(/^Source ·/).fill(`R4Revoked_${runTag}`)
      await dlg.getByLabel(/^Target ·/).fill('Oturum iptal')
      await dlg.getByLabel('Part of Speech').selectOption('noun')

      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      await button(dlg, 'Add term').click()
      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(field(run.page, 'Email')).toBeEnabled()
      expect(writeRequests).toBe(0)
      const rowCount = (
        await db.admin.query(
          'select count(*)::int n from public.glossary_entries where account_id = $1',
          [accountId],
        )
      ).rows[0].n
      expect(rowCount).toBe(0)
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }
})

test('R4 (create & merge partial imports): transient refresh outage after 250 committed rows exposes Done/Resume, reconciles lost-ack without duplicates, and enforces logout during recovery', async ({
  browser,
}) => {
  test.setTimeout(150000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const cAdmin = await db.connect(member)
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  const dbStats = async (accountId) =>
    (
      await db.admin.query(
        `select
           (select count(*)::int from public.glossary_entries where account_id = $1 and archived_at is null) entries,
           (select count(distinct source)::int from public.glossary_entries where account_id = $1 and archived_at is null) distinct_entries,
           (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1 and h.actor_id = $2) by_a,
           (select count(*)::int from public.entry_history h join public.glossary_entries e on e.id = h.entry_id where e.account_id = $1 and h.actor_id = $3) by_b`,
        [accountId, member, colleague],
      )
    ).rows[0]

  async function openClockedHoldRun() {
    const run = await openIsolatedPage(browser)
    const t0 = Date.now()
    await run.page.clock.install({ time: t0 })
    await run.page.addInitScript(() => {
      const original = window.fetch.bind(window)
      window.__ugHoldPattern = null
      window.__ugHeld = false
      window.__ugRelease = null
      window.fetch = async (...args) => {
        const response = await original(...args)
        const url = response.url || String(args[0]?.url ?? args[0])
        if (window.__ugHoldPattern && url.includes(window.__ugHoldPattern) && response.ok) {
          window.__ugHoldPattern = null
          window.__ugHeld = true
          return new Promise((resolve) => {
            window.__ugRelease = ({ loseAck = false } = {}) => {
              const delivered = loseAck
                ? new Response(JSON.stringify({ message: 'Synthetic lost acknowledgment after commit' }), {
                    status: 502,
                    statusText: 'Bad Gateway',
                    headers: { 'content-type': 'application/json' },
                  })
                : response
              resolve(delivered)
              return delivered.status
            }
          })
        }
        return response
      }
    })
    return { ...run, t0 }
  }

  async function holdFirstBatch(page) {
    await page.evaluate(() => {
      window.__ugHoldPattern = '/rpc/glossary_batch_v2'
    })
    await expectBatchResponse(page, 200, () => button(modal(page), 'Confirm import (251)').click())
    await page.waitForFunction(() => window.__ugHeld === true)
  }

  // 1 & 2: Both create and merge_customer 251-row imports recover cleanly after 503 refresh outage between Batch 1 (250) and Batch 2 (1)
  for (const mode of ['create', 'merge']) {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Partial ${mode} ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedHoldRun()
    try {
      let batchCalls = 0
      let refreshCalls = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_batch_v2')) batchCalls += 1
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (!route.request().url().includes('grant_type=refresh_token')) {
          return route.fallback()
        }
        refreshCalls += 1
        if (refreshCalls === 1) {
          await run.page.clock.setSystemTime(run.t0 + 3750_000)
          return route.fulfill({
            status: 503,
            json: { message: 'Synthetic auth outage between batches' },
          })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      if (mode === 'merge') {
        await dlg.locator('.segment', { hasText: 'Customer Glossary' }).click()
        await expect(dlg.getByRole('radio', { name: 'Customer Glossary', exact: true })).toBeChecked()
      }
      const rows = [
        'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes',
        ...Array.from(
          { length: 251 },
          (_, i) => `R4Part_${mode}_${i}\tR4Tgt_${mode}_${i}\tAll\t\tNoun\tContext ${i}`,
        ),
      ]
      await dlg.locator('input[type=file]').setInputFiles({
        name: `r4_partial_${mode}.txt`,
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + rows.join('\n'), 'utf8'),
      })
      await expect(dlg).toContainText('2 bounded batches')

      await holdFirstBatch(run.page)
      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })

      // Expire credentials before releasing Batch 1 so Batch 2 hits 503 refresh outage
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      const failedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await run.page.evaluate(() => window.__ugRelease?.())
      await (await failedRefresh).finished()
      await settle(run.page)

      // Zero 2nd batch sent while unverified; import transitions cleanly to recoverable interrupted state
      expect(batchCalls).toBe(1)
      await expect(dlg).toContainText('Import interrupted')
      await expect(dlg).toContainText('Saved: 250 of 251')
      await expect(dlg).toContainText('Remaining: 1')
      await expect(dlg.getByRole('alert')).toContainText(/Authentication service temporarily unavailable/i)
      await expect(button(dlg, 'Stop after current batch')).toHaveCount(0)
      await expect(button(dlg, 'Done (refresh workspace)')).toBeEnabled()
      await expect(button(dlg, 'Resume remaining (1)')).toBeEnabled()

      // Advance past GoTrue's 60s failure cache and restore normal same-user refresh
      await run.page.clock.setSystemTime(run.t0 + 3860_000)
      const okRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 200,
      )
      const okHeartbeat = run.page.waitForResponse(
        (res) => res.url().includes('/rest/v1/rpc/glossary_revision') && res.status() === 200,
      )
      await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await (await okRefresh).finished()
      await (await okHeartbeat).finished()
      await settle(run.page)

      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await expect(button(dlg, 'Resume remaining (1)')).toBeEnabled()

      // Explicit Resume reconciles the 250 committed rows and submits ONLY the 1 remaining row
      await button(dlg, 'Resume remaining (1)').click()
      await expect(dlg).toHaveCount(0, { timeout: 30000 })
      expect(batchCalls).toBe(2)
      expect(await dbStats(accountId)).toEqual({ entries: 251, distinct_entries: 251, by_a: 251, by_b: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 3: Logout / user switch during post-outage Resume recovery still blocks writes under User B (R1 + R4 together)
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Logout During Recovery ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedHoldRun()
    try {
      let batchCalls = 0
      let refreshCalls = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_batch_v2')) batchCalls += 1
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (!route.request().url().includes('grant_type=refresh_token')) {
          return route.fallback()
        }
        refreshCalls += 1
        if (refreshCalls === 1) {
          await run.page.clock.setSystemTime(run.t0 + 3750_000)
          return route.fulfill({ status: 503, json: { message: 'Transient 503' } })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      const rows = [
        'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes',
        ...Array.from({ length: 251 }, (_, i) => `R4Log_${i}\tR4LogTgt_${i}\tAll\t\tNoun\tCtx ${i}`),
      ]
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r4_logout_recovery.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + rows.join('\n'), 'utf8'),
      })

      await holdFirstBatch(run.page)
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      const failedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await run.page.evaluate(() => window.__ugRelease?.())
      await (await failedRefresh).finished()
      await expect(button(dlg, 'Resume remaining (1)')).toBeEnabled()

      // Advance past cooldown, click Resume while holding the snapshot, then sign out A & sign in B
      await run.page.clock.setSystemTime(run.t0 + 3860_000)
      await run.page.evaluate(() => {
        window.__ugHoldPattern = '/rpc/glossary_snapshot_v2'
        window.__ugHeld = false
      })
      await button(dlg, 'Resume remaining (1)').click()
      await run.page.waitForFunction(() => window.__ugHeld === true)

      await run.page.evaluate(() => window.dispatchEvent(new Event('access-denied')))
      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await field(run.page, 'Email').fill('deniz@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Deniz Kaya')

      // Releasing A's delayed recovery snapshot MUST NOT submit Batch 2 under B!
      await run.page.evaluate(() => window.__ugRelease?.())
      await settle(run.page)
      expect(batchCalls).toBe(1)
      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 4: Lost-acknowledgment (502 after 250 DB commits) + transient 503 on Resume attempt 1 -> zero blind retry, zero duplicates on Resume attempt 2
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 LostAck Recovery ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedHoldRun()
    try {
      const batches = []
      let refreshCalls = 0
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_batch_v2')) {
          batches.push(req.postDataJSON().items.map((term) => term.source))
        }
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (!route.request().url().includes('grant_type=refresh_token')) {
          return route.fallback()
        }
        refreshCalls += 1
        if (refreshCalls === 1) {
          await run.page.clock.setSystemTime(run.t0 + 3750_000)
          return route.fulfill({ status: 503, json: { message: 'Transient 503 during lost-ack resume' } })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      const rows = [
        'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes',
        ...Array.from(
          { length: 251 },
          (_, i) => `R4LostAck_${i}\tR4LostAckTgt_${i}\tAll\t\tNoun\tCtx ${i}`,
        ),
      ]
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r4_lost_ack.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + rows.join('\n'), 'utf8'),
      })
      // The real 200 is held inside fetch. Prove the commit is durable while
      // the UI still awaits acknowledgment, then deliver only the synthetic 502.
      await holdFirstBatch(run.page)
      await expect(dlg).toContainText('Importing batch 1 of 2')
      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })
      expect(await run.page.evaluate(() => window.__ugRelease({ loseAck: true }))).toBe(502)

      // Commit status unknown: must NOT blindly retry Batch 1; 250 rows are already in DB
      await expect(dlg).toContainText('Import interrupted')
      await expect(dlg).toContainText('Batch 1 of 2 failed')
      await expect(dlg).toContainText('Saved: 0 of 251')
      await expect(dlg).toContainText('Remaining: 251')
      expect(batches.map((items) => items.length)).toEqual([250])
      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })

      // Resume attempt 1 hits transient 503 refresh outage -> clears busy, stays recoverable, zero batch call
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      const failedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await button(dlg, 'Resume remaining (251)').click()
      await (await failedRefresh).finished()
      await settle(run.page)

      expect(batches.map((items) => items.length)).toEqual([250])
      await expect(dlg.getByRole('alert')).toContainText(/Authentication service temporarily unavailable/i)
      await expect(button(dlg, 'Done (refresh workspace)')).toBeEnabled()
      await expect(button(dlg, 'Resume remaining (251)')).toBeEnabled()

      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })

      // Advance past cooldown -> Resume attempt 2 refreshes, reconciles the 250 committed rows, and writes ONLY row 251
      await run.page.clock.setSystemTime(run.t0 + 3860_000)
      await button(dlg, 'Resume remaining (251)').click()
      await expect(dlg).toHaveCount(0, { timeout: 30000 })
      expect(batches).toEqual([
        Array.from({ length: 250 }, (_, i) => `R4LostAck_${i}`),
        ['R4LostAck_250'],
      ])
      expect(await dbStats(accountId)).toEqual({ entries: 251, distinct_entries: 251, by_a: 251, by_b: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }

  // 5: Genuine membership revocation (HTTP 403 Membership required) during recovery signs out cleanly with zero Batch 2 write
  {
    const accountId = (
      await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
        { name: `R4 Membership Revoked ${runTag}`, notes: '' },
      ])
    ).rows[0].id
    const run = await openClockedHoldRun()
    try {
      let batchCalls = 0
      let refreshCalls = 0
      let revokeSnapshot = false
      run.page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/glossary_batch_v2')) batchCalls += 1
      })
      await run.page.route('**/auth/v1/token**', async (route) => {
        if (!route.request().url().includes('grant_type=refresh_token')) {
          return route.fallback()
        }
        refreshCalls += 1
        if (refreshCalls === 1) {
          await run.page.clock.setSystemTime(run.t0 + 3750_000)
          return route.fulfill({ status: 503, json: { message: 'Transient 503 before revocation' } })
        }
        return route.fallback()
      })
      await run.page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
        if (revokeSnapshot) {
          revokeSnapshot = false
          return route.fulfill({
            status: 403,
            json: { code: '42501', message: 'Membership required' },
          })
        }
        return route.fallback()
      })

      await run.page.goto('/')
      await field(run.page, 'Email').fill('alex@example.test')
      await field(run.page, 'Password').fill('synthetic-only')
      await button(run.page, 'Sign in').click()
      await expect(run.page.locator('header')).toContainText('Alex Morgan')
      await field(run.page, 'Account').selectOption(accountId)

      await button(run.page, 'Import').click()
      const dlg = modal(run.page)
      const rows = [
        'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes',
        ...Array.from(
          { length: 251 },
          (_, i) => `R4Rev403_${i}\tR4Rev403Tgt_${i}\tAll\t\tNoun\tCtx ${i}`,
        ),
      ]
      await dlg.locator('input[type=file]').setInputFiles({
        name: 'r4_revoked_403.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('\uFEFF' + rows.join('\n'), 'utf8'),
      })
      await holdFirstBatch(run.page)
      await run.page.clock.setSystemTime(run.t0 + 3700_000)
      const failedRefresh = run.page.waitForResponse(
        (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
      )
      await run.page.evaluate(() => window.__ugRelease?.())
      await (await failedRefresh).finished()
      await expect(button(dlg, 'Resume remaining (1)')).toBeEnabled()

      // Advance past cooldown; genuine membership revocation on recovery snapshot signs out immediately
      await run.page.clock.setSystemTime(run.t0 + 3860_000)
      revokeSnapshot = true
      await button(dlg, 'Resume remaining (1)').click()
      await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
      expect(batchCalls).toBe(1)
      expect(await dbStats(accountId)).toEqual({ entries: 250, distinct_entries: 250, by_a: 250, by_b: 0 })
      expect(run.pageErrors).toEqual([])
    } finally {
      await run.context.close()
    }
  }
})

test('R5 (admin membership withdrawal & recovery): PostgreSQL inactive membership immediately clears Users directory/forms on ordinary and post-outage saves, blocks obsolete repopulation, and preserves R4 admin recovery', async ({
  browser,
}) => {
  test.setTimeout(150000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  // Seed dedicated per-run synthetic admin and target user so this test is 100% self-contained
  // and preserves the last-active-admin invariant alongside the seeded admin member.
  const adminId = randomUUID()
  const adminEmail = `r5-admin-${runTag}@example.test`
  const adminName = `R5 Admin ${runTag}`
  const targetId = randomUUID()
  const targetEmail = `r5-target-${runTag}@example.test`
  const targetName = `R5 Target ${runTag}`
  await db.admin.query('insert into auth.users(id) values($1),($2)', [adminId, targetId])
  await db.admin.query(
    `insert into public.provisioned_members(user_id, active, role, display_name, must_change_password)
     values ($1, true, 'admin', $2, false), ($3, true, 'translator', $4, false)`,
    [adminId, adminName, targetId, targetName],
  )
  authStore.set(adminId, {
    id: adminId,
    email: adminEmail,
    password: 'synthetic-only',
    displayName: adminName,
    lastSignInAt: null,
  })
  authStore.set(targetId, {
    id: targetId,
    email: targetEmail,
    password: 'synthetic-only',
    displayName: targetName,
    lastSignInAt: null,
  })

  const cAdmin = await db.connect(member)
  await cAdmin.query("select glossary_write_v2('account','create',$1)", [
    { name: `R5 Co ${runTag}`, notes: '' },
  ])

  const auditStats = async () =>
    (
      await db.admin.query(
        `select count(*)::int n,
                count(*) filter (where actor_id = $1)::int by_admin
         from public.admin_audit_log
         where target_user_id = $2 and action = 'update_user'`,
        [adminId, targetId],
      )
    ).rows[0]

  async function openR5ClockedRun() {
    const run = await openIsolatedPage(browser)
    const t0 = Date.now()
    await run.page.clock.install({ time: t0 })
    await run.page.addInitScript(() => {
      window.__r5Denials = 0
      window.addEventListener('access-denied', () => {
        window.__r5Denials += 1
      })
    })
    return { ...run, t0 }
  }

  try {
    // Case 1: Ordinary save after genuine PostgreSQL membership withdrawal clears Users directory & edit dialog immediately,
    // and a delayed 200 OK directory response from the revoked session cannot repopulate cleared state.
    {
      const run = await openR5ClockedRun()
      try {
        let updateCalls = 0
        run.page.on('request', (req) => {
          if (
            req.url().includes('/functions/v1/admin-users') &&
            req.postDataJSON()?.action === 'update_user'
          ) {
            updateCalls += 1
          }
        })

        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)

        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        const editBtn = button(run.page, `Edit user ${targetName}`)
        await expect(editBtn).toBeVisible()

        await editBtn.click()
        const dlg = modal(run.page)
        await field(dlg, 'Full name').fill('Unauthorized Ordinary Edit')

        // Hold outgoing update_user at the server boundary, withdraw membership in PostgreSQL, then release
        // so background catalog preloads can never race the button click and update_user receives the genuine 403.
        const saveAtServer = deferred()
        const releaseSave = deferred()
        let heldSave = false
        await run.page.route('**/functions/v1/admin-users', async (route) => {
          if (!heldSave && route.request().postDataJSON()?.action === 'update_user') {
            heldSave = true
            saveAtServer.resolve()
            await releaseSave.promise
          }
          await route.fallback()
        })
        const ordinaryDenied = run.page.waitForResponse(
          (res) => res.url().includes('/functions/v1/admin-users') && res.status() === 403,
        )
        await button(dlg, 'Save user').click()
        await saveAtServer.promise
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseSave.resolve()
        expect(await (await ordinaryDenied).json()).toEqual({
          error: 'Access denied. Membership is inactive.',
        })

        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(field(run.page, 'Email')).toBeEnabled()
        await expect(field(run.page, 'Password')).toBeEnabled()
        await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
        await expect(dlg).toHaveCount(0)
        await expect(editBtn).toHaveCount(0)
        await expect(run.page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
        expect(updateCalls).toBe(1)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(1)
        expect(await auditStats()).toEqual({ n: 0, by_admin: 0 })

        // Advancing clock + focus MUST NOT resurrect the cleared directory or dialog
        await run.page.clock.fastForward(65_000)
        await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await settle(run.page)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(editBtn).toHaveCount(0)
        await expect(dlg).toHaveCount(0)

        // Sub-check: delayed 200 OK list_users response from a revoked session cannot repopulate cleared state
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        await expect(editBtn).toBeVisible()

        const listHeld = deferred()
        const releaseList = deferred()
        const snapHeld = deferred()
        const releaseSnap = deferred()
        let heldOnce = false
        let heldSnap = false
        await run.page.route('**/functions/v1/admin-users', async (route) => {
          if (!heldOnce && route.request().postDataJSON()?.action === 'list_users') {
            heldOnce = true
            listHeld.resolve()
            await releaseList.promise
            return route.fulfill({
              status: 200,
              json: {
                users: [
                  {
                    userId: targetId,
                    email: targetEmail,
                    displayName: targetName,
                    role: 'translator',
                    active: true,
                    mustChangePassword: false,
                    suspendedAt: null,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                    lastSignInAt: null,
                    permissionOverrides: {},
                    grants: [],
                  },
                ],
                auditLog: [],
              },
            })
          }
          return route.fallback()
        })
        await run.page.route('**/rest/v1/rpc/glossary_snapshot_v2', async (route) => {
          if (!heldSnap && route.request().postDataJSON()?.p_account === null) {
            heldSnap = true
            snapHeld.resolve()
            await releaseSnap.promise
          }
          await route.fallback()
        })

        // Click Refresh users while active, hold both parallel loadDirectory calls, then withdraw membership
        // and release glossary_snapshot_v2 so it returns 403/42501 Membership required while list_users is still held.
        await run.page.getByRole('button', { name: 'Refresh users', exact: true }).click()
        await Promise.all([listHeld.promise, snapHeld.promise])
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseSnap.resolve()
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()

        // Release the revoked session's late 200 list_users -> MUST NOT repopulate directory or displace Sign in
        const lateListDone = run.page.waitForResponse(
          (res) => res.url().includes('/functions/v1/admin-users') && res.status() === 200,
        )
        releaseList.resolve()
        await (await lateListDone).finished()
        await settle(run.page)

        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(editBtn).toHaveCount(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 2: Recovered save after transient 503 refresh outage + genuine PostgreSQL membership withdrawal clears private state immediately
    {
      const run = await openR5ClockedRun()
      try {
        let updateCalls = 0
        let refreshCalls = 0
        run.page.on('request', (req) => {
          if (
            req.url().includes('/functions/v1/admin-users') &&
            req.postDataJSON()?.action === 'update_user'
          ) {
            updateCalls += 1
          }
        })
        await run.page.route('**/auth/v1/token**', async (route) => {
          if (!route.request().url().includes('grant_type=refresh_token')) return route.fallback()
          refreshCalls += 1
          if (refreshCalls === 1) {
            await run.page.clock.setSystemTime(run.t0 + 3750_000)
            return route.fulfill({ status: 503, json: { message: 'Synthetic outage during admin save' } })
          }
          return route.fallback()
        })

        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()

        const editBtn = button(run.page, `Edit user ${targetName}`)
        await expect(editBtn).toBeVisible()
        await editBtn.click()
        const dlg = modal(run.page)
        const saveBtn = button(dlg, 'Save user')
        await field(dlg, 'Full name').fill('Recovered Pending Edit')

        // Transient 503 outage preserves draft, keeps Save/Cancel enabled, dispatches zero writes
        await run.page.clock.setSystemTime(run.t0 + 3700_000)
        await saveBtn.click()
        await expect(dlg).toContainText('Authentication service temporarily unavailable')
        await expect(saveBtn).toBeEnabled()
        await expect(button(dlg, 'Cancel')).toBeEnabled()
        await expect(field(dlg, 'Full name')).toHaveValue('Recovered Pending Edit')
        // Retry inside SDK cooldown still dispatches zero writes and keeps controls enabled
        await saveBtn.click()
        await settle(run.page)
        expect(refreshCalls).toBe(1)
        expect(updateCalls).toBe(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // Advance past cooldown -> refresh succeeds -> hold outgoing update_user while withdrawing membership in PostgreSQL
        await run.page.clock.setSystemTime(run.t0 + 3860_000)
        const okRefresh = run.page.waitForResponse(
          (res) => res.url().includes('grant_type=refresh_token') && res.status() === 200,
        )
        const atServer = deferred()
        const releaseUpdate = deferred()
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            atServer.resolve()
            await releaseUpdate.promise
            await route.fallback()
          },
          { times: 1 },
        )
        await saveBtn.click()
        await (await okRefresh).finished()
        await atServer.promise
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseUpdate.resolve()

        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
        await expect(dlg).toHaveCount(0)
        await expect(editBtn).toHaveCount(0)
        expect(updateCalls).toBe(1)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(1)
        expect(await auditStats()).toEqual({ n: 0, by_admin: 0 })
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 3: Legitimate same-user token refresh recovery on Users admin save commits exact 1 audit record (R4 intact)
    {
      const run = await openR5ClockedRun()
      try {
        let refreshCalls = 0
        await run.page.route('**/auth/v1/token**', async (route) => {
          if (!route.request().url().includes('grant_type=refresh_token')) return route.fallback()
          refreshCalls += 1
          if (refreshCalls === 1) {
            await run.page.clock.setSystemTime(run.t0 + 3750_000)
            return route.fulfill({ status: 503, json: { message: 'Transient 503 before admin save' } })
          }
          return route.fallback()
        })

        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        await expect(button(run.page, `Edit user ${targetName}`)).toBeVisible()

        await button(run.page, `Edit user ${targetName}`).click()
        const dlg = modal(run.page)
        const updatedName = `R5 Recovered ${runTag}`
        await field(dlg, 'Full name').fill(updatedName)

        await run.page.clock.setSystemTime(run.t0 + 3700_000)
        await button(dlg, 'Save user').click()
        await expect(dlg).toContainText('Authentication service temporarily unavailable')
        expect(await auditStats()).toEqual({ n: 0, by_admin: 0 })

        await run.page.clock.setSystemTime(run.t0 + 3860_000)
        await button(dlg, 'Save user').click()
        await expect(dlg).toHaveCount(0)
        await expect(button(run.page, `Edit user ${updatedName}`)).toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(await auditStats()).toEqual({ n: 1, by_admin: 1 })
        expect(run.pageErrors).toEqual([])
      } finally {
        await run.context.close()
      }
    }

    // Case 4: Equivalent authenticated view (Terminology Log) clears private state on PostgreSQL membership withdrawal
    {
      const run = await openR5ClockedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Terminology Log', exact: true }).click()
        await expect(run.page.getByRole('heading', { name: 'Terminology Log' })).toBeVisible()
        const refreshLogBtn = run.page.getByRole('button', {
          name: 'Refresh terminology log',
          exact: true,
        })
        await expect(refreshLogBtn).toBeEnabled()

        // Hold outgoing glossary_admin_audit_page_v2, withdraw membership in PostgreSQL, then release ->
        // RPC returns 403/42501 "Administrator permission required", profile-refresh verifies glossary_me ->
        // 403/42501 "Membership required" -> immediate sign-out & private-view cleanup!
        const logAtServer = deferred()
        const releaseLog = deferred()
        await run.page.route(
          '**/rest/v1/rpc/glossary_admin_audit_page_v2',
          async (route) => {
            logAtServer.resolve()
            await releaseLog.promise
            await route.fallback()
          },
          { times: 1 },
        )
        await refreshLogBtn.click()
        await logAtServer.promise
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseLog.resolve()

        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
        await expect(run.page.getByRole('heading', { name: 'Terminology Log' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(1)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await run.context.close()
      }
    }
  } finally {
    authStore.delete(adminId)
    authStore.delete(targetId)
  }
})

test('R5 (denial classification & R1/R4 boundaries): distinguishes scoped refusal, admin-role downgrade, arbitrary 403, and obsolete session denials without unconditional logout', async ({
  browser,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  const adminId = randomUUID()
  const adminEmail = `r5-cls-admin-${runTag}@example.test`
  const adminName = `R5 Cls Admin ${runTag}`
  const targetId = randomUUID()
  const targetEmail = `r5-cls-target-${runTag}@example.test`
  const targetName = `R5 Cls Target ${runTag}`
  await db.admin.query('insert into auth.users(id) values($1),($2)', [adminId, targetId])
  await db.admin.query(
    `insert into public.provisioned_members(user_id, active, role, display_name, must_change_password)
     values ($1, true, 'admin', $2, false), ($3, true, 'translator', $4, false)`,
    [adminId, adminName, targetId, targetName],
  )
  authStore.set(adminId, {
    id: adminId,
    email: adminEmail,
    password: 'synthetic-only',
    displayName: adminName,
    lastSignInAt: null,
  })
  authStore.set(targetId, {
    id: targetId,
    email: targetEmail,
    password: 'synthetic-only',
    displayName: targetName,
    lastSignInAt: null,
  })

  const cAdmin = await db.connect(member)
  await cAdmin.query("select glossary_write_v2('account','create',$1)", [
    { name: `R5 Cls Co ${runTag}`, notes: '' },
  ])

  const auditCount = async () =>
    (
      await db.admin.query(
        "select count(*)::int n from public.admin_audit_log where target_user_id = $1 and action = 'update_user'",
        [targetId],
      )
    ).rows[0].n

  async function openTrackedRun() {
    const run = await openIsolatedPage(browser)
    await run.page.addInitScript(() => {
      window.__r5Denials = 0
      window.addEventListener('access-denied', () => {
        window.__r5Denials += 1
      })
    })
    return run
  }

  try {
    // Cases 1 & 2: Scoped administrator-permission 403 and arbitrary 403 keep session active and preserve draft
    {
      const run = await openTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        await expect(button(run.page, `Edit user ${targetName}`)).toBeVisible()

        await button(run.page, `Edit user ${targetName}`).click()
        const dlg = modal(run.page)
        const nameField = field(dlg, 'Full name')
        const saveBtn = button(dlg, 'Save user')
        await nameField.fill('Scoped Draft Name')

        // 1) Scoped Administrator permission refusal (while DB role is still admin)
        await run.page.route(
          '**/functions/v1/admin-users',
          (route) => route.fulfill({ status: 403, json: { error: 'Administrator permission required.' } }),
          { times: 1 },
        )
        await saveBtn.click()
        await expect(dlg).toContainText('Administrator permission required.')
        await expect(nameField).toHaveValue('Scoped Draft Name')
        await expect(saveBtn).toBeEnabled()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)

        // 2) Arbitrary HTTP 403 does NOT trigger unconditional logout
        await run.page.route(
          '**/functions/v1/admin-users',
          (route) => route.fulfill({ status: 403, json: { error: 'Policy blocked this change.' } }),
          { times: 1 },
        )
        await saveBtn.click()
        await expect(dlg).toContainText('Policy blocked this change.')
        await expect(nameField).toHaveValue('Scoped Draft Name')
        await expect(saveBtn).toBeEnabled()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(await auditCount()).toBe(0)

        // 3) Genuine PostgreSQL administrator-role downgrade to project_manager (active=true):
        // removes unauthorized Users view WITHOUT logging out the active member!
        const downgradeAtServer = deferred()
        const releaseDowngrade = deferred()
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            downgradeAtServer.resolve()
            await releaseDowngrade.promise
            await route.fallback()
          },
          { times: 1 },
        )
        await saveBtn.click()
        await downgradeAtServer.promise
        await db.admin.query(
          "update public.provisioned_members set role = 'project_manager' where user_id = $1",
          [adminId],
        )
        releaseDowngrade.resolve()

        await expect(dlg).toHaveCount(0)
        await expect(button(run.page, `Edit user ${targetName}`)).toHaveCount(0)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        await expect(run.page.locator('header .role-project_manager')).toHaveText('PM')
        await expect(run.page.getByRole('button', { name: 'Return to Glossary', exact: true })).toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(await auditCount()).toBe(0)

        await run.page.getByRole('button', { name: 'Return to Glossary', exact: true }).click()
        await expect(run.page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query("update public.provisioned_members set role = 'admin' where user_id = $1", [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 4: Obsolete session delayed 403 "Access denied. Membership is inactive." after sign-out & account switch
    // MUST NOT sign out or disturb the newly signed-in user (R1 preserved).
    {
      const run = await openTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        await expect(button(run.page, `Edit user ${targetName}`)).toBeVisible()

        await button(run.page, `Edit user ${targetName}`).click()
        const dlg = modal(run.page)
        await field(dlg, 'Full name').fill('Stale Session Edit')

        const inFlight = deferred()
        const releaseDenied = deferred()
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            inFlight.resolve()
            await releaseDenied.promise
            await route.fulfill({
              status: 403,
              json: { error: 'Access denied. Membership is inactive.' },
            })
          },
          { times: 1 },
        )
        await button(dlg, 'Save user').click()
        await inFlight.promise

        // Sign out Admin A and sign in as Colleague B (Deniz Kaya)
        await run.page.evaluate(() => window.dispatchEvent(new Event('access-denied')))
        await expect(field(run.page, 'Email')).toBeEnabled()
        await run.page.evaluate(() => {
          location.hash = '#/'
        })
        await field(run.page, 'Email').fill('deniz@example.test')
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText('Deniz Kaya')
        await expect(run.page.getByRole('heading', { name: 'Glossary' })).toBeVisible()

        const denialsBeforeRelease = await run.page.evaluate(() => window.__r5Denials)
        const staleResp = run.page.waitForResponse(
          (res) => res.url().includes('/functions/v1/admin-users') && res.status() === 403,
        )
        releaseDenied.resolve()
        await (await staleResp).finished()
        await settle(run.page)

        await expect(run.page.locator('header')).toContainText('Deniz Kaya')
        await expect(run.page.getByRole('heading', { name: 'Glossary' })).toBeVisible()
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(denialsBeforeRelease)
        expect(await auditCount()).toBe(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await run.context.close()
      }
    }
  } finally {
    authStore.delete(adminId)
    authStore.delete(targetId)
  }
})

test('R5 (admin revalidation pending & outage — Users & active-admin recovery): hides admin directory/forms while unconfirmed, bounds automatic retries, preserves drafts across 503/offline/auth-refresh outages, and restores or clears upon confirmation', async ({
  browser,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  const adminId = randomUUID()
  const adminEmail = `r5-reval-u-admin-${runTag}@example.test`
  const adminName = `R5 RevalU Admin ${runTag}`
  const targetId = randomUUID()
  const targetEmail = `r5-reval-u-target-${runTag}@example.test`
  const targetName = `R5 RevalU Target ${runTag}`
  await db.admin.query('insert into auth.users(id) values($1),($2)', [adminId, targetId])
  await db.admin.query(
    `insert into public.provisioned_members(user_id, active, role, display_name, must_change_password)
     values ($1, true, 'admin', $2, false), ($3, true, 'translator', $4, false)`,
    [adminId, adminName, targetId, targetName],
  )
  authStore.set(adminId, {
    id: adminId,
    email: adminEmail,
    password: 'synthetic-only',
    displayName: adminName,
    lastSignInAt: null,
  })
  authStore.set(targetId, {
    id: targetId,
    email: targetEmail,
    password: 'synthetic-only',
    displayName: targetName,
    lastSignInAt: null,
  })
  const cAdmin = await db.connect(member)
  await cAdmin.query("select glossary_write_v2('account','create',$1)", [
    { name: `R5 RevalU Co ${runTag}`, notes: '' },
  ])

  const auditCount = async () =>
    (
      await db.admin.query(
        "select count(*)::int n from public.admin_audit_log where target_user_id = $1 and actor_id = $2 and action = 'update_user'",
        [targetId, adminId],
      )
    ).rows[0].n

  async function openClockedTrackedRun() {
    const run = await openIsolatedPage(browser)
    const t0 = Date.now()
    await run.page.clock.install({ time: t0 })
    await run.page.addInitScript(() => {
      window.__r5Denials = 0
      window.__r5ProfileRefreshes = 0
      window.addEventListener('access-denied', () => {
        window.__r5Denials += 1
      })
      window.addEventListener('profile-refresh', () => {
        window.__r5ProfileRefreshes += 1
      })
    })
    return { ...run, t0 }
  }

  try {
    // Case 1: Direct PostgreSQL membership withdrawal on Users clears immediately even while glossary_me returns 503
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        const editBtn = button(run.page, `Edit user ${targetName}`)
        await expect(editBtn).toBeVisible()
        await editBtn.click()
        const dlg = modal(run.page)

        await run.page.route('**/rest/v1/rpc/glossary_me', (route) =>
          route.fulfill({ status: 503, json: { message: 'Profile endpoint down' } }),
        )
        const updAtServer = deferred()
        const releaseUpd = deferred()
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            updAtServer.resolve()
            await releaseUpd.promise
            await route.fallback()
          },
          { times: 1 },
        )
        await button(dlg, 'Save user').click()
        await updAtServer.promise
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseUpd.resolve()

        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(dlg).toHaveCount(0)
        await expect(editBtn).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(1)
        expect(await run.page.evaluate(() => window.__r5ProfileRefreshes)).toBe(0)
        expect(await auditCount()).toBe(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 2: Pending & 503-failed revalidation after PostgreSQL role downgrade hides Users directory/forms,
    // executes bounded automatic retries (max 3 timers, no infinite loop), and clears to PM on focus recovery.
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()
        const editBtn = button(run.page, `Edit user ${targetName}`)
        await expect(editBtn).toBeVisible()
        await editBtn.click()
        const dlg = modal(run.page)
        await field(dlg, 'Full name').fill('Downgraded Unconfirmed Draft')

        const updAtServer = deferred()
        const releaseUpd = deferred()
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            updAtServer.resolve()
            await releaseUpd.promise
            await route.fallback()
          },
          { times: 1 },
        )
        const meHeld = deferred()
        const releaseMe = deferred()
        let meMode = 'hold_then_503'
        let revalMeCalls = 0
        await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
          if (meMode === 'hold_then_503') {
            revalMeCalls += 1
            meMode = 'always_503'
            meHeld.resolve()
            await releaseMe.promise
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          if (meMode === 'always_503') {
            revalMeCalls += 1
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          revalMeCalls += 1
          return route.fallback()
        })

        await button(dlg, 'Save user').click()
        await updAtServer.promise
        await db.admin.query(
          "update public.provisioned_members set role = 'project_manager' where user_id = $1",
          [adminId],
        )
        releaseUpd.resolve()
        await meHeld.promise
        await settle(run.page)

        // While revalidation is pending: admin data, edit dialog, and Admin nav are hidden; session preserved
        await expect(
          run.page.getByRole('heading', { name: 'Verifying administrator access' }),
        ).toBeVisible()
        await expect(dlg).not.toBeVisible()
        await expect(editBtn).not.toBeVisible()
        await expect(run.page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // Release initial 503 -> failed revalidation hides admin data and shows Retry verification
        releaseMe.resolve()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(button(run.page, 'Retry verification')).toBeEnabled()
        await expect(dlg).not.toBeVisible()
        await expect(editBtn).not.toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // Step through all 3 bounded backoff retries (2s, 5s, 15s -> 4 total calls), then advance 60s more:
        // must stop retrying automatically (zero uncontrolled loop!)
        for (const [delayMs, expectedCalls] of [
          [2_100, 2],
          [5_100, 3],
          [15_100, 4],
        ]) {
          const next503 = run.page.waitForResponse(
            (res) => res.url().includes('/rest/v1/rpc/glossary_me') && res.status() === 503,
          )
          await run.page.clock.runFor(delayMs)
          await (await next503).finished()
          await expect(button(run.page, 'Retry verification')).toBeEnabled()
          expect(revalMeCalls).toBe(expectedCalls)
        }
        await run.page.clock.runFor(60_000)
        await settle(run.page)
        expect(revalMeCalls).toBe(4)
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(editBtn).not.toBeVisible()

        // Service recovers -> focus event automatically retries glossary_me and confirms PM downgrade without logout
        meMode = 'healthy'
        await run.page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access required' }),
        ).toBeVisible()
        await expect(button(run.page, 'Return to Glossary')).toBeVisible()
        await expect(run.page.locator('header .role-project_manager')).toHaveText('PM')
        await expect(dlg).toHaveCount(0)
        await expect(editBtn).toHaveCount(0)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        expect(revalMeCalls).toBe(5)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(await auditCount()).toBe(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query("update public.provisioned_members set role = 'admin' where user_id = $1", [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 3: Active admin preserves session and unsaved Edit user draft across 503 + offline/online recovery
    // and across expired-token auth-refresh 503 + manual Retry verification, then commits cleanly!
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Users', exact: true }).click()

        const editBtn = button(run.page, `Edit user ${targetName}`)
        await expect(editBtn).toBeVisible()
        await editBtn.click()
        const dlg = modal(run.page)
        const preservedDraft = `R5 Preserved Draft ${runTag}`
        await field(dlg, 'Full name').fill(preservedDraft)

        // 3a) Scoped 403 + glossary_me 503 -> hides dialog/directory while unconfirmed, then offline -> online auto-restores
        await run.page.route(
          '**/functions/v1/admin-users',
          (route) => route.fulfill({ status: 403, json: { error: 'Administrator permission required.' } }),
          { times: 1 },
        )
        let failMe = true
        await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
          if (failMe) {
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          return route.fallback()
        })

        await button(dlg, 'Save user').click()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(dlg).not.toBeVisible()
        await expect(editBtn).not.toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // Go offline -> then come back online once glossary_me is healthy -> auto-retries and restores exact draft!
        await run.page.evaluate(() => {
          Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
          window.dispatchEvent(new Event('offline'))
        })
        await expect(button(run.page, 'Retry verification')).toBeDisabled()
        failMe = false
        await run.page.evaluate(() => {
          Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
          window.dispatchEvent(new Event('online'))
        })

        await expect(dlg).toBeVisible()
        await expect(dlg).toContainText('Administrator permission required.')
        await expect(field(dlg, 'Full name')).toHaveValue(preservedDraft)
        await expect(button(dlg, 'Save user')).toBeEnabled()
        await expect(run.page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // 3b) Scoped 403 + expired-token auth-refresh 503 during glossary_me -> preserves session & draft;
        // after cooldown, manual Retry verification restores Edit user dialog and Save commits exact 1 audit record!
        let refreshCalls = 0
        await run.page.route('**/auth/v1/token**', async (route) => {
          if (!route.request().url().includes('grant_type=refresh_token')) return route.fallback()
          refreshCalls += 1
          if (refreshCalls === 1) {
            await run.page.clock.setSystemTime(run.t0 + 3750_000)
            return route.fulfill({ status: 503, json: { message: 'Synthetic auth refresh outage' } })
          }
          return route.fallback()
        })
        await run.page.route(
          '**/functions/v1/admin-users',
          async (route) => {
            await run.page.clock.setSystemTime(run.t0 + 3700_000)
            return route.fulfill({ status: 403, json: { error: 'Administrator permission required.' } })
          },
          { times: 1 },
        )

        const auth503 = run.page.waitForResponse(
          (res) => res.url().includes('grant_type=refresh_token') && res.status() === 503,
        )
        await button(dlg, 'Save user').click()
        await (await auth503).finished()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(run.page.getByRole('alert')).toContainText(
          /Authentication service temporarily unavailable/i,
        )
        await expect(dlg).not.toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        await run.page.clock.setSystemTime(run.t0 + 3860_000)
        await button(run.page, 'Retry verification').click()
        await expect(dlg).toBeVisible()
        await expect(field(dlg, 'Full name')).toHaveValue(preservedDraft)
        await expect(button(dlg, 'Save user')).toBeEnabled()

        await button(dlg, 'Save user').click()
        await expect(dlg).toHaveCount(0)
        await expect(button(run.page, `Edit user ${preservedDraft}`)).toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(await auditCount()).toBe(1)
        expect(run.pageErrors).toEqual([])
      } finally {
        await run.context.close()
      }
    }
  } finally {
    authStore.delete(adminId)
    authStore.delete(targetId)
  }
})

test('R5 (admin revalidation pending & outage — Terminology Log & Administrator Log): hides previously loaded audit rows while unconfirmed and clears on confirmed withdrawal or downgrade via automatic retry', async ({
  browser,
}) => {
  test.setTimeout(120000)
  const runTag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const settle = (p) =>
    p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

  const adminId = randomUUID()
  const adminEmail = `r5-reval-a-admin-${runTag}@example.test`
  const adminName = `R5 RevalA Admin ${runTag}`
  const targetId = randomUUID()
  const targetEmail = `r5-reval-a-target-${runTag}@example.test`
  const targetName = `R5 RevalA Target ${runTag}`
  await db.admin.query('insert into auth.users(id) values($1),($2)', [adminId, targetId])
  await db.admin.query(
    `insert into public.provisioned_members(user_id, active, role, display_name, must_change_password)
     values ($1, true, 'admin', $2, false), ($3, true, 'translator', $4, false)`,
    [adminId, adminName, targetId, targetName],
  )
  await db.admin.query(
    `insert into public.admin_audit_log(actor_id, target_user_id, action, details)
     values ($1, $2, 'create_user', $3::jsonb)`,
    [member, targetId, JSON.stringify({ seed: runTag })],
  )
  authStore.set(adminId, {
    id: adminId,
    email: adminEmail,
    password: 'synthetic-only',
    displayName: adminName,
    lastSignInAt: null,
  })
  authStore.set(targetId, {
    id: targetId,
    email: targetEmail,
    password: 'synthetic-only',
    displayName: targetName,
    lastSignInAt: null,
  })

  const cAdmin = await db.connect(member)
  const accountId = (
    await cAdmin.query("select glossary_write_v2('account','create',$1) id", [
      { name: `R5 RevalA Co ${runTag}`, notes: '' },
    ])
  ).rows[0].id
  const termSource = `R5AuditTerm_${runTag}`
  await cAdmin.query("select glossary_write_v2('term','create',$1)", [
    {
      accountId,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: termSource,
      target: `R5AuditHedef_${runTag}`,
      notes: 'Synthetic revalidation audit row',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
    },
  ])

  async function openClockedTrackedRun() {
    const run = await openIsolatedPage(browser)
    const t0 = Date.now()
    await run.page.clock.install({ time: t0 })
    await run.page.addInitScript(() => {
      window.__r5Denials = 0
      window.addEventListener('access-denied', () => {
        window.__r5Denials += 1
      })
    })
    return { ...run, t0 }
  }

  try {
    // Case 1: Terminology Log membership withdrawal (active=false) with delayed & 503-failed glossary_me ->
    // previously loaded audit rows stay hidden while pending/failed, and automatic 2s bounded timer signs out cleanly!
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await expect(run.page.locator('header')).toContainText(adminName)
        await run.page.getByRole('link', { name: 'Terminology Log', exact: true }).click()
        const termRow = run.page.locator('.audit-row', { hasText: termSource })
        await expect(termRow).toBeVisible()
        const refreshBtn = run.page.getByRole('button', {
          name: 'Refresh terminology log',
          exact: true,
        })
        await expect(refreshBtn).toBeEnabled()

        const logAtServer = deferred()
        const releaseLog = deferred()
        await run.page.route(
          '**/rest/v1/rpc/glossary_admin_audit_page_v2',
          async (route) => {
            logAtServer.resolve()
            await releaseLog.promise
            await route.fallback()
          },
          { times: 1 },
        )
        const meHeld = deferred()
        const releaseMe = deferred()
        let failMe503 = true
        await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
          if (failMe503) {
            failMe503 = false
            meHeld.resolve()
            await releaseMe.promise
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          return route.fallback()
        })

        await refreshBtn.click()
        await logAtServer.promise
        await db.admin.query('update public.provisioned_members set active = false where user_id = $1', [
          adminId,
        ])
        releaseLog.resolve()
        await meHeld.promise
        await settle(run.page)

        // Pending state hides previously loaded private audit rows and Admin nav
        await expect(
          run.page.getByRole('heading', { name: 'Verifying administrator access' }),
        ).toBeVisible()
        await expect(termRow).not.toBeVisible()
        await expect(run.page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // Failed 503 state keeps audit rows hidden and preserves session until confirmed
        releaseMe.resolve()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(termRow).not.toBeVisible()
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        // First bounded automatic retry (2s) hits healthy glossary_me -> 403/42501 Membership required -> immediate sign-out!
        await run.page.clock.runFor(2_500)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
        await expect(run.page.getByRole('alert')).toContainText(/Access denied/)
        await expect(termRow).toHaveCount(0)
        await expect(run.page.getByRole('heading', { name: 'Terminology Log' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(1)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query('update public.provisioned_members set active = true where user_id = $1', [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 2: Administrator Log (AuditHistoryPage) membership withdrawal + 503 -> hidden, then Retry verification signs out;
    // and role downgrade + 503 -> hidden, then Retry verification unmounts to PM without logout.
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Administrator Log', exact: true }).click()
        const accessRow = run.page.locator('.audit-row', { hasText: targetName })
        await expect(accessRow).toBeVisible()
        const refreshBtn = run.page.getByRole('button', {
          name: 'Refresh administrator log',
          exact: true,
        })
        await expect(refreshBtn).toBeEnabled()

        const accAtServer = deferred()
        const releaseAcc = deferred()
        await run.page.route(
          '**/rest/v1/rpc/glossary_admin_access_audit_v2',
          async (route) => {
            accAtServer.resolve()
            await releaseAcc.promise
            await route.fallback()
          },
          { times: 1 },
        )
        let failMe = true
        await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
          if (failMe) {
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          return route.fallback()
        })

        await refreshBtn.click()
        await accAtServer.promise
        await db.admin.query(
          "update public.provisioned_members set role = 'project_manager' where user_id = $1",
          [adminId],
        )
        releaseAcc.resolve()

        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(accessRow).not.toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        failMe = false
        await button(run.page, 'Retry verification').click()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access required' }),
        ).toBeVisible()
        await expect(run.page.locator('header .role-project_manager')).toHaveText('PM')
        await expect(accessRow).toHaveCount(0)
        await expect(run.page.getByRole('heading', { name: 'Sign in' })).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await db.admin.query("update public.provisioned_members set role = 'admin' where user_id = $1", [
          adminId,
        ])
        await run.context.close()
      }
    }

    // Case 3: Active admin on Terminology Log recovers cleanly from transient 403 + glossary_me 503
    {
      const run = await openClockedTrackedRun()
      try {
        await run.page.goto('/')
        await field(run.page, 'Email').fill(adminEmail)
        await field(run.page, 'Password').fill('synthetic-only')
        await button(run.page, 'Sign in').click()
        await run.page.getByRole('link', { name: 'Terminology Log', exact: true }).click()
        const termRow = run.page.locator('.audit-row', { hasText: termSource })
        await expect(termRow).toBeVisible()
        const refreshBtn = run.page.getByRole('button', {
          name: 'Refresh terminology log',
          exact: true,
        })
        await expect(refreshBtn).toBeEnabled()

        await run.page.route(
          '**/rest/v1/rpc/glossary_admin_audit_page_v2',
          (route) =>
            route.fulfill({
              status: 403,
              json: { code: '42501', message: 'Administrator permission required' },
            }),
          { times: 1 },
        )
        let failMe = true
        await run.page.route('**/rest/v1/rpc/glossary_me', async (route) => {
          if (failMe) {
            return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } })
          }
          return route.fallback()
        })

        await refreshBtn.click()
        await expect(
          run.page.getByRole('heading', { name: 'Administrator access verification paused' }),
        ).toBeVisible()
        await expect(termRow).not.toBeVisible()
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)

        failMe = false
        await button(run.page, 'Retry verification').click()
        await expect(run.page.getByRole('heading', { name: 'Terminology Log' })).toBeVisible()
        await expect(run.page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
        await refreshBtn.click()
        await expect(termRow).toBeVisible()
        await expect(run.page.getByRole('alert')).toHaveCount(0)
        expect(await run.page.evaluate(() => window.__r5Denials)).toBe(0)
        expect(run.pageErrors).toEqual([])
      } finally {
        await run.context.close()
      }
    }
  } finally {
    authStore.delete(adminId)
    authStore.delete(targetId)
  }
})

test('CI qualification fix: cross-account Add term waits for post-offline revision sync before enabling save and blocks stale writes on offline drift', async ({
  page,
}) => {
  test.setTimeout(90000)
  const tag = randomUUID().slice(0, 8)
  const cAdmin = await db.connect(member)
  const cPm = await db.connect(colleague)
  const add = async (c, kind, item) =>
    (await c.query("select glossary_write_v2($1,'create',$2) id", [kind, item])).rows[0].id

  const alphaId = await add(cAdmin, 'account', { name: `SyncAlpha-${tag}`, notes: '' })
  const betaId = await add(cAdmin, 'account', { name: `SyncBeta-${tag}`, notes: '' })
  const betaProdId = await add(cAdmin, 'product', {
    accountId: betaId,
    name: `SyncSuite-${tag}`,
    notes: '',
  })
  await add(cAdmin, 'term', {
    accountId: betaId,
    productId: betaProdId,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: `Token-${tag}`,
    target: 'Belirteç',
    partOfSpeech: 'noun',
    notes: 'Initial Beta context',
  })

  await login(page, member)
  await field(page, 'Account').selectOption(alphaId)

  // Case 1: No remote drift during offline — Add term MUST stay disabled while post-offline
  // glossary_revision sync is pending (SyncNotice visible), then enable atomically once settled.
  {
    await button(page, 'Add term').click()
    const dlg = modal(page)
    const accountSelect = dlg.getByRole('combobox', { name: 'Account', exact: true })
    await dlg.getByRole('textbox', { name: /^Source ·/ }).fill(`Token-${tag}`)
    await dlg.getByRole('textbox', { name: /^Target ·/ }).fill('Jeton')
    await dlg.getByRole('combobox', { name: 'Part of Speech', exact: true }).selectOption('noun')
    await dlg.getByRole('textbox', { name: 'Notes', exact: true }).fill(`Offline clean note ${tag}`)
    await accountSelect.selectOption(betaId)
    await expect(dlg).toContainText('Belirteç')

    const revReached = deferred()
    const releaseRev = deferred()
    let holdRev = true
    const revHandler = async (route) => {
      if (holdRev) {
        holdRev = false
        revReached.resolve()
        await releaseRev.promise
      }
      return route.fallback()
    }
    await page.route('**/rest/v1/rpc/glossary_revision', revHandler)

    try {
      await page.context().setOffline(true)
      await expect(accountSelect).toBeDisabled()
      await expect(button(dlg, 'Add term')).toBeDisabled()

      await page.context().setOffline(false)
      await expect(accountSelect).toBeEnabled()
      await dlg.getByRole('checkbox', { name: /reviewed/ }).check()

      // Wait until the post-offline revision check is actually in flight and verify
      // Add term stays disabled while SyncNotice ("View may be out of date...") is active.
      await revReached.promise
      await expect(dlg.getByRole('alert').first()).toContainText(/Waiting to sync/)
      await expect(button(dlg, 'Add term')).toBeDisabled()

      // Release revision sync -> SyncNotice clears and Add term enables in settled geometry.
      releaseRev.resolve()
      await expect(button(dlg, 'Add term')).toBeEnabled()
      await expect(dlg.getByRole('alert')).toHaveCount(0)

      await button(dlg, 'Add term').click()
      await expect(dlg).toHaveCount(0)
    } finally {
      releaseRev.resolve()
      await page.unroute('**/rest/v1/rpc/glossary_revision', revHandler)
    }

    const savedRows = (
      await cAdmin.query(
        'select account_id, product_id, source, target, notes from public.glossary_entries where account_id = $1 and notes = $2 and archived_at is null',
        [betaId, `Offline clean note ${tag}`],
      )
    ).rows
    expect(savedRows).toEqual([
      {
        account_id: betaId,
        product_id: null,
        source: `Token-${tag}`,
        target: 'Jeton',
        notes: `Offline clean note ${tag}`,
      },
    ])
  }

  // Case 2: Remote concurrent edit on destination account during offline — post-offline sync
  // detects drift, keeps Add term blocked until user refreshes and reviews the new alternative.
  {
    await button(page, 'Add term').click()
    const dlg = modal(page)
    const accountSelect = dlg.getByRole('combobox', { name: 'Account', exact: true })
    await dlg.getByRole('textbox', { name: /^Source ·/ }).fill(`Token-${tag}`)
    await dlg.getByRole('textbox', { name: /^Target ·/ }).fill('Simge')
    await dlg.getByRole('combobox', { name: 'Part of Speech', exact: true }).selectOption('noun')
    await dlg.getByRole('textbox', { name: 'Notes', exact: true }).fill(`Offline drift note ${tag}`)
    await accountSelect.selectOption(betaId)
    await expect(dlg).toContainText('Jeton')

    const revReached = deferred()
    const releaseRev = deferred()
    let holdRev = true
    const revHandler = async (route) => {
      if (holdRev) {
        holdRev = false
        revReached.resolve()
        await releaseRev.promise
      }
      return route.fallback()
    }
    await page.route('**/rest/v1/rpc/glossary_revision', revHandler)

    try {
      await page.context().setOffline(true)
      await expect(accountSelect).toBeDisabled()

      // Colleague adds a new alternative on Beta while user is offline
      const curRev = Number(
        (await db.admin.query('select revision from public.glossary_state')).rows[0].revision,
      )
      await add(cPm, 'term', {
        accountId: betaId,
        productId: betaProdId,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: `Token-${tag}`,
        target: 'Anahtar',
        partOfSpeech: 'noun',
        notes: 'Added while user offline',
        reviewedRevision: curRev,
      })

      await page.context().setOffline(false)
      await expect(accountSelect).toBeEnabled()
      await dlg.getByRole('checkbox', { name: /reviewed/ }).check()

      // Still blocked while sync check is in flight
      await revReached.promise
      await expect(button(dlg, 'Add term')).toBeDisabled()

      // After sync detects drift, Add term MUST stay disabled until user refreshes & re-reviews!
      releaseRev.resolve()
      await expect(dlg).toContainText('Glossary changed')
      await expect(button(dlg, 'Add term')).toBeDisabled()
      await button(dlg, 'Refresh & review latest').click()

      // Draft preserved & colleague's new alternative now visible for explicit review
      await expect(dlg).toContainText('Anahtar')
      await expect(dlg.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(
        `Offline drift note ${tag}`,
      )
      await expect(dlg.getByRole('checkbox', { name: /reviewed/ })).not.toBeChecked()
      await expect(button(dlg, 'Add term')).toBeDisabled()

      await dlg.getByRole('checkbox', { name: /reviewed/ }).check()
      await expect(button(dlg, 'Add term')).toBeEnabled()
      await button(dlg, 'Add term').click()
      await expect(dlg).toHaveCount(0)
    } finally {
      releaseRev.resolve()
      await page.unroute('**/rest/v1/rpc/glossary_revision', revHandler)
    }

    const driftRows = (
      await cAdmin.query(
        'select account_id, source, target, notes from public.glossary_entries where account_id = $1 and notes = $2 and archived_at is null',
        [betaId, `Offline drift note ${tag}`],
      )
    ).rows
    expect(driftRows).toEqual([
      {
        account_id: betaId,
        source: `Token-${tag}`,
        target: 'Simge',
        notes: `Offline drift note ${tag}`,
      },
    ])
  }
})
