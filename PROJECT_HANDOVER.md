# User Glossary — Project Handover

**Last Updated:** 2026-12-23  
**Active Phase:** V2 Development — Milestone **M2.4** (Separate Protected Admin Pages, Detailed 8-Field & Grouped Terminology Audit, Direct Admin-Only Permanent Deletion, Configurable Granular RBAC, Searchable Language Selectors, Import Warning Clarity, Clean Accordion Activity & Simplified Search Modes) implemented & locally verified on `feature/v2-development`; awaiting Product Owner final M2.4 approval before checkpointing M2.4 and proceeding to **M2.5** (isolated staging qualification).  
**Maintenance Rule:** Update this file after every completed milestone and before switching Antigravity accounts or development agents. Never record passwords, tokens, API keys, private user information, or customer glossary content here.

---

## 1. Product Vision and Project Objectives

User Glossary is a small, centralized, shared terminology dictionary for localization teams working across client accounts and products. Its core goal is consistent multilingual terminology usage with strong backend-enforced data integrity, granular configurable role-based access control, immutable auditing, lossless interoperability, and minimal operating cost (free-tier feasible).

- **In Scope:** `Account -> Product -> Language pair` organization with searchable BCP-47 language selection, account-wide (`All`) vs product-specific terminology isolated per language pair, shared categories with approved auto-creation during import, structured Part of Speech, User Glossary vs Customer Glossary provenance & safe customer-glossary merge/update, bilingual/target-only example sentences, multilingual search and CRUD, homograph and contextual-conflict governance, bulk operations, 11 export / 9 import formats (human- and AI-ready), reversible soft deletion (archival) + Admin-only permanent deletion with preserved immutable audit history, configurable granular RBAC over `Admin` / `PM` / `Translator` templates with in-app user administration and backend-enforced mandatory password changes, encrypted backup/restore, and cross-platform Windows/macOS compatibility.
- **Explicit Non-Goals:** Not a CAT tool, QA engine, translation engine, Phrase/TMS integration, document analysis/term extraction platform, billing system, or AI runtime integration.

---

## 2. Technology Stack and Architecture

- **Frontend:** React `19.3`, TypeScript `6.0`, Vite `8.4`, plain CSS (`src/style.css`), `lucide-react`, zero-secret static PWA shell (`shell-worker.js` caches static assets only — never private glossary data, tokens, or API responses).
- **Backend:** Supabase (Auth + PostgREST + PostgreSQL `17.12`, ICU/UTF-8, `pg-safeupdate` enabled) plus narrow server-side Edge Function (`supabase/functions/admin-users/index.ts`, zero third-party dependencies). All write invariants, optimistic revision locking, duplicate/conflict rules, customer-merge provenance protection, immutable terminology audit recording, mandatory password-change locking, backend-enforced export scoping, and granular configurable RBAC are enforced in PostgreSQL (`glossary_private` `SECURITY DEFINER` helpers with `SET search_path = ''`, strict RLS, zero direct client table write grants, and legacy V1 RPC rejection).
- **Hosting (V1 Production & Staging):** Firebase Hosting Spark (free tier) + Supabase Free.
- **Module Boundaries (`src/`):**
  - `src/Workspace.tsx`, `src/Editor.tsx`, `src/ProvenanceControl.tsx`, `src/LocaleCombobox.tsx`, `src/CategoriesDialog.tsx`, `src/Management.tsx`, `src/ExportDialog.tsx`, `src/UsersPage.tsx`, `src/TerminologyAuditPage.tsx`, `src/AuditHistoryPage.tsx`, `src/PasswordChangeGate.tsx`, `src/Updates.tsx`, `src/main.tsx` — React UI, state & protected hash-based navigation (`#/`, `#/admin/users`, `#/admin/terminology-audit`, `#/admin/audit-history`).
  - `src/api.ts` — Supabase Auth, V2 RPCs (`glossary_me`, `glossary_snapshot_v2`, `glossary_export_snapshot_v2`, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`, `glossary_admin_audit_page_v2`, `glossary_admin_audit_batch_v2`, `glossary_admin_access_audit_v2`), and `/functions/v1/admin-users` boundary (publishable key only; Vite build rejects non-publishable keys; zero `service_role` in browser bundles).
  - `src/domain/` — Pure domain logic: `model.ts`, `permissions.ts` (role templates, granular global & per-scope permission evaluation, presets, summaries, password strength & CSPRNG temporary password generator), `routes.ts` (PWA/Firebase-compatible hash router & admin route classifier), `auditDiff.ts` (8-field before/after diff engine & snapshot formatter), `locales.ts` (85+ curated BCP-47 localization locales with `Intl.DisplayNames` human/regional/native search), `labels.ts` (centralized UI labels prepared for future V2.1 EN/TR localization), `glossary.ts`, `preview.ts`, `customerMerge.ts`, `importBatch.ts`, `markdown.ts`, `exportFilename.ts`.
  - `src/formats/` — Lazy-loaded file format adapters: `index.ts`, `common.ts`, `text.ts`, `excel.ts` + `ooxml.ts` + `workbook.worker.ts`, `xml.ts`, `pdf.ts`.
  - `src/platform/` — Platform abstraction seam for future V3 desktop reuse (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`).
- **Database Migrations (`supabase/migrations/`):** Append-only SQL migrations `001`–`006` (deployed in V1 production), `007`–`008` (committed on `feature/v2-development`), and `009`–`012` (M2.4 uncommitted on `feature/v2-development`). Existing migrations `001`–`008` must never be edited.

---

## 3. Repository, Active Branch, and Latest Commits

- **GitHub Remote:** `https://github.com/fatihemres/UserGlossary.git` (Private)
- **Frozen V1.0.0 Production Baseline (`main` & `v1.0.0`):**
  - Branch `main` / `origin/main` and annotated tag `v1.0.0` → commit `b1a98726747b1c4017de226d19de85dda1fbf384` (*Merge pull request #6: M3C-01 add term account selector*).
  - **Do not alter `main`, `v1.0.0`, or deployed production.**
- **Active Development Branch (Local Only — NOT pushed to `origin`):**
  - Branch: `feature/v2-development`
  - Latest Commit (`HEAD`): `9a6e813fe001b666904a1970a3b50e50755b4aa4` — *feat(v2): implement M2.3 V2 format adapters, large imports, customer merge, auto-categories, accordion & language-pair hierarchy*
  - Prior V2 Checkpoints:
    - `fec6e4ff564f471af184806fe23249e265b29d79` — M2.2 (6-row term form, compact table, POS tooltips & accordions)
    - `7eaf92cc9d153466123f5614d5a0f3a31e919a1e` — M2.1 (shared categories, V2 terminology schema `007`, homographs & platform seam)

---

## 4. Current Working Tree and Uncommitted Changes

`feature/v2-development` currently holds the complete **uncommitted M2.4 implementation (including both Product Owner review rounds)** awaiting Product Owner final approval (do not commit until approved):

- **Modified Tracked Files (32):**
  - Core UI, Domain & API: `src/Editor.tsx`, `src/Management.tsx`, `src/ProvenanceControl.tsx`, `src/Workspace.tsx`, `src/api.ts`, `src/domain/customerMerge.ts`, `src/domain/glossary.ts`, `src/domain/importBatch.ts`, `src/domain/labels.ts`, `src/domain/model.ts`, `src/domain/preview.ts`, `src/main.tsx`, `src/style.css`
  - Docs & Config: `PROJECT_HANDOVER.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `package.json`
  - Updated test harnesses & regression suites: `tests/backup.test.mjs`, `tests/db-v2-m21.test.mjs`, `tests/db-v2-m23.test.mjs`, `tests/db.test.mjs`, `tests/performance.mjs`, `tests/postgres.mjs`, `tests/e2e/app.spec.mjs`, `tests/e2e/harness.mjs`, `tests/e2e/m21-categories.spec.mjs`, `tests/e2e/m22-term-form-and-accordion.spec.mjs`, `tests/e2e/m23-extension.spec.mjs`, `tests/e2e/m23-import-export.spec.mjs`, `tests/e2e/release.spec.mjs`, `tests/e2e/shell.spec.mjs`, `tests/e2e/smoke.spec.mjs`
- **Untracked Files (19):**
  - `supabase/migrations/202612230009_v2_rbac_and_users.sql` — Append-only migration `009`: extends `public.provisioned_members`, adds `glossary_private.v2_role_assignments` (`D-V2-11` explicit V1→V2 role mapping, zero auto-admin promotion), `guard_last_admin` trigger, `public.member_grants`, `public.admin_audit_log`, non-recursive `SECURITY DEFINER` helpers, and granular RLS.
  - `supabase/migrations/202612230010_v2_rpcs_and_version_gate.sql` — Append-only migration `010`: V2 RPCs (`glossary_me`, `glossary_snapshot_v2`, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`), narrow `service_role`-only `admin_*` wrappers, and legacy V1 RPC rejection (`42501 Client upgrade required`).
  - `supabase/migrations/202612230011_v2_m24_permissions_and_audit.sql` — Append-only migration `011`: validated granular `permission_overrides` & per-grant `permissions` (strictly excluding Admin-only capabilities), independent immutable `public.terminology_audit_log` (with backfill & immutability trigger, zero cascade delete on `entry_history`), Admin-only `permanent_delete` with confirmation check, backend-enforced `glossary_export_snapshot_v2`, Admin-only `glossary_admin_audit_v2`, and `admin_upsert_member_v2` bumping `glossary_state` for live session permission updates.
  - `supabase/migrations/202612230012_v2_m24_detailed_audit.sql` — Append-only migration `012`: adds `operation_source` and `batch_id` to `public.terminology_audit_log`, enriches before/after snapshots with `account_name`/`product_name`/`category_name` across all 8 audited fields, groups multi-chunk imports and bulk operations under one `batch_id`, and adds three strictly Admin-only server-side paginated RPCs (`glossary_admin_audit_page_v2`, `glossary_admin_audit_batch_v2`, `glossary_admin_access_audit_v2` with secret-key stripping).
  - `supabase/functions/admin-users/index.ts` — Server-side Edge Function handling live Admin verification, user creation with temporary password, profile/role/overrides/grant editing, suspension + global session revocation, reactivation + B-5 60-min JWT expiry safeguard, admin password reset + session revocation, and self-service mandatory password change.
  - `src/domain/permissions.ts` — Role templates, granular global/scoped permission evaluation, scope presets, summaries, password-strength & CSPRNG temporary password helpers.
  - `src/domain/routes.ts` — Hash-based router (`glossary`, `admin-users`, `admin-terminology-audit`, `admin-audit-history`) compatible with Firebase Hosting Spark, Cloudflare Pages, offline PWA caching (canonical `'/'`), page refresh, and Back/Forward history.
  - `src/domain/auditDiff.ts` — Complete 8-field terminology audit diff engine (`Source`, `Target`, `Category`, `Product`, `Part of Speech`, `Glossary type`, `Notes`, `Example sentences`) and full snapshot formatter.
  - `src/domain/locales.ts` — Curated localization BCP-47 catalog with dynamic `Intl.DisplayNames` human-readable/regional/native search filtering.
  - `src/LocaleCombobox.tsx` — Accessible WAI-ARIA searchable language combobox (mouse + keyboard + Escape + full BCP-47 validation).
  - `src/PasswordChangeGate.tsx` — Mandatory first-login / post-reset password change screen blocking workspace access until changed.
  - `src/UsersPage.tsx` — Dedicated Admin-only `Users` page (`#/admin/users`) for user directory, filters, creation/editing with granular permissions, suspension, reactivation, and password resets.
  - `src/TerminologyAuditPage.tsx` — Dedicated Admin-only `Terminology Audit` page (`#/admin/terminology-audit`) with server-side pagination/filtering, 8-field diffs, expandable full snapshots, grouped batch/import expansion, and direct `Restore entry` + `Delete permanently` (with explicit confirmation).
  - `src/AuditHistoryPage.tsx` — Dedicated Admin-only `Audit History` page (`#/admin/audit-history`) with server-side pagination/filtering for user administration events.
  - `tests/admin-runtime.mjs` — Local Node/PostgreSQL parity runtime for `/functions/v1/admin-users`.
  - `tests/unit/m24-rbac.test.ts` — Unit tests for RBAC role templates, granular per-account/per-product overrides, overlapping grant union, searchable locales, route parsing, 8-field audit diffs, `Source only`/`Target only` search modes, and password helpers.
  - `tests/db-v2-m24-rbac.test.mjs` — PostgreSQL 17 security tests for V1→V2 explicit role mapping, zero auto-admin promotion, last-admin guard, password-change lock, suspension, legacy V1 RPC blocking, `pg-safeupdate`, `search_path = ''`, granular permissions (Uber vs Cisco), backend-enforced export, soft/permanent delete, immutable terminology audit, 8-field enriched snapshots, multi-chunk batch grouping, server-side pagination, access-audit secret stripping, and Admin-only enforcement.
  - `tests/e2e/m24-rbac-and-users.spec.mjs` & `tests/e2e/m24-review-enhancements.spec.mjs` — Chromium + WebKit end-to-end suites covering Admin, PM, Scoped Translator, forced password change, granular permissions, separate protected Admin pages, direct unauthorized URL denial, Back/Forward & reload, grouped batch expansion, server-side pagination, direct permanent deletion from Terminology Audit, live session updates, searchable language combobox, import warning guide, clean accordion activity, simplified search modes, and dark-theme narrow `390px` responsive layouts.
- **Hygiene Verified:** Zero credentials, zero `service_role` keys in `dist/`, zero customer files, and zero private emails in Git.

---

## 5. Approved V2 Product Decisions and Requirements

All twelve core decisions (`D-V2-01`–`D-V2-12`, approved `2026-12-22`), the `2026-12-23` M2.3 extension, and the `2026-12-23` M2.4 review requirements are binding across M2.1–M2.5:

| ID | Binding Decision |
| --- | --- |
| **D-V2-01** | Shared category catalogue across all accounts and products. User-facing `"Scope"` renamed to `"Product"`; account-wide (`product_id IS NULL`) labeled **`All`**; immutable default Category **`General`**. |
| **D-V2-02** | Block category archival when active terms exist unless the operator explicitly confirms an **audited, atomic reassignment to `General`**. |
| **D-V2-03** | Up to **4 optional examples** per term (`Source & Target` or `Target only`), max **`4,000` Unicode code points** per field. |
| **D-V2-04** | Allow legitimate **homographs with different Parts of Speech**; preserve duplicate and contextual-conflict protection within the same POS. |
| **D-V2-05** | Allow legacy imports without POS as **`Unclassified`** (`NULL`). Preserve unknown legacy provenance (`NULL`) without fabricating metadata. |
| **D-V2-06** | Show contributor/editor **`display_name`** to workspace members; restrict full email addresses strictly to authorized Admin user administration. Hide technical revision numbers from normal glossary views while retaining revision tracking internally. |
| **D-V2-07** | Use secure temporary passwords with **mandatory first-login password change enforced on the backend** (`must_change_password = true`), preserving session-revocation and suspension safeguards. |
| **D-V2-08** | Keep Account **read-only** in Edit Term; allow authorized Product changes. |
| **D-V2-09 + M2.4 Review** | **Configurable Granular RBAC over Role Templates:** `Admin`, `PM`, and `Translator` provide default permission templates; Admins may override shared/global catalog permissions (`manageAccounts`, `manageProducts`, `manageCategories`, `manageLanguagePairs`) and 15 per-scope operational permissions per `Account > Product > Language pair` (e.g., enabling Customer Glossary creation on one client account/product but not another). Overlapping grants combine via deterministic union without expanding product-specific writes to `All`. User administration, permission assignment, global terminology audit, and permanent deletion remain strictly **Admin-only**. All non-permanent deletions use soft deletion (archive) with Admin inspection/restoration; permanent deletion requires explicit Admin confirmation and preserves an independent immutable audit record without cascade-deleting history. |
| **D-V2-10** | Reuse existing `user-glossary-test` staging infrastructure (Supabase + Firebase Spark) for V2 qualification; keep V1 production isolated. |
| **D-V2-11** | **CRITICAL SECURITY RULE:** Never automatically promote existing V1 users to Admin during migration `009`. Require explicit pre-seeded rows in `glossary_private.v2_role_assignments` with at least one active Admin; reject all legacy V1 read/write RPCs (`42501 Client upgrade required`). |
| **D-V2-12** | **Export Readability & Interoperability:** 11 human- and AI-ready exports (AI-ready Markdown, Excel, PDF, HTML, TXT, TBX-Basic DCA, JSON/XML), excluding UUIDs/emails, enforced server-side via `glossary_export_snapshot_v2`. |

---

## 6. Completed Milestones and Verification Results

| Milestone | Status & Commit | Verification Evidence |
| --- | --- | --- |
| **V1.0.0 Production Release** | **LIVE** — tag `v1.0.0` (`b1a98726`) | Full independent audits (M2 Rev1/Rev2, M3A/Rev1), live Supabase qualification (B-1–B-5), accepted B-6 browser matrix, B-7 Firebase Hosting Spark cutover, encrypted baseline backup + unattended macOS `launchd` daily backup (`../V1_FINAL_QUALIFICATION_REPORT.md`). |
| **M2.1 — Schema 007, Categories, Homographs & Platform Seam** | **APPROVED & COMMITTED** (`7eaf92cc`) | Migration `007` live upgrade from V1.0.0 (`001`–`006`), immutable `General`, audited atomic category reassignment, creator immutability trigger, homographs, `src/platform/` seam; 4 screenshots in `../v2_planning/m21_screenshots/`. |
| **M2.2 — 6-Row Form, Compact Table, POS Tooltips & Accordion** | **APPROVED & COMMITTED** (`fec6e4ff`) | 6-row form, `Product`/`All` rename, compact table, WCAG hover/focus POS tooltips, inline accordion, search toggle removal, legacy V1 non-fabrication; 9 screenshots in `../v2_planning/m22_screenshots/`. |
| **M2.3 — V2 Formats, Large Imports, Customer Merge & Hierarchy** | **APPROVED & COMMITTED** (`9a6e813f`) | All 11 exports / 9 imports, real-world Excel & CAT/Xbench TXT compatibility, 25k-row chunked imports, invalid-row exclusion + rejected CSV, Customer Glossary Merge (`008`), segmented provenance control, approved auto-categories, two-column accordion, `Account > Product > Language pair` hierarchy; 8 screenshots in `../v2_planning/m23_ext_screenshots/` & previews in `../v2_planning/m23_export_previews/`. |

---

## 7. Current M2.4 Implementation and Pending Manual Acceptance

M2.4 (initial implementation + both 2026-12-23 Product Owner feedback rounds) is **implemented and fully verified locally**, awaiting Product Owner final acceptance before checkpoint-committing:

1. **Separate, Navigable Protected Administration Pages (`src/domain/routes.ts`, `src/main.tsx`, `src/UsersPage.tsx`, `src/TerminologyAuditPage.tsx`, `src/AuditHistoryPage.tsx`):**
   - Replaces the previous tabbed `Users` modal with three dedicated Admin-only pages accessible via top header navigation alongside `Glossary` (`#/`): **`Users`** (`#/admin/users`), **`Terminology Audit`** (`#/admin/terminology-audit`), and **`Audit History`** (`#/admin/audit-history`).
   - Top admin navigation is hidden from non-Admins; direct navigation to any admin URL renders an explicit `Administrator access required` page with zero admin API calls, backed by server-side `42501`/`403` enforcement.
   - Hash routing keeps canonical `'/'` intact for Firebase Hosting Spark, Cloudflare Pages, offline PWA `shell-worker.js`, browser Back/Forward navigation, and page reload (preserving `persistSession: false` zero-token storage).
2. **Detailed 8-Field Terminology Audit, Grouped Batch Summaries & Direct Permanent Deletion (`migrations 011–012`):**
   - Independent, immutable `public.terminology_audit_log` enriched with `operation_source` (`single`, `import`, `merge_customer`, `bulk_move`, `bulk_archive`, `bulk_restore`, `category_reassign`), `batch_id`, and resolved `account_name`/`product_name`/`category_name` snapshots across all 8 fields: **Source, Target, Category, Product, Part of Speech, Glossary type (Provenance), Notes, and Example sentences**.
   - Server-side paginated and filterable `glossary_admin_audit_page_v2` + `glossary_admin_audit_batch_v2` (grouped summary cards for multi-row imports and bulk actions with inline paginated per-entry expansion) and separate `glossary_admin_access_audit_v2` (stripping sensitive credential/token fields).
   - Non-Admin deletion permissions strictly perform soft-delete (archive); Admins can inspect, **Restore entry**, or **Delete permanently** (with explicit confirmation checkbox) directly from **Terminology Audit** as well as **Recycle Bin**, permanently removing the glossary record while preserving both `terminology_audit_log` and `entry_history` (no cascade delete).
3. **Granular Configurable Permissions (`011` + `admin-users` + `UsersPage.tsx`):**
   - Preserves Admin, PM, and Translator role templates while allowing Admins to configure explicit global/shared catalog permissions (`manageAccounts`, `manageProducts`, `manageCategories`, `manageLanguagePairs`) and 15 per-scope operational permissions per `Account > Product > Language pair` (with quick presets and inline scope badges).
   - Enforced server-side across PostgreSQL RLS, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`, `glossary_export_snapshot_v2`, and `admin-users` (strictly rejecting Admin-only or unknown keys). Permission updates bump `glossary_state` so active browser sessions synchronize changes live.
4. **Search Filter Simplification, Searchable Language Selectors, Import Warning Clarity & Clean Accordion Activity:**
   - Removed `"Source & target"` search mode; kept **`Source only`** (default) and **`Target only`** with locale-aware matching (`src/Workspace.tsx`, `src/domain/glossary.ts`).
   - Accessible WAI-ARIA `LocaleCombobox` across `LanguageDialog` and custom scope language pairs (85+ curated BCP-47 locales searchable by language, region, native name, or code).
   - Clear **Import validation summary** separating blocking errors, ambiguous matches, and non-blocking contextual alternative review warnings.
   - Technical revision numbers hidden from the expanded term accordion and workspace footer while retaining optimistic revision tracking internally.

### Latest M2.4 Local Automated Verification (2026-12-23, Exit Code 0)

| Command | Result |
| --- | --- |
| `npm run lint` | **PASS** (0 errors) |
| `npm run typecheck` | **PASS** |
| `npm run test` | **PASS — 82/82** (7 Node + 75 Vitest across 13 files) |
| `npm run build` | **PASS** (verified zero `service_role` / secrets in `dist/`) |
| `npm run test:db` | **PASS — 30/30** (PG 17, migrations `001`–`012`, `pg-safeupdate`, `search_path = ''`, explicit V1→V2 mapping, legacy V1 RPC blocking, granular Uber/Cisco permissions, soft/permanent delete, immutable 8-field audit, multi-chunk batch grouping, server-side pagination, access-audit secret stripping, Admin-only denial) |
| `PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup` | **PASS — 1/1** (verifies `terminology_audit_log`, `member_grants`, `admin_audit_log`, `language_pairs`, RLS & all V2/audit RPCs) |
| `npm run test:smoke` | **PASS — 2/2** (Chromium + WebKit) |
| `npm run test:e2e` | **PASS — 60/60** (30 Chromium + 30 WebKit, including `m24-rbac-and-users.spec.mjs` & `m24-review-enhancements.spec.mjs` — separate Admin pages, direct unauthorized URL denial, Back/Forward & reload, grouped batch expansion, pagination, direct permanent deletion from Terminology Audit, and `Source only`/`Target only` search) |
| Visual UI Inspection | **PASS** — 16 rendered screenshots verified in `../v2_planning/m24_screenshots/` (`01`–`16`, including dedicated `Users`, `Terminology Audit`, grouped import expansion, direct permanent deletion modal, `Audit History`, and dark-narrow `390px` responsive layouts) |

**Pending Acceptance:** Product Owner manual review on the refreshed isolated multi-role local preview (`http://127.0.0.1:4177`).

---

## 8. Known Issues, Technical Debt, and Planned Improvements

- **Future V2.1 Full English/Turkish UI Localization (Planned Post-V2):** Scheduled for V2.1 after M2.5; keep UI labels centralized in `src/domain/labels.ts`.
- **macOS `SHMMNI=32` / Orphaned `embedded-postgres` SHM Segments:** Stop the local preview cleanly and prune stale 56-byte `NATTCH=0` segments before running `test:db` or `test:e2e` (command in §12).
- **Stale Sentence in Planning Doc vs `D-V2-11`:** Ignore pre-correction references in Sections 10/12 of `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md`; migration `009` strictly enforces **`D-V2-11`**.
- **Dependabot PR #3:** Intentionally deferred; do not touch unless separately authorized.
- **Home-Network TLS `ECONNRESET` on Cloudflare `*.pages.dev` / `*.workers.dev`:** Mitigated in production and staging by Firebase Hosting Spark (`*.web.app` / `*.firebaseapp.com`).
- **V1 Production Backup Off-Device Replication:** Daily encrypted backups run unattended via macOS `launchd` to `~/Library/Application Support/UserGlossary/prod_backups/`; OneDrive replication remains manual.
- **Documented Format & V1 Compatibility Limitations:** PDF export is canvas/image-based (non-searchable, max 250 pages); TBX-Basic DCA is inherently lossy for 6 of 12 POS values, provenance, and paired bilingual examples; Vite emits a `>500 kB` advisory warning for lazy-loaded `xlsx`/`@cantoo/pdf-lib` chunks; native Windows 10, Edge PWA install, and native Safari automation remain unverified from V1 B-6.

---

## 9. Remaining M2.5 Scope

### Milestone M2.5 — Staging Qualification, Performance, Recovery & Cutover Prep *(Next after M2.4 approval)*
- Deploy V2 (`007`–`012` + `supabase/functions/admin-users` + V2 frontend bundle) to isolated staging (`user-glossary-test` Supabase `dnjaupodwqbkurrgexrd` + Firebase Hosting Spark `user-glossary-test.web.app`).
- Rehearse live `v1.0.0` (`001`–`006`) → V2 (`007`–`012`) upgrade on staging/backup copy using explicit `glossary_private.v2_role_assignments` (`D-V2-11`) — verifying zero auto-admin promotion and `terminology_audit_log` backfill.
- Verify live `admin-users` Edge Function on Supabase Free (create user, temp password, mandatory first-login password change, edit granular permissions/grants, suspend + session revocation, B-5 60-min reactivate safeguard, admin password reset, last-admin protection, access & terminology audit).
- Re-benchmark 1,000-row V2 import and Customer Merge into 5,000 entries + 6,000-entry RLS-filtered snapshot & export latency/egress within Supabase Free `8s` statement timeout.
- Rehearse V1-tab → V2 Service Worker transition confirming legacy V1 RPC calls fail cleanly with `Client upgrade required` without data loss.
- Update encrypted backup/restore verification scripts for migrations `007`–`012` (`categories`, `language_pairs`, `member_grants`, `admin_audit_log`, `terminology_audit_log`, V2 RLS/RPCs), rehearse fresh-target restore, audit CSP/headers/Cache Storage (zero private data), and deliver the V2 Qualification Report for Product Owner cutover authorization.

---

## 10. Future V3 Tauri Desktop Application Plans

- **Target:** Native Windows & macOS desktop apps using **Tauri 2 + React + TypeScript + Rust**.
- **Scope Boundary:** **Do NOT add Tauri, Rust, or desktop packaging dependencies during V2.**
- **V2 Architectural Guardrails to Preserve for V3:** Keep all platform-dependent operations routed through `src/platform/` (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`), keep `src/domain/`, `src/formats/`, `src/api.ts`, and React components platform-independent with zero embedded backend secrets.

---

## 11. Relevant Specification and Documentation Paths

### Inside Repository (`outputs/UserGlossary-Codex/`)
- `AGENTS.md` — Repository engineering rules, Permanent Definition of Done, and CI handoff policy (read first).
- `README.md` — Project overview and local setup.
- `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md` — Core product/architecture baseline (updated through M2.4 review).
- `docs/FORMATS.md` — Authoritative 11-export / 9-import format, Customer Merge, auto-category & validation contract.
- `docs/BACKUP_RESTORE.md`, `docs/RELEASE.md` — Encrypted backup/restore and release runbooks.
- `supabase/migrations/` — `202612170001_core.sql` through `202612230012_v2_m24_detailed_audit.sql`.
- `supabase/functions/admin-users/index.ts` — Server-side user administration Edge Function.

### Local Planning & Qualification Evidence on This Mac (`../` sibling `outputs/`)
- `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` — Approved V2 master specification & technical plan (`D-V2-01`–`D-V2-12`).
- `../v2_planning/run_m24_local_preview.mjs` — Isolated local M2.4 multi-role preview server runner (`http://127.0.0.1:4177`, migrations `001`–`012`).
- `../v2_planning/benchmark_large_imports.mjs` & `../v2_planning/m23_large_import_benchmark.json` — M2.3 large-import benchmark harness and empirical results.
- `../v2_planning/m21_screenshots/`, `../v2_planning/m22_screenshots/`, `../v2_planning/m23_ext_screenshots/`, `../v2_planning/m24_screenshots/` (`01`–`16`), `../v2_planning/m23_export_previews/` — Visual QA and multilingual export preview artifacts.
- `../V1_FINAL_QUALIFICATION_REPORT.md` — Final V1.0.0 qualification, B-1–B-7 evidence, and production go-live record.

---

## 12. Local Setup, Test, and Preview Commands

**Prerequisites on this Mac:** Node.js `>= 22.18`, npm lockfile (`npm ci`), Playwright Chromium & WebKit browsers installed, Homebrew `libpq@17` (`/opt/homebrew/opt/libpq@17/bin`) for `test:backup`.

```bash
# Run from repository root (outputs/UserGlossary-Codex/)
npm run lint
npm run typecheck
npm run test          # 82 unit tests (7 Node + 75 Vitest across 13 files)
npm run build         # TypeScript check + production Vite build

# Stop any running local preview & clear orphaned embedded-postgres SHM before DB/E2E suites:
pkill -TERM -f "embedded-postgres.*ug-" 2>/dev/null || true
sleep 1
ipcs -mob | awk '$1=="m" && $7==0 && $8==56 {print $2}' | xargs -n 1 ipcrm -m 2>/dev/null || true

# Integration, backup, smoke & E2E suites (use disposable local PG 17, zero hosted access):
npm run test:db       # 30 PostgreSQL 17 integration & security tests (001-012)
PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup   # 1 backup/restore test
npm run test:smoke    # 2 Chromium + WebKit smoke tests
npm run test:e2e      # 60 Chromium + WebKit E2E tests
```

**Isolated Local M2.4 Multi-Role Interactive Preview:**
```bash
node ../v2_planning/run_m24_local_preview.mjs
```
- Builds the current working tree into a temporary directory, starts a disposable local PostgreSQL 17 instance with migrations `001`–`012` and the local `/functions/v1/admin-users` parity runtime, locks CSP to `http://127.0.0.1:4177` (zero hosted Supabase connections), and prints the synthetic local demo accounts to stdout on startup.
- Stop the preview server before running `npm run test:db` or `npm run test:e2e` to avoid macOS `SHMMNI=32` contention.

---

## 13. Production and Staging Isolation Rules

- **Production Is LIVE & Strictly Off-Limits Without Explicit PO Authorization:**
  - Production Firebase Hosting: `user-glossary-prod.web.app` / `user-glossary-prod.firebaseapp.com` (Spark free tier).
  - Production Supabase Project Ref: `cajulfczyzqatcjeulfo` (PostgreSQL 17.12, migrations `001`–`006`, public signup & anonymous sign-in disabled).
  - Unattended Daily Encrypted Backup: macOS `launchd` job writing to `~/Library/Application Support/UserGlossary/prod_backups/` (do not modify, disable, or auto-delete backups; keep decryption keys separate).
  - Git Baseline: Keep `main` and annotated tag `v1.0.0` at `b1a98726747b1c4017de226d19de85dda1fbf384`.
- **Staging (Reserved for M2.5 Qualification — Do Not Touch During Local M2.4 Review):**
  - Staging Supabase Project Ref: `dnjaupodwqbkurrgexrd` (`user-glossary-test`).
  - Staging Hosting: Firebase Spark (`user-glossary-test.web.app`) plus preserved Cloudflare staging deployments.
- **Operational Guardrails:** Free-tier resources only; never enable paid plans or Firebase Blaze; never commit `.env.local`, API keys, passwords, database dumps, or real customer glossary files; never continuously poll, monitor, or rerun GitHub Actions CI.

---

## 14. Explicit Instructions for the Next Development Agent

1. **Cold-Start Verification (First Turn):**
   - Run `git status`, `git branch -vv`, and `git log -n 4 --oneline` inside `outputs/UserGlossary-Codex/`. Confirm you are on `feature/v2-development` (`HEAD = 9a6e813f`) and that `main` and `v1.0.0` remain at `b1a98726747b1c4017de226d19de85dda1fbf384`.
   - Read `AGENTS.md`, this `PROJECT_HANDOVER.md`, and `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` before changing any code.
   - Check whether the local preview server (`run_m24_local_preview.mjs` on port `4177`) is running before running `test:db`/`test:e2e`.
2. **Immediate Pending Gate (M2.4 → M2.5):**
   - Do **NOT** commit M2.4 changes, push `feature/v2-development`, touch staging/production, or start M2.5 until the Product Owner confirms final M2.4 acceptance.
   - Once the Product Owner approves M2.4:
     1. Create a clean local checkpoint commit for M2.4 on `feature/v2-development` (confirming zero stray/secret files are staged).
     2. Proceed to **M2.5** (isolated staging qualification on `user-glossary-test` Supabase `dnjaupodwqbkurrgexrd` + Firebase Hosting Spark `user-glossary-test.web.app`) — keeping production (`cajulfczyzqatcjeulfo` / `user-glossary-prod.web.app`) strictly untouched.
3. **Permanent Verification & Handover Discipline:**
   - Apply the `AGENTS.md` **Permanent Definition of Done** to every milestone and update `PROJECT_HANDOVER.md` at the end of every milestone and before switching Antigravity accounts.
