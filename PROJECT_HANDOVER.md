# User Glossary — Project Handover

**Last Updated:** 2026-12-23  
**Active Phase:** V2 Development — Milestone **M2.3** (including Customer Glossary Update/Merge, Segmented Provenance Control, Automatic Category Creation, Two-Column Expanded Accordion, and `Account > Product > Language pair` Hierarchy) implemented & locally verified; awaiting Product Owner manual retest approval before checkpointing M2.3 and starting **M2.4**.  
**Maintenance Rule:** Update this file after every completed milestone and before switching Antigravity accounts or development agents. Never record passwords, tokens, API keys, private user information, or customer glossary content here.

---

## 1. Product Vision and Project Objectives

User Glossary is a small, centralized, shared terminology dictionary for localization teams working across client accounts and products. Its core goal is consistent multilingual terminology usage with strong backend-enforced data integrity, lossless interoperability, and minimal operating cost (free-tier feasible).

- **In Scope:** `Account -> Product -> Language pair` organization, account-wide (`All`) vs product-specific terminology isolated per language pair, shared categories with approved auto-creation during import, structured Part of Speech, User Glossary vs Customer Glossary provenance & safe customer-glossary merge/update, bilingual/target-only example sentences, multilingual search and CRUD, homograph and contextual-conflict governance, bulk operations, 11 export / 9 import formats (human- and AI-ready), reversible archive/restore and audit history, granular RBAC with in-app user administration (M2.4), encrypted backup/restore, and cross-platform Windows/macOS compatibility.
- **Explicit Non-Goals:** Not a CAT tool, QA engine, translation engine, document analysis/term extraction platform, billing system, or AI runtime integration.

---

## 2. Technology Stack and Architecture

- **Frontend:** React `19.3`, TypeScript `6.0`, Vite `8.4`, plain CSS (`src/style.css`), `lucide-react`, zero-secret static PWA shell (`shell-worker.js` caches static assets only — never private glossary data, tokens, or API responses).
- **Backend:** Supabase (Auth + PostgREST + PostgreSQL `17.12`, ICU/UTF-8, `pg-safeupdate` enabled). All write invariants, optimistic revision locking, duplicate/conflict rules, customer-merge provenance protection, history recording, and membership/RBAC checks are enforced in PostgreSQL (`glossary_private` `SECURITY DEFINER` helpers with `SET search_path = ''`, strict RLS, zero direct client table write grants).
- **Hosting (V1 Production & Staging):** Firebase Hosting Spark (free tier) + Supabase Free.
- **Module Boundaries (`src/`):**
  - `src/Workspace.tsx`, `src/Editor.tsx`, `src/ProvenanceControl.tsx`, `src/CategoriesDialog.tsx`, `src/Management.tsx`, `src/ExportDialog.tsx`, `src/Updates.tsx`, `src/main.tsx` — React UI & state.
  - `src/api.ts` — Supabase Auth & RPC boundary (publishable key only; Vite build rejects non-publishable keys).
  - `src/domain/` — Pure domain logic: `model.ts`, `labels.ts` (centralized UI labels structured for future V2.1 i18n), `glossary.ts` (validation, NFC/locale folding, homograph/conflict rules), `preview.ts` (column mapping, validation, category proposal), `customerMerge.ts` (Customer Glossary match/diff/ambiguity engine), `importBatch.ts` (chunked batching for create & merge, upfront revalidation, idempotent resume, rejected-row CSV), `markdown.ts`, `exportFilename.ts`.
  - `src/formats/` — Lazy-loaded file format adapters: `index.ts`, `common.ts`, `text.ts` (CSV/TSV/TXT/JSON/HTML), `excel.ts` + `ooxml.ts` + `workbook.worker.ts` (bounded SheetJS + `fflate` + `saxes` Web Worker), `xml.ts` (XML/TBX), `pdf.ts` (`@cantoo/pdf-lib`).
  - `src/platform/` — Platform abstraction seam for future V3 desktop reuse (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`).
- **Database Migrations (`supabase/migrations/`):** Append-only SQL migrations `001`–`006` (deployed in V1 production) plus `007` (M2.1 committed on `feature/v2-development`) and `008` (M2.3 extension uncommitted on `feature/v2-development`). Migrations `001`–`007` must never be edited.

---

## 3. Repository, Active Branch, and Latest Commits

- **GitHub Remote:** `https://github.com/fatihemres/UserGlossary.git` (Private)
- **Frozen V1.0.0 Production Baseline (`main` & `v1.0.0`):**
  - Branch `main` / `origin/main` and annotated tag `v1.0.0` → commit `b1a98726747b1c4017de226d19de85dda1fbf384` (*Merge pull request #6: M3C-01 add term account selector*).
  - **Do not alter `main`, `v1.0.0`, or deployed production.**
- **Active Development Branch (Local Only — NOT pushed to `origin`):**
  - Branch: `feature/v2-development`
  - Latest Commit (`HEAD`): `fec6e4ff564f471af184806fe23249e265b29d79` — *feat(v2): implement M2.2 6-row term form, compact table, POS tooltips and inline accordions*
  - Prior V2 Checkpoint: `7eaf92cc9d153466123f5614d5a0f3a31e919a1e` — *M2.1: shared categories, V2 terminology schema 007, homographs and platform seam*

---

## 4. Current Working Tree and Uncommitted Changes

`feature/v2-development` currently holds the complete **uncommitted M2.3 implementation (core + PO extension)** awaiting Product Owner manual retest approval (do not commit until approved):

- **Modified Tracked Files (28):**
  - Core UI & API: `src/Editor.tsx`, `src/ExportDialog.tsx`, `src/Management.tsx`, `src/Workspace.tsx`, `src/api.ts`, `src/style.css`
  - Domain & Format adapters: `src/domain/markdown.ts`, `src/domain/model.ts`, `src/domain/preview.ts`, `src/formats/common.ts`, `src/formats/excel.ts`, `src/formats/index.ts`, `src/formats/ooxml.ts`, `src/formats/pdf.ts`, `src/formats/text.ts`, `src/formats/xml.ts`
  - Docs & Config: `docs/FORMATS.md`, `package.json`
  - Updated regression & harness tests: `tests/postgres.mjs`, `tests/backup.test.mjs`, `tests/e2e/app.spec.mjs`, `tests/e2e/m22-term-form-and-accordion.spec.mjs`, `tests/e2e/release.spec.mjs`, `tests/e2e/smoke.spec.mjs`, `tests/unit/formats.test.ts`, `tests/unit/m2-revision.test.ts`, `tests/unit/markdown.test.ts`, `tests/unit/rev2.test.ts`
- **Untracked Files (13):**
  - `PROJECT_HANDOVER.md` — This handover document.
  - `supabase/migrations/202612230008_v2_m23_merge_and_pairs.sql` — Append-only migration `008`: `public.language_pairs`, `glossary_snapshot` `languagePairs` & `archivedCategories`, `apply_change` `language_pair` creation & archived-category shadow guard, and `glossary_private.batch` `merge_customer` op with server-side non-customer overwrite blocking.
  - `src/ProvenanceControl.tsx` — Shared two-option segmented control (`User Glossary` | `Customer Glossary`) with M2.4 RBAC guard prop (`canWriteCustomerGlossary`) and legacy V1 preservation.
  - `src/domain/labels.ts` — Centralized UI copy constants prepared for future V2.1 English/Turkish localization.
  - `src/domain/customerMerge.ts` — Pure Customer Glossary merge/diff/ambiguity resolution engine.
  - `src/domain/importBatch.ts` — Sequential bounded batching (`create` and `merge_customer`), upfront revalidation, duplicate-free / update-idempotent resume, and formula-safe rejected-row CSV generation.
  - `tests/db-v2-m23.test.mjs` — PostgreSQL 17 integration tests for `007 -> 008` live upgrade, `language_pairs` RLS/isolation, `pg-safeupdate`, archived-category protection, and `merge_customer` atomic update & user-entry protection.
  - `tests/unit/m23-v2-formats.test.ts`, `tests/unit/m23-real-world-imports.test.ts`, `tests/unit/m23-large-import.test.ts`, `tests/unit/m23-merge-and-hierarchy.test.ts` — M2.3 unit regression suites.
  - `tests/e2e/m23-import-export.spec.mjs`, `tests/e2e/m23-extension.spec.mjs` — Chromium & WebKit E2E regression suites.
- **Hygiene Verified:** Zero customer files, zero customer terminology, zero credential files in Git.

---

## 5. Approved V2 Product Decisions and Requirements

All twelve core decisions (`D-V2-01`–`D-V2-12`, approved `2026-12-22`) plus the `2026-12-23` M2.3 extension requirements are binding across M2.1–M2.5:

| ID | Binding Decision |
| --- | --- |
| **D-V2-01** | Shared category catalogue across all accounts and products. User-facing `"Scope"` renamed to `"Product"`; account-wide (`product_id IS NULL`) labeled **`All`**; immutable default Category **`General`**. |
| **D-V2-02** | Block category archival when active terms exist unless the operator explicitly confirms an **audited, atomic reassignment to `General`** (recording `entry_history` per reassigned term). |
| **D-V2-03** | Up to **4 optional examples** per term; each independently `Source & Target` (bilingual) or `Target only`; max **`4,000` Unicode code points** per field; incomplete/empty examples rejected client- and DB-side. |
| **D-V2-04** | Allow legitimate **homographs with different Parts of Speech**; preserve duplicate and contextual-conflict protection within the same POS (or legacy `NULL` POS). |
| **D-V2-05** | Allow legacy imports without POS as **`Unclassified`** (`NULL`). Preserve unknown legacy provenance (`NULL`) without fabricating metadata. |
| **D-V2-06** | Show contributor **`display_name`** to workspace members; restrict full email addresses strictly to authorized Admin user administration. |
| **D-V2-07** | Use secure temporary passwords with **mandatory first-login password change enforced on the backend** (`must_change_password = true` blocks glossary access until changed), preserving session-revocation and suspension safeguards. |
| **D-V2-08** | Keep Account **read-only** in Edit Term; allow authorized Product changes. |
| **D-V2-09** | **RBAC Matrix:** **Admin** manages users, roles, grants, and global glossary. **PM** manages all glossary accounts, products, categories, terms, imports, and exports. **Translator** accesses assigned scopes only, creates `user_contribution` entries, edits only their own non-customer-glossary entries, and exports only authorized records (no catalog management, import, archive, restore, bulk move, or creating/editing `customer_glossary`). |
| **D-V2-10** | Reuse existing `user-glossary-test` staging infrastructure (Supabase + Firebase Spark) for V2 qualification; keep V1 production isolated. |
| **D-V2-11** | **CRITICAL SECURITY RULE:** Do **NOT** automatically promote existing V1 users to Admin during the M2.4 RBAC migration. Require an explicit, verified role-assignment plan; enforce V2 authorization on all legacy RPCs/reads and safely disable legacy V1 write RPCs at cutover. |
| **D-V2-12** | **Export Readability & Interoperability:** AI-ready scope-grouped `USER_GLOSSARY.md` (reference data only, no invented provenance precedence); formatted Excel (column widths, frozen header, auto-filter, wrap, formula guard), readable multilingual/RTL PDF, responsive CSP-locked HTML, structured TXT, standards-compliant TBX-Basic DCA (explicitly disclosing lossiness), lossless JSON v2 & XML v2. Exclude internal UUIDs, private emails, and unnecessary admin metadata by default; enforce export scope on backend; include EN/TR/EL/AR previews in evidence. |
| **M2.3 Ext (`2026-12-23`)** | (1) **Customer Glossary Update/Merge** matching strictly by Account, Product, Language Pair, normalized Source, POS, and contextual identity with before/after diffs, omitted-field preservation, explicit ambiguity resolution, zero silent deletes, and strict User Glossary protection; (2) **User Glossary / Customer Glossary segmented control** in Add Term, Edit Term, and Import (preserving legacy `NULL` provenance, per-row V2 file provenance, and M2.4 Translator restrictions); (3) **Approved Automatic Category Creation** during import (valid committable rows only, normalized reuse, `General` default, never silently reactivating archived categories); (4) **Two-column Expanded Term Accordion** (left: metadata/notes/activity; right: stacked example cards; vertically stacked on narrow screens); (5) **`Account -> Product -> Language pair` hierarchy** (`en-US -> tr-TR`, `ar-SA`, `el-GR`, `de-DE` + existing locales; independent pairs per product without duplicating accounts/products; language-pair-specific `All` entries); (6) **Future V2.1 EN/TR UI Localization** prepared via centralized labels without implementing full i18n yet. |

---

## 6. Completed Milestones and Verification Results

| Milestone | Status & Commit | Verification Evidence |
| --- | --- | --- |
| **V1.0.0 Production Release** | **LIVE** — tag `v1.0.0` (`b1a98726`) | Full independent audits (M2 Rev1/Rev2, M3A/Rev1), live Supabase qualification (B-1–B-5), accepted B-6 browser matrix, B-7 Firebase Hosting Spark cutover, encrypted baseline backup + unattended macOS `launchd` daily backup (`../V1_FINAL_QUALIFICATION_REPORT.md`). |
| **M2.1 — Schema 007, Categories, Homographs & Platform Seam** | **APPROVED & COMMITTED** (`7eaf92cc`) | Migration `202612220007_v2_terminology.sql` verified via live upgrade from exact V1.0.0 (`001`–`006`), immutable `General`, audited atomic category reassignment, creator immutability trigger, homographs, `src/platform/` seam; 4 visual screenshots in `../v2_planning/m21_screenshots/`. |
| **M2.2 — 6-Row Form, Compact Table, POS Tooltips & Accordion** | **APPROVED & COMMITTED** (`fec6e4ff`) | Full 6-row form, `Product`/`All` rename, compact table, WCAG hover/focus POS tooltips, inline accordion with accidental-toggle isolation, search toggle removal, legacy V1 non-fabrication; 9 screenshots in `../v2_planning/m22_screenshots/`. |

---

## 7. Current M2.3 Implementation and Pending Manual Acceptance

M2.3 (core + `2026-12-23` extension) is **implemented and fully verified locally**, awaiting Product Owner manual retest before checkpoint-committing:

1. **All 11 Export & 9 Import V2 Format Adapters (`D-V2-12`):** Scope-grouped AI-ready Markdown, formatted XLSX/XLS (widths, frozen header, auto-filter, wrap, formula guard), CSV/TSV/TXT (`apostrophe-v2`), lossless JSON v2 & XML v2, TBX-Basic 1.2.1 DCA with lossiness warnings, CSP-locked HTML, multilingual/RTL PDF; zero UUIDs/emails; legacy V1 import compatibility; EN/TR, EN/AR RTL, EN/EL previews in `../v2_planning/m23_export_previews/`.
2. **Real-World External Excel & CAT/Xbench TXT Compatibility:** Context-aware OOXML inspection (`src/formats/ooxml.ts`) supporting ordinary Excel formatting/AutoFilter/Data Validation/themes/hyperlinks while preserving formula/macro/OLE/XXE/ZIP-bomb rejection; literal-quote CAT/Xbench `.txt`/`.tsv` parsing + UTF-16LE/BE BOM + ragged rows + header toggle.
3. **Large Glossary Imports & Explicit Invalid-Row Exclusion:** Benchmarked sustainable Supabase Free limits (`25,000` rows, `16 MiB` file, `48 MiB` expanded OOXML, sequential `<= 500`-row / `<= 4 MiB` batches, live progress, cancellation, safe idempotent resume). Distinct `Source is required` / `Target is required` diagnostics, formula-safe **Download rejected rows (.csv)**, and explicit opt-in **Exclude invalid rows** (`Import valid entries`) with upfront revalidation.
4. **Customer Glossary Update/Merge & Segmented Provenance Control:** Consistent **`User Glossary` | `Customer Glossary`** segmented control in Add Term, Edit Term, and Import (`src/ProvenanceControl.tsx`, default `User Glossary` for new entries, preserves unknown legacy `NULL` provenance and native V2 per-row provenance, respects future M2.4 Translator restrictions). Customer Merge matches strictly by Account, Product, Language Pair, normalized Source, POS, and contextual notes; updates unambiguous matches while preserving omitted metadata, creator immutability, and audit history; leaves unchanged and absent terms untouched; blocks overwriting User Glossary / legacy entries on both UI and PostgreSQL (`glossary_batch('merge_customer', ...)` in migration `008`); displays **Added, Updated, Unchanged, Conflicts, Invalid** counts with inline **before → after** diffs and explicit per-row resolution for ambiguous matches.
5. **Approved Automatic Category Creation During Import:** Presents unique normalized proposed new categories strictly for valid committable rows (reusing normalized active equivalents, defaulting blanks to `General`, rejecting archived categories in UI and DB rather than silently reactivating/shadowing them), creating approved categories once before batched term commits.
6. **Redesigned Two-Column Expanded Term Accordion:** Left column stacks Glossary type, contributor name (where applicable), Part of Speech, Notes, and Creation/Modification Activity with subtle dividers; Right column renders Example sentences exclusively in stacked, visually separated cards clearly distinguishing `Source · <locale>`, `Target · <locale>`, and `Target only` badges with multiline/Unicode/RTL preservation; stacks vertically on narrow viewports (`<= 760px`) in light and dark themes.
7. **`Account -> Product -> Language pair` Hierarchy:** Append-only `public.language_pairs` table (migration `008`, RLS-protected, backfilled without moving records), supporting `en-US -> tr-TR`, `en-US -> ar-SA`, `en-US -> el-GR`, `en-US -> de-DE` plus all existing locales independently per account & product without duplicating accounts or products; Product selection surfaces its available pairs (plus inherited `All` pairs) and allows adding new pairs; `All` entries, search, import, export, duplicate detection, and future M2.4 grants stay strictly isolated by language pair.

### Latest M2.3 Local Automated Verification (2026-12-23, Exit Code 0)

| Command | Result |
| --- | --- |
| `npm run lint` | **PASS** (0 errors) |
| `npm run typecheck` | **PASS** |
| `npm run test` | **PASS** — **73/73** (7 Node + 66 Vitest across 12 files) |
| `npm run build` | **PASS** |
| `npm run test:db` | **PASS** — **26/26** (PG 17, migrations `001`–`008`, `pg-safeupdate` & RLS verified) |
| `PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup` | **PASS** — **1/1** (includes `language_pairs` restoration & RLS checks) |
| `npm run test:smoke` | **PASS** — **2/2** (Chromium + WebKit) |
| `UG_CAPTURE_M23_EXT=1 npm run test:e2e` | **PASS** — **56/56** (Chromium + WebKit) |
| Visual UI Inspection | **PASS** — 8 screenshots verified in `../v2_planning/m23_ext_screenshots/` (`01`–`08`, covering Add/Edit segmented provenance, 2-column light/dark/narrow accordion, Language pair hierarchy, and Customer Merge diffs/categories) |

**Pending Acceptance:** Product Owner manual review on the isolated local preview (`http://127.0.0.1:4177`) covering Customer Glossary Merge, segmented provenance control, automatic category creation, two-column accordion, `Account > Product > Language pair` (`tr-TR`, `ar-SA`, `el-GR`, `de-DE`), and real-world Excel/Xbench TXT files.

---

## 8. Known Issues, Technical Debt, and Planned Improvements

- **Future V2.1 Full English/Turkish UI Localization (Planned Post-V2):**
  - Full application UI localization (`en` / `tr`) is explicitly scheduled for **V2.1**, after V2 feature scope (`M2.4` + `M2.5`) is completed and qualified.
  - Do **not** implement full i18n framework/translations during M2.3–M2.5. Keep new UI labels and messages centralized in `src/domain/labels.ts` (avoiding hardcoded duplication) so V2.1 can introduce clean locale message catalogs (`en.ts`, `tr.ts`) and a user language switcher cleanly.
- **macOS `SHMMNI=32` / Orphaned `embedded-postgres` SHM Segments:** Force-killing a local preview process can leave 56-byte unattached SysV shared-memory segments behind, causing `shmget: No space left on device` in `test:db`. Always stop the preview server cleanly and prune stale 56-byte `NATTCH=0` segments before running `test:db` (command in §12).
- **Stale Sentence in Planning Doc vs `D-V2-11`:** Sections 10 and 12 of `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` still contain two pre-correction references saying existing V1 members become `admin`; **ignore those** and strictly enforce **`D-V2-11`** (no automatic admin promotion; explicit verified role-assignment plan required in M2.4).
- **Dependabot PR #3:** Intentionally deferred; do not touch unless separately authorized.
- **Home-Network TLS `ECONNRESET` on Cloudflare `*.pages.dev` / `*.workers.dev`:** Observed on ordinary DNS without `1.1.1.1`; mitigated in production and staging by Firebase Hosting Spark (`*.web.app` / `*.firebaseapp.com`).
- **V1 Production Backup Off-Device Replication:** Daily encrypted backups run unattended via macOS `launchd` to `~/Library/Application Support/UserGlossary/prod_backups/`; OneDrive replication remains manual due to intentional macOS folder-privacy restrictions.
- **Documented Format & V1 Compatibility Limitations:** PDF export is canvas/image-based (non-searchable, max 250 pages); TBX-Basic DCA is inherently lossy for 6 of 12 POS values, provenance, and paired bilingual examples (disclosed in UI and `docs/FORMATS.md`); Vite emits a `>500 kB` advisory warning for lazy-loaded `xlsx`/`@cantoo/pdf-lib` chunks; native Windows 10, Edge PWA install, and native Safari automation remain documented as unverified from V1 B-6.

---

## 9. Remaining M2.4 and M2.5 Scope

### Milestone M2.4 — Granular RBAC & In-App User Administration *(Next after M2.3 approval)*
- **Database Migrations `009` & `010` (Append-Only after `008`, `pg-safeupdate` & `search_path = ''` compliant):**
  - `009`: Extend `public.provisioned_members` (`role`, `display_name`, `must_change_password`, `suspended_at`), create `public.member_grants` (Account, optional Product, optional Language Pair, `can_edit_account_wide`) and `public.admin_audit_log`. Enforce **`D-V2-11`** strictly (abort upgrade if any active V1 member lacks an explicit verified role assignment or if `0` active admins exist — **never auto-promote V1 users to Admin**). Add last-admin protection trigger and backend enforcement that `must_change_password = true` blocks all glossary read/write/export access. Replace coarse V1 RLS across `accounts`, `products`, `language_pairs`, `glossary_entries`, and `entry_history` with non-recursive `SECURITY DEFINER` helpers (`can_read_account`, `can_read_product`, `can_read_entry`, `can_write_entry`, `caller_role`).
  - `010`: V2 RPCs (`glossary_me`, `glossary_clear_password_flag`, `glossary_snapshot_v2`, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`) enforcing `D-V2-09` role/scope/provenance/own-entry rules (Translators strictly denied `customer_glossary` writes, `merge_customer`, catalog mutations, `language_pair` creation if restricted, imports, archive/restore, bulk move) and disabling/version-gating legacy V1 write RPCs (`glossary_write`, `glossary_batch`) so stale V1 Service Worker clients cannot corrupt V2 metadata or bypass RBAC.
- **Server-Side Edge Function (`supabase/functions/admin-users/`):**
  - Exclusive home of privileged Supabase Auth Admin API calls (`SUPABASE_SERVICE_ROLE_KEY` stays strictly server-side; never in frontend bundles). Verifies live caller session (`auth.getUser`) + active `admin` status on every call; supports create user with secure temporary password (`must_change_password = true`), edit roles/grants, reset password + revoke sessions, suspend (`0s` DB cutoff + global GoTrue sign-out + `suspended_at`), reactivate (with 60-minute JWT expiry compromise warning per B-5), last-admin protection, and `admin_audit_log`.
- **Frontend UI & Security Tests:**
  - Wire `canWriteCustomerGlossary` on `<ProvenanceControl>` in `Editor.tsx` and `Management.tsx` (disabled for Translators; strictly enforced on backend).
  - Admin-only In-App User Management UI (user list, add user, edit roles & scoped grants, reset password, suspend/reactivate); forced first-login password-change gate; role-aware Workspace/Management/Export UI.
  - Exhaustive negative PostgreSQL RLS/RPC & Edge Function security tests (cross-account, cross-product, cross-locale, Translator editing others' or `customer_glossary` entries, `merge_customer` denied for Translators, `must_change_password` bypass attempts, suspended/revoked tokens, last-admin removal, legacy V1 RPC write rejection).

### Milestone M2.5 — Staging Qualification, Performance, Recovery & Cutover Prep
- Deploy V2 (`007`–`010` + `admin-users` + V2 frontend bundle) to isolated staging (`user-glossary-test` Supabase `dnjaupodwqbkurrgexrd` + Firebase Hosting Spark `user-glossary-test.web.app`).
- Rehearse live `v1.0.0` → V2 upgrade on staging/backup copy with explicit role assignment (`D-V2-11`).
- Re-benchmark 1,000-row V2 import and Customer Merge into 5,000 entries + 6,000-entry RLS-filtered snapshot latency/egress within Supabase Free `8s` timeout.
- Rehearse V1-tab → V2 Service Worker transition verifying legacy V1 writes fail cleanly without data loss.
- Update dump verification scripts for migrations `007`–`010`, rehearse encrypted backup → fresh-target restore, audit CSP/headers/Cache Storage (zero private data), and deliver V2 Qualification Report for Product Owner cutover approval.

---

## 10. Future V3 Tauri Desktop Application Plans

- **Target:** Native Windows & macOS desktop apps using **Tauri 2 + React + TypeScript + Rust**.
- **Scope Boundary:** **Do NOT add Tauri, Rust, or desktop packaging dependencies during V2.**
- **V2 Architectural Guardrails to Preserve for V3:**
  - Keep all platform-dependent operations routed through `src/platform/` (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`, and `runtime.ts` when added) so V3 can swap browser Web APIs for Tauri plugins without rewriting UI or domain logic.
  - Keep `src/domain/`, `src/formats/`, `src/api.ts`, and React components pure, platform-independent TypeScript + plain CSS with responsive desktop layouts, `Cmd`/`Ctrl` shortcut parity, full keyboard/focus accessibility, and zero embedded backend secrets.

---

## 11. Relevant Specification and Documentation Paths

### Inside Repository (`outputs/UserGlossary-Codex/`)
- `AGENTS.md` — Repository engineering rules, Permanent Definition of Done, and CI handoff policy (read first).
- `README.md` — Project overview and local setup.
- `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md` — Core product/architecture baseline.
- `docs/FORMATS.md` — Authoritative 11-export / 9-import format, Customer Merge, auto-category & validation contract (updated `2026-12-23`).
- `docs/BACKUP_RESTORE.md`, `docs/RELEASE.md` — Encrypted backup/restore and release runbooks.
- `supabase/migrations/` — `202612170001_core.sql` through `202612230008_v2_m23_merge_and_pairs.sql`.

### Local Planning & Qualification Evidence on This Mac (`../` sibling `outputs/`)
- `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` — Approved V2 master specification & technical plan (`D-V2-01`–`D-V2-12`).
- `../v2_planning/run_m23_local_preview.mjs` — Isolated local M2.3 preview server runner (`http://127.0.0.1:4177`, seeds EN/TR, EN/AR, EN/EL, EN/DE).
- `../v2_planning/benchmark_large_imports.mjs` & `../v2_planning/m23_large_import_benchmark.json` — M2.3 large-import benchmark harness and empirical results.
- `../v2_planning/m21_screenshots/`, `../v2_planning/m22_screenshots/`, `../v2_planning/m23_ext_screenshots/`, `../v2_planning/m23_export_previews/` — Visual QA and multilingual export preview artifacts.
- `../V1_FINAL_QUALIFICATION_REPORT.md` — Final V1.0.0 qualification, B-1–B-7 evidence, and production go-live record.

---

## 12. Local Setup, Test, and Preview Commands

**Prerequisites on this Mac:** Node.js `>= 22.18`, npm lockfile (`npm ci`), Playwright Chromium & WebKit browsers installed, Homebrew `libpq@17` (`/opt/homebrew/opt/libpq@17/bin`) for `test:backup`.

```bash
# Run from repository root (outputs/UserGlossary-Codex/)
npm run lint
npm run typecheck
npm run test          # 73 unit tests (Node + Vitest across 12 files)
npm run build         # TypeScript check + production Vite build

# Stop any running local preview & clear orphaned embedded-postgres SHM before DB/E2E suites:
pkill -TERM -f "embedded-postgres.*ug-" 2>/dev/null || true
sleep 1
ipcs -mob | awk '$1=="m" && $7==0 && $8==56 {print $2}' | xargs -n 1 ipcrm -m 2>/dev/null || true

# Integration, backup, smoke & E2E suites (use disposable local PG 17, zero hosted access):
npm run test:db       # 26 PostgreSQL 17 integration & migration tests (001-008)
PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup   # 1 backup/restore test
npm run test:smoke    # 2 Chromium + WebKit smoke tests
npm run test:e2e      # 56 Chromium + WebKit E2E tests
```

**Isolated Local M2.3 Interactive Preview:**
```bash
node ../v2_planning/run_m23_local_preview.mjs
```
- Builds the current working tree into a temporary directory, starts a disposable local PostgreSQL 17 instance with migrations `001`–`008` and synthetic multilingual data (`en-US -> tr-TR`, `ar-SA`, `el-GR`, `de-DE`), locks CSP to `http://127.0.0.1:4177` (zero hosted Supabase connections), and prints the synthetic local test accounts to stdout on startup.
- Stop the preview server before running `npm run test:db` or `npm run test:e2e` to avoid macOS `SHMMNI=32` contention.

---

## 13. Production and Staging Isolation Rules

- **Production Is LIVE & Strictly Off-Limits Without Explicit PO Authorization:**
  - Production Firebase Hosting: `user-glossary-prod.web.app` / `user-glossary-prod.firebaseapp.com` (Spark free tier).
  - Production Supabase Project Ref: `cajulfczyzqatcjeulfo` (PostgreSQL 17.12, migrations `001`–`006`, public signup & anonymous sign-in disabled).
  - Unattended Daily Encrypted Backup: macOS `launchd` job writing to `~/Library/Application Support/UserGlossary/prod_backups/` (do not modify, disable, or auto-delete backups; keep decryption keys separate).
  - Git Baseline: Keep `main` and annotated tag `v1.0.0` at `b1a98726747b1c4017de226d19de85dda1fbf384`.
- **Staging (Reserved for M2.5 Qualification — Do Not Touch During Local M2.3/M2.4 Work):**
  - Staging Supabase Project Ref: `dnjaupodwqbkurrgexrd` (`user-glossary-test`).
  - Staging Hosting: Firebase Spark (`user-glossary-test.web.app`) plus preserved Cloudflare staging deployments.
- **Operational Guardrails:**
  - Free-tier resources only; never enable paid plans or Firebase Blaze.
  - Never commit `.env.local`, API keys, passwords, database dumps, or real customer glossary files.
  - Never continuously poll, monitor, or rerun GitHub Actions CI (`AGENTS.md` Permanent CI Handoff Policy).

---

## 14. Explicit Instructions for the Next Development Agent

1. **Cold-Start Verification (First Turn):**
   - Run `git status`, `git branch -vv`, and `git log -n 4 --oneline` inside `outputs/UserGlossary-Codex/`. Confirm you are on `feature/v2-development` and that `main` and `v1.0.0` remain at `b1a98726747b1c4017de226d19de85dda1fbf384`.
   - Read `AGENTS.md`, this `PROJECT_HANDOVER.md`, and `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` before changing any code.
   - Check whether the local preview server (`run_m23_local_preview.mjs` on port `4177`) is running if the Product Owner asks to test or before running `test:db`/`test:e2e`.
2. **Immediate Pending Gate (M2.3 → M2.4):**
   - Do **NOT** commit M2.3 changes, push `feature/v2-development`, or start M2.4 until the Product Owner confirms M2.3 manual acceptance (or reports any additional M2.3 defects to fix first).
   - Once the Product Owner approves M2.3:
     1. Create a clean local checkpoint commit for M2.3 on `feature/v2-development` (confirming zero customer files or stray files are staged).
     2. Begin **M2.4** (append-only migrations `009` & `010`, Edge Function `admin-users`, In-App User Admin UI, and `canWriteCustomerGlossary` RBAC wiring) strictly following `D-V2-06`, `D-V2-07`, `D-V2-09`, and especially **`D-V2-11`** (no auto-admin promotion on upgrade; backend enforcement of `must_change_password`; legacy RPC cutover safety).
3. **Permanent Verification & Handover Discipline:**
   - Apply the `AGENTS.md` **Permanent Definition of Done** to every milestone: lint, typecheck, unit tests, PostgreSQL 17 integration & upgrade tests, backup/restore test, production build, Chromium + WebKit smoke & E2E tests, and actual rendered visual inspection (desktop, narrow, light/dark, RTL).
   - Keep all new UI strings centralized in `src/domain/labels.ts` ready for V2.1 English/Turkish UI localization, without implementing full i18n until V2.1.
   - Keep all work local with synthetic fixtures until the Product Owner explicitly authorizes staging deployment (M2.5) or pushing a PR.
   - Update `PROJECT_HANDOVER.md` at the end of every milestone and whenever handing off between Antigravity accounts.
