# User Glossary — Project Handover

**Last updated** 2026-12-29

**V2.1.1 is on hold for independent review.** Work from `hotfix/v2.1.1-p1`, based on the V2.1.0 release at `91f1b8602f517e560462cd818d2edbc1474ced0e`. Keep V2.2 separate. The 2026-12-25 production notes below are historical.

[Qualification 52569492992](https://github.com/fatihemres/UserGlossary/actions/runs/52569492992) passed Windows and four other jobs at `d7852d1e`. Ubuntu Chromium failed during a language switch. The local tests now verify that the new scope is active before opening the editor. They also open the export snapshot before simulating a competing change. See the [reproduction and validation record](docs/IMPLEMENTATION_REPORT.md#v211-workspace-and-export-synchronization). Review the local commit before requesting owner approval to push and run a fresh [six-check qualification](docs/RELEASE.md#ci-and-release-candidate-qualification-gate) on that exact SHA. Local testing used macOS ARM64. Hosted qualification remains open on all four platforms. Staging and production require separate approval.

**Maintenance Rule:** Update this file after every completed milestone and before switching Antigravity accounts or development agents. Never record passwords, tokens, API keys, private user information, or customer glossary content here.

---

## 1. Product Vision and Project Objectives

User Glossary is a small, centralized, shared terminology dictionary for localization teams working across client accounts and products. Its core goal is consistent multilingual terminology usage with strong backend-enforced data integrity, granular configurable role-based access control, immutable auditing, lossless interoperability, and minimal operating cost (free-tier feasible).

- **In Scope:** `Account -> Product -> Language pair` organization with searchable BCP-47 language selection, account-wide (`All`) vs product-specific terminology isolated per language pair, shared categories with approved auto-creation during import, structured Part of Speech, User Glossary vs Customer Glossary provenance & safe customer-glossary merge/update, bilingual/target-only example sentences, multilingual search (`Source only` / `Target only`) and CRUD, homograph and contextual-conflict governance, bulk operations, 11 export / 9 import formats (human- and AI-ready), reversible soft deletion (archival) + Admin-only permanent deletion with preserved immutable audit history, configurable granular RBAC over `Admin` / `PM` / `Translator` templates with in-app user administration and backend-enforced mandatory password changes, encrypted backup/restore, and cross-platform Windows/macOS compatibility.
- **Explicit Non-Goals:** Not a CAT tool, QA engine, translation engine, Phrase/TMS integration, document analysis/term extraction platform, billing system, or AI runtime integration.

---

## 2. Technology Stack and Architecture

- **Frontend:** React `19.3`, TypeScript `6.0`, Vite `8.4`, plain CSS (`src/style.css`), `lucide-react`, zero-secret static PWA shell (`shell-worker.js` caches static assets only — never private glossary data, tokens, or API responses).
- **Backend:** Supabase (Auth + PostgREST + PostgreSQL `17.12`, ICU/UTF-8, `pg-safeupdate` enabled) plus narrow server-side Edge Function (`supabase/functions/admin-users/index.ts`, zero third-party dependencies). All write invariants, optimistic revision locking, duplicate/conflict rules, customer-merge provenance protection, immutable terminology audit recording, mandatory password-change locking, session/JWT revocation, last-admin serialization, backend-enforced export scoping, and granular configurable RBAC are enforced in PostgreSQL (`glossary_private` `SECURITY DEFINER` helpers with `SET search_path = ''`, strict RLS, zero direct client table write grants, and legacy V1 RPC rejection).
- **Hosting (Production & Staging):** Firebase Hosting Spark (free tier) + Supabase Free.
- **Module Boundaries (`src/`):**
  - `src/Workspace.tsx`, `src/Editor.tsx`, `src/Tooltip.tsx`, `src/ProvenanceControl.tsx`, `src/LocaleCombobox.tsx`, `src/CategoriesDialog.tsx`, `src/Management.tsx`, `src/ExportDialog.tsx`, `src/UsersPage.tsx`, `src/TerminologyAuditPage.tsx`, `src/AuditHistoryPage.tsx`, `src/PasswordChangeGate.tsx`, `src/Updates.tsx`, `src/main.tsx` — React UI, accessible tooltips, state & protected hash-based navigation (`#/`, `#/admin/users`, `#/admin/terminology-audit`, `#/admin/audit-history`).
  - `src/api.ts` — Supabase Auth, V2 RPCs (`glossary_me`, `glossary_snapshot_v2`, `glossary_export_snapshot_v2`, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`, `glossary_admin_audit_page_v2`, `glossary_admin_audit_batch_v2`, `glossary_admin_access_audit_v2`), and `/functions/v1/admin-users` boundary (publishable key only; Vite build rejects non-publishable keys; zero `service_role` in browser bundles).
  - `src/domain/` — Pure domain logic: `model.ts`, `permissions.ts`, `routes.ts`, `auditDiff.ts`, `locales.ts`, `labels.ts` (prepared for future V2.1 EN/TR UI localization), `glossary.ts`, `preview.ts`, `customerMerge.ts`, `importBatch.ts`, `markdown.ts`, `exportFilename.ts`.
  - `src/formats/` — Lazy-loaded file format adapters: `index.ts`, `common.ts` (`maxBatchRows = 250`, `maxImportRows = 25000`), `text.ts`, `excel.ts` + `ooxml.ts` + `workbook.worker.ts`, `xml.ts`, `pdf.ts`.
  - `src/platform/` — Platform abstraction seam for future V3 desktop reuse (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`).
- **Database Migrations (`supabase/migrations/`):** Append-only SQL migrations `001`–`015` (all live in production `cajulfczyzqatcjeulfo` and staging `dnjaupodwqbkurrgexrd`). Existing migrations `001`–`015` must never be edited.

---

## 3. Repository, Branches, and Release Tags

- [GitHub repository](https://github.com/fatihemres/UserGlossary) (public).
- **Hotfix baseline** [v2.1.0](https://github.com/fatihemres/UserGlossary/tree/v2.1.0) at `91f1b860`.
- **Previous** [v2.0.1](https://github.com/fatihemres/UserGlossary/tree/v2.0.1) points to `e566e57de090104f8b481e6c7e15e18f0cf4b25c`. [Release qualification 51745216748](https://github.com/fatihemres/UserGlossary/actions/runs/51745216748) passed on this commit.
- **Previous** `v2.0.0` remains at `3fcf4f3a28f06167974999e850f922a3bc2591ea`.
- **Preserved Historical V1.0.0 Tag:** `v1.0.0` → `b1a98726747b1c4017de226d19de85dda1fbf384` (untouched)
- Use the annotated tag for reproducible builds. The post-deployment documentation on `main` is separate from the qualified frontend.

---

## 4. Production environment on 2026-12-25

- **Firebase Hosting** serves [web.app](https://user-glossary-prod.web.app/) and [firebaseapp.com](https://user-glossary-prod.firebaseapp.com/). Both origins passed asset, header, upgrade and offline checks. The active Service Worker shell is `79efc11b3d1abd709426b99773035b8d8b14dd347e2b7bfe0b98c74b8f64e78b`.
- **Authentication** now obtains a fresh session before reloading the member profile after a mandatory password change. If automatic sign-in fails, sign in manually with the new password. Existing tabs must close before the new worker activates. Save drafts first.
- **Scope** was Hosting only. Production accepted the public configuration with email authentication enabled, signup disabled and anonymous users disabled. The backup schedule file and verifier matched their pre-release hashes. No backend or user data changes were made.

### Historical V2.0.0 baseline from 2026-12-24

The following figures describe the original cutover. No new user or glossary inventory was taken for V2.0.1.

- **Production Supabase:** `cajulfczyzqatcjeulfo` (`user-glossary-prod`, PostgreSQL `17.12`, UTF-8, ICU, Free tier, `12.84 MB` / `500 MB`, migrations `001`–`015` applied, `11/11` tables RLS enabled, `0/64` invalid `search_path` functions, `disable_signup = true`, `anonymous_users = false`, `admin-users` Edge Function `ACTIVE` with `ALLOWED_ORIGINS="https://user-glossary-prod.web.app,https://user-glossary-prod.firebaseapp.com"`).
- **Previous Firebase Hosting shell** `975dfdcfedb45cda00f9bc0097a0a822dde42a4c195b1ea104db6581684b3948`.
- **Production Data & Users:** Exact V1 data preserved (`revision = 2`, `active_entries_sha256` exact match, `0` fabricated POS/provenance/category metadata, `1` active account, `1` active entry, `1` history row, `1` backfilled terminology audit row, `2` active provisioned Admins explicitly mapped per `D-V2-11` retaining existing UUIDs/passwords/active status, `0` staging users or synthetic entries).
- **Production Unattended Daily Encrypted Backups (`com.userglossary.prod-backup`):**
  - Directory: `~/Library/Application Support/UserGlossary/prod_backups/` (keys separate in `~/.config/user-glossary-backup-keys/`).
  - Schedule preserved: Daily `09:30` local + hourly catch-up + `RunAtLoad`, automatic deletion disabled (`false`), manual OneDrive replication policy unchanged.
  - Verifier upgraded cleanly to V2 (`prod_verify_dump.cjs`, `verifierVersion: "v2-m25-015"`, exact V1 rollback originals saved in `~/Library/Application Support/UserGlossary/bin/.v1_backup/`).
  - Pre-V2 encrypted backup (`user-glossary-prod_20261224T062105Z`) copied manually to OneDrive; first V2 encrypted baseline backup (`user-glossary-prod_20261224T063322Z`) verified `PASS` (`11` tables, `15` RPCs, `31` private functions, `3/3` `age` SHA-256 `MATCH`, `5` total local backups preserved).

---

## 5. Completed Milestones and Verification Results

| Milestone | Status & Commit / Tag | Verification Evidence |
| --- | --- | --- |
| **V1.0.0 Production Release** | **HISTORICAL** — tag `v1.0.0` (`b1a98726`) | Full V1 audits, live qualification (B-1–B-7), production go-live (`../V1_FINAL_QUALIFICATION_REPORT.md`). |
| **M2.1** | **SHIPPED** (`7eaf92cc`) | Migration `007`, shared categories, immutable `General`, homographs, creator immutability, `src/platform/` seam. |
| **M2.2** | **SHIPPED** (`fec6e4ff`) | 6-row form, `Product`/`All` labels, compact table, WCAG hover/focus POS tooltips, inline accordion, legacy V1 non-fabrication. |
| **M2.3** | **SHIPPED** (`9a6e813f`) | 11 export / 9 import V2 formats, real-world Excel & CAT/Xbench TXT compatibility, 25k chunked imports, rejected CSV, Customer Merge (`008`), segmented provenance control, auto-categories, two-column accordion, `Account > Product > Language pair`. |
| **M2.4** | **SHIPPED** (`45a84d5e`) | Protected Admin pages (`Users`, `Terminology Audit`, `Audit History`), 8-field & grouped audit, Admin permanent delete, granular RBAC (`009`–`012`), `admin-users` Edge Function, `LocaleCombobox`, import warning guide, simplified search. |
| **M2.5 & V2.0.0 Production Cutover** | **HISTORICAL** — tag **`v2.0.0`** (`3fcf4f3a`) | Staging qualification (`../v2_qualification/V2_FINAL_QUALIFICATION_REPORT.md`) + live production cutover & verification (`../v2_production_cutover/V2_0_0_PRODUCTION_QUALIFICATION_REPORT.md`). |
| **V2.0.1 frontend** | **HISTORICAL** — `v2.0.1` (`e566e57d`) | [Production verification](docs/RELEASE.md#v201-production-release) covers both Firebase domains and the fresh-session regression. |
| **V2.1 UI/UX Refinement** | **RELEASED** — `v2.1.0` | Accessible first-frame viewport-clamped `IconButton` & `PosBadge` tooltips with capture-phase first-Escape dialog safety, inline Add/Edit Term category creation with revision-safe draft recovery, export snapshot isolation, async request lifecycle guards & archived-category guard, `Terminology Log` / `Administrator Log` renaming, full Light/Dark visual polish & `320–1920 px` responsive adaptation (2-column mobile cards & clip-free Admin cards), simplified 6-code-point / 72-UTF-8-byte password policy (`docs/V2_1_UI_UX_REFINEMENT_REPORT.md`). |

---

## 6. Known Limitations, Technical Debt & Next Roadmap (V2.1 / V3)

- **V2.1 — Server-Side Paginated Workspace Reads for >10k Active Pairs:** Full-pair snapshots at 25,000 rows transfer ~`804 KB` gzip; server-side pagination/delta sync is recommended in V2.1 if active single-pair glossaries exceed 10,000 rows under heavy multi-user polling.
- **V2.1 — Full English/Turkish UI Localization:** Planned post-V2.0.0; UI labels remain centralized in `src/domain/labels.ts`.
- **V3 — Tauri 2 Desktop Applications (Windows & macOS):** Reuse `src/platform/` (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`) with platform-independent `src/domain/`, `src/formats/`, `src/api.ts`, and React components (zero Tauri/Rust dependencies currently in repo).
- **Documented Operational & Format Notes:**
  - PDF export is canvas/image-based (non-searchable, max 250 pages); TBX-Basic DCA is inherently lossy for 6 of 12 POS values, provenance, and mixed example ordering; Vite emits a `>500 kB` advisory for lazy-loaded `excel`/`pdf` chunks.
  - Native Windows 10, Edge standalone PWA install, and native Safari automation remain unverified from V1 B-6.
  - Dependabot PR #3 remains deferred until separately authorized.
  - Production encrypted backups remain local-only under `~/Library/Application Support/UserGlossary/prod_backups/` with manual OneDrive replication (never copy `.agekey` to OneDrive).

---

## 7. Relevant Documentation & Evidence Paths

### Inside Repository (`outputs/UserGlossary-Codex/`)
- `AGENTS.md`, `README.md`, `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `docs/FORMATS.md`, `docs/BACKUP_RESTORE.md`, `docs/RELEASE.md`.
- `supabase/migrations/` — `202612170001_core.sql` through `202612230015_v2_m25_snapshot_and_rls_performance.sql`.
- `supabase/functions/admin-users/index.ts`.

### Local Qualification & Production Cutover Evidence on This Mac (`../` sibling `outputs/`)
- `../v2_production_cutover/V2_0_0_PRODUCTION_QUALIFICATION_REPORT.md` — **Final V2.0.0 Production Cutover & Qualification Report.**
- `../v2_production_cutover/V2_PRODUCTION_CUTOVER_PLAN.md`, `prod_migration_output.json`, `prod_post_cutover_verification.json`, `prod_deploy_and_sw_upgrade_output.json`, `prod_live_firebase_webApp_output.json`, `prod_live_firebase_firebaseApp_output.json`.
- `../v2_production_cutover/upgrade_prod_backup_verifier.sh`, `prod_verify_dump_v2.cjs`, `build_v2_prod_firebase_bundle.sh`.
- `../v2_qualification/V2_FINAL_QUALIFICATION_REPORT.md` — Complete M2.5 staging qualification report and 25,000-row capacity analysis.
- `../V1_FINAL_QUALIFICATION_REPORT.md` — Historical V1.0.0 qualification report.

---

## 8. Local Setup and Verification Commands

Use the [local verification steps](README.md#run-locally-without-credentials) from a clean checkout. Keep the preview port 4183 free. Each test cluster owns its temporary directory and loopback port. If interrupted, identify the exact test postmaster and data directory before stopping it. Avoid machine-wide process or shared memory cleanup. Use a fresh isolated environment if ownership is uncertain.

---

## 9. Production Isolation & Next Agent Instructions

1. **Keep production isolated.** Do not modify production Supabase (`cajulfczyzqatcjeulfo`), production Firebase Hosting (`user-glossary-prod`), or `~/Library/Application Support/UserGlossary/` without explicit Product Owner authorization.
2. **Staging (`dnjaupodwqbkurrgexrd` / `user-glossary-test.web.app`):** Preserved for future V2.1 development and testing.
3. **Cold-Start Verification:** Check `git status`, `git branch -vv`, and `git tag -l` (`v1.0.0` at `b1a98726`, `v2.0.0` at `3fcf4f3a`, `v2.0.1` at `e566e57d`), read `AGENTS.md` and this handover before starting any new branch (`feature/v2.1-*` or `feature/v3-*`).
4. **Operational Guardrails:** Free-tier resources only; never commit `.env.local`, API keys, passwords, database dumps, private production emails, or real customer glossary files; never continuously poll GitHub Actions CI.
