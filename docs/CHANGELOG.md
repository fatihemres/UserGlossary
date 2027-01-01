# Changelog

## Unreleased — V2.1.2 (UX & release display improvements)

Branched from released V2.1.1 (`616d30f5691ce7e733fc080a7efbdb69f54a42e4`, tag `v2.1.1`) without V2.2 features, Turnstile, dependency changes, Edge Function changes or database migrations:

- **Single centralized release version source (`package.json` → `vite.config.ts` → `src/domain/version.ts`):** Updated `package.json` and matching `package-lock.json` root version to `2.1.2`, validated the semantic version string at Vite config load time, injected only the literal string via `__APP_VERSION__` (without bundling `package.json`), and exposed `APP_VERSION`, `APP_VERSION_LABEL` (`v2.1.2`), and `formatAppVersion()` in `src/domain/version.ts`.
- **Subtle, consistent version display across unauthenticated and authenticated views (`src/main.tsx`, `src/style.css`):** Displayed `v2.1.2` centered below the sign-in card (`.login-stack` / `.app-version-login`) and in a subtle shared bottom footer (`footer.app-footer`, `contentinfo` landmark) across all authenticated views (`Glossary`, `Users`, `Terminology Log`, `Administrator Log`, password-change gate, and status/access-denied views), preserving the existing top-header layout, Light/Dark theme contrast, and responsive behavior across `320px–1360px` viewports.
- **Searchable Account selector & user-scoped recent accounts (`src/AccountCombobox.tsx`, `src/domain/recentAccounts.ts`, `src/Workspace.tsx`, `src/platform/storage.ts`, `src/style.css`):** Replaced the Workspace Account `<select>` with a searchable dropdown opening below the Account field, limited the visible scrollable list height to 10 account rows (`368px`) while keeping all authorized accounts accessible via scrolling and search, prioritized up to 5 most recently selected authorized accounts in MRU order followed by remaining authorized accounts sorted alphabetically without duplicates, supported full keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`, pointer-safe keyboard scrolling past row 10, post-load trigger focus restoration, Tab-out, outside click) and Light/Dark responsive layouts, persisted only opaque lowercase account UUIDs in user-scoped `localStorage` (`ug-recent-accounts:${userId}`, zero customer names/glossary content/cookies), pruned revoked/archived account IDs on every workspace snapshot adoption path (including `"Refresh & review latest"` inside an open editor in `src/Workspace.tsx`), cleared the departing user's recent-accounts storage on normal logout and session termination while preserving `ug-theme` and other users' independent preferences (`src/main.tsx`), and preserved existing account, product, language pair, authorization, and workspace synchronization behavior.
- **Appearance — Light & Dark only (`src/domain/theme.ts`, `src/main.tsx`):** Removed the `System` theme option from `ThemePicker`, retained `Light` and `Dark` only, preserved and persisted the current effective theme when migrating a legacy `System` preference in `ug-theme`, and persisted explicit user theme selections.
- **Permanent regression tests:** Added unit tests in `tests/unit/version.test.ts`, `tests/unit/recentAccounts.test.ts`, and `tests/unit/theme.test.ts`, added Chromium/WebKit E2E tests in `tests/e2e/v212-app-version.spec.mjs` and `tests/e2e/v212-account-selector-and-theme.spec.mjs` (covering normal-logout cleanup, open-editor `"Refresh & review latest"` MRU pruning, overlapping account names with exact UUID/label checks, scrolling to the last account, keyboard selection beyond row 10, `Tab`, and outside-click dismissal), removed direct theme DOM mutation from behavioral E2E helpers/specs (`tests/e2e/harness.mjs`, `tests/e2e/smoke.spec.mjs`, `tests/e2e/app.spec.mjs`, `tests/e2e/m22-term-form-and-accordion.spec.mjs`), and preserved existing assertions and zero-retry execution.

## [V2.1.1](https://github.com/fatihemres/UserGlossary/tree/v2.1.1) — 2027-01-01 (P1 production hotfix)

Branched from released V2.1.0 (`91f1b8602f517e560462cd818d2edbc1474ced0e`) without V2.2 features, Turnstile, dependency changes or database migrations:

- **Workspace qualification** now checks the selected scope and completed sync before acting on the next screen. A held language snapshot verifies that Add term stays disabled until the new pair loads. The stale-export test creates its competing change only after the export snapshot opens.
- **Import qualification** now checks a completed batch response before timing the Stop and interrupted states. The lost-acknowledgment case verifies the first 250 committed rows before delivering a 502 and checks that Resume sends only the final row. The 2,200-row case checks distinct terms and history at each checkpoint.
- **A01 / R2 (Customer Glossary merge revision & complete conflict review):** Blocked concurrent-edit revision rebasing during interrupted merge resume (`reconcileRemainingMergeItems`), checked `invalidCount > 0` before treating zero remaining items as already saved, fingerprinted reviewed contextual conflict sets (`computeMergeConflicts`, `computeCreateConflicts`, `hasUnapprovedConflicts`) so Resume invalidates previous approval whenever new or edited contextual conflicts (including notes-only edits on identical targets) appear while preserving already-committed records, replaced the 8-item truncated list with a responsive paginated/expandable `ConflictReviewPanel` in `src/Management.tsx` displaying every conflict's incoming and existing scope and contextual notes with inspection-gated approval bound to the displayed conflict set (for both initial preview and Resume across `create` and `merge_customer`), tightened concurrent category `23505` revision recovery, and ensured **Done (refresh workspace)** always refreshes after an interrupted or stale merge.
- **A02 (Explicit sign-out & cross-user auth session isolation):** Guarded password-change submission and automatic post-change re-authentication in `src/main.tsx`, `src/PasswordChangeGate.tsx`, and `src/api.ts` with a shared monotonic `authSessionEpoch`; rejected superseded `/auth/v1/token` responses inside `global.fetch` before `GoTrueClient` can call `_saveSession()` so delayed re-authentication can never replace or terminate a newer user's session or reverse explicit sign-out, while preserving mandatory password changes, fresh-session rotation, and manual sign-in fallback.
- **A03 / R1 (Cross-session operation lifecycle & credential binding):** Bound every authenticated RPC and `adminCall` in `src/api.ts` to an explicit `AuthSessionBinding` (`{ epoch, userId }`) propagated from `src/main.tsx` through `Workspace`, `Management`, `Editor`, `CategoriesDialog`, `UsersPage`, `TerminologyAuditPage`, and `AuditHistoryPage`; verified session ownership pre-flight, pinned the verified `Authorization` bearer header before dispatch so requests cannot acquire a newer session's credentials across async gaps, rejected obsolete successful and error responses post-await with `StaleSessionError`, distinguished intentional user Stop (`stopRequested`) from terminal mount/session disposal (`disposed` / `status: 'disposed'` in `src/domain/importBatch.ts`), preserved legitimate same-user `TOKEN_REFRESHED` rotations without advancing session epoch, and kept genuine current-session membership denial enforcement intact.
- **A04 (Active multi-batch import stability):** Memoized `handleImportActive` in `src/Workspace.tsx` and stabilized `Management`'s unmount disposal effect via `setImportActiveRef` so parent `Workspace` re-renders no longer cancel active multi-batch imports.
- **R3 & Permanent deterministic regression coverage:** Made every hotfix E2E test in `tests/e2e/v211-p1-hotfix.spec.mjs` self-contained with dedicated per-run accounts/identities (passing standalone and in reverse order across Chromium and WebKit with zero retries), added refresh-token handling to `tests/e2e/harness.mjs`, and added permanent R1/R2/R4 unit and E2E tests covering cross-session delayed Resume (`create` & `merge_customer`), category creation after logout, same-user re-login, legitimate `TOKEN_REFRESHED` across batches, 8/9/multi-page (12) conflict review with scope/notes visibility, identical targets with different notes, notes-only approval invalidation, transient token-refresh 503 outage recovery across Editor, Categories, and 251-row create/merge imports, lost-acknowledgment duplicate-free reconciliation, genuine HTTP 400 `invalid_grant` / HTTP 403 membership revocation, and logout during recovery in `tests/unit/m23-merge-and-hierarchy.test.ts` and `tests/e2e/v211-p1-hotfix.spec.mjs`.
- **R4 (Recovery after transient token refresh failure):** Distinguished retryable authentication service unavailability (`AuthUnavailableError`) from genuine session invalidation/revocation (`access-denied` + `AdminApiError(401)`) and terminal ownership loss (`StaleSessionError`) in `resolveBoundBearer()` (shared across `callRpc()` and `adminCall()` in `src/api.ts`), preserving zero-dispatch of unverified writes while allowing same-user session recovery after transient `5xx`/network refresh outages; ensured `Editor.tsx`, `CategoriesDialog.tsx`, `Management.tsx`, `Workspace.tsx` (`LanguageDialog`), and `TerminologyAuditPage.tsx` (`loadBatchDetails`) always clear busy/loading states whenever the mounted session remains active so drafts stay editable, controls (`Cancel`, `Add term`, `Save`, `Done`, `Resume remaining`) recover cleanly, committed batch rows remain intact, and lost-acknowledgment reconciliation stays duplicate-free.
- **R5 (Administrator membership denial cleanup & pending revalidation gating):** Recognized explicit active-session membership withdrawal (`HTTP 403` `"Access denied. Membership is inactive."` and `"Authorized member account required."`) in `adminCall()` (`src/api.ts`) so genuine membership denial immediately invalidates the session, clears loaded Users directories, edit dialogs, and private state, and blocks obsolete delayed responses from repopulating cleared views, while distinguishing scoped permission refusals, arbitrary `403` errors, transient outages, obsolete sessions (R1), and PostgreSQL administrator-role downgrades (handled via `profile-refresh` in `src/main.tsx` to unmount unauthorized admin pages without unconditional logout while still signing out revoked members on admin audit RPCs). Added explicit pending/paused administrator revalidation state (`src/main.tsx`, `src/Editor.tsx`, `src/style.css`) that hides previously loaded Users directories, top-layer edit dialogs, audit logs, and Admin navigation while access remains unconfirmed, preserves legitimate sessions and unsaved drafts across temporary `503`/offline/auth-refresh outages, retries automatically on bounded backoff (`2s`, `5s`, `15s`, max 3 timers), `online`, `focus`/`visibilitychange`, and manual `"Retry verification"`, restores active-admin access and preserved drafts upon revalidation, and clears views upon confirmed downgrade or withdrawal. Added permanent R5 and R5-revalidation unit and Chromium/WebKit E2E coverage in `tests/unit/errors.test.ts` and `tests/e2e/v211-p1-hotfix.spec.mjs`.
- **Hosted CI qualification remediation (`O(M + N)` conflict indexing & cross-account post-offline sync guard):** Replaced `O((M + N) * N)` flat-array conflict scans and `.find()` lookups in `computeCreateConflicts`, `computeMergeConflicts`, `reconcileRemainingMergeItems` (`src/domain/importBatch.ts`), and `planCustomerMerge` Pass 2 (`src/domain/customerMerge.ts`) with `O(M + N)` locale-folded NFC source indexing and `Map`-based update lookups, eliminating multi-second main-thread stalls on 2,200-row previews and resumes while preserving exact conflict-review semantics, fingerprints, Turkish locale folding, and contextual notes; passed `syncPending` and `observeRevision` from `src/Workspace.tsx` to `src/Editor.tsx` so cross-account `Add term` holds save disabled during post-offline revision verification (preventing both stale cross-account writes on offline drift and mid-click vertical layout shifts when `SyncNotice` clears). Added permanent unit and Chromium/WebKit E2E regression tests in `tests/unit/m23-merge-and-hierarchy.test.ts` and `tests/e2e/v211-p1-hotfix.spec.mjs`.
- Backported approved stability corrections from PRs #19, #20, and #21 without V2.2 changes: scoped tooltip Escape dialog-cancel suppression to the current keypress (`src/Tooltip.tsx`, `tests/e2e/v21-review-remediation.spec.mjs`), sped up archive security fixtures with native zlib DEFLATE/CRC (`tests/workbook-fixtures.ts`, `tests/unit/rev2.test.ts`), scoped the archived-account alert assertion (`tests/e2e/app.spec.mjs`), synchronized WebKit service-worker teardown heartbeats (`tests/e2e/shell.spec.mjs`), and isolated accordion Escape collapse from hover tooltips after viewport changes (`tests/e2e/m22-term-form-and-accordion.spec.mjs`).

## [V2.0.1](RELEASE.md#v201-production-release) — 2026-12-25

After a mandatory password change, User Glossary now signs in with a fresh session before loading the profile. If that step fails, the app prompts the user to sign in with the new password. This frontend release leaves accounts, data and backend services unchanged.

### 2026-12-25 — Release qualification
- The oversized import test passes a temporary file to the picker and checks the exact 16 MiB rejection message.
- Both macOS jobs use checksum-pinned PostgreSQL 17 clients to avoid Homebrew source builds on Intel.

## Unreleased — V1.0.0
- M0: prepared Codex kickoff, product specification, architectural baseline and milestone gates.
- Carried forward existing TypeScript domain starter and tests.

### 2026-12-21 — M3C-01 Add term destination account selector (V1 final polish)
- Added an **Account** selector above **Scope** in the **Add term** dialog (`src/Editor.tsx`), defaulted to the currently selected account.
- Changing the account inside the dialog refreshes available destination products and conflict/duplicate validation data via `glossary_snapshot`, resets **Scope** to **General**, preserves **Source**, **Target**, and **Notes**, guards against out-of-order responses and archived destination accounts, and saves directly into the chosen account.
- Added Chromium and WebKit E2E regression coverage in `tests/e2e/app.spec.mjs`. See [M3C-01 implementation report](M3C_01_IMPLEMENTATION_REPORT.md).

### 2026-12-21 — M3B live Supabase safeupdate remediation (migration 006)
- Added append-only migration [202612210006_safeupdate.sql](../supabase/migrations/202612210006_safeupdate.sql) qualifying the singleton `public.glossary_state` revision update inside `glossary_private.apply_change` with `where singleton = true` to satisfy Supabase `pg-safeupdate` (`SQLSTATE 21000`), discovered during live M3B Supabase qualification. Preserved migrations 001–005, RLS, grants, `search_path = ''`, and transaction semantics, and added automated safeupdate regression coverage. See [M3B safeupdate remediation](M3B_SAFEUPDATE_REMEDIATION_REPORT.md).

### 2026-12-18 — M3A Rev1 submitted for review
- Keep Export and Copy manually open on remote edits. Block stale delivery and refresh after dismissal.
- Verify and clean failed shell candidates. Let updates wait until all previous tabs and app windows close.
- Clarify password recovery, managed-role restoration and custom-domain HTTPS and HSTS qualification.

### 2026-12-18 — CI accepted and M3A submitted for review
- Merged approved PR #2. Added membership-checked revision polling and atomic repeated-ID rejection in migration 005.
- Added theme preferences, an installable static-only shell, controlled updates, Pages headers and release runbooks.
- Corrected shortcut handling, preference recovery, stale controls, row labels, long filenames, PDF note direction, export ordering and workbook error messages.
- Expanded two-member, browser privacy, visual, database and recovery verification. See [M3A](M3A_IMPLEMENTATION_REPORT.md). Production approval remains pending.

### 2026-12-17 — M2 acceptance and CI foundation
- M2 Rev2 accepted after independent verification. F-01 through F-08 closed and PR #1 merged.
- PR #2 adds three-platform verification, dedicated browser smoke tests, security checks, Dependabot proposals and permanent visual review gates.
- Corrected overlapping picker icons seen in WebKit during visual inspection. Added a geometry regression check and before-and-after evidence.
- Production and M3 remain unauthorized. See the [CI report](CI_QUALITY_GATE_REPORT.md).

### 2026-12-17 — M2 Rev2 for review
- F-01–F-04. Apply one reviewed conflict rule to edits, restoration and destination scopes. Migration 004 checks legacy data and indexes bounded folded keys.
- F-05–F-06. Preserve XLSX text, inspect XML structures and enforce streamed expansion limits.
- F-07–F-08. Validate mapped fields by Unicode code point and reject unsafe XML characters in terms and guidance.
- See [Rev2 verification and migration](M2_REV2_REMEDIATION_REPORT.md). Independent verification and production approval remain pending.

### 2026-12-17 — Audit baseline
- Targeted review accepted M2-001, M2-002 and M2-003. Independent technical and security audit and production approval remain pending. M3 is on hold.

### 2026-12-17 — M2 Rev1
- M2-001. Validate and insert unqualified base terms first regardless of file order. Preserve row references and require review of overlapping alternatives. Adds migration 202612170003.
- M2-002. Mark protected CSV, TSV and TXT rows explicitly. Preserve literal apostrophes in unmarked files and clipboard data.
- M2-003. Separate selected filenames with SELECTED and a stable selection tag in every adapter. Complete-scope names remain unchanged.

### 2026-12-17 — M2 review
- Recorded independent technical approval of M1 Rev1 and closure of M1-001 through M1-003. Live Supabase and actual platforms remain release gates.
- Added all eleven exports and nine structured imports, selection across search results, file drop, spreadsheet paste, mapping, validation and transactional confirmation.
- Added versioned batch and record RPCs, bulk archive and moves, recycle bin, restoration and actor-attributed history.
- Added synthetic recovery drill, multilingual PDF evidence, TBX validation, browser coverage and operating guides. No deployment or M3 work.

### 2026-12-17 — M1 Rev1
- M1-001. Markdown labels product notes in All and limits selected exports to the applicable product guidance.
- M1-002. Shared export filenames distinguish All from a product and include a stable tag from the original names.
- M1-003. Going offline invalidates export. Reopening after reconnection requests current data.

### 2026-12-17 — M1 review
- Added a runnable React glossary with invite-only access, account/product/pair selection, search, sorting, contextual alternatives, clipboard and archival workflows.
- Added Supabase migration, membership policies, atomic revision checks, history, active identity constraints, restore support and archive guards.
- Added complete-scope Markdown download and copy with UTC metadata and stable locale filenames.
- Made Windows 10/11 and macOS browser and PWA acceptance mandatory for V1. Added PostgreSQL integration and Playwright Chromium/WebKit tests alongside the starter and Vitest coverage.
- Added setup instructions and review evidence. No external resources created or deployments made.
## Unreleased

- Pin the Node runtime for manual release qualification and verify candidate, native architecture and PostgreSQL versions. Isolate synthetic database requests and shell tests, tighten startup recovery and check tooltip frames and accordion states across responsive widths. See the [release runbook](RELEASE.md#ci-and-release-candidate-qualification-gate).
