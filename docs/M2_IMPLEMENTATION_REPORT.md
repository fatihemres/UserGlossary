# User Glossary · M2 data management

> Historical M2 baseline. [M2 Rev1](M2_REMEDIATION_REPORT.md) supersedes the original ordering, delimited encoding, shared filename and migration guidance below.

**17 December 2026 · Ready for technical review and Product Owner approval.** M1 Rev1 passed independent review and M1-001, M1-002 and M1-003 are closed. M2 passed 55 local automated tests. M3 has not started. No hosting, paid services, new external infrastructure or deployment.

[Setup and migration](../README.md) · [Formats and limits](FORMATS.md) · [Recovery runbook](BACKUP_RESTORE.md) · [Roadmap](ROADMAP.md)

![Glossary with row selection, import and history controls](screenshots/glossary.png)

## What changed

| Requirement | Implementation and evidence |
| --- | --- |
| Import and export | Eleven exports and nine imports. Real Markdown, XLSX, BIFF8 XLS, CSV, TSV, tab-separated TXT, JSON, XML and bilingual TBX. HTML and PDF export only. Browser tests download all eleven and feed all nine readable formats back through file input. |
| Import review | One file picker, drop area or tabular paste. Column mapping, explicit destination, per-row errors, duplicate and alternative preview, then confirmation. Invalid rows block commit. Existing translations are never updated by import. |
| Selection and scope | Select individual rows or all search matches across pages. Export a fresh full-scope snapshot or selected IDs. The pagination test selects 101 matches with only 100 displayed and then switches to all 102 entries. Missing selected IDs invalidate the export. Account and language changes clear selection. |
| Bulk writes | Confirmed create, archive and same-account product or General moves. Only affected records count. One transaction covers revisions, constraints, change counter and history. |
| Recovery and history | Recycle bin for terms, accounts and products. Inactive parents must be restored first. Ordered term history includes previous source, target, notes, scope, operation, timestamp, revision and actor UUID. No hard delete. |
| Backup | Real logical dump and restore to a fresh local database using PostgreSQL 17.12. Compared all six application tables, checked access denial and recorded a new history event after restoring a term. |
| Platform coverage | Playwright Chromium and WebKit on Apple silicon macOS. Tests cover Unicode names, file input, synthetic drag/drop, tabular paste, clipboard success and denial paths, shortcuts, narrow layout, downloads, RTL, stale edits and offline export invalidation. |

![Bulk paste, column mapping, row review and confirmation](screenshots/import.png)

## Technical decisions

The React, TypeScript, Vite, plain CSS and Supabase architecture is unchanged. Existing domain semantics, Markdown generator and Rev1 filename helper are reused. Selection changes the exported dataset and metadata, not the filename. Both export choices should be saved separately if keeping both files.

| Direct addition | Reason | License |
| --- | --- | --- |
| [SheetJS CE 0.20.3](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/) | Official versioned tarball with lockfile integrity. Real XLSX and XLS, string cells and verification by decoding every written cell. | Apache-2.0 |
| [fflate 0.8.4](https://www.npmjs.com/package/fflate) | Inspect and bound XLSX archive contents before the workbook reader. | MIT |
| [@cantoo/pdf-lib 2.11.1](https://www.npmjs.com/package/@cantoo/pdf-lib) | Maintained PDF writer. Browser canvas shapes complete lines and the writer embeds the pages. | MIT |

Spreadsheet and PDF writers load on demand. Excel reads run in a worker. PDF pages are raster images for consistent viewing without reader font setup. The trade-off is no selectable text or accessibility structure. Use HTML for readable text and JSON for structured fidelity. The [actual image extracted from the generated PDF](screenshots/pdf-page.jpg) was visually inspected for Turkish, Greek and joined, right-aligned Arabic. The engine tests decode the PDF, check image objects and test left and right ink placement. They cannot certify every font, bidi sequence or line break on other systems.

**TBX validation.** The supported [TBX-Basic 1.2.1](https://ltac-global.github.io/TBX-Basic_dialect/) DCA subset uses one bilingual concept per row, two administrative fields for account and scope, and optional note. A synthetic two-concept export passed `xmllint --nonet --noout --relaxng schemas/core.rng check.tbx` with the official Core schema. A one-off scratch check, `PYTHONPATH=schema-tools python3 verify.py`, used SaxonC 13.1.1 to evaluate the official DCA assertion expressions across 34 rule contexts on that sample. These external validation tools are not app dependencies. The app accepts the documented subset only. The test is not certification of arbitrary TBX files.

![Export format and scope confirmation](screenshots/export.png)

## Security and integrity review

- Apply [202612170002_management.sql](../supabase/migrations/202612170002_management.sql) after the unchanged M1 migration. For an existing Rev1 database, back up first, then apply only M2. No new tables, direct DML grants, membership permissions or RLS bypass for client reads.
- The new public glossary_batch wrapper runs as invoker. The private definer checks membership, workspace revision, scope, operation and limits. It serializes against the existing counter, calls the M1 mutation for each row and propagates exceptions. The database uses stored text for moves and original revisions for mutations. The new glossary_records reader uses RLS and checks membership. Function grants exclude public and anonymous roles. Keep glossary_private unexposed.
- A unique active identity, composite foreign keys and reviewed alternatives remain authoritative. An unrelated write can invalidate a preview because revisions are workspace-wide. Reopen and recheck. A network failure can leave the client unsure whether a transaction committed. Refresh before resubmitting.
- No imported text becomes executable HTML. The XML readers reject DTD and entity declarations before parsing. Workbook cells are read as data with no formula execution. Detected active features are rejected. Text exports protect spreadsheet-like prefixes. The [format guide](FORMATS.md) describes escape conventions, supported headings, workbook limits and display-value conversion.
- Files are bounded to 4 MiB, 1,000 rows, 32 columns and 16,000 UTF-16 units per field. Additional workbook limits and a timeout protect UI responsiveness. The UI blocks changes over 7 MB and the database bounds batch JSON at 8 MiB. These are pilot limits, not a guarantee against every hostile parser input. No partial import or background retry is attempted.
- Browser sessions, no-store SDK fetches and online-only writes retain the M1 model. Test data is synthetic. No private records, privileged credentials or database backups are packaged.

![Recovered term history and actor IDs from synthetic users](screenshots/history.png)

## Commands and results

Local environment used macOS 27.2.1 arm64, Node 24.21.0, npm 11.19.0, PostgreSQL 17.12 and Playwright 1.66.0. The final clean install used the local npm cache populated by dependency installation.

| Command | Observed result |
| --- | --- |
| `npm ci --offline` | Clean installation passed, 211 packages installed. npm printed optional install-script notices for the platform database binary and fsevents. |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm test` | 27 passed, including 7 original Node cases and 20 Vitest cases |
| `npm run test:db` | 11 passed. Includes denial paths, atomic rollback, isolation, duplicate and revision races, history, archive and restore. |
| `npm run test:backup` | 1 passed. The local invocation prefixed PATH with the scratch build of pg_dump and pg_restore. The PostgreSQL source tarball SHA-256 matched the official checksum. |
| `UG_SCREENSHOTS=1 npm run test:e2e` | 16 passed in 31.7 seconds, eight each in Chromium and WebKit. Use `npm run test:e2e` for the same checks without rewriting screenshots. |
| `npm run build` | TypeScript and production Vite build passed. Vite reported a 566.90 kB minified on-demand PDF chunk over its 500 kB warning threshold. |

Browser tests use a production-mode build with synthetic Supabase HTTP responses. RPC arguments go to real local PostgreSQL with simulated Auth helpers. The database harness explicitly stops each cluster. Playwright worker exits produced exit-hook and color warnings without failed tests. No live JWT, Data API, hosted backup or platform certification is implied.

During verification, the legacy writer’s default 255-character truncation was addressed with shared strings, a conservative length limit and read-back checks. The database now discards preview-only IDs on create. PDF/HTML browser checks run separately from nine importable downloads to avoid rapid-download throttling. Final suites include the original M1 and Rev1 scenarios.

## Files and review actions

- UI and domain changes are in `src/Workspace.tsx`, `src/Management.tsx`, `src/ExportDialog.tsx`, `src/Editor.tsx`, `src/style.css`, `src/api.ts`, `src/domain/model.ts` and `src/domain/preview.ts`. Adapters are under `src/formats/`.
- Database and tests include the M2 migration, `tests/postgres.mjs`, `tests/db.test.mjs`, `tests/backup.test.mjs`, `tests/unit/formats.test.ts` and `tests/e2e/app.spec.mjs`. Package and lock files carry the new dependencies and recovery script.
- README, roadmap, changelog, decisions, architecture, product status, format guide, recovery runbook, screenshots and this report document the handoff.

**Product Owner review** should confirm the batch limits, selected-file replacement convention, values-only spreadsheet policy, bilingual TBX profile, image-based PDF and backup retention proposal. Approve a synthetic-data Supabase environment separately for live Auth, Data API, migration and managed restore verification. Keep client data out until hosting and confidentiality requirements are approved.

Before V1, record Windows 10, Windows 11 and macOS results for supported Chrome, Edge and Safari where available. Check real OS clipboard permissions, shortcuts, native picker and drag/drop, Unicode filenames, workbook interoperability, PDF glyphs, branded-browser downloads, installed PWA and private cache exclusion. The current tests use browser automation and simulated clipboard operations. PWA and release preparation remain M3 work.

**Stop at M2.** Technical review and Product Owner approval are required before the next milestone.
