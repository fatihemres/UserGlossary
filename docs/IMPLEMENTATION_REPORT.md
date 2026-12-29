# User Glossary · M1 implementation report

For current instructions see [local verification](../README.md#run-locally-without-credentials) and the [release gate](RELEASE.md#ci-and-release-candidate-qualification-gate). The chronological record below starts with the M1 baseline.

> **Rev1 update.** The original results below describe the first M1 delivery. See [the remediation report](M1_REMEDIATION_REPORT.md) for the revised filename convention, notes, offline handling and verification commands.

**17 December 2026 · Ready for local review · M2 on hold**

The shared glossary is implemented through the M1 scope. **26 automated tests passed** on a macOS host, plus two unconfigured startup checks. The next decision is whether the Product Owner accepts M1 after review. Live Supabase configuration, actual platform qualification and release approval remain open. No paid resources, external services, remote repositories or deployments were created.

## What a reviewer can do

Run the [local checks](../README.md#run-locally-without-credentials) without credentials. Use the [Supabase setup](../README.md#connect-an-approved-supabase-test-project) for an interactive session against an approved database. The ordinary app shows setup guidance until configured. The screenshots below use synthetic data in a production-mode Playwright build.

![Synthetic English to Turkish glossary in Chromium](screenshots/glossary.png)

- Sign in with an administrator-provisioned email/password account, refresh and sign out. The app has no registration, anonymous sign-in or role administration. An authenticated user without active membership cannot read or write the glossary.
- Create, edit and archive accounts, products and terms. A change of account resets the product to All. General is stored as a null product. Selecting a product shows both its own entries and General. The glossary keeps both translations visible when a product overrides a shared term.
- Choose a full locale pair, initially en-US → tr-TR. The app remembers selection IDs and locale codes per user. Search source, target or both, toggle exact and case-sensitive matching, sort by either language, focus search with Ctrl+K or Cmd+K, and copy a target. Text direction follows the content. The table renders 100 rows at a time with a Show more control.
- Review contextual alternatives with scope and notes. Exact active duplicates are blocked. A new overlapping alternative requires a note and the reviewed workspace revision. An explicit edit can retain empty notes after review. Stale edits fail without overwriting another member's work.
- Export every active entry in the selected account, product and language scope, even with search active or rows outside the displayed page. Inspect the count, scope and filename, copy Markdown or download the same UTF-8 text. Metadata includes full locales, UTC export time, workspace revision and change time, account and selected product notes where provided, and usage and precedence guidance.

![Export confirmation with scope and stable filename](screenshots/export.png)

## Implementation and trade-offs

| Area | Decision and consequence |
| --- | --- |
| Application | One React/TypeScript/Vite browser application, standard HTML controls, plain CSS and Lucide icons. No separate API server or native application. A locked dependency tree and portable npm scripts support repeatable builds. |
| Access | Supabase JS calls Auth and two RPCs. The public read function uses invoker privileges and RLS. Direct table writes and direct membership access are revoked. A private, narrowly granted definer function checks the caller and performs mutations with an empty search path. No privileged client key. |
| Integrity | Composite product/account foreign key, active-name uniqueness, reserved product names, normalized SHA-256 comparison keys with null-safe unique indexing, locale checks and active-parent guards. Display spelling is preserved. PostgreSQL ICU handles case comparisons, including Turkish. |
| Concurrency | One transaction locks the workspace counter, checks the row revision and writes the change. A successful term mutation appends an immutable-to-clients snapshot with user, revision, operation and timestamp. The workspace counter includes archive and restore, including changes outside the current view. Short writes serialize across the whole dictionary. Review contention before scaling. |
| Recovery | Archive is reversible. The database supports restore with revision, parent, uniqueness and alternative checks. An active member can call glossary_write with action restore, kind account/product/term and the archived id and current revision. Restore parents first. Conflicting alternatives need review and a note. There is no restore interface in M1. |
| Reads | A single scalar JSON snapshot avoids REST row pagination. The browser holds one account and language pair for fast local search and cross-product conflict checks. Cost grows with the pair size. Explicit refresh, successful writes and export refetch data. Other sessions do not receive automatic updates. |
| Privacy | Auth tokens and glossary records stay in memory. A reload requires another sign-in. Browser storage retains only per-user selection IDs and locales. SDK fetches request no-store and no service worker is installed. Export files and clipboard contents leave the app under user control. |
| Portability | The project uses web clipboard, manual copy fallback, Blob downloads and portable filename components. Rev1 adds a deterministic scope tag to disambiguate sanitized names. Review the displayed scope before replacing an existing file. No native wrappers. |

These implementation choices are recorded in [DECISIONS.md](DECISIONS.md). All active members have equal access to every account. Account filtering protects scope boundaries within terminology workflows. It does not isolate customers from other authorized team members.

## Verification evidence

Local host reported macOS 27.2.1 on Apple silicon, Node 24.21.0 and npm 11.19.0. PostgreSQL 17.12 ran in temporary loopback-only clusters. Playwright 1.66.0 ran Chromium 160.0.8195.19 and WebKit 27.2. All fixtures were synthetic.

| Command or check | Result |
| --- | --- |
| `node --experimental-strip-types --test tests/glossary.test.ts` before implementation | 7/7 passed. Starter source and tests retained unchanged. |
| `npm ci --offline` in a separate clean folder | Passed using the local npm cache and committed-format lockfile. The clean folder also passed lint, typecheck, unit tests and build. |
| `npm run lint` and `npm run typecheck` | Passed with no errors. |
| `npm test` | 12/12 passed, comprising the original seven Node tests and five Vitest cases for Markdown scope, escaping, UTC metadata, portable filenames, 1,105 rows and locale validation. |
| `npm run test:db` | 8/8 passed against the migration. Includes revoked, anonymous, anonymous-JWT and uninvited access, membership tampering, direct writes, cross-account products, duplicate and stale-edit races, transactional history, archive/child races, restoration, Turkish comparisons, long notes and a 1,002-entry snapshot. |
| `npx playwright install chromium webkit` and `npm run test:e2e` | 6/6 passed in the final run, three scenarios per engine. Final duration 12.4 seconds. The suite builds the app with synthetic public configuration and serves it on loopback. |
| `npm run build` | Passed. Unconfigured output contained 245.95 kB JavaScript and 6.73 kB CSS. The SDK-enabled test build produced 466,711 bytes of JavaScript. No deployment performed. |
| Additional unconfigured preview smoke check | Both engines displayed setup guidance and made only loopback requests. This was a one-off Playwright check outside the six browser tests. |

The browser scenarios verify access denial, edits, contextual warnings and duplicate prevention, product filtering and account reset, search, identical copied and downloaded Markdown, archive behavior, Arabic direction, offline controls, remembered selections, sign-out, and two independent sessions reading shared changes and rejecting stale writes. WebKit also checked a narrow viewport and Cmd+K. Both engines exercised Ctrl+K.

**Test boundary.** PostgreSQL executed the schema, functions, permissions, RLS policies and concurrent queries. Tests supplied stand-ins for Supabase roles, auth.users, auth.uid() and auth.jwt(). Playwright intercepted Auth and PostgREST HTTP requests from the real SDK, then passed RPC arguments to PostgreSQL. The tests did not exercise live JWT issuance, gateway permissions, email delivery or a hosted project. Clipboard writes were captured through a browser stub and a denial fallback was tested. Downloads were real browser downloads checked byte-for-byte against the prepared Markdown. No real OS clipboard was altered.

Initial verification identified an ICU collation mismatch in the migration, a Markdown punctuation escape and browser test selectors that could match an unsaved form. These were corrected before the passing runs. npm reported install-script notices for optional platform packages. Playwright workers printed exit-hook notices from the temporary database helper. The harness explicitly closed connections and stopped disposable clusters. The test runner exited successfully.

## Files

| Change | Paths |
| --- | --- |
| Updated repository instructions and requirements | `AGENTS.md`, `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md` |
| Updated handoff and project record | `README.md`, `docs/DECISIONS.md`, `docs/CHANGELOG.md` |
| Added build and development configuration | `.env.example`, `index.html`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `eslint.config.js`, `playwright.config.ts` |
| Added application | `src/main.tsx`, `src/Workspace.tsx`, `src/Editor.tsx`, `src/api.ts`, `src/domain/model.ts`, `src/domain/markdown.ts`, `src/style.css` |
| Added database | `supabase/migrations/202612170001_core.sql` |
| Added verification | `tests/unit/markdown.test.ts`, `tests/postgres.mjs`, `tests/db.test.mjs`, `tests/e2e/app.spec.mjs` |
| Added review artifacts | `docs/IMPLEMENTATION_REPORT.md`, `docs/screenshots/glossary.png`, `docs/screenshots/export.png` |
| Preserved | `CODEX_START.md`, `.gitignore`, `src/domain/glossary.ts`, `tests/glossary.test.ts` |

The kickoff archive contained no Git metadata. The inventory compares against the supplied archive. The source package excludes installed dependencies, generated builds, test output and local environment files.

## Open requirements and blockers

| Gate | Evidence still needed |
| --- | --- |
| Supabase | No configured project, local Supabase stack or credentials were supplied. Apply the migration in an approved environment. Verify signup disabled, anonymous sessions disabled, Data API schema exposure, real member and nonmember JWTs, revocation, stale writes and two-user refresh. |
| Windows 10 and 11 | Run the shared code on each OS in compatible, supported Chrome and Edge. Verify Ctrl shortcuts, native clipboard permissions, downloads, file operations and installation. Neither Windows version was tested. |
| macOS | Local headless engines passed. Actual Chrome, Edge and Safari, clipboard prompts, native file dialogs and installation remain unverified. Playwright WebKit is engine-level evidence only. |
| M2 after approval | Import, file picker, drag-and-drop, mapping, preview, bulk/selection actions, restore/history UI, remaining export formats including optional-in-M1 CSV/TSV, and backup/restore procedure. Markdown exports exclude history and cannot restore the database. |
| M3 before V1 | PWA installation and updates, private offline cache inspection, broader shortcuts, dark mode, responsive/RTL polish, automatic refresh strategy, backup recovery exercise, security review and the full [cross-platform acceptance matrix](PRODUCT_SPEC.md#mandatory-v1-cross-platform-acceptance-criteria-2026-12-17). |

## Product Owner actions and recommended next steps

1. Review the screenshots, scope rules and M1 evidence with the technical PM and QA lead. Confirm the shared-access model, current locale subset (language, optional script and region), in-memory sessions, global change counter and manual refresh are appropriate for the pilot.
2. For live verification, authorize or identify an approved synthetic-data test environment. Have the administrator follow the [setup and revocation steps](../README.md#connect-an-approved-supabase-test-project). Keep secrets outside chat and source control. Record the live checks separately from these local results.
3. Confirm confidentiality requirements, hosting approval and recovery expectations before any real data or deployment. No spend or external provisioning is necessary to review the local result.
4. Record M1 acceptance or request corrections. **M2 remains paused until explicit review and approval.**

## macOS release qualification

On 2026-12-25 we reviewed [run 51601118874](https://github.com/fatihemres/UserGlossary/actions/runs/51601118874). Homebrew source builds exhausted the Intel job timeout. GitHub could not allocate an arm64 runner. The new macOS step verified the [Postgres.app 2.9.7](https://github.com/PostgresApp/PostgresApp/releases/tag/v2.9.7) image and prepared PostgreSQL 17.12 in 17 seconds locally. A corrupt image failed before mounting.

Local checks passed on Apple Silicon with Node 24 and synthetic data.

- `npm ci --no-audit --offline`, `npm run lint`, `npm run typecheck`, `npm test` (82), `npm run test:db` (33), `npm run build` and `npm audit --audit-level=high --registry=https://registry.npmjs.org` (zero vulnerabilities).
- `npm run test:backup` passed with native arm64 clients and again with x86_64 clients under Rosetta. Hosted macOS 26 and native Intel remain unverified.
- `npm run test:smoke` (2) and `npm run test:e2e` (62) passed in Chromium and WebKit. Desktop, tablet and narrow screenshots showed aligned controls and readable Arabic text in both themes.

## Oversized import fixture

In [the Intel job](https://github.com/fatihemres/UserGlossary/actions/runs/51742018044/job/159954899823), both engines resolved the file input and timed out during `setInputFiles`. The Chromium screenshot showed the size error unique to `large.txt` in this loop. WebKit had no screenshot. The test now passes a temporary file path, verifies its size of 16,777,217 bytes and checks the exact error and absence of a preview.

On Apple Silicon with 20× Chromium CPU throttling, the original buffer transfer exceeded 5,000 ms. The same file by path took 95 ms, so the action timeout stays unchanged. A simulated picker failure confirmed cleanup. `npm run test:e2e -- --grep 'all file adapters' --repeat-each=3` passed all six cases across Chromium and WebKit. The subsequent [V2.0.1 qualification and deployment](RELEASE.md#v201-production-release) closed the Intel verification item.

Local verification passed with `npm ci --no-audit --offline`, `npm run lint`, `npm run typecheck`, `npm test` (82), `npm run test:db` (33), `npm run test:backup`, `npm run build`, `npm run test:smoke` (2) and `npm run test:e2e` (62). Both engines showed legible Arabic text and aligned controls in desktop, tablet and narrow screenshots. No temporary fixture remained.

## V2.0.1 deployment

The release used a clean detached checkout of `e566e57de090104f8b481e6c7e15e18f0cf4b25c`, Node 24, `npm ci --offline --no-audit` and `npm run build`. The Firebase CLI deployed only Hosting with `--only hosting --project user-glossary-prod`. The [release record](RELEASE.md#v201-production-release) describes the live checks and the synthetic authentication boundary. The push preserved prior tags and the remote annotated tag `v2.0.1` resolves to the deployed commit.

## Release qualification audit

2026-12-25 · Reviewed `c8d97a4ebec3292f4d7828a7e68c992fd662870d` after PR #15. V2.0.1 remains live. V2.1.0 is unqualified.

| Evidence | Failure boundary and disposition |
| --- | --- |
| [51777314562, Apple Silicon](https://github.com/fatihemres/UserGlossary/actions/runs/51777314562/job/160068362313) | GitHub reported hosted runner acquisition failure and ARM64 capacity constraints. The job had no runner or executed steps over 15m02s. Linux passed 86 E2E tests, CodeQL and npm audit succeeded separately. Windows and Intel had no final result in the captured snapshot. |
| [51589145938](https://github.com/fatihemres/UserGlossary/actions/runs/51589145938), [51529354070](https://github.com/fatihemres/UserGlossary/actions/runs/51529354070), [50318365614](https://github.com/fatihemres/UserGlossary/actions/runs/50318365614) | Earlier macOS cancellations also lacked an assigned runner, including three attempts on the first run. The precise service-side cause of each earlier cancellation is unknown. |
| [51601118874](https://github.com/fatihemres/UserGlossary/actions/runs/51601118874) | Intel reached Homebrew dependency compilation and exhausted 30 minutes. ARM had no runner. Retain the pinned universal PostgreSQL archive from [#12](https://github.com/fatihemres/UserGlossary/pull/12). |
| [51742018044](https://github.com/fatihemres/UserGlossary/actions/runs/51742018044/job/159954899823) | Both Intel engines timed out in the 5s fixture transfer for `large.txt` (16 MiB + 1 byte). Retain the on-disk file and import assertions from [#13](https://github.com/fatihemres/UserGlossary/pull/13). |
| [50138692946](https://github.com/fatihemres/UserGlossary/actions/runs/50138692946), [51528337996](https://github.com/fatihemres/UserGlossary/actions/runs/51528337996) | Windows embedded startup rejected without details and WebKit clicked before the refreshed row was ready. Commit `5aefbd0` introduced pg_ctl and synchronized the row. Later WebKit setup failed with loopback ECONNREFUSED before import assertions. [#9](https://github.com/fatihemres/UserGlossary/pull/9) addressed bootstrap and stale handles. The logs do not prove a port collision. |
| [50144043738](https://github.com/fatihemres/UserGlossary/actions/runs/50144043738), [51528698423](https://github.com/fatihemres/UserGlossary/actions/runs/51528698423), [51529386864](https://github.com/fatihemres/UserGlossary/actions/runs/51529386864) | TypeScript 7 proposals conflicted with typescript-eslint peers at clean install. Retain the compatible lockfile and verify peer ranges together before updates. |
| [51579146339, attempt 1](https://github.com/fatihemres/UserGlossary/actions/runs/51579146339/attempts/1) | Ubuntu spent over 22 minutes in apt transfers during browser setup and exhausted the former 25-minute job. Separate OS packages and browser downloads for diagnosis. |
| [51745216748](https://github.com/fatihemres/UserGlossary/actions/runs/51745216748) | V2.0.1 passed on all targets. Intel took about 13 minutes and used Node 24.19.0/npm 11.17.0 versus 24.24.0/11.21.3 elsewhere. Pin the runtime to remove variability. There is no evidence this drift caused a prior failure or that the 30-minute budget needs increasing. |

**Repository findings.** Linux logged two concurrent-query warnings. Local deprecation tracing identified concurrent synthetic admin reads on a single pg client. Serialize those requests per page, preserve independent role connections, clear suite state, restore Vite environment and await shell server shutdown. Restrict startup recovery to connection refusal, port contention, server readiness or an undiagnosed early exit. Installation, authentication, version and cleanup failures surface directly. Verify the live server and recovery clients are major 17.

The tooltip sampler could exhaust its samples before hover. It now observes three visible frames. The responsive loop previously retained expanded state across widths. Exercising both states exposed an ambiguous row-center click at 768 px in Chromium. Use named expand and collapse controls for geometry checks. M2.2 retains direct row click tests.

**Governance.** The main protection snapshot required PRs and conversation resolution and disabled force pushes. Required approvals were zero, administrator enforcement was off and required status checks were unset. No additional branch rules were returned. The operator must enforce review and exact-SHA release evidence. Settings were left unchanged. Dependabot continues to propose updates without triggering this workflow.

### Local validation of the CI changes

On macOS ARM64 with Node 24.24.0, npm 11.21.3, PostgreSQL 17.12 and Playwright 1.66.0, using synthetic data only:

- `npm ci --offline --no-audit`, `npm run lint`, `npm run typecheck`, `npm test` (7 Node and 75 Vitest), `npm run build` and `npm audit --audit-level=high --registry=https://registry.npmjs.org` passed. The registry reported zero vulnerabilities. Existing npm install-script notices and Vite chunk-size advisories remain.
- `npm run test:db` passed all 34 tests. `npm run test:backup` passed with embedded PostgreSQL and again with `UG_PG_BIN` pointing to local PostgreSQL 17 tools. Dummy pg_ctl failures verified shutdown after a failed start and retention of the data directory on failed shutdown.
- `npm run test:smoke` passed both engines. After the tablet correction, four targeted layout cases passed. A clean `CI=true NODE_OPTIONS=--trace-deprecation UG_CAPTURE_V21=1 npm run test:e2e` passed 43 Chromium and 43 WebKit tests in 4.4 minutes without pg concurrency warnings. The process exit-hook notice remains visible. No disposable cluster directories remained in the test temp directory. Reviewed expanded synthetic screenshots at 320, 768 and 1440 px. Long terms wrapped within the card and table and controls remained separate.
- actionlint 1.7.12 passed with the verified Ubuntu 26.04 label supplied to the local linter. Checked YAML triggers, targets, pins, permissions, shell syntax and rejection of mismatched SHA, native target and runner architecture. PowerShell fixtures exercised Windows tool discovery with default, changed-major, absent and incomplete installations. The macOS archive matched its digest. All three recovery clients reported 17.12 under ARM64 and translated x64.
- `git diff --check` and changed local document links passed. PowerShell simulation and translated binaries cannot qualify native Windows or Intel. Hosted images, fresh network installs and CodeQL execution for these changes remain unverified. No Actions workflow was initiated.

## V2.1.1 P1 production hotfix (`hotfix/v2.1.1-p1`)

Branched locally from released V2.1.0 (`91f1b8602f517e560462cd818d2edbc1474ced0e`) to resolve confirmed P1 defects **A01–A04** (including Astra's independent review remediations on `987a0bce`, `2c8fae38`, `70f4b1c5`, and `f1408a0a` for **R1** cross-session operation lifecycle & credential binding, **R2** complete conflict inspection & notes-only approval invalidation, **R3** standalone/reordered E2E isolation, **R4** recovery after transient token refresh failure, and **R5** administrator membership denial cleanup) and incorporate the approved PR #19, PR #20, and PR #21 stability backports without V2.2 features, Turnstile, dependency changes, runtime pin changes, or database migrations. The non-blocking quadratic conflict-scan optimization observed in `src/domain/importBatch.ts` is explicitly deferred to the future performance backlog.

### R4 root cause and remediation (following Astra review of `70f4b1c5`)

- **Root cause:** In `src/api.ts`, `resolveBoundBearer()` collapsed every `!token` lookup from `client.auth.getSession()` into `StaleSessionError` without inspecting `res.error`. When a same-user token refresh encountered a temporary auth service outage (`HTTP 503` / `AuthRetryableFetchError`), GoTrue preserved the in-memory session and refresh token, `isAuthSessionActive(binding)` remained true, and `resolveBoundBearer()` threw `StaleSessionError` — causing `Editor.tsx`, `CategoriesDialog.tsx`, `Management.tsx`, `Workspace.tsx`, and `TerminologyAuditPage.tsx` to return early before clearing `busy`/`loading` or rendering a recoverable error (and causing `runChunkedImport` / `runChunkedMerge` to return `status: 'disposed'` instead of `status: 'failed'`). Simultaneously, `adminCall()` had a separate `getSession()` branch that dispatched `access-denied` even on retryable auth lookup failures.
- **Remediation:** Added `AuthUnavailableError`, `isAuthUnavailableError`, and `isRetryableAuthLookupError` in `src/api.ts`; updated `resolveBoundBearer()` (now shared by `callRpc()` and `adminCall()`) to preserve strict R1 `StaleSessionError` rejection on ownership loss / user mismatch, throw recoverable `AuthUnavailableError` without dispatching `access-denied` or sending unverified wire calls when `isAuthSessionActive(binding)` is still true and `getSession()` returns a retryable auth lookup error (`AuthRetryableFetchError`, `AuthUnknownError`, `AuthInvalidTokenResponseError`, `AuthRefreshDiscardedError`, status `0`, or status `>= 500`) or throws unexpectedly, and dispatch `access-denied` + `AdminApiError(401)` only on non-retryable session expiration/revocation. Updated `Editor.tsx`, `CategoriesDialog.tsx`, `Management.tsx`, `Workspace.tsx` (`LanguageDialog`), and `TerminologyAuditPage.tsx` (`loadBatchDetails`) to clear busy/loading states before any `isStaleSessionError` return whenever the mounted session is still active.

### R5 root cause and remediation (following Astra review of `f1408a0a` and read-only revalidation follow-up on `5a6bd020`)

- **Root cause (direct membership denial on `f1408a0a`):** Both the hosted Edge Function (`supabase/functions/admin-users/index.ts:167,187,222`) and local handler (`tests/admin-runtime.mjs:98,115`) distinguish definitive membership withdrawal (`HTTP 403` `"Access denied. Membership is inactive."` / `"Authorized member account required."`) from scoped/role refusal (`HTTP 403` `"Administrator permission required."`), while `src/api.ts`'s `adminCall()` only dispatched `access-denied` on `HTTP 401`. Consequently, an inactive-membership `403` on the Users page surfaced only as an inline form error while keeping the loaded user directory, edit dialog, and Save control mounted. Separately, PostgreSQL's admin audit RPCs (`glossary_admin_audit_*` and `glossary_admin_access_audit_v2`) raise `42501` `"Administrator permission required"` for both admin-role downgrade and membership withdrawal.
- **Root cause (residual unconfirmed admin view during delayed/unavailable revalidation on `5a6bd020`):** Empirical verification on unmodified `5a6bd020` showed that while direct `Users` inactive-membership `403` cleared immediately even when `glossary_me` returned `503`, an `"Administrator permission required"` `403` followed by a held or `503` `glossary_me` revalidation kept previously loaded `Users` directory/dialogs, `Terminology Log`, and `Administrator Log` rows visible and active indefinitely because `loadProfile(true)` ran silently without gating the view or scheduling bounded retries.
- **Remediation:**
  - Added explicit `isAdminMembershipDenialMessage()` in `src/api.ts` so `adminCall()` dispatches `access-denied` immediately on active-session `HTTP 403` `"Access denied. Membership is inactive."` or `"Authorized member account required."` (synchronously advancing `authSessionEpoch`, clearing `user`/`profile`, unmounting `UsersPage`/dialogs/`PasswordChangeGate`, and blocking obsolete delayed responses from repopulating cleared state), while never triggering logout on obsolete sessions (`!isAuthSessionActive(binding)`), scoped denials, or arbitrary unrecognized `403` responses.
  - Added `'Administrator permission required'` to `isScopedRbacDenialMessage()` and `explain()` in `src/api.ts`, and dispatched a `profile-refresh` event on active-session `'Administrator permission required'` `403` responses across both `adminCall()` and admin audit RPCs.
  - Added explicit `AdminRevalidationState` (`'idle' | 'pending' | 'failed'`) in `src/main.tsx` and `DialogSuspended` context in `src/Editor.tsx`. While administrator revalidation is unconfirmed (`pending` or `failed`), the app hides the Admin navigation and suspends the active admin route inside an invariant `<div hidden inert>` wrapper (closing any open top-layer `<dialog>` via `dialog.close()` without unmounting React state or losing unsaved drafts) while rendering a `"Verifying administrator access"` or `"Administrator access verification paused"` card with `"Retry verification"` and `"Return to Glossary"` controls.
  - Added bounded automatic revalidation retries (`[2000, 5000, 15000]` ms — maximum 3 automatic scheduled retries, cleared on offline, session change, or unmount to avoid uncontrolled request loops) plus automatic recovery on `online`, `focus`, and `visibilitychange` (with a 1-second focus cooldown) and manual `"Retry verification"`. Confirmed active-admin revalidation restores the hidden view and open modal drafts verbatim; confirmed role downgrade clears admin views and displays `"Administrator access required"` without logout; confirmed membership withdrawal signs out immediately via `glossary_me` (`42501 / Membership required`); temporary `503` or auth-refresh (`AuthUnavailableError`) outages preserve the legitimate session and drafts.

### Local Definition of Done results (macOS ARM64, Node 24.24.0 / npm 11.21.3, synthetic data)

- **Pre-fix R5 reproduction on unmodified `f1408a0a`:** Astra's `membership.spec.mjs` failed all `4/4` inactive-membership cases (`ordinary` and `recovered` across Chromium & WebKit: `denials: 0, signedOut: false, dialog: true, saveEnabled: true`, previous directory still visible after Cancel) while passing `4/4` `scoped` and `superseded` controls.
- **Pre-fix R5 follow-up reproduction on unmodified `5a6bd020`:** Empirical probes across Chromium & WebKit (`8/8` cases covering `Users` downgrade + held/`503` `glossary_me`, `Users` active-admin scoped `403` + `503`, `Terminology Log` withdrawal + held/`503`, and `Administrator Log` downgrade + `503`) confirmed that previously loaded admin directories, edit dialogs, and audit rows remained visible while profile revalidation was pending or failing (while direct `Users` inactive-membership `403` already cleared immediately).
- **Negative controls:**
  - Removing `adminCall`'s `403` membership-denial and role-downgrade cleanup in `src/api.ts` (then restoring byte-for-byte) caused both original permanent R5 E2E suites to fail deterministically in Chromium (`R5 (admin membership`: timed out waiting for `Sign in`; `R5 (denial classification`: edit dialog remained mounted on PostgreSQL role downgrade).
  - Temporarily forcing `const suspendAdminRoute = false` in `src/main.tsx` (then restoring byte-for-byte) caused both permanent R5 revalidation E2E suites to fail deterministically in Chromium (`2/2` failed waiting for `"Verifying administrator access"`).
- `npm ci --offline --no-audit --no-fund`: passed (`213` packages, zero lockfile changes).
- `npm run lint` and `npm run typecheck`: passed with `0` errors and `0` warnings.
- `npm test`: passed `91/91` (`7/7` Node starter tests + `84/84` Vitest unit tests across `13` files, including R4/R5 `explain()` error-classification checks in `tests/unit/errors.test.ts`, R1/R2/R4/A01 batch/conflict/auth-unavailability tests in `tests/unit/m23-merge-and-hierarchy.test.ts`, and PR #20 native zlib archive checks in `tests/unit/rev2.test.ts`).
- `npm run build`: passed cleanly (`vite build`, `492 ms`, zero TypeScript errors).
- Astra API boundary probes (`wire.mjs` + `matrix.mjs`): passed `34/34` ownership/bearer checks and `44/44` lookup-classification checks.
- `npm run test:db`: passed `34/34` PostgreSQL 17.12 integration tests.
- `PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup`: passed `1/1` logical dump/restore verification.
- `CI=true npm run test:smoke`: passed `2/2` (`25.9 s`, Chromium & WebKit, zero retries).
- Astra independent probes re-executed against the final frozen R5 follow-up build (Chromium & WebKit, zero retries): `membership.spec.mjs` + `independent.spec.mjs` + `boundary.spec.mjs` passed `30/30` (`52.4 s`, including all `8/8` DB-backed admin membership cases, `18/18` independent admin/editor/SDK/A01 cases, and `4/4` Stop/lost-ack merge outage cases); `refresh.spec.mjs` + `partial.spec.mjs` + `adverse.spec.mjs` passed `20/20` (`51.2 s`); `focused.spec.mjs` passed `8/8` (`21.1 s`).
- Standalone R5 revalidation isolation (promoted permanent tests run individually across Chromium & WebKit, zero retries): `Users & active-admin recovery` passed `2/2` (`16.2 s`); `Terminology Log & Administrator Log` passed `2/2` (`15.2 s`). Reversed-order execution of all `15` hotfix tests (`R5 revalidation → R5 → R4 → R2 → R1 → A04 → A03 → A02 → A01`, zero retries): passed `30/30` (`2.2 m`) across Chromium & WebKit.
- `CI=true npx playwright test --retries=0`: passed `116/116` (`9.3 m`) across Chromium (`58/58`) and WebKit (`58/58`) with zero retries, including all A01–A04, R1–R5, and R5 revalidation scenarios, V2.0.1 mandatory password-change/fallback flows, and all backported PR #19/#20/#21 scenarios (7 backported files verified byte-identical).
- Visual inspection (sanitized screenshots captured outside the repository with settled transitions): verified R5 and R5 follow-up states across `1280×900` Light (`"Verifying administrator access"` pending card hiding Users directory/dialog and Admin nav, plus immediate post-withdrawal `Sign in` screen), `768×1024` Dark (`"Administrator access verification paused"` card with centered `"Retry verification"` and `"Return to Glossary"` hiding `Terminology Log`, plus non-logout role-downgrade `"Administrator access required"` card), and `390×844` Dark (narrow `"Administrator access verification paused"` alert with wrapped heading and side-by-side actions, plus scoped `403` `Edit user` dialog), all with zero horizontal overflow (`scrollWidth <= innerWidth`).
- Remaining unverified gates: independent Astra review of this R5 follow-up candidate, four-platform hosted CI release qualification, native Windows/Intel execution, hosted Supabase Auth/Edge verification, staging verification, and production cutover. No GitHub Actions workflow was triggered, and no push, merge, tag, or deployment was performed.
