# Roadmap — V1.0.0

Status: M1 Rev1 technically approved on 2026-12-17. M2 Rev2 accepted and merged. CI accepted. M3A is in review. M3B and production remain unauthorized.

## M1 — Core vertical slice
- Runnable React UI, account/product CRUD, default All, full locale selection, glossary CRUD/search/copy and explicit scope.
- Versioned Supabase schema, constraints, RLS, provisioned authentication, revisions, transactional history foundation and archive behavior.
- Real data access; explicit setup if cloud project is unavailable. Local synthetic fixtures and tests; no fake online operation.
- Markdown export and copy, metadata and count. CSV/TSV optional in M1 only; all other agreed formats remain mandatory before V1.
- README setup, .env.example, test/build scripts, implementation report.

**Gate passed.** The Technical PM and QA Lead closed M1-001, M1-002 and M1-003 after independent [Rev1 review](M1_REMEDIATION_REPORT.md). Live Supabase and real-platform verification remain mandatory release gates.

## M2 — Glossary data management
Complete remaining structured import/export adapters per product spec; mapping/preview, safe formats, bulk actions, conflict control, trash/history/restore UI, backup/restore procedure. Test all formats and concurrency. Verify picker, drag-and-drop, clipboard, multilingual import and downloads on both platforms. No source document parsing or extraction.

**[M2 Rev1](M2_REMEDIATION_REPORT.md) passed targeted review.** M2-001 through M2-003 are closed. The independent audit required revisions. [Rev2 F-01 through F-08](M2_REV2_REMEDIATION_REPORT.md) closed after independent verification. PR #1 merged as `4bc1e64217e63f71c76dbb231e6a91a95cc78cb2`. The [CI foundation](CI_QUALITY_GATE_REPORT.md) was accepted and merged in PR #2 as 790f9e3ab7ea4932e91905dcf909cf1b3cf874ce.

## M3A — Application preparation for review

[Implementation and evidence](M3A_IMPLEMENTATION_REPORT.md) cover F-09 through F-15, REV2-OBS-01/02, synchronized workspaces, themes, keyboard and offline controls, export consistency, the static PWA shell, hosting policy and recovery drills. Review remains required before proceeding.

M3A Rev1 addresses synchronization during export and manual copy, failed shell installation, multi-tab updates and operational clarifications. Independent review remains pending on [PR #4](https://github.com/fatihemres/UserGlossary/pull/4).

## M3B — Deferred, requires explicit approval

Use the [release checklist](RELEASE.md) for live Supabase Auth, grants, RLS, API, performance and hosted recovery. Verify Pages headers, installation, update and rollback, native platforms and cost limits. Gate deployment automation and each production promotion on owner approval. No hosting is enabled here.

### Mandatory V1 platform release gate
Pass the PRODUCT_SPEC.md matrix on Windows 10, Windows 11 and macOS in compatible, supported Chrome, Edge and Safari where available. Verify installable PWA and browser operation, platform shortcuts, clipboard, file workflows, private-cache exclusion and both Playwright engines. Document limitations and actual results. One shared codebase, no native clients.

## V2 — In Progress on `feature/v2-development` (Local Only)

V1.0.0 is live in production on tag `v1.0.0` (`b1a98726`) using Firebase Hosting Spark and Supabase Free. V2 development proceeds locally on `feature/v2-development` without altering production:

- **M2.1 (Approved & checkpointed — `7eaf92cc`):** Shared `categories` with immutable `General` and atomic audited archival reassignment, structured `part_of_speech`, homograph support, `provenance`, bounded bilingual/target-only `examples`, migration `007`, and `src/platform/` seam.
- **M2.2 (Approved & checkpointed — `fec6e4ff`):** 6-row Add/Edit Term form, `Product`/`All` labels, compact table with accessible POS tooltips, collapsible inline row accordions, and removal of Exact Match / Match Case toggles.
- **M2.3 (Approved & checkpointed — `9a6e813f`):** All 11 export / 9 import V2 formats (AI-ready Markdown, formatted Excel, PDF, HTML, TXT, TBX-Basic DCA, JSON/XML), real-world Excel & CAT/Xbench TXT compatibility, chunked large-file imports (up to 25,000 rows), explicit invalid-row exclusion & rejected CSV export, Customer Glossary Merge (`merge_customer`), segmented provenance control, approved auto-categories, two-column accordion, and `Account > Product > Language pair` hierarchy (migration `008`).
- **M2.4 (Approved & checkpointed — `45a84d5e`):** Three separate protected Admin pages (`Users`, `Terminology Audit`, `Audit History`) using PWA/Firebase-compatible hash routing (`#/admin/...`) with route & backend protection, comprehensive 8-field Terminology Audit (Source, Target, Category, Product, POS, Provenance, Notes, Examples) with grouped expandable batch/import summaries and server-side pagination, direct Admin-only Restore and Permanent Deletion from Terminology Audit (in addition to Recycle Bin) preserving independent audit history, configurable granular permissions per user & `Account > Product > Language pair` scope over Admin/PM/Translator role templates, backend-enforced export (`glossary_export_snapshot_v2`), searchable WAI-ARIA language combobox (`LocaleCombobox`), clear import validation/warning guide, readable accordion activity without technical revision numbers, simplified `Source only` (default) / `Target only` search filter, mandatory first-login password change, `admin-users` Edge Function, explicit V1→V2 role mapping (`009`–`012`), last-admin protection, and legacy V1 RPC cutover rejection.
- **M2.5 (Staging Qualified — awaiting Product Owner V2.0.0 production cutover authorization):** Isolated staging qualification on `user-glossary-test` (`dnjaupodwqbkurrgexrd` + `user-glossary-test.web.app` / `.firebaseapp.com`), live V1→V2 upgrade (`007`–`015`) with verified `D-V2-11` abort-and-rollback safety rehearsal, live `admin-users` Edge Function & `15/15` hosted security/RBAC/session-revocation/last-admin/V1-cutover qualification, live 25,000-row chunked import (`100/100` batches), Customer Glossary merge + safe retry, 25,050-row Admin/Translator RLS snapshots & live browser exports, 40,000+-row audit pagination, live V1→V2 multi-tab Service Worker transition, post-V2 encrypted backup & fresh-target restore rehearsal, empirical V1 daily backup verifier compatibility audit, and production cutover/rollback runbook. Production (`cajulfczyzqatcjeulfo` / `user-glossary-prod.web.app`) and `v1.0.0` (`b1a98726`) remain untouched pending explicit approval.

## V3 — Future
Windows and macOS desktop applications using Tauri 2 + React + TypeScript + Rust reusing the `src/platform/` abstraction seam (not implemented during V2).
