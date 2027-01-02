# User Glossary roadmap

V2.1.3 builds on released [V2.1.2](https://github.com/fatihemres/UserGlossary/tree/v2.1.2) (`6ed297e8ddaef1be57a41a53c44ed770b0aad1dd`, qualified by [Release qualification 53275579706](https://github.com/fatihemres/UserGlossary/actions/runs/53275579706) and deployed to production on 2027-01-02). The [V2.1.3 XLSX import compatibility and hidden-sheet safety fix](IMPLEMENTATION_REPORT.md#v213-xlsx-import-compatibility-and-hidden-sheet-safety) (safe stripping of unreferenced `[trash]/XXXX.dat` OPC tombstones and validated SharePoint/Office `customXml` metadata before parser handoff, plus fail-closed visible-worksheet selection preserving existing manual column mapping) awaits independent Astra review and fresh [four-platform release qualification](RELEASE.md#ci-and-release-candidate-qualification-gate) with CodeQL and npm audit. The V1 milestone notes below are historical. Future milestones require separate approval.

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

## V2.0.0 — Production cutover (2026-12-24)

V2.0.0 shipped on annotated tag **`v2.0.0`** (`3fcf4f3a`, preserving `v1.0.0` at `b1a98726`) using Firebase Hosting Spark (`user-glossary-prod.web.app` / `.firebaseapp.com`), Supabase Free (`cajulfczyzqatcjeulfo`, migrations `001`–`015`), and the server-side `admin-users` Edge Function:

- **M2.1 (`7eaf92cc`):** Shared `categories` with immutable `General` and atomic audited archival reassignment, structured `part_of_speech`, homograph support, `provenance`, bounded bilingual/target-only `examples`, migration `007`, and `src/platform/` seam.
- **M2.2 (`fec6e4ff`):** 6-row Add/Edit Term form, `Product`/`All` labels, compact table with accessible POS tooltips, collapsible inline row accordions, and removal of Exact Match / Match Case toggles.
- **M2.3 (`9a6e813f`):** All 11 export / 9 import V2 formats (AI-ready Markdown, formatted Excel, PDF, HTML, TXT, TBX-Basic DCA, JSON/XML), real-world Excel & CAT/Xbench TXT compatibility, chunked large-file imports (up to 25,000 rows), explicit invalid-row exclusion & rejected CSV export, Customer Glossary Merge (`merge_customer`), segmented provenance control, approved auto-categories, two-column accordion, and `Account > Product > Language pair` hierarchy (migration `008`).
- **M2.4 (`45a84d5e`):** Three separate protected Admin pages (`Users`, `Terminology Audit`, `Audit History`) using PWA/Firebase-compatible hash routing (`#/admin/...`), comprehensive 8-field Terminology Audit with grouped expandable batch/import summaries and server-side pagination, direct Admin-only Restore and Permanent Deletion preserving independent audit history, configurable granular permissions per user & `Account > Product > Language pair` scope over Admin/PM/Translator templates, backend-enforced export (`glossary_export_snapshot_v2`), searchable `LocaleCombobox`, import warning guide, clean accordion activity, simplified `Source only` / `Target only` search filter, mandatory first-login password change, `admin-users` Edge Function, explicit V1→V2 role mapping (`009`–`012`), last-admin protection, and legacy V1 RPC cutover rejection.
- **M2.5 & V2.0.0 Production Cutover (`3fcf4f3a`):** Full isolated staging qualification and production cutover: six confirmed hosted release blockers fixed in migrations `013`–`015` + `maxBatchRows = 250`, live V1→V2 production upgrade (`007`–`015`) with explicit `D-V2-11` role mapping and zero data loss, live V1→V2 multi-tab Service Worker upgrade, dual-endpoint Firebase Hosting verification, upgraded V2 unattended daily encrypted backup automation (`prod_verify_dump.cjs`), and complete post-cutover verification.

## V2.0.1 — Live in production (2026-12-25)

[Release qualification 51745216748](https://github.com/fatihemres/UserGlossary/actions/runs/51745216748) passed on `e566e57de090104f8b481e6c7e15e18f0cf4b25c` after the [macOS setup and import test fixes](IMPLEMENTATION_REPORT.md#macos-release-qualification). The [frontend release](RELEASE.md#v201-production-release) fixes session renewal after a mandatory password change. Both Firebase domains passed deployment verification.

## V2.1 — Planned Incremental Improvements
- Server-side paginated / delta workspace reads for active pairs exceeding 10,000 terms to further reduce Supabase Free egress.
- Full English / Turkish UI localization (leveraging `src/domain/labels.ts`).

## V3 — Future
Windows and macOS desktop applications using Tauri 2 + React + TypeScript + Rust reusing the `src/platform/` abstraction seam (not implemented during V2).
