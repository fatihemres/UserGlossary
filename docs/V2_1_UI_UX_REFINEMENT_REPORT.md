# User Glossary V2.1 — UI/UX Refinement & Usability Report

**Branch:** `feature/v2-1-ui-ux-refinement` (branched from V2.0.1 baseline `main` at `1a63bcb`)
**Date:** 2026-12-25
**Scope:** UI/UX refinement, responsive layout adaptation (`320–1920 px`), accessible tooltips, inline category creation, Admin page renaming, UX evaluation, and simplified 6-character password policy.
**Database Migrations:** None (reuses live schema `001`–`015` unchanged).
**New Dependencies:** None.

---

## 1. Summary of Implemented Changes

### 1.1 Accessible Tooltips (`src/Tooltip.tsx`, `src/style.css`)
- Added a reusable `IconButton` component rendering immediate, high-contrast styled tooltips (`role="tooltip"` linked via `aria-describedby` while preserving `aria-label` and `title`).
- Added tooltips to **Refresh glossary** and **Recycle bin** icon buttons next to **Import**, and audited/upgraded every standalone icon-only button across the app:
  - Header: **Sign out**
  - Scope pickers: **Edit/Add account**, **Edit/Add product**, **Add language pair**
  - Search bar: **Clear search**
  - Table rows: **Expand/Collapse details**, **Copy target** (dynamic `"Copied"` feedback), **Term history**, **Edit term**
  - Dialogs & forms: **Close**, **Manage categories**, **Remove example**, **Edit/Archive category**
  - Admin pages: **Refresh users**, **Refresh terminology log**, **Refresh administrator log**, **Edit user**, **Reset password**, **Suspend / Reactivate user**, **Edit / Remove scope assignment**
- Interaction guarantees:
  - Opens on mouse hover and `:focus-visible` keyboard navigation (WCAG 1.4.13).
  - Dismisses on `Escape` without closing surrounding dialogs.
  - Suppresses sticky hover tooltips on coarse/touch pointers (`pointerType === 'touch'`).
  - Dialog containers focus on mount (`tabIndex={-1}`) so native `<dialog>.showModal()` does not prematurely pop open the `"Close"` tooltip.

### 1.2 Category Workflow (`src/Editor.tsx`, `src/Workspace.tsx`, `src/Management.tsx`)
- Removed the standalone **Categories** button from the main glossary toolbar.
- Added an inline **＋ Add category…** option inside the **Category** selector in both **Add term** and **Edit term** (strictly gated by `canManageCategories(profile)`).
- Selecting **＋ Add category…** expands an inline **New category** panel directly inside the form:
  - Supports `Enter` to create and `Escape` to dismiss without submitting or closing the outer term dialog.
  - Automatically selects the newly created category and updates categories + workspace revision in place so heartbeat sync stays clean.
  - Preserves 100% of unsaved term draft fields (Account, Product, Source, Target, Part of Speech, Glossary type, Examples, Notes).
- Preserved full category management (rename, archive with audited atomic reassignment to `General`, restore via Recycle Bin) through:
  - Compact **Manage categories** icon button beside the Category label in Add/Edit Term (preserves unsaved term draft).
  - **Manage categories** button inside **Recycle bin** (for authorized roles).
- Translators without `manageCategories` see neither **＋ Add category…** nor **Manage categories**.

### 1.3 Admin Page Renaming (`src/domain/labels.ts`, `src/TerminologyAuditPage.tsx`, `src/AuditHistoryPage.tsx`, `src/Management.tsx`, `src/UsersPage.tsx`)
- Renamed **Terminology Audit** → **Terminology Log** and **Audit History** → **Administrator Log** across primary navigation, page headings, subtitles, filter accessible labels, refresh tooltips, offline/loading copy, and permanent-delete messaging.
- Preserved exact routes (`#/admin/terminology-audit`, `#/admin/audit-history`), all audit records, immutable history, and Admin-only RBAC protections.

### 1.4 Pixel-Perfect Visual Polish (`src/style.css`, Light & Dark Themes)
- Refined visual hierarchy, surface elevation, dialog borders/headers (crisp borders in dark mode), consistent control heights (`40px` standard, `44px` pickers, `34px` compact icons), focus rings, hover/copied states, and Light/Dark contrast across all 11 screens:
  - Sign-in, Password Change Gate, Glossary workspace, Account/Product/Language Pair pickers, Search/Filter toolbar, Term table & two-column expanded accordion, Add/Edit Term forms, Import/Export dialogs & previews, Recycle Bin, Users & granular permissions, Terminology Log, and Administrator Log.
- Removed duplicate column-width CSS rules and balanced column widths (`26% / 27% / 16% / 18% / 86px`) with clean word-boundary chip wrapping.
- Aligned Row 3 (`Category` and `Part of Speech`) controls on the same baseline (`align-items: end`), improved hint spacing below focused inputs (`label + .field-hint`), and styled inline export filename pills.
- Matched `header + main.welcome` height (`calc(100dvh - 65px)`) so the Password Change Gate centers cleanly without vertical overflow.

### 1.5 Mobile & Tablet Responsiveness (`320, 375, 390, 430, 768, 1024, 1440, 1920 px`)
- Verified zero unintended horizontal overflow across all 8 required representative widths in both Chromium and WebKit, Light and Dark themes, including RTL Arabic (`ar-SA`) and Turkish (`tr-TR`) entries.
- **Adaptive Mobile Terminology Cards (`<= 700px`):** Transforms the semantic `<table>` into stacked terminology cards (Select + Source + POS badge + Actions on Row 1; full-width highlighted Target + Copy on Row 2; Category & Product chips on Row 3; Account if multi-account on Row 4) while retaining full table semantics, sort bar, and expandable accordion details.
- **Adaptive Header & Navigation:** Balances Brand + Profile on Row 1 and wraps Admin navigation onto a clean bordered Row 2 below `960px`, fitting cleanly on a single Brand+Profile row down to `320px`.
- **Virtual Keyboard & Touch Ergonomics:** Uses `16px` input font size below `700px` (preventing iOS Safari auto-zoom), `>= 36px` touch icon targets on coarse pointers, stacked Import preview rows, full-width responsive dialogs (`calc(100vw - 16px)`), and wrapping temporary-password rows.

### 1.6 Simplified 6-Character Password Policy
- Updated password validation consistently to match verified upstream Supabase GoTrue limits — **minimum 6 Unicode code points** (`Array.from(pw).length >= 6`) and **maximum 72 UTF-8 bytes** (`new TextEncoder().encode(pw).length <= 72`) with **no mandatory uppercase, lowercase, numeric, or special character requirements** — across:
  - Frontend domain helper (`src/domain/permissions.ts`)
  - Mandatory password-change gate (`src/PasswordChangeGate.tsx`)
  - User creation & password reset dialogs (`src/UsersPage.tsx`)
  - Server-side Edge Function (`supabase/functions/admin-users/index.ts`)
  - Local E2E/integration test runtime (`tests/admin-runtime.mjs`)
- Kept auto-generated temporary passwords cryptographically strong (`16` ASCII characters = `16` code points / `16` bytes across uppercase, lowercase, digits, and symbols via `generateTemporaryPassword()`).
- Preserved all existing user accounts, hashes, session revocation (`tokens_valid_after`), suspension safeguards, RBAC, and last-admin protection.

---

## 2. End-to-End UX Evaluation (Admin, PM, Translator)

### 2.1 Low-Risk UX Improvements Implemented Directly
| Perspective | Observation | Implemented Improvement |
| --- | --- | --- |
| **All Roles** | Pressing `Escape` inside the Search box did not clear the active filter, forcing a click on the `X` button. | Pressing `Escape` in Search clears the query and resets visible row count immediately. |
| **All Roles** | When filtering terms by search, the table footer showed only matched counts without total scope context. | Table footer now shows e.g. `3 of 3 terms (42 in scope)` while a search query is active. |
| **All Roles** | Icon-only buttons (`Refresh`, `Recycle bin`, row actions, dialog actions) relied only on delayed native OS `title` hints invisible to keyboard users. | Replaced with immediate hover & keyboard-focus `IconButton` tooltips with `Escape` dismissal and touch-safe behavior. |
| **PM / Admin** | Creating a new category while entering a term required abandoning Add Term, opening toolbar Categories, creating the category, and restarting Add Term. | Inline **＋ Add category…** inside Add/Edit Term creates and selects the category in place with zero draft loss. |
| **Admin** | Filtering Users by text/status/role had no one-click reset action (unlike Terminology Log and Administrator Log). | Added a consistent **Reset filters** button to the Users page when any filter is active. |
| **Admin** | "Terminology Audit" and "Audit History" read as overlapping technical jargon. | Renamed cleanly to **Terminology Log** and **Administrator Log** with distinct, scannable subtitles. |
| **Mobile Users** | Horizontal scrolling tables on `320–430 px` obscured Target translations and row actions. | Replaced horizontal scroll on mobile with scannable stacked terminology cards and clean RTL support. |

### 2.2 Larger Product-Level UX Recommendations (Deferred for Separate Product Owner Approval)
These changes involve product scope, backend queries, or new workflows and were intentionally **not** implemented in V2.1:
1. **Inline Quick-Filter Chips for Category & Glossary Type (`User` / `Customer`) in Workspace Toolbar:** Translators and PMs frequently inspect only Customer Glossary terms or a single Category within a product. Adding filter chips beside Search reduces scanning effort on large glossaries (requires PO scope approval).
2. **Translator Scope Summary / Quick Scope Switcher:** Translators with multiple Account/Product/Language Pair grants currently discover their assigned scopes only by switching the three dropdowns sequentially. A compact "My assigned scopes" quick-jump menu would cut navigation clicks by 2–3× for multi-client translators.
3. **Clickable Toast Feedback After Copy / Save / Archive:** Adding non-blocking bottom-right toast notifications (with optional quick "Undo" for single soft-delete) would reinforce confirmation states without shifting page layout.
4. **Workspace Server-Side Pagination & Delta Sync (Planned V2.2 / Scale Item):** For active single-pair glossaries exceeding ~10,000 terms, moving from full-pair snapshots to server-side paginated reads will improve mobile memory and egress efficiency.
5. **Full English / Turkish UI Localization:** Leveraging `src/domain/labels.ts` to add a language toggle for the interface itself (already tracked on the V2.x roadmap).

---

## 3. Verification Results

### 3.1 Local Automated Suites (All Passed)
- `npm run lint` — **PASS** (`0` errors, `0` warnings)
- `npm run typecheck` — **PASS** (`0` errors)
- `npm test` — **PASS** (`7/7` Node domain tests + `75/75` Vitest unit tests = `82/82`)
- `npm run build` — **PASS** (TypeScript + Vite production bundle + SW shell manifest)
- `npm run test:db` — **PASS** (`33/33` PostgreSQL 17 integration, migration, RLS, RBAC & session tests)
- `npm run test:backup` — **PASS** (`1/1` logical dump/restore integrity test)
- `npm run test:e2e` — **PASS** (`82/82` Playwright tests: `41` Chromium + `41` WebKit, including `tests/e2e/v21-ui-ux-refinement.spec.mjs` and `tests/e2e/v21-review-remediation.spec.mjs`, plus `3×` consecutive Chromium & WebKit repeats of the first-frame responsive/tooltip/Users stress test with `6/6 PASS`)

### 3.2 Visual Inspection Evidence
33 screenshots were captured via Chromium (`UG_CAPTURE_V21=1`) outside the repository (`../v2_1_visual_evidence/`) and visually inspected across Light and Dark themes at `320, 390, 768, 1280, 1440 px`, including extreme stress-test cases (58-char unbroken Source/Target, 44-char unbroken Category, 58-char Product name, RTL Arabic at `320 px`, Translator header at `320 px`, and extreme-length Users cards in Light & Dark at `320 px`), paired with deterministic `getBoundingClientRect()`, internal card `scrollWidth <= clientWidth`, and first-frame `requestAnimationFrame` tooltip containment checks across all 8 widths (`320, 375, 390, 430, 768, 1024, 1440, 1920 px`) in both Light and Dark themes.

### 3.3 Isolated Staging Supabase Auth Policy Verification (`dnjaupodwqbkurrgexrd`)
Tested strictly against the isolated staging project (`dnjaupodwqbkurrgexrd`, never production) using disposable synthetic Auth users deleted immediately after each probe:
- `disable_signup: true`, `external_anonymous_users_enabled: false` (confirmed intact).
- **Minimum 6 Unicode code points (`utf8.RuneCountInString`):**
  - `12345` (5 ASCII), `çğıöş` (5 Turkish / 10 bytes), `مرحبا` (5 Arabic / 10 bytes), `😀😀😀` (3 emoji / JS `.length === 6` / 12 bytes), `😀😀😀😀😀` (5 emoji / JS `.length === 10` / 20 bytes) → **Rejected (`HTTP 422 weak_password: "Password should be at least 6 characters."`)**.
  - `abcdef` (6 ASCII), `çğıöşü` (6 Turkish / 12 bytes), `مرحباا` (6 Arabic / 12 bytes), `😀😀😀😀😀😀` (6 emoji / 24 bytes) → **Accepted (`HTTP 200`) & live sign-in succeeded**.
- **Maximum 72 UTF-8 bytes (GoTrue / bcrypt hard byte limit):**
  - `'a'.repeat(72)` (72 bytes), `'ü'.repeat(36)` (72 bytes), `'😀'.repeat(18)` (72 bytes) → **Accepted (`HTTP 200`) & live sign-in succeeded**.
  - `'a'.repeat(73)` (73 bytes), `'a'.repeat(128)` (128 bytes), `'ü'.repeat(37)` (74 bytes), `'😀'.repeat(19)` (76 bytes) → **Rejected (`HTTP 400 validation_failed: "Password cannot be longer than 72 characters"`)**.

---

## 4. Independent Codex Review Remediation (PR #15 — All 7 Findings)

Reviewed baseline commit: `ac843b0af668153031d585248fa645336ee8fc45`. Every defect was reproduced before implementing its fix and covered with permanent Chromium + WebKit regression tests in `tests/e2e/v21-review-remediation.spec.mjs` and `tests/unit/m24-rbac.test.ts`.

| # | Severity | Root Cause | Implemented Fix | Regression Evidence |
| --- | --- | --- | --- | --- |
| **1** | **P1 Blocker** — Revision integrity | `refreshCategoriesInPlace()` advanced `localRevision` and `Workspace`'s `data.revision` to `fresh.revision` without updating `activeEntries` or clearing `reviewed`, allowing a two-user 3→4→5 stale-revision bypass. | Removed revision advancement from category refreshes (`Editor.tsx`, `Workspace.tsx`). Preserved the original reviewed snapshot (`adoptedSnapshot ?? data`). Comparing canonical terminology/product signatures immediately invalidates `reviewed` and disables save on concurrent changes or revision drift; explicit **Refresh & review latest** adopts the new snapshot and resets `reviewed = false`. | `Finding #1 (P1)` two-user 3→4→5 E2E test verifying actual PostgreSQL rows before and after explicit review (Chromium + WebKit PASS). |
| **2** | **P1 Blocker** — Tooltip Escape in dialogs | `IconButton` called `stopPropagation()` without `preventDefault()` and only handled focused buttons, so native `<dialog>` `cancel` closed the modal (discarding drafts) on the first `Escape` for both focused and hovered tooltips. | Added capture-phase `window` Escape coordinator and one-shot `consumeDialogCancelSuppression()` guard in `src/Tooltip.tsx` + `Dialog` (`src/Editor.tsx`) + `LocaleCombobox.tsx`. First `Escape` dismisses any visible tooltip (focused or hovered) while preserving dialog & draft; next `Escape` closes the dialog. `Dialog` focuses first form control on open so initial `Tab` does not hit `Close`. | `Finding #2 (P1)` E2E test covering focused tooltip, hovered tooltip while typing in Notes, draft preservation, and second-Escape close + `release.spec.mjs` (Chromium + WebKit PASS). |
| **3** | **P2 Required** — Category refresh & draft recovery | Without bumping `data.revision`, heartbeat stale detection disabled Save permanently until dialog close; and archiving the selected category silently fell back to `General`. | Separated network connectivity (`canRecover`) from `stale` and added explicit **Refresh & review latest** recovery bar in `Editor.tsx` (preserving all draft fields, clearing stale state via `onAdoptSnapshot`, checking concurrent row edits/archival, and tracking `categoryIdRef` to avoid stale async closures). Replaced silent `General` fallback with a non-disabled `__archived__` sentinel option + explicit alert blocking Save until an active category is chosen. | `Findings #3 & #4 (P2)` E2E test exercising archived selected category, heartbeat recovery, preserved draft, and explicit re-selection (Chromium + WebKit PASS). |
| **4** | **P2 Required** — Unfinished inline category creation | `Editor` allowed submitting the outer term form while `inlineCatOpen` was open, pending, or failed, silently saving under the previously selected category (`General`). | Added `inlineCatOpen || inlineCatBusy` to term `invalid` and submit guards, kept Category `<select>` on `__new__` while open, and added explicit guidance (`Create this category or cancel before saving the term.`). | `Findings #3 & #4 (P2)` E2E test verifying disabled submit while open and after duplicate-name error, and re-enabling only on Cancel or completion (Chromium + WebKit PASS). |
| **5** | **P2 Required** — Responsive layout & tooltips | Mobile card CSS used `grid-template-columns: 28px minmax(0, 1fr) auto` with `col-product` in column 3 (`auto`), causing long product names to crush `col-source` to `0 px` and overlap icons; left-edge buttons with `align="end"` rendered tooltips off-screen. | Switched mobile cards (`<= 700 px`) to a 2-column grid (`28px minmax(0, 1fr)`) with full-width `col-source`, `col-target`, `col-category`, `col-product`, and right-aligned `row-actions` footer; added `overflow-wrap: anywhere` on chips & audit blocks; pinned desktop/mobile `.source-cell` chevron; added dynamic viewport clamping & top/bottom flip in `IconButton` & `PosBadge` using `wrapRect` + `offsetWidth`/`offsetHeight` (immune to CSS transition loops); compacted `<= 360 px` header for `Translator` role. | `Findings #5 & #7 (P2)` stress-test suite + 6 regenerated stress screenshots visually inspected (`remediation-stress-*`, `remediation-rtl-320`, `remediation-translator-320`). |
| **6** | **P2 Required** — Password validation alignment | Used JS UTF-16 `.length` (`6–128`), accepting 3-emoji (`3` code points) and `>72`-byte passwords that live Supabase GoTrue rejects with `422` / `400`. | Probed live isolated staging Supabase Auth (`dnjaupodwqbkurrgexrd`) empirically and aligned `src/domain/permissions.ts`, `supabase/functions/admin-users/index.ts`, `tests/admin-runtime.mjs`, `PasswordChangeGate.tsx`, and `UsersPage.tsx` to `>= 6` Unicode code points (`Array.from(pw).length`) and `<= 72` UTF-8 bytes (`TextEncoder`). | Unit tests (`tests/unit/m24-rbac.test.ts`), `Finding #6 (P2)` E2E tests (ASCII, Turkish, Arabic, emoji, 72/73/74/76-byte boundaries), and live staging GoTrue probe PASS. |
| **7** | **P2 Required** — Responsive test quality | Previous responsive test only checked `documentElement.scrollWidth <= innerWidth`. | Added `assertViewportGeometry()` verifying bounding-box viewport containment of every visible control/chip/dialog, zero overlap among sibling controls/cards/header/actions/footers, minimum readable `col-source`/`col-target` widths at `320–430 px`, and live viewport containment of edge & POS tooltips across all 8 widths (`320–1920 px`) in Light & Dark themes, dialogs, Admin pages, RTL, and Translator role. | `Findings #5 & #7 (P2)` Chromium + WebKit PASS + visual inspection of regenerated screenshots. |

---

## 5. Follow-Up Review Remediation (PR #15 — All 6 Outstanding Findings)

Reviewed commit: `33e56facfe2e7a53d28b807fc40e1ccab93f85fe`. Every follow-up defect was fixed cleanly and covered by deterministic Chromium + WebKit regression tests in `tests/e2e/v21-review-remediation.spec.mjs` (zero sleeps, zero retries, actual PostgreSQL readback).

| # | Finding | Root Cause | Implemented Fix | Regression Evidence |
| --- | --- | --- | --- | --- |
| **1** | **Snapshot & revision integrity** | `Editor` tied remote-account freshness to Account A's background `online`/`stale` state, and `onAdoptSnapshot` lacked full scope/session validation and product reconciliation. | Unified revision/freshness tracking (`networkOnline`, `workspaceChanged`, `latestServerRevision`, `destinationStale`, `categoriesMutatedRef`) across `Workspace.tsx` and `Editor.tsx`. `onAdoptSnapshot` validates active editor session + account + locales and reconciles archived `scope.productId`; `close()` resyncs whenever categories, exports, or server revisions drifted. | `Finding #1`, `Follow-up #1 & #3`, `Follow-up #2`, `Follow-up #4` (Chromium + WebKit PASS + PostgreSQL readback). |
| **2** | **Late / out-of-order async responses** | `refreshCategoriesInPlace`, `recoverLatestSnapshot`, `createInlineCategory`, `CategoriesDialog.submit`, and `LanguageDialog.applyPair` lacked unified mount/session/sequence guards, risking stale state updates after closing or switching accounts/scopes. | Added `mountedRef`, monotonic `snapshotReqRef` & `categoryReqRef`, live `accountIdRef`, and Workspace `editorSessionRef` + `scopeRef` + `dialogRef` guards so late or out-of-order responses from closed editors or prior accounts/locales are unconditionally discarded. | `Follow-up #2` deterministic Promise-gated route tests for closed editor late recovery and out-of-order Account B/C switching (Chromium + WebKit PASS + DB readback). |
| **3** | **Export snapshot independence** | `Workspace.load(..., exporting = true)` patched `data.revision = result.revision` without adopting complete workspace data, spoofing Workspace revision and hiding concurrent changes behind Export. | Kept `exportData` strictly isolated from `data` (never mutates `data.revision`), checked `reconcile()` and `current()` against `exportData.revision` while Export is open, and triggered full background Workspace resync on Export close whenever `exportData.revision !== data.revision`. | `Follow-up #1 & #3` E2E test verifying independent export revision, stale-download rejection, full resync on close, and failed-selection export safety (Chromium + WebKit PASS). |
| **4** | **Category archival recovery & cross-account category creation** | Cross-account `Add term` (Account B) was permanently disabled if Account A behind the modal went stale; and archiving an `Edit term` entry's category with atomic reassignment bumped `row.revision`, permanently locking the draft with a false content-conflict error. | Decoupled Account B recovery from Account A's background `stale` state (`remoteRevisionDrifted` + `Refresh & review latest` updates `remoteData` while enforcing two-user concurrency). Added `sameContentExceptCategory()` in `Editor.tsx` so explicit `Refresh & review latest` advances `editBaseRow` ONLY when all 7 content fields are unchanged and only the archived category was reassigned, while still requiring explicit active-category selection. | `Follow-up #4` E2E test covering cross-account inline category creation + two-user conflict + recovery AND Edit-term category archive-reassign recovery with PostgreSQL readback (Chromium + WebKit PASS). |
| **5** | **Mobile Users-page clipping & first-frame tooltip placement** | CSS Grid `minmax(auto, 1fr)` defaults on `.admin-page`/`.admin-user-card`/`.grant-builder` allowed unbroken user emails/scopes to overflow narrow cards; `transition: transform 0.12s` animated tooltips from unshifted off-screen coordinates on Frame 1; long user names bloated action tooltips. | Enforced `grid-template-columns: minmax(0, 1fr)` and `min-width: 0; overflow-wrap: anywhere` across Admin cards, hints, and grant builders; shortened Users action tooltips while preserving full `ariaLabel`s; removed CSS `transform` transition on `.ui-tooltip`/`.pos-tooltip` and added synchronous `useLayoutEffect` `--tip-shift-x` + `ready` gating (plus resize/scroll recompute) so tooltips never paint an unshifted frame. | `Findings #5 & #7` stress test (58-char unbroken terms, 44-char category, long Users email & scope, Edit User dialog) + internal card `scrollWidth <= clientWidth` checks + visually inspected `remediation-users-light-320.png` & `remediation-users-dark-320.png`. |
| **6** | **Deterministic responsive regression tests** | Tooltip geometry previously asserted only post-hover static state without sampling Frame 1, and Users page lacked extreme-record internal clipping assertions across all 8 widths. | Added `assertFirstFrameTooltipInViewport()` (inline `requestAnimationFrame` Frame 1–3 sampler + zero `transform` transition assertion, zero sleeps/retries) and internal `.admin-user-card`/`.audit-row` `scrollWidth` checks across all 8 widths (`320–1920 px`) in Light & Dark themes. Verified determinism with `--repeat-each=3` in both Chromium and WebKit (`6/6 PASS`). | `--repeat-each=3` (`6/6 PASS` Chromium + WebKit) + full `82/82` Playwright E2E pass. |

---

## 6. Required Staging & Production Rollout Actions (Pending Separate Product Owner Approval)

No staging or production deployments or Auth configuration changes were performed in this PR. Before deploying V2.1 to production (`cajulfczyzqatcjeulfo` / `user-glossary-prod.web.app`), the following rollout steps require separate Product Owner approval:
1. **Verify Production Supabase Auth Password Settings (Dashboard Read-Check):** Confirm in Supabase Dashboard for `cajulfczyzqatcjeulfo` (`Authentication → Providers → Email`) that minimum password length is `6` and complexity character-class requirements are unchecked (staging already defaults to this behavior).
2. **Redeploy `admin-users` Edge Function:** Deploy the updated `supabase/functions/admin-users/index.ts` (enforcing the 6–128 char policy while preserving all RBAC, rate limiting, and session revocation controls) to staging first for staging qualification, then to production (`cajulfczyzqatcjeulfo`) on release approval.
3. **Deploy V2.1 Frontend to Firebase Hosting:** Deploy to staging (`user-glossary-test.web.app`) for staging qualification, then to production (`user-glossary-prod.web.app`) after release qualification passes.
4. **No Database Migrations or Backup Verifier Changes Required:** Migrations `001`–`015` and the V2 encrypted backup automation remain unchanged.
