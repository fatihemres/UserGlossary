# Roadmap — V1.0.0

Status: M1 Rev1 technically approved on 2026-12-17. M2 Rev2 accepted and merged. CI foundation under review. Production approval remains pending. M3 has not started.

## M1 — Core vertical slice
- Runnable React UI, account/product CRUD, default All, full locale selection, glossary CRUD/search/copy and explicit scope.
- Versioned Supabase schema, constraints, RLS, provisioned authentication, revisions, transactional history foundation and archive behavior.
- Real data access; explicit setup if cloud project is unavailable. Local synthetic fixtures and tests; no fake online operation.
- Markdown export and copy, metadata and count. CSV/TSV optional in M1 only; all other agreed formats remain mandatory before V1.
- README setup, .env.example, test/build scripts, implementation report.

**Gate passed.** The Technical PM and QA Lead closed M1-001, M1-002 and M1-003 after independent [Rev1 review](M1_REMEDIATION_REPORT.md). Live Supabase and real-platform verification remain mandatory release gates.

## M2 — Glossary data management
Complete remaining structured import/export adapters per product spec; mapping/preview, safe formats, bulk actions, conflict control, trash/history/restore UI, backup/restore procedure. Test all formats and concurrency. Verify picker, drag-and-drop, clipboard, multilingual import and downloads on both platforms. No source document parsing or extraction.

**[M2 Rev1](M2_REMEDIATION_REPORT.md) passed targeted review.** M2-001 through M2-003 are closed. The independent audit required revisions. [Rev2 F-01 through F-08](M2_REV2_REMEDIATION_REPORT.md) closed after independent verification. PR #1 merged as `4bc1e64217e63f71c76dbb231e6a91a95cc78cb2`. The [CI foundation](CI_QUALITY_GATE_REPORT.md) is a separate review gate. M3 requires separate authorization.

## M3 — Release preparation
Realtime or reliable refresh, PWA, keyboard shortcuts, responsive/RTL polish, security and two-user tests, backup restoration, release checklist. Staging/hosting only with approval. Validate export compatibility and free-tier constraints; test no private caching. Release only after product spec definition of done and owner review.

### Deferred M3 items

- F-09 Windows and Excel path lengths and NFD filename bounds. F-10 light and dark themes. F-11 platform shortcut modifiers. F-12 corrupt preferences and error handling.
- F-13 offline control polish, row accessibility labels, PDF RTL guidance and export ordering. F-14 remaining supply-chain governance for SheetJS CDN and beta database tools, with online audits introduced during CI. F-15 recovery drill parity, dialog lifecycle and secondary index review.
- REV2-OBS-01 prevent repeated batch IDs creating redundant history via direct RPC. REV2-OBS-02 provide friendly corrupt-workbook errors instead of raw DEFLATE messages.
- Installable PWA with static-shell-only caching, CSP and hosting security headers, live Supabase Auth, RLS, Data API and performance checks, hosted backup and recovery, actual Windows 10/11 and macOS qualification, and Cloudflare Pages continuous deployment subject to explicit approval.

### Mandatory V1 platform release gate
Pass the PRODUCT_SPEC.md matrix on Windows 10, Windows 11 and macOS in compatible, supported Chrome, Edge and Safari where available. Verify installable PWA and browser operation, platform shortcuts, clipboard, file workflows, private-cache exclusion and both Playwright engines. Document limitations and actual results. One shared codebase, no native clients.

## V2 — deferred
PM/Translator roles, account/product-level permissions, membership administration. No V2 implementation in V1.
