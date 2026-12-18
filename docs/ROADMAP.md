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

## V2 — deferred
PM/Translator roles, account/product-level permissions, membership administration. No V2 implementation in V1.
