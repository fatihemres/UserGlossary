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
- Updated password validation consistently to require **6–128 characters** with **no mandatory uppercase, lowercase, numeric, or special character requirements** across:
  - Frontend domain helper (`src/domain/permissions.ts`)
  - Mandatory password-change gate (`src/PasswordChangeGate.tsx`)
  - User creation & password reset dialogs (`src/UsersPage.tsx`)
  - Server-side Edge Function (`supabase/functions/admin-users/index.ts`)
  - Local E2E/integration test runtime (`tests/admin-runtime.mjs`)
- Kept auto-generated temporary passwords cryptographically strong (`16` characters across uppercase, lowercase, digits, and symbols via `generateTemporaryPassword()`).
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
- `npm run test:e2e` — **PASS** (`66/66` Playwright tests: `33` Chromium + `33` WebKit, including `tests/e2e/v21-ui-ux-refinement.spec.mjs`)

### 3.2 Visual Inspection Evidence
25 screenshots were captured via Chromium (`UG_CAPTURE_V21=1`) outside the repository (`../v2_1_visual_evidence/`) and visually inspected across Light and Dark themes at `320, 390, 768, 1280, 1440 px` (with automated zero-horizontal-overflow checks across all 8 widths `320, 375, 390, 430, 768, 1024, 1440, 1920 px`):
- Identified and resolved 6 visual defects during screenshot review:
  1. Modal auto-focus no longer pops open the `"Close"` tooltip on dialog open.
  2. Row 3 (`Category` / `Part of Speech`) inputs align on the exact same horizontal baseline.
  3. Password Change Gate hint spacing sits cleanly below the focus ring.
  4. Tablet (`768 px`) header uses a balanced two-row layout and Product chips wrap only at word boundaries.
  5. Ultra-narrow (`320 px`) header fits Brand + Role + Theme + Sign out on a single clean row.
  6. Mobile card chevron stays pinned beside Source text at `320 px`.

### 3.3 Isolated Staging Supabase Auth Policy Verification (`dnjaupodwqbkurrgexrd`)
Tested strictly against the isolated staging project (`dnjaupodwqbkurrgexrd`, never production) using a disposable synthetic Auth user deleted immediately after the probe:
- `disable_signup: true`, `external_anonymous_users_enabled: false` (confirmed intact).
- 5-character password (`12345`) → **Rejected** (`HTTP 422 weak_password: "Password should be at least 6 characters."`).
- 6-character simple lowercase password (`abcdef`) create + live password sign-in + update to `simple` → **Accepted (`HTTP 200`)**.

---

## 4. Required Staging & Production Rollout Actions (Pending Separate Product Owner Approval)

No staging or production deployments or Auth configuration changes were performed in this PR. Before deploying V2.1 to production (`cajulfczyzqatcjeulfo` / `user-glossary-prod.web.app`), the following rollout steps require separate Product Owner approval:
1. **Verify Production Supabase Auth Password Settings (Dashboard Read-Check):** Confirm in Supabase Dashboard for `cajulfczyzqatcjeulfo` (`Authentication → Providers → Email`) that minimum password length is `6` and complexity character-class requirements are unchecked (staging already defaults to this behavior).
2. **Redeploy `admin-users` Edge Function:** Deploy the updated `supabase/functions/admin-users/index.ts` (enforcing the 6–128 char policy while preserving all RBAC, rate limiting, and session revocation controls) to staging first for staging qualification, then to production (`cajulfczyzqatcjeulfo`) on release approval.
3. **Deploy V2.1 Frontend to Firebase Hosting:** Deploy to staging (`user-glossary-test.web.app`) for staging qualification, then to production (`user-glossary-prod.web.app`) after release qualification passes.
4. **No Database Migrations or Backup Verifier Changes Required:** Migrations `001`–`015` and the V2 encrypted backup automation remain unchanged.
