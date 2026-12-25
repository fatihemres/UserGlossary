# Decision log

| ID | Decision | Status |
|---|---|---|
| D001 | Shared glossary only; no document ingestion/term extraction, AI API, CAT or QA engine. | Agreed |
| D002 | Account → product, default All; General stored as null; selected product includes General; scope shown. | Agreed |
| D003 | Source, target, notes, full language pair, dates; context alternatives with conflict warning. | Agreed |
| D004 | Export standalone glossary for freelancers and GPT project/chat sources; multiple formats per spec; no direct AI integration. | Agreed |
| D005 | Online first, installable PWA; React/TS/Vite, Supabase, Cloudflare Pages, public source and private records (D020). | Working baseline |
| D006 | No V1 role UI; invite-only equal access with backend enforcement; PM/Translator permissions V2. | Working baseline / security requirement |
| D007 | Codex is implementation agent; owner selects GPT Astra 6.3 in their Codex environment. ChatGPT is PM/architect/QA. | Agreed |
| D008 | Deliver M1 first, then M2 and M3 after review. No scope expansion; no paid or external resources without approval. | Working baseline |

Record new material decisions here with rationale, status, and date. Do not treat implementation assumptions as owner approval.

| ID | Date | Decision and rationale | Status |
|---|---|---|---|
| D009 | 2026-12-17 | Windows 10/11 and macOS browser and PWA support, one codebase, portable workflows and Playwright Chromium/WebKit coverage are V1 release criteria. No native clients. | Product Owner requirement |
| D010 | 2026-12-17 | Use a shared change counter for transactional ordering and export metadata. Fetch complete account/pair snapshots for a small team. | M1 implementation assumption, review at pilot |
| D011 | 2026-12-17 | In-memory sessions and explicit refresh minimize persistent private state. Keep the signed-in page open while working. | M1 implementation assumption |
| D012 | 2026-12-17 | Use plain CSS and Lucide icons for the small interface. Defer optional CSV/TSV to M2 alongside other adapters. | M1 implementation choice |
| D013 | 2026-12-17 | M1 Rev1 accepted after independent review. M1-001 through M1-003 closed. Proceed only through M2. | Approved |
| D014 | 2026-12-17 | Reuse the locked Rev1 mutation path for each item in one atomic batch. Cap changes at 1,000 rows to limit transaction duration. | M2 review |
| D015 | 2026-12-17 | Use the documented bilingual TBX-Basic DCA subset and browser-shaped PDF image pages. Keep structured source formats for editing. | M2 review |
| D016 | 2026-12-17 | Apply one symmetric conflict rule across all writes. Compare final move positions and verify exact folded strings after a bounded hash lookup. Keep the workspace lock and actor history. | M2 Rev2 review |
| D017 | 2026-12-17 | Count field limits in Unicode code points. Reuse fflate for incremental inflation and use saxes for namespace-aware XML inspection in the worker, where DOMParser is unavailable. | M2 Rev2 review |
| D018 | 2026-12-17 | M2 Rev2 accepted after independent verification of F-01–F-08. Merge PR #1 with both parents preserved. | Technical PM accepted |
| D019 | 2026-12-17 | Require smoke, visual inspection, both engines, real disposable PostgreSQL and successful three-OS CI before implementation merges. Use geometric layout checks and reviewed synthetic evidence. | Accepted with PR #2 |
| D020 | 2026-12-17 | Public source, private glossary data. Use SHA-pinned read-only PR jobs with isolated CodeQL upload, native repository protections and human review of dependency proposals. | Accepted with PR #2 |
| D021 | 2026-12-18 | Use a 15-second visible-page membership and revision check, plus focus and reconnect checks. Keep the global revision and freeze dirty workflows on remote change. | M3A review |
| D022 | 2026-12-18 | Use build-time integrity hashes and a static-only service worker. Keep session and glossary data in memory. Generate Pages policy from the same validated origin. | M3A review |
| D023 | 2026-12-18 | Use native theme selection and CSS tokens. Shorten only oversized export labels while preserving checksums and full locales. | M3A review |
| D024 | 2026-12-18 | Retain current indexes pending measured archive or parent lookup pressure. Test separate SQL recovery in addition to custom-format recovery. | M3A review |
| D025 | 2026-12-25 | Supersede the automatic PR triggers and three-OS gate in D019–D020. Keep local verification and PR review. Require [one manual qualification](RELEASE.md#ci-and-release-candidate-qualification-gate) on four native targets with npm audit and CodeQL before release. | PR #11 and release policy |
