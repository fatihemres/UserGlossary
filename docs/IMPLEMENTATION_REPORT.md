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

Branched locally from released V2.1.0 (`91f1b8602f517e560462cd818d2edbc1474ced0e`) to resolve confirmed P1 defects **A01–A04** (including Astra's independent review remediations on `987a0bce`, `2c8fae38`, `70f4b1c5`, `f1408a0a`, and `5a6bd020` for **R1–R5** and R5 revalidation gating, plus the two hosted CI qualification defects confirmed in run `52525098860` on `2aba8e97`) and incorporate the approved PR #19, PR #20, and PR #21 stability backports without V2.2 features, Turnstile, dependency changes, runtime pin changes, workflow changes, or database migrations.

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

### Hosted CI qualification run `52525098860` (`2aba8e97`) root causes and remediation

Hosted Release Qualification run [52525098860](https://github.com/fatihemres/UserGlossary/actions/runs/52525098860) passed `CodeQL (JS and TS)`, `npm audit`, unit tests, PostgreSQL integration, backup/restore, and `458/464` hosted E2E executions, surfacing two application root causes across the 6 failures:

1. **Quadratic conflict-scan stall (`m23-import-export.spec.mjs:311` across Chromium on all four native platforms and `:374` on macOS Intel WebKit):**
   - **Root cause:** `computeCreateConflicts`, `computeMergeConflicts`, and `reconcileRemainingMergeItems` in `src/domain/importBatch.ts`, plus Pass 2 of `planCustomerMerge` in `src/domain/customerMerge.ts`, scanned a flat `simulated: Term[]` array inside per-row loops (`assess(simulated, term)` and `items.find(...)`), performing `O((M + N) * N)` iterations (~2.42M iterations / ~4.84M ICU `toLocaleLowerCase` calls at 2,200 rows). Locally on Apple Silicon, Chromium took `3,123 ms` for preview (`6,409 ms` at 2× CPU throttle — reproducing the `>5,000 ms` `"Working…"` timeout), `3,181 ms` on submit, `3,205 ms` on first resume, and `3,567 ms` on second resume (`14.0 s` total); WebKit took `677–815 ms` per phase locally and exceeded `5,000 ms` during `reconcileRemainingTerms` on slower macOS Intel.
   - **Remediation:** Indexed active entries in `src/domain/importBatch.ts` (`conflictBucketKey` / `buildConflictIndex` / `getConflictBucket`) and `src/domain/customerMerge.ts` by `(accountId, sourceLocale, targetLocale, source.normalize('NFC').trim().toLocaleLowerCase(sourceLocale))` and replaced `items.find(...)` with `Map` lookups (`updatesById`), reducing all four paths from `O((M + N) * N)` to `O(M + N)` while preserving bit-for-bit identical conflict items, alternatives, fingerprints, Turkish locale folding, NFC normalization, cross-scope rules, and Part of Speech semantics.
   - **Measured scalability (Node `v24.24.0`, before → after):**
     - `computeCreateConflicts`: `250`: `5.0 → 0.2 ms`; `550`: `25.4 → 0.2 ms`; `1,100`: `105.4 → 0.4 ms`; `2,200`: `339.3 → 1.0 ms` (`339×` faster).
     - `reconcileRemainingTerms` (500 saved): `250`: `4.2 → 0.5 ms`; `550`: `22.5 → 0.7 ms`; `1,100`: `67.3 → 1.4 ms`; `2,200`: `332.3 → 5.1 ms` (`65×` faster).
     - `planCustomerMerge` / `computeMergeConflicts` / `reconcileRemainingMergeItems` at `2,200` rows: `292.3 → 3.8 ms`, `288.8 → 2.1 ms`, `288.6 → 5.3 ms`.
     - **Browser timings at 2,200 rows:** Chromium 1× preview `3,123 → 43 ms` (`72.6×`), submit `3,181 → 96 ms`, resume1 `3,205 → 205 ms`, resume2 `3,567 → 824 ms` (2× CPU preview `6,409 → 67 ms`, `0` timeouts); WebKit preview `677 → 34 ms`, resume1 `815 → 113 ms`.

2. **Cross-account `Add term` post-offline sync race (`app.spec.mjs:786` on macOS Intel WebKit):**
   - **Root cause:** After `offline → online`, `Workspace.tsx` restores `online = true` while keeping `stale = true` (`changed = false`) until the `250 ms` `check()` revision sync finishes, rendering `SyncNotice` (`"View may be out of date. Waiting to sync. Refresh to retry."`) at the top of `<Dialog>`. In `Editor.tsx`, `destinationStale` checked `workspaceChanged || !online` when `usingCurrent === true`, but only checked `remoteRevisionDrifted` when `usingCurrent === false` (cross-account destination such as `Beta Labs`). Consequently, `Add term` enabled prematurely before post-offline revision verification completed and while `SyncNotice` was still mounted; when `check()` cleared `stale = false` 250 ms later, removing `<p role="alert">` shifted the centered dialog's `Add term` button upward by `28.5 px` (moving its pre-shift center off the button onto `<dialog>` padding), silently dropping the click (matching the hosted failure screenshot with checked review box, enabled `Add term`, and zero alerts) and risking stale cross-account writes if remote edits occurred while offline.
   - **Remediation:** Passed `syncPending={stale && !changed}` and `observeRevision` from `src/Workspace.tsx` to `src/Editor.tsx`, included `syncPending` in cross-account `destinationStale` (`remoteRevisionDrifted || syncPending`), and reconciled pending sync state when a fresh server revision is observed via `recoverLatestSnapshot` or `switchAccount`. `Add term` now stays disabled during post-offline revision verification and enables atomically in the same React commit that clears `SyncNotice`, while preserving `Follow-up #4` cross-account recovery when `Account A` behind the modal has `changed === true`.

### Local Definition of Done results (macOS ARM64, Node 24.24.0 / npm 11.21.3, synthetic data)

- **Pre-fix reproductions:**
  - `2,200`-row import on unmodified `2aba8e97`: Chromium 1× preview `3,123 ms` (`14.0 s` full test); Chromium 2× CPU preview `6,409 ms` (timed out at 5s deadline, reproducing all four native CI platforms).
  - Cross-account `Add term` offline→online on unmodified `2aba8e97`: confirmed `enabledWhileStale = true` while `"View may be out of date. Waiting to sync. Refresh to retry."` was displayed, with `28.5 px` vertical button jump (`y = 881.4 → 852.8` in WebKit) moving old center onto `<dialog>` padding.
- **Negative controls:**
  - Disabling `syncPending` in `src/Editor.tsx` (then restoring byte-for-byte with empty `diff -u`) caused the new permanent cross-account post-offline E2E test to fail deterministically in Chromium (`1/1` failed: `Expected: disabled, Received: enabled` while `"Waiting to sync"` alert was visible).
  - Prior R5 (`src/api.ts`) and R5 follow-up (`src/main.tsx`) negative controls remain covered in permanent tests.
- `npm ci --offline --no-audit --no-fund`: passed (`213` packages, zero lockfile changes).
- `npm run lint` and `npm run typecheck`: passed with `0` errors and `0` warnings.
- `npm test`: passed `92/92` (`7/7` Node starter tests + `85/85` Vitest unit tests across `13` files, including Turkish locale folding, NFC, cross-scope equivalence, and 2,200-row create/merge/reconcile regression coverage in `tests/unit/m23-merge-and-hierarchy.test.ts`).
- `npm run build`: passed cleanly (`vite build`, `464 ms`, zero TypeScript errors).
- Astra API boundary probes (`wire.mjs` + `matrix.mjs`): passed `34/34` ownership/bearer checks and `44/44` lookup-classification checks.
- `npm run test:db`: passed `34/34` PostgreSQL 17.12 integration tests.
- `PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup`: passed `1/1` logical dump/restore verification.
- `CI=true npm run test:smoke`: passed `2/2` (`13.7 s`, Chromium & WebKit, zero retries).
- **Focused stress repetitions (`--repeat-each=5 --retries=0`, Chromium & WebKit):**
  - `m23-import-export.spec.mjs` 2,200-row import: passed `10/10` (`34.0 s` total; `~1.7 s` per run in Chromium).
  - `app.spec.mjs` `M3C-01` cross-account Add term offline→online: passed `10/10` (`32.3 s` total).
  - `v211-p1-hotfix.spec.mjs` cross-account post-offline sync guard & offline drift: passed `10/10` (`29.0 s` total).
- Astra independent probes re-executed against the final frozen build (Chromium & WebKit, zero retries): `membership.spec.mjs` + `independent.spec.mjs` + `boundary.spec.mjs` passed `30/30` (`27.9 s`); `refresh.spec.mjs` + `partial.spec.mjs` + `adverse.spec.mjs` passed `20/20` (`34.2 s`); `focused.spec.mjs` passed `8/8` (`14.5 s`).
- Reversed-order execution of all `16` hotfix tests (`CI qualification fix → R5 revalidation → R5 → R4 → R2 → R1 → A04 → A03 → A02 → A01`, zero retries): passed `32/32` (`1.1 m`) across Chromium & WebKit.
- `CI=true npx playwright test --retries=0`: passed `118/118` (`4.0 m`) across Chromium (`59/59`) and WebKit (`59/59`) with zero retries, including all A01–A04, R1–R5, R5 revalidation, CI qualification fixes, V2.0.1 mandatory password-change/fallback flows, and all backported PR #19/#20/#21 scenarios (all 7 backported files verified byte-identical).
- Visual inspection (sanitized screenshots captured outside the repository with settled transitions): verified desktop `1280×900` Light (`2,200`-row `Import terms` preview settled cleanly), tablet `768×1024` Dark (cross-account `Add term` during `syncPending` with Turkish/Arabic RTL draft preserved, `"Refresh & review latest"` visible, and `Add term` disabled), and narrow `390×844` Dark (settled `Add term` after sync cleared with zero alerts), all with zero horizontal overflow (`scrollWidth <= innerWidth`).
- Remaining unverified gates: independent review of this new local candidate, owner-authorized re-push and hosted four-platform Release Qualification re-run (`windows-2025`, `ubuntu-26.04`, `macos-26` ARM, `macos-26-intel`, `npm audit`, CodeQL), native branded browser/PWA checks, staging qualification, and production cutover. No push, merge, tag, deployment, or Actions dispatch was performed.

## V2.1.1 import completion ordering

### Windows failure and reproduction

[Run 52556997482](https://github.com/fatihemres/UserGlossary/actions/runs/52556997482) tested `0b64882e6b6ee508c325dd8bf82289523745d864`. [Windows job 162613993802](https://github.com/fatihemres/UserGlossary/actions/runs/52556997482/job/162613993802) passed 117/118 E2E tests. Chromium failed at `tests/e2e/v211-p1-hotfix.spec.mjs:2421`. Windows WebKit, both macOS jobs, Ubuntu, CodeQL and npm audit passed. Artifact `18161805079` contained four screenshots. The fourth showed LostAck Recovery at batch 1 of 2 with zero acknowledged rows and Stop available. There was no per-query trace. The hosted evidence cannot distinguish a slow commit from late response delivery.

The old test started its five-second UI assertion immediately after Confirm. The synthetic transport awaited the real PostgreSQL write before sending HTTP 200. Only then could the fetch wrapper replace that response with 502. The running state in `src/domain/importBatch.ts` persists until submission settles. Local probes timestamped SQL dispatch, autocommit completion, response delivery, a DOM mutation observer and the assertion in isolated test copies. The following times are elapsed milliseconds from the start of the SQL path. Browser times reflect receipt of console events in the test process.

| Baseline control | Assertion failed | Commit returned | 502 created | Interrupted visible |
| --- | ---: | ---: | ---: | ---: |
| Chromium, 5.5 s PostgreSQL delay | 5008 | 5588 | 5589 | 5591 |
| WebKit, 5.5 s PostgreSQL delay | 5008 | 5591 | 5592 | 5594 |
| Chromium at 4× CPU slowdown, 5.5 s post-commit delay | 5006 | 64 | 5567 | 5572 |

In each case the observer saw the interruption after the assertion failed. PostgreSQL held 250 distinct rows, 250 history records by the initiating user and zero by the second user. The same timing defect reproduced in Chromium by delaying release of A04 batch 1, M2.3 batch 2 on Stop and M2.3 batch 3 after commit. These are test synchronization defects. No application state failure was observed. Pre-commit 502 stubs and small stale-revision refusals do not perform the 250-row commit.

### Correction

- `tests/e2e/harness.mjs` subscribes to the batch POST's `requestfinished` event before triggering it and verifies the response status. The operation uses the existing 30-second import completion budget. UI assertions retain their five-second deadline.
- `tests/e2e/v211-p1-hotfix.spec.mjs` holds the successful response before the SDK consumes it. R4 checks running progress and the independent database state, releases a 502, asserts zero acknowledged rows, then checks a failed refresh wrote nothing. Explicit Resume must submit only source 251 after the first 250. A04 waits for the stopped batch to finish before checking its UI.
- `tests/e2e/m23-import-export.spec.mjs` synchronizes on the second batch's 200 and the third batch's 502. It verifies 2, 3 and 9 requests and 500, 750 and 2,200 active rows, distinct source/target pairs and history records respectively. The cross-batch alternative remains in the full fixture.
- No application, migration, package, browser configuration, workflow, retry or fixture-size changes. Import indexing, session binding and the cross-account save guard are unchanged.

### Local verification on macOS ARM64

Antigravity's local Node.js 24.24.0 and npm 11.21.3 were verified by executable path and version before installation. PostgreSQL server and clients were 17.12. Playwright was 1.66.0. Only synthetic data and loopback endpoints were used. No retries.

| Command or experiment | Result |
| --- | --- |
| `npm ci --offline --no-audit --no-fund` | 213 packages, lockfile unchanged. npm flagged two install scripts for review. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed. Vite reported its existing large-chunk warning. |
| `npm run test` | 7/7 Node and 85/85 Vitest |
| `npm run test:db`, `npm run test:backup` | 34/34 integrations and 1/1 custom and SQL restore drill |
| `CI=true npm run test:smoke` | 2/2 with browser, console and network checks |
| Delayed response controls | 6/6 across both engines with the 5.5 s A04 and M2.3 Stop gates and R4 post-commit delay |
| Delayed query and acknowledgment controls | 4/4 across both engines with `pg_sleep(5.5)` before R4's batch and a 5.5 s delay after the M2.3 ambiguous commit |
| Missing delivery control | A disposable Chromium probe withheld the 502. The interruption assertion failed at 5,000 ms as required. |

The focused run used a separate preview port and byte-checked copies of the three changed test files. `npm run test:e2e -- --repeat-each=5 --retries=0 -g 'R4 \(create|A04 \(251|large multi-batch'` passed 30/30 in 1.8 minutes. `CI=true npm run test:e2e` in the working checkout passed 118/118 in 4.2 minutes, 59 per engine including all 16 hotfix tests per engine. The 2,200-row import and cross-account Add term cases passed on both engines.

R4 used Chromium CDP at 4× CPU slowdown in both delay experiments. WebKit ran at native speed. The corrected cases rendered interruption 2–15 ms after 502 creation. An initial temporary trace hook targeted the wrong block and raised a reference error. A concurrent preview hit Vite's project lock. Both were isolated to diagnostics. The counts above use the corrected hook in a separate preview root.

Visual inspection covered the desktop import preview, the interrupted dialog in both engines, light desktop and 390 px views, a dark 820 px tablet view, Arabic targets and offline controls. The inspected layouts fit their viewports. Both recovery actions remained readable. No UI assets changed.

Native Windows was unavailable locally. Independent review, owner-authorized publication and fresh six-check hosted qualification on the exact commit remain open. No staging or production checks were performed.

## V2.1.1 workspace and export synchronization

### Evidence and classification

[Qualification 52569492992](https://github.com/fatihemres/UserGlossary/actions/runs/52569492992) tested `d7852d1e77a2f200a55f9cc32a79615c8cf5cdcb`. Windows, both macOS jobs, CodeQL and npm audit passed. The [Ubuntu job](https://github.com/fatihemres/UserGlossary/actions/runs/52569492992/job/162657561853) passed 117/118 E2E cases. Chromium timed out at `app.spec.mjs:127` in the shared helper's Source lookup at `harness.mjs:313`. The only screenshot in artifact `18165332522` showed Other, All products, en-US → ar-SA, zero terms, auto-sync on and no editor. It did not include an event trace.

Local instrumentation replayed the complete create, revision, conflict, export, account and language sequence. With 4× Chromium CPU throttling, a fixed 25 ms write delay and 450 ms snapshot delay passed 4/4. Aligning the successful language write with two animation frames from submission and delaying the Arabic snapshot 250 ms reproduced the hosted timeout and screenshot in one of five trials.

| Local baseline event | Milliseconds from observation start |
| --- | ---: |
| Apply submitted | 158 |
| Playwright checked Add term while the language dialog was open | Between 158 and 193 |
| Dialog closed and sync disabled Add term | 193 |
| Chromium dispatched pointer down and up on the disabled button. No click event fired | 199 |
| Arabic snapshot active and controls enabled, with no editor open | 446 |

`Workspace.tsx` saves the language pair asynchronously before `load` closes the dialog and disables editing. The successful read updates the scope and re-enables controls. Playwright could complete its actionability check against the button behind the modal, then dispatch the pointer input during the disabled interval. Waiting longer for Source would never open the editor. This is a reproduced test ordering defect. The precise event order in the hosted process remains unknown.

The wider campaign found a second defect in the offline controls case in `release.spec.mjs`. With a 400 ms delay before the export query, the test's direct database write could precede that query. The snapshot already contained the change, so the expected stale-export warning never appeared. This failed in both engines on the parent. Both findings concern test synchronization. The observed application behavior was consistent with the current scope and revision rules.

### Shared helpers and adjacent review

- `expectWorkspaceReady` checks dialog dismissal and the rendered sync status. `selectScope` also verifies the committed selection. `applyLanguagePair` requires the intended pair, including when both scopes are empty. Invalid-locale tests keep their error assertions.
- `create` requires the named Add dialog and waits for the refreshed workspace after submission. Account and product creation verify the newly selected name. The original sequence checks that the Arabic target is editable before entering the term. Successful saves and archives keep their existing row, revision, conflict and scope assertions.
- A new regression holds the Arabic snapshot while Add term and the language selector must remain disabled. Releasing it allows one creation. The database must contain exactly the expected en-US → ar-SA term. The gate releases in a finally block.
- The offline controls case checks that Escape closed the editor before disconnecting. The competing update now follows the visible Export glossary dialog, which depends on the completed export read.
- Reviewed authentication entry points, cross-account drafts, refresh and stale rejection, navigation, keyboard focus, tooltip Escape ownership, heartbeat timers, import Stop and Resume and lost-acknowledgment reconciliation. Kept explicit adverse ordering and existing barriers in those tests. Sign-in helpers still allow callers to inspect denial, loading and mandatory password changes.
- No changes to application resources, dependencies, workflow jobs, timeouts, retries or existing fixtures. Synthetic delays and trace observers were confined to disposable diagnostic copies.

### Verification protocol

macOS ARM64, Node.js 24.24.0, npm 11.21.3, PostgreSQL 17.12 and Playwright 1.66.0. All checks used synthetic data, disposable databases and local preview servers. Existing deadlines and zero retries applied in both engines.

1. Run `npm ci --offline --no-audit --no-fund`, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, `npm run test:db`, `npm run test:backup`, `CI=true npm run test:smoke` and `CI=true npm run test:e2e`. Use loopback configuration for builds.
2. Replay `npm run test:e2e -- --retries=0 -g 'create, revise' --repeat-each=5` in the instrumented copy. Record native pointer events, selected locale, dialog heading, disabled state, sync status and the Playwright action log. Chromium uses 4× CPU slowdown over CDP. WebKit uses native speed.
3. Run the transition matrix with 3× Chromium CPU slowdown and native WebKit. Delay the export query by 400 ms and hold responses after SQL by 240 ms for workspace snapshots, 110 ms for writes, 180 ms for revisions, 125 ms for batches, 60 ms for profile reads and 80 ms for records. The parent passed 32/34, failing only the stale-export test in both engines. Include the new held-snapshot case on the candidate.
4. Vary the order with 160 ms before writes and 80 ms before workspace reads. Delay responses by 85 ms for workspace reads, 30 ms for writes, 220 ms for revisions, 70 ms for batches, 80 ms for profiles, 110 ms for records and 310 ms for exports. Exercise concurrent sessions, archive and restore, categories, multilingual imports, permissions, late clipboard checks, export preparation, tooltips, snapshot isolation and admin revalidation.
5. Negative controls in isolated copies failed as intended in both engines, 8/8. Selecting el-GR failed the pair assertion. Suppressing one Add term click failed the editable Arabic target check. Withholding the snapshot failed the sync status check. Omitting the competing write failed the stale-export warning check. Each failure retained its 5,000 ms deadline.

### Local results and release limits

- The locked offline installation, lint, typecheck and build passed. Vite retained the existing large-chunk warning. Glossary tests passed 7/7, unit tests 85/85, database tests 34/34 and backup/restore 1/1.
- Browser smoke passed 2/2 and the complete E2E suite passed 120/120, 60 per engine. The additional Chromium import preview capture passed 1/1. Desktop, tablet and mobile screenshots covered light and dark views, RTL editing, invalid locale, empty and offline states. No clipping or overflow was visible in the reviewed captures.
- The frame-aligned replay passed 10/10 across both engines. Every recorded Add term pointer event began with the Arabic scope active and the button enabled. The first stress matrix passed 36/36, including the two stale-export cases and both held-snapshot cases. The second passed 24/24. The eight intentional failures above were separate from these positive runs.
- These results cover local macOS ARM64. Native Ubuntu, Windows and Intel macOS behavior remains unverified on this change. The hosted screenshot supports the local reproduction but cannot establish the hosted event order. No qualification run was dispatched.

## V2.1.2 UX and application version display

### Scope and design

Branched from released V2.1.1 (`616d30f5691ce7e733fc080a7efbdb69f54a42e4`, annotated tag `v2.1.1`) on isolated local branch `release/v2.1.2` (preserving initial version-display commit `11773a990d95d60d9c154ab1a537474d0f64210d`), keeping V2.2 development, `main`, `hotfix/v2.1.1-p1`, `v2.1.1`, `supabase/`, dependencies, and CI workflows unchanged.

- **Single centralized version source & subtle display (`package.json`, `vite.config.ts`, `src/domain/version.ts`, `src/main.tsx`, `src/style.css`):** `package.json` (`"version": "2.1.2"`) and matching root metadata in `package-lock.json` define the release version. `vite.config.ts` validates semantic version format and injects only the literal string via `define.__APP_VERSION__`. `v2.1.2` renders centered below the login card and inside a subtle bottom `<footer className="app-footer">` (`contentinfo`) across all authenticated views (`Glossary`, `Users`, `Terminology Log`, `Administrator Log`, password-change gate, and access-denied/status views).
- **Searchable Account selector (`src/AccountCombobox.tsx`, `src/Workspace.tsx`, `src/style.css`):** Replaces the Workspace Account `<select>` with an accessible searchable combobox opening directly below the Account field. Visible list height is capped to 10 rows (`max-height: 368px`, `36px` rows) with vertical scrolling and live search across all authorized accounts. Displays up to 5 most recently selected authorized accounts under `Recent` (MRU order) followed by remaining authorized accounts sorted alphabetically under `Other accounts` with zero duplicates. Supports `ArrowDown`/`ArrowUp`/`Enter`/`Escape`, trigger focus restoration, outside-click/Tab close, `+ Add account…` action for authorized managers, product reset to `All`, and existing workspace synchronization guards.
- **User-scoped recent account persistence (`src/domain/recentAccounts.ts`, `src/platform/storage.ts`, `src/Workspace.tsx`, `src/main.tsx`):** Stores only opaque lowercase UUIDs (max 5, zero customer names, zero glossary content, zero cookies) under `ug-recent-accounts:${userId}` in `localStorage`. Strictly guards writes with `isAuthSessionActive(session)` after confirmed server loads, prunes revoked/archived IDs on every workspace snapshot so unauthorized accounts are never displayed, isolates users on shared browsers, and removes the user's recent-accounts key immediately on membership withdrawal (`access-denied`).
- **Light/Dark-only Appearance (`src/domain/theme.ts`, `src/main.tsx`):** Removes `System` from `ThemePicker`, retains `Light` and `Dark` only, migrates an existing stored `system` preference to the current effective theme (`prefers-color-scheme: dark` → `dark`, otherwise `light`) and persists it to `ug-theme`, and persists explicit theme changes across reloads.

### Local verification on macOS ARM64

Pinned Node.js `v24.24.0`, npm `11.21.3`, PostgreSQL `17.12`, and Playwright `1.66.0` in an isolated worktree using synthetic fixtures and loopback endpoints only, zero retries.

| Command | Result |
| --- | --- |
| `npm ci --no-audit --prefer-offline` | Passed (213 packages, lockfile dependency tree unchanged) |
| `npm run lint` | Passed (`eslint .`, 0 errors/warnings) |
| `npm run typecheck` | Passed (`tsc --noEmit`) |
| `npm run test` | Passed: 7/7 Node glossary tests + 96/96 Vitest unit tests (16 files, including `version.test.ts`, `recentAccounts.test.ts`, `theme.test.ts`) |
| `npm run test:db` | Passed: 34/34 real PostgreSQL integration tests |
| `npm run test:backup` | Passed: 1/1 logical dump & restore drill |
| `npm run build` | Passed (`269 ms`; existing large-chunk Vite advisory unchanged) |
| `CI=true npm run test:smoke` | Passed: 2/2 (Chromium + WebKit, zero retries) |
| `CI=true npm run test:e2e` | Passed: 130/130 (65 per engine across Chromium & WebKit, zero retries, `4.3 m`, including `v212-app-version.spec.mjs` and `v212-account-selector-and-theme.spec.mjs`) |

### Visual inspection & limitations

- Initial visual inspection of the open Account dropdown screenshots caught a CSS specificity overlap between the `<Search />` icon and `"Search accounts…"` placeholder text (`input:not([type='checkbox']):not([type='radio'])` overriding `input.account-search-input` left padding). Fixed the selector specificity (`.account-search-wrap input[type='text'].account-search-input`), added a permanent geometry assertion (`searchIconRight <= searchTextStart - 4`) in `tests/e2e/v212-account-selector-and-theme.spec.mjs`, and re-inspected after-fix Chromium and WebKit screenshots across Light and Dark themes on desktop (`1360×900`), tablet (`820×900`), and mobile (`390×844`) — confirming crisp icon separation, 10-row bounded height, clean `Recent` / `Other accounts` grouping, `v2.1.2` login/footer placement, Light/Dark contrast, and zero clipping, overlap, or horizontal overflow (automated geometry also verified `320×640`).
- Local results cover macOS ARM64 Playwright Chromium and WebKit engines only. Native Windows 10/11 Chrome/Edge, native macOS Safari/Edge, interactive installed-PWA behavior, hosted four-platform Release Qualification (Ubuntu, Windows, macOS ARM64, macOS Intel, npm audit, CodeQL), independent Astra review, staging, and production remain open. No push, merge, tag, deployment, or GitHub Actions workflow was executed.

### V2.1.2 R1–R4 review remediation (on top of `95af97e7`)

Resolved all four independent Astra review requirements (`R1–R4`) on `release/v2.1.2` with parent `95af97e7b5c16b051cf2753dc3af9e6cbaae9564` preserved unchanged:

- **R1 (Normal-logout departing-user MRU cleanup — `src/main.tsx`):** Moved `clearRecentAccountIds(departingUserId)` into `logout()` (also applied to `fallbackToManualSignIn` and departing `prevUserId` transitions in `onAuthStateChange`), clearing only `ug-recent-accounts:${departingUserId}` on normal logout and membership denial while preserving `ug-theme` and other users' independent preferences.
- **R2 (All workspace snapshot adoption paths — `src/Workspace.tsx`):** Audited all `setData` / snapshot adoption call sites and added `isAuthSessionActive(session)` + `pruneRecentAccountIds(userId, authorizedIds)` inside `onAdoptSnapshot` (invoked by `"Refresh & review latest"` inside an open `Editor`), preserving all existing `editorSessionRef`, `dialogRef`, and `scopeRef` guards.
- **R3 (UI-driven theme selection in behavioral E2E tests — `tests/e2e/harness.mjs`, `tests/e2e/smoke.spec.mjs`, `tests/e2e/app.spec.mjs`, `tests/e2e/m22-term-form-and-accordion.spec.mjs`):** Removed the direct `document.documentElement.dataset.theme` fallback from `setThemeForTest` (`grep -rn "dataset.theme" tests/` returns 0 matches) and updated dialog dark-mode checks to select Light or Dark via the real `Theme` `<select>` before opening modals.
- **R4 (Exact account-name and UUID assertions — `tests/e2e/harness.mjs`, `tests/e2e/smoke.spec.mjs`, `tests/e2e/v212-account-selector-and-theme.spec.mjs`):** Restored exact `data-account-id` UUID checks and exact `.account-trigger-label` `.toHaveText(...)` assertions in `selectAccount()`, `create()`, and `smoke.spec.mjs`, and added a dedicated overlapping-account-name regression test (`Atlas<tag>`, `Atlas<tag> Core`, `Atlas<tag> Core Corp`, `Atlas<tag> Core Cloud`).
- **Focused combobox interaction tests & two Chromium UX fixes (`src/AccountCombobox.tsx`, `tests/e2e/v212-account-selector-and-theme.spec.mjs`):** Added permanent E2E coverage for scrolling to the last account beyond 10 rows, keyboard selection past row 10 (`ArrowDown` + `Enter`), `Tab` dismissal (both with and without the manager footer button), and outside-click dismissal. The keyboard-beyond-10-rows test reproduced and resolved two Chromium-only combobox defects: (1) scrolling options under a stationary pointer synthesized `mouseenter` and reset `activeIndex` (fixed via real pointer-coordinate tracking in `onMouseMove` + `lastPointerRef`), and (2) disabling the trigger button during async account reload dropped keyboard focus to `document.body` (fixed via `restoreFocusAfterLoadRef` restoring focus to the trigger when `disabled` transitions `true -> false` without stealing user-moved focus).

| R1–R4 validation command (Node `v24.24.0`, zero retries) | Result |
| --- | --- |
| `npm run lint` | Passed (`eslint .`, 0 errors/warnings) |
| `npm run typecheck` | Passed (`tsc --noEmit`) |
| `npm run test` | Passed: 7/7 Node + 96/96 Vitest (16 files) |
| `npm run test:db` | Passed: 34/34 PostgreSQL integration tests |
| `npm run test:backup` | Passed: 1/1 logical dump & restore drill |
| `npm run build` | Passed (`266 ms`, `dist/assets/index-CvBoQ8mz.js`) |
| `CI=true npm run test:smoke` | Passed: 2/2 (Chromium + WebKit, `12.1 s`, zero retries) |
| `CI=true npm run test:e2e` | Passed: 132/132 (66 per engine across Chromium & WebKit, `4.3 m`, zero retries) |

Approved V2.1.2 visual design, CSS, version display (`v2.1.2`), dependencies, migrations, Edge Functions, and CI workflows remain untouched. Native OS/branded browser, hosted 4-platform CI, and independent Astra review of R1–R4 remain open.

### V2.1.2 hosted CI test-synchronization fix (after run `53265435036`)

Hosted Release Qualification run `53265435036` on `6d6c46b866bf3da92e007546f78600ca45d6a08f` passed `CodeQL`, `npm audit`, `Ubuntu` (`132/132`), and `macOS Intel` (`132/132`), with two isolated test-synchronization failures (`526/528` E2E passed overall; zero application defects):

- **`tests/e2e/release.spec.mjs` (`two members sync` — Windows Chromium):** After waiting ~15 s for `page`'s real interval to discover `Portal`, `other`'s staggered 15 s heartbeat landed mid-`Promise.all(create)` and legitimately froze `other`'s open `Add term` dialog. Synchronized on `other`'s scheduled `glossary_revision` HTTP 200 completion, two animation frames, and `expectWorkspaceReady` on both tabs before opening the concurrent `Add term` dialogs.
- **`tests/e2e/shell.spec.mjs` (`static-only shell` — macOS ARM64 Chromium):** Replaced same-tab `page.goto('about:blank')` → immediate `page.goto(origin)` with closing the tab and reopening in a fresh `context.newPage()` (matching `restart()` and the user-facing *"close all tabs, then reopen"* contract), preserving active service-worker, cache-retirement, login-screen, and `privacy()` assertions.

| Validation command (Node `v24.24.0`, zero retries) | Result |
| --- | --- |
| Focused repetitions: `release.spec.mjs -g "two members sync" --repeat-each=3` | Passed `6/6` (3× Chromium, 3× WebKit) |
| Focused repetitions: `shell.spec.mjs:219` inside `--repeat-each=5` | Updated Test 1 passed `10/10` (5× Chromium, 5× WebKit; untouched Test 3 hit one `repeat1` late WebKit teardown fetch from prior Test 2 against shared `missing`) |
| `npm run lint`, `npm run typecheck` | Passed (0 errors/warnings) |
| `npm run test` | Passed: `7/7` Node + `96/96` Vitest (`16` files) |
| `npm run test:db`, `npm run test:backup` | Passed: `34/34` DB integrations, `1/1` backup/restore |
| `npm run build` | Passed (`271 ms`, byte-identical bundle `dist/assets/index-CvBoQ8mz.js`) |
| `CI=true npm run test:smoke` | Passed: `2/2` (`11.6 s`, Chromium + WebKit, zero retries) |
| `CI=true npm run test:e2e` | Passed: `132/132` (`66` per engine, `4.4 m`, zero retries) |

Zero changes to application code (`src/`, `shell-worker.js`), dependencies, workflows, timeouts, retries, or assertion strength. Native hosted four-platform re-qualification and focused Astra review remain open.

#### Follow-up shell-test isolation & controller-identity hardening (on top of `51d76cf9`)

Resolved Astra's two remaining `tests/e2e/shell.spec.mjs` review items without changing any application code, dependencies, workflows, timeouts, or retries:

1. **Separated PWA reopening from cache polling & verified exact controller identity:** Removed navigation inside `expect.poll` callbacks in both Test 1 (`static-only shell`) and `restart()` (Tests 2 & 3). Reopening now performs a single `goto(s.origin)` on a fresh tab, then verifies worker activation and exact controller object identity (`activeUrl`, `activeState: 'activated'`, `controllerUrl`, `controllerState: 'activated'`, and `controllerMatchesActive: controller === reg.active`) separately from cache retirement, login visibility, and `privacy()` checks. (Adding `controllerMatchesActive: true` also resolved a 1-in-60 WebKit race where `v1` and `v2` shared the `/sw.js` URL and `restart()` could otherwise proceed before `clients.claim()` transferred the controller from retiring `v1` to active `v2`.)
2. **Isolated shell scenarios & request tracking (WebKit missing-asset root cause):** Confirmed that the intermittent WebKit `missing = ["/assets/workbook.worker-v2-BjOFqiNz.js"]` failure in Test 3 came from a departing WebKit context from prior Test 2 (`current = v2`) issuing a late `v2` asset request against the shared loopback server after Test 3's `beforeEach` reset `current = v1` and `missing.length = 0`. Replaced the shared server/globals with a per-scenario isolated `startScenario` Playwright fixture giving each test its own ephemeral loopback port/`origin`, unique Vite build bundles, isolated `current`/`fault` state, and isolated `missing` array (torn down after `context`/`page` close via fixture LIFO), preserving strict `expect(s.missing).toEqual([])` across all three scenarios.

| Validation command (Node `v24.24.0`, zero retries) | Result |
| --- | --- |
| `CI=true npx playwright test tests/e2e/shell.spec.mjs --repeat-each=10 --retries=0` | Passed `60/60` (`30` Chromium + `30` WebKit, `2.7 m`, `0` missing-asset failures) |
| `npm run lint`, `npm run typecheck` | Passed (0 errors/warnings) |
| `npm run test` | Passed: `7/7` Node + `96/96` Vitest (`16` files) |
| `npm run test:db`, `npm run test:backup` | Passed: `34/34` DB integrations, `1/1` backup/restore |
| `npm run build` | Passed (byte-identical production bundle `dist/assets/index-CvBoQ8mz.js`) |
| `CI=true npm run test:smoke` | Passed: `2/2` (`13.1 s`, Chromium + WebKit; an initial smoke attempt hit a brief host Wi-Fi drop showing `"Offline. Reconnect to sign in."` in Chromium before reconnecting) |
| `CI=true npm run test:e2e` | Passed: `132/132` (`66` per engine, `4.4 m`, zero retries) |

## V2.1.3 XLSX import compatibility and hidden-sheet safety

Branched from released V2.1.2 (`6ed297e8ddaef1be57a41a53c44ed770b0aad1dd`, tag `v2.1.2`) on `release/v2.1.3` in an isolated worktree without modifying `src/domain/preview.ts` manual column mapping behavior, dependencies, SQL migrations, Edge Functions, CI workflows, or the separate security worktree:

1. **Unreferenced `[trash]/XXXX.dat` OPC tombstones (`src/formats/ooxml.ts`):**
   - **Root cause:** `checkedZip()` rejected valid Office Open XML workbooks containing unreferenced incremental-save trash tombstones (such as `[trash]/0000.dat`) with `"Workbook contains an unsafe or unsupported file ([trash]/0000.dat)..."`.
   - **Fix:** Added `inspectCheckedZip()` (wrapped by `checkedZip()`) that validates every `[trash]/...` entry through `unpack()` first (preserving the 16 MiB raw limit, 48 MiB expanded budget, 200-member cap, declared-size check, CRC32 check, and non-overlapping span check), allows only strict flat hex-numbered `/^\[trash\]\/[0-9a-f]{4,8}\.dat$/i` entries to be discarded before repacking, never copies discarded binary bytes into `safeFiles` or passes them to SheetJS (`X.read`), and fails closed if any `.rels` `Target` or `[Content_Types].xml` `Override PartName` references `[trash]` (including percent-, double-, XML-entity-encoded, or backslash variants), if `[Content_Types].xml` declares `<Default Extension="dat">` alongside `[trash]` entries, or if any other path under `[trash]/` (including `.xml`, `.rels`, `.bin`, or subdirectories) appears.
2. **SharePoint / Office `customXml` metadata compatibility & stripping (`src/formats/ooxml.ts`):**
   - **Root cause:** Microsoft 365 / SharePoint Excel workbooks include `customXml/item<N>.xml` containing the standard empty document-prolog marker `<?mso-contentType?><FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms">...`, which previously triggered `inspectXml`'s unconditional XML processing-instruction rejection.
   - **Fix:** Continued full XML inspection of every `customXml/*.xml` and `customXml/_rels/*.rels` part (preserving DOCTYPE/XXE, external relationship, `[trash]` reference, active/script/object tag, and binary-file rejection), permitted only the exact empty document-prolog `<?mso-contentType?>` marker strictly inside `customXml/item<N>.xml`, and stripped all `customXml/*` parts from `safeFiles` after inspection so unused Office metadata never enters the repacked archive or reaches SheetJS.
3. **Visible-worksheet selection & hidden-sheet safety (`src/formats/ooxml.ts`, `src/formats/excel.ts`):**
   - **Root cause:** `readValues()` selected `book.SheetNames[0]` whenever no sheet was named `"Glossary"`, silently importing a hidden/obsolete first worksheet instead of the visible target worksheet.
   - **Fix:** Parsed `<sheet name state>` visibility directly from `xl/workbook.xml` via `SaxesParser` (case-insensitive fail-closed: only omitted or `"visible"` counts as visible) and combined it fail-closed with SheetJS `book.Workbook?.Sheets` visibility metadata across both `.xlsx` and legacy `.xls`. Excludes `hidden` and `veryHidden` sheets from selection (even if named `"Glossary"`), rejects workbooks with zero visible data sheets (`"Workbook contains only hidden worksheets..."`), prefers a visible `"Glossary"` tab or otherwise the first visible non-`"Metadata"` data tab, reports skipped hidden sheet counts transparently in `grid.note`, preserves all raw column headers and cell values for existing manual column mapping (`src/domain/preview.ts` unchanged from `v2.1.2`), and keeps formula/error security validation enforced across all worksheets including hidden ones.
4. **Version bump:** Updated `package.json`, `package-lock.json`, and `tests/unit/version.test.ts` to `2.1.3`.

### V2.1.3 local validation evidence (Node `v24.24.0`, macOS ARM64, synthetic fixtures only, zero retries)

| Command or check | Result |
| --- | --- |
| `npm ci` (clean lockfile install in isolated `UserGlossary-v213` worktree) | Passed (`213` packages installed from existing lockfile) |
| `npm run lint` | Passed (`eslint .`, 0 errors/warnings) |
| `npm run typecheck` | Passed (`tsc --noEmit`) |
| `npm test` | Passed: `7/7` Node domain tests + `106/106` Vitest unit/security tests (`17` files, including `10/10` tests in `tests/unit/v213-xlsx-compat-and-security.test.ts`) |
| `npm run test:db` | Passed: `34/34` disposable PostgreSQL 17 integration tests |
| `npm run test:backup` | Passed: `1/1` logical `pg_dump` / `pg_restore` drill |
| `npm run build` | Passed (`dist/assets/index-*.js`, `dist/assets/workbook.worker-*.js`) |
| `npm run test:smoke` | Passed: `2/2` (Chromium + WebKit, zero retries) |
| `tests/e2e/v213-xlsx-import-compat.spec.mjs --retries=0` (with screenshot capture) | Passed: `2/2` (Chromium + WebKit); visually verified Light & Dark manual column-mapping previews across desktop (`1360×900`), tablet (`820×900`), and mobile (`390×844`) with zero clipping, overflow, or console/page errors |
| `npm run test:e2e -- --retries=0` | Passed: `134/134` (`67` per engine across Chromium & WebKit, zero retries) |

**Limitations & remaining gates:** Local validation covers Playwright Chromium and WebKit on macOS ARM64 using synthetic fixtures only. Independent Astra review, hosted four-platform Release Qualification (Ubuntu, Windows, macOS ARM64, macOS Intel, `npm audit`, CodeQL), native OS/branded-browser verification, staging deployment, and production deployment remain open. No push, tag, deployment, or CI dispatch was executed.
