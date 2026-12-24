# User Glossary — Project Handover

**Last Updated:** 2026-12-24  
**Active Phase:** V2 Development — Milestone **M2.5 (Staging Qualification & Production Readiness)** **APPROVED & CHECKPOINTED** on `feature/v2-development`. Production preflight and cutover preparation completed with zero production modifications. **STOPPED at the Production Cutover Approval Gate** — awaiting explicit Product Owner role assignments (`D-V2-11`) and cutover authorization before merging into `main`, applying production migrations, deploying V2 to production, upgrading the daily backup verifier, or tagging `v2.0.0`.  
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
- **Hosting (V1 Production & V2 Staging):** Firebase Hosting Spark (free tier) + Supabase Free.
- **Module Boundaries (`src/`):**
  - `src/Workspace.tsx`, `src/Editor.tsx`, `src/ProvenanceControl.tsx`, `src/LocaleCombobox.tsx`, `src/CategoriesDialog.tsx`, `src/Management.tsx`, `src/ExportDialog.tsx`, `src/UsersPage.tsx`, `src/TerminologyAuditPage.tsx`, `src/AuditHistoryPage.tsx`, `src/PasswordChangeGate.tsx`, `src/Updates.tsx`, `src/main.tsx` — React UI, state & protected hash-based navigation (`#/`, `#/admin/users`, `#/admin/terminology-audit`, `#/admin/audit-history`).
  - `src/api.ts` — Supabase Auth, V2 RPCs (`glossary_me`, `glossary_snapshot_v2`, `glossary_export_snapshot_v2`, `glossary_write_v2`, `glossary_batch_v2`, `glossary_records_v2`, `glossary_admin_audit_page_v2`, `glossary_admin_audit_batch_v2`, `glossary_admin_access_audit_v2`), and `/functions/v1/admin-users` boundary (publishable key only; Vite build rejects non-publishable keys; zero `service_role` in browser bundles).
  - `src/domain/` — Pure domain logic: `model.ts`, `permissions.ts`, `routes.ts`, `auditDiff.ts`, `locales.ts`, `labels.ts` (prepared for future V2.1 EN/TR UI localization), `glossary.ts`, `preview.ts`, `customerMerge.ts`, `importBatch.ts`, `markdown.ts`, `exportFilename.ts`.
  - `src/formats/` — Lazy-loaded file format adapters: `index.ts`, `common.ts` (`maxBatchRows = 250`, `maxImportRows = 25000`), `text.ts`, `excel.ts` + `ooxml.ts` + `workbook.worker.ts`, `xml.ts`, `pdf.ts`.
  - `src/platform/` — Platform abstraction seam for future V3 desktop reuse (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`).
- **Database Migrations (`supabase/migrations/`):** Append-only SQL migrations `001`–`006` (live in V1 production) and `007`–`015` (committed on `feature/v2-development`, applied & verified on staging only). Existing migrations `001`–`015` must never be edited.

---

## 3. Repository, Active Branch, and Latest Commits

- **GitHub Remote:** `https://github.com/fatihemres/UserGlossary.git` (Private)
- **Frozen V1.0.0 Production Baseline (`main` & `v1.0.0`):**
  - Branch `main` / `origin/main` and annotated tag `v1.0.0` → commit `b1a98726747b1c4017de226d19de85dda1fbf384` (*Merge pull request #6: M3C-01 add term account selector*).
  - **Do not alter `main`, `v1.0.0`, or deployed production without explicit Product Owner approval.**
- **Active Development Branch (Local Only — NOT pushed to `origin`):**
  - Branch: `feature/v2-development`
  - Latest Commit (`HEAD`): `45a84d5e255a455e753371e2d38bfeb213ac12c8` — *feat(v2): implement M2.4 user management, granular RBAC, protected admin pages, detailed 8-field audit & permanent deletion*
  - Prior V2 Checkpoints:
    - `9a6e813fe001b666904a1970a3b50e50755b4aa4` — M2.3 (V2 format adapters, large imports, customer merge, auto-categories, two-column accordion & language-pair hierarchy)
    - `fec6e4ff564f471af184806fe23249e265b29d79` — M2.2 (6-row term form, compact table, POS tooltips & accordions)
    - `7eaf92cc9d153466123f5614d5a0f3a31e919a1e` — M2.1 (shared categories, V2 terminology schema `007`, homographs & platform seam)

---

## 4. M2.5 Release-Hardening Scope (Checkpointed on `feature/v2-development`)

The final M2.5 checkpoint commit on `feature/v2-development` captures the **strictly scoped release-blocker fixes** discovered and re-verified during live staging qualification (V2 feature scope frozen; zero production changes):

- **Hardened Code, Tests & Docs:**
  - `supabase/functions/admin-users/index.ts` — Compatible with Migration `013` read-only `service_role` member/grant queries and atomic DB-side session/JWT revocation.
  - `src/formats/common.ts` — Lowered chunk size `maxBatchRows` from `500` → `250` (keeping `maxImportRows = 25000`) so sequential hosted import/merge chunks stay ~10x below Supabase Free's `8s` `statement_timeout`.
  - `docs/FORMATS.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `PROJECT_HANDOVER.md` — Updated batch chunk size, migrations `013`–`015`, and M2.5 staging qualification status.
  - `tests/postgres.mjs`, `tests/db-v2-m24-rbac.test.mjs`, `tests/unit/m23-large-import.test.ts`, `tests/e2e/m23-import-export.spec.mjs` — Added migrations `013`–`015` to the migration runner, regression test for concurrent last-admin serialization & permanent pre-revocation JWT rejection, and updated 250-row chunk expectations.
- **Append-Only Migrations (`013`–`015`):**
  - `supabase/migrations/202612230013_v2_m25_security_hardening.sql` — Fixes `M25-BLOCK-01` (read-only `service_role` SELECT on `provisioned_members`, `member_grants`, `admin_audit_log`), `M25-BLOCK-02` (`pg_advisory_xact_lock` serialization in `guard_last_admin()`), and `M25-BLOCK-03` (atomic `revoke_user_sessions` deleting `auth.refresh_tokens` + `auth.sessions` + `tokens_valid_after`/`jwt_not_revoked()` permanently rejecting pre-revocation JWTs even after reactivation).
  - `supabase/migrations/202612230014_v2_m25_batch_performance.sql` — Fixes `M25-BLOCK-04` (`apply_change_v5` / `batch_v2` once-per-batch role verification, inline catalog names in snapshots, single `glossary_state` revision increment per batch, and deduplicated `language_pairs` upserts).
  - `supabase/migrations/202612230015_v2_m25_snapshot_and_rls_performance.sql` — Fixes `M25-BLOCK-05` (InitPlan-friendly `scoped_read` RLS, `member_display_names()` / `caller_grants_for_read()`, `active_scope_pair_lookup` index, streaming `json_agg` + direct `language_pairs` reads in `glossary_snapshot_v2` & `glossary_export_snapshot_v2`) and `M25-BLOCK-06` (`glossary_admin_audit_page_v2` lightweight pre-pagination grouping + covering indexes `term_audit_group_scan_idx`, `term_audit_batch_created_idx`).
- **Hygiene Verified:** Zero credentials, zero `service_role` keys in `dist/` or `../v2_firebase_staging_m25/public/`, zero customer files, and zero private emails in Git.

---

## 5. Approved V2 Product Decisions and Requirements

All twelve core decisions (`D-V2-01`–`D-V2-12`, approved `2026-12-22`), the `2026-12-23` M2.3 extension, and the `2026-12-23` M2.4 review requirements are implemented, locked, and staging-verified:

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
| **D-V2-09 + M2.4 Review** | **Configurable Granular RBAC over Role Templates:** `Admin`, `PM`, and `Translator` templates plus Admin-configurable global catalog permissions and 15 per-scope operational permissions per `Account > Product > Language pair`. User administration, privilege assignment, global terminology audit, and permanent deletion remain strictly **Admin-only**. Non-permanent deletion uses soft deletion (archival); permanent deletion preserves independent immutable audit history. |
| **D-V2-10** | Reuse existing `user-glossary-test` staging infrastructure (Supabase + Firebase Spark) for V2 qualification; keep V1 production isolated. |
| **D-V2-11** | **CRITICAL SECURITY RULE:** Never automatically promote existing V1 users to Admin during migration `009`. Require explicit pre-seeded rows in `glossary_private.v2_role_assignments` with at least one active Admin; reject all legacy V1 read/write RPCs (`42501 Client upgrade required`). |
| **D-V2-12** | **Export Readability & Interoperability:** 11 human- and AI-ready exports (AI-ready Markdown, Excel, PDF, HTML, TXT, TBX-Basic DCA, JSON/XML), excluding UUIDs/emails, enforced server-side via `glossary_export_snapshot_v2`. |

---

## 6. Completed Milestones and Verification Results

| Milestone | Status & Commit | Verification Evidence |
| --- | --- | --- |
| **V1.0.0 Production Release** | **LIVE** — tag `v1.0.0` (`b1a98726`) | Full audits (M2 Rev1/Rev2, M3A/Rev1), live Supabase qualification (B-1–B-5), accepted B-6 browser matrix, B-7 Firebase Hosting Spark cutover, encrypted baseline backup + unattended macOS `launchd` daily backup (`../V1_FINAL_QUALIFICATION_REPORT.md`). |
| **M2.1** | **APPROVED & COMMITTED** (`7eaf92cc`) | Migration `007`, shared categories, immutable `General`, homographs, creator immutability, `src/platform/` seam. |
| **M2.2** | **APPROVED & COMMITTED** (`fec6e4ff`) | 6-row form, `Product`/`All` labels, compact table, WCAG hover/focus POS tooltips, inline accordion, legacy V1 non-fabrication. |
| **M2.3** | **APPROVED & COMMITTED** (`9a6e813f`) | All 11 exports / 9 imports, real-world Excel & CAT/Xbench TXT compatibility, 25k-row chunked imports, invalid-row exclusion + rejected CSV, Customer Glossary Merge (`008`), segmented provenance control, auto-categories, two-column accordion, `Account > Product > Language pair` hierarchy. |
| **M2.4** | **APPROVED & COMMITTED** (`45a84d5e`) | Separate protected Admin pages (`Users`, `Terminology Audit`, `Audit History`), 8-field & grouped terminology audit, direct Admin permanent delete, configurable granular RBAC (`009`–`012`), `admin-users` Edge Function, searchable `LocaleCombobox`, import warning guide, simplified `Source only`/`Target only` search. |
| **M2.5 — Staging Qualification & Production Readiness** | **APPROVED & CHECKPOINTED** *(stopped at PO production cutover gate)* | Complete live hosted qualification on `dnjaupodwqbkurrgexrd` + `user-glossary-test.web.app`/`.firebaseapp.com`; full evidence in `../v2_qualification/V2_FINAL_QUALIFICATION_REPORT.md` & cutover kit in `../v2_production_cutover/`. |

---

## 7. M2.5 Staging Qualification Summary (2026-12-23)

All M2.5 qualification gates **PASSED** on isolated staging (`dnjaupodwqbkurrgexrd` + `user-glossary-test.web.app` / `.firebaseapp.com`) with zero paid services and zero production impact:

1. **Staging Backup & Live V1→V2 Migration (`007`–`015`):**
   - Verified pre-V2 encrypted staging backup (`../m3b_backups/user-glossary-test_preV2_20261223T123101Z`).
   - Rehearsed `D-V2-11` abort-and-rollback safety: applying `009` without `glossary_private.v2_role_assignments` aborted transactionally (`"Automatic Admin promotion is prohibited"`).
   - Applied `007`–`015` cleanly with explicit staging role mappings (`member-a` → Admin, `member-b` → PM, `outsider` → unprovisioned). Exact SHA-256 preservation of all 12 active V1 entries (`0` fabricated POS/provenance/category metadata), `11/11` tables RLS enabled, `0/64` invalid `search_path` functions.
2. **Hosted Security, Edge Function & RBAC Qualification (`15/15 PASS`):**
   - Deployed `supabase/functions/admin-users` with explicit `ALLOWED_ORIGINS` (`user-glossary-test.web.app`, `.firebaseapp.com`, `.pages.dev`).
   - Found & resolved `M25-BLOCK-01` (`service_role` read-only member SELECT), `M25-BLOCK-02` (concurrent last-admin `pg_advisory_xact_lock`), and `M25-BLOCK-03` (atomic session deletion + `tokens_valid_after`/`jwt_not_revoked()` permanently blocking pre-revocation JWTs even after reactivation).
   - Verified all 15 hosted security assertions against final `001`–`015` staging schema (`../v2_qualification/m25_hosted_security_probe_output.json`).
3. **Hosted 25,000-Row Performance, Egress & Live Browser UI Qualification (`PASS`):**
   - Found & resolved `M25-BLOCK-04` (500-row batch `8s` timeout → `014` + `maxBatchRows = 250`), `M25-BLOCK-05` (10k–25k snapshot/RLS timeout → `015` streaming `json_agg` + InitPlan RLS + direct `language_pairs`), and `M25-BLOCK-06` (`40k+`-row `glossary_admin_audit_page_v2` timeout → `015` pre-pagination grouping + covering indexes).
   - Verified live on Supabase Free: **100/100 batches of 250 rows (25,000 rows)** (`median 573 ms`, `p95 792 ms`, `max 1,047 ms`, `0` failures); **25,000-row Admin snapshot** (`2,670 ms`, `17.5 MB` raw / `804 KB` gzip); **25,000-row Translator RLS snapshot** (`4,445 ms`); **25,000-row Admin/Translator export snapshots** (`2,441 ms` / `2,248 ms`); **Customer Merge 250** (`3,960 ms`, stale retry `400` rejected, `25,050` exact rows); **Concurrent Edits** (exact 1 winner, 1 `400 Stale revision`); **40,158-row Audit Pagination** (`938 ms` p1 / `343 ms` p2, grouped 25k expansion `431 ms`); **Live Browser UI at 25,050 rows** (`39 ms` Source / `78 ms` Target search, `480 ms` `.md` / `1,963 ms` `.xlsx` downloads, `1,833 ms` Terminology Audit, `1,821 ms` 25k batch UI expansion, `0` private Cache Storage / token leaks, `0` console/page errors, Translator `#/admin/users` denied with `0` admin API calls).
4. **Live V1→V2 Service Worker Upgrade & Dual-Endpoint Firebase Hosting Verification (`PASS`):**
   - Verified multi-tab V1 (`c2afa905...`) → V2 (`d10bc4e1...`) SW upgrade preserving active tabs, drafts, and dual cache buckets until tab close, retiring V1 cache cleanly on reopen, plus dual-endpoint verification (`user-glossary-test.web.app` & `.firebaseapp.com`, ordinary OS DNS, CSP, HSTS, SHA-256 asset integrity, Native Chrome + Playwright WebKit) on the final `maxBatchRows = 250` staging build (`shellVersion = 669eadf438...`).
5. **Post-V2 Encrypted Backup, Empirical V1 Daily Verifier Check & Fresh-Target Restore Rehearsal (`PASS`):**
   - Created verified encrypted post-V2 staging backup (`../m3b_backups/user-glossary-test_postV2_20261223T140235Z`).
   - **Critical Operational Finding Verified Empirically:** The existing V1 daily production verifier (`~/Library/Application Support/UserGlossary/bin/prod_verify_dump.cjs`) **exits with code 2** on V2 dumps because V1 `member_read` policies were replaced by `scoped_read` in `009`. Upgrading that file to `../v2_qualification/verify_dump_v2.cjs` (`--mode v2`) is mandatory during production cutover.
   - Rehearsed fresh-target transactional restore of the encrypted `postV2` staging backup into a disposable local `ghcr.io/supabase/postgres:17.12.0.010` container: **PASS (`1,400 ms`)** with exact count parity across all 11 tables + `auth.users`, `0` orphans across all integrity queries, `11/11` RLS, `0/64` invalid `search_path`, strict grants, live V2 RPCs, and legacy V1 `42501` rejection.
6. **Full Local Automated Verification on Final `001`–`015` Working Tree (2026-12-23, Exit Code 0):**
   - `npm run lint` (**PASS**), `npm run typecheck` (**PASS**), `npm run test` (**82/82 PASS**), `npm run build` (**PASS**), `npm run test:db` (**31/31 PASS**), `npm run test:backup` (**1/1 PASS**), `npm run test:smoke` (**2/2 PASS**), `npm run test:e2e` (**58/58 + 2/2 smoke = 60/60 PASS**, 30 Chromium + 30 WebKit).

---

## 8. Known Issues, Technical Debt, and Planned Improvements (Non-Blocking / V2.1)

- **V2.1 — Server-Side Paginated Workspace Reads for >10k Active Pairs:** Full-pair snapshots at 25,000 rows are ~`804 KB` gzip (`17.5 MB` raw). While well within Supabase Free's `8s` timeout (`2.67s` Admin / `4.45s` Translator), frequent polling reloads across many concurrent users on >10k-row pairs can accelerate Supabase Free 5 GB/month egress consumption; server-side pagination/delta sync is the top V2.1 scalability enhancement.
- **V2.1 — Full English/Turkish UI Localization:** Planned post-V2; UI labels remain centralized in `src/domain/labels.ts`.
- **Mandatory Cutover Step — Upgrade Local Daily Backup Verifier:** Replace `~/Library/Application Support/UserGlossary/bin/prod_verify_dump.cjs` with `../v2_qualification/verify_dump_v2.cjs` during V2 production cutover so unattended macOS `launchd` backups validate all 11 V2 tables and `scoped_read` policies.
- **Restore Guardrail — Post-Restore Grant Verification:** Always execute `../v2_qualification/m25_verify_restored_v2_db.sql` after any logical restore to confirm `anon`/`authenticated` table grants match strict zero-leak invariants regardless of target `ALTER DEFAULT PRIVILEGES`.
- **macOS `SHMMNI=32` / Orphaned `embedded-postgres` SHM Segments:** Stop local previews and clear stale 56-byte `NATTCH=0` segments before running `test:db` or `test:e2e` (§11).
- **Dependabot PR #3:** Intentionally deferred until separately authorized.
- **Documented Format & Compatibility Limitations:** PDF export is canvas/image-based (non-searchable, max 250 pages); TBX-Basic DCA is inherently lossy for 6 of 12 POS values, provenance, and paired bilingual examples; Vite emits a `>500 kB` advisory warning for lazy-loaded `xlsx`/`@cantoo/pdf-lib` chunks; native Windows 10, Edge PWA install, and native Safari automation remain unverified from V1 B-6; production daily backup OneDrive replication remains manual.

---

## 9. Future V3 Tauri Desktop Application Plans

- **Target:** Native Windows & macOS desktop apps using **Tauri 2 + React + TypeScript + Rust**.
- **Scope Boundary:** **Do NOT add Tauri, Rust, or desktop packaging dependencies during V2.**
- **V2 Architectural Guardrails Preserved for V3:** All platform-dependent operations remain routed through `src/platform/` (`clipboard.ts`, `files.ts`, `shortcuts.ts`, `storage.ts`), with platform-independent `src/domain/`, `src/formats/`, `src/api.ts`, and React components and zero embedded backend secrets.

---

## 10. Relevant Specification and Documentation Paths

### Inside Repository (`outputs/UserGlossary-Codex/`)
- `AGENTS.md` — Repository engineering rules, Permanent Definition of Done, and CI handoff policy (read first).
- `README.md`, `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `docs/FORMATS.md`, `docs/BACKUP_RESTORE.md`, `docs/RELEASE.md`.
- `supabase/migrations/` — `202612170001_core.sql` through `202612230015_v2_m25_snapshot_and_rls_performance.sql`.
- `supabase/functions/admin-users/index.ts` — Server-side user administration Edge Function.

### Local Planning & Qualification Evidence on This Mac (`../` sibling `outputs/`)
- `../v2_qualification/V2_FINAL_QUALIFICATION_REPORT.md` — **Complete M2.5 Staging Qualification Report, Free-Tier Capacity Analysis, Production Cutover & Rollback Runbook, Role Assignment Checklist, and Go-Live Checklist.**
- `../v2_qualification/m25_staging_migration_output.json` — Live V1→V2 migration & `D-V2-11` rehearsal evidence.
- `../v2_qualification/m25_hosted_security_probe_output.json` — Live `15/15` hosted security & RBAC evidence.
- `../v2_qualification/m25_hosted_perf_and_ui_output.json` — Live 25k import/snapshot/merge/concurrency/audit/UI evidence.
- `../v2_qualification/m25_deploy_and_sw_upgrade_output.json`, `m25_live_firebase_webApp_m25_output.json`, `m25_live_firebase_firebaseApp_m25_output.json` — Live V1→V2 SW transition & dual-endpoint Firebase Hosting evidence.
- `../v2_qualification/m25_v1_verifier_on_v2_dump.json`, `m25_v2_restore_rehearsal_output.json`, `verify_dump_v2.cjs`, `m25_verify_restored_v2_db.sql` — Backup compatibility & restore rehearsal artifacts.
- `../v2_planning/V2_MASTER_SPEC_AND_TECHNICAL_PLAN.md` — Approved V2 master specification & technical plan (`D-V2-01`–`D-V2-12`).
- `../V1_FINAL_QUALIFICATION_REPORT.md` — Final V1.0.0 qualification & production go-live record.

---

## 11. Local Setup, Test, and Preview Commands

**Prerequisites on this Mac:** Node.js `>= 22.18`, npm lockfile (`npm ci`), Playwright Chromium & WebKit browsers installed, Homebrew `libpq@17` (`/opt/homebrew/opt/libpq@17/bin`) for `test:backup`.

```bash
# Run from repository root (outputs/UserGlossary-Codex/)
npm run lint
npm run typecheck
npm run test          # 82 unit tests (7 Node + 75 Vitest across 13 files)
npm run build         # TypeScript check + production Vite build

# Clear orphaned embedded-postgres SHM segments if needed before DB/E2E suites:
pkill -TERM -f "embedded-postgres.*ug-" 2>/dev/null || true
sleep 1
ipcs -mob | awk '$1=="m" && $7==0 && $8==56 {print $2}' | xargs -n 1 ipcrm -m 2>/dev/null || true

# Integration, backup, smoke & E2E suites (use disposable local PG 17, zero hosted access):
npm run test:db       # 31 PostgreSQL 17 integration & security tests (001-015)
PATH="/opt/homebrew/opt/libpq@17/bin:$PATH" npm run test:backup   # 1 backup/restore test
npm run test:smoke    # 2 Chromium + WebKit smoke tests
npm run test:e2e      # 60 Chromium + WebKit E2E tests
```

---

## 12. Production and Staging Isolation Rules

- **Production Is LIVE & Strictly Off-Limits Without Explicit PO Cutover Authorization:**
  - Production Firebase Hosting: `user-glossary-prod.web.app` / `user-glossary-prod.firebaseapp.com` (Spark free tier).
  - Production Supabase Project Ref: `cajulfczyzqatcjeulfo` (PostgreSQL 17.12, migrations `001`–`006`, public signup & anonymous sign-in disabled).
  - Unattended Daily Encrypted Backup: macOS `launchd` job writing to `~/Library/Application Support/UserGlossary/prod_backups/` (do not modify until cutover; keep decryption keys separate).
  - Git Baseline: Keep `main` and annotated tag `v1.0.0` at `b1a98726747b1c4017de226d19de85dda1fbf384` until explicit cutover authorization.
- **Staging (Qualified for V2 on 2026-12-23):**
  - Staging Supabase Project Ref: `dnjaupodwqbkurrgexrd` (`user-glossary-test`, migrations `001`–`015`, `admin-users` Edge Function active).
  - Staging Hosting: Firebase Spark (`user-glossary-test.web.app` / `.firebaseapp.com`, `shellVersion = 669eadf438...`) plus preserved Cloudflare staging deployments.
- **Operational Guardrails:** Free-tier resources only; never enable paid plans or Firebase Blaze; never commit `.env.local`, API keys, passwords, database dumps, or real customer glossary files; never continuously poll, monitor, or rerun GitHub Actions CI.

---

## 13. Explicit Instructions for the Next Development Agent

1. **Cold-Start Verification (First Turn):**
   - Run `git status`, `git branch -vv`, and `git log -n 4 --oneline` inside `outputs/UserGlossary-Codex/`. Confirm you are on `feature/v2-development` (clean working tree on the M2.5 checkpoint commit) and that `main` and `v1.0.0` remain untouched at `b1a98726747b1c4017de226d19de85dda1fbf384`.
   - Read `AGENTS.md`, this `PROJECT_HANDOVER.md`, `../v2_qualification/V2_FINAL_QUALIFICATION_REPORT.md`, and `../v2_production_cutover/V2_PRODUCTION_CUTOVER_PLAN.md` before taking any action.
2. **Immediate Pending Gate (Production Cutover Approval):**
   - Do **NOT** modify production (`cajulfczyzqatcjeulfo` / `user-glossary-prod.web.app`), touch `~/Library/Application Support/UserGlossary/`, merge into `main`, or create `v2.0.0` until the Product Owner explicitly approves the production cutover and supplies the explicit role/permission assignments (`D-V2-11`).
   - Once authorized, execute the verified scripts and sequence in `../v2_production_cutover/V2_PRODUCTION_CUTOVER_PLAN.md` (including upgrading `~/Library/Application Support/UserGlossary/bin/prod_verify_dump.cjs` to V2).
3. **Permanent Verification & Handover Discipline:**
   - Apply the `AGENTS.md` **Permanent Definition of Done** to every milestone and update `PROJECT_HANDOVER.md` after every milestone and before switching Antigravity accounts.
