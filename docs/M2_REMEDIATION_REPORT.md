# User Glossary · M2 Rev1 remediation

**17 December 2026 · Ready for technical review and Product Owner approval**

The three M2 findings are addressed in this revision. All 69 automated tests passed locally, including the 55 baseline cases. No new dependency, external provisioning, deployment or M3 change was introduced.

## M2-001 · Order-independent creation

Preview now validates imports in two stable groups. Rows whose notes are empty after trimming come first, followed by noted rows. It places each result back at its original input position. The database uses the same blank-note classification and input ordinality. The source, target, original whitespace, scope and locale values are unchanged. Existing active rows participate before either group. Move, archive and restore keep their prior execution order.

The new [202612170003_import_order.sql](../supabase/migrations/202612170003_import_order.sql) replaces the private batch function. The two accepted migrations remain byte-for-byte unchanged. The original transaction, membership and scope checks, workspace revision lock, per-row mutation, review requirement, duplicate constraint and history remain in force. No client table grants were added.

Regression evidence includes both orders of Call → Arama and Call → Çağrı, multiple alternatives, same-scope and General/product overlap, whitespace-only notes, original preview positions, alternative-first Markdown and JSON imports into an empty preview, and a browser paste through confirmation and persistence. Without explicit review the database rejects the alternative. A late duplicate or conflict with existing data rolls back earlier inserts, history and revision changes. Conflicting unqualified translations remain invalid.

## M2-002 · Literal apostrophes

CSV, TSV and tab-delimited TXT retain standard quoting, UTF-8 BOM, headers and formula protection. Rev1 adds a final **User Glossary encoding** column. The decoder requires the explicit value **apostrophe-v1** on each row in that layout before it removes a protective apostrophe. The marker column is removed before preview. A malformed marker blocks import. Ordinary seven-column files and clipboard text preserve literal characters, including `'=literal` and `'@handle`.

Unmarked M2 files cannot be reliably distinguished from ordinary external spreadsheets. They now import literally. For exact recovery of protected values from an older export, re-export with Rev1 or follow the [older-file instructions](FORMATS.md). This is an encoding declaration, not an authenticity check. Imported data still passes through normal validation. Regression tests cover all three file types, quoted multiline text, doubled apostrophes, formula-like content, invalid markers and clipboard paste with and without headings.

## M2-003 · Selected filenames

Every adapter uses the shared filename utility. Complete exports retain the exact M1 Rev1 convention. Selected exports insert `__SELECTED-<16 lowercase hex digits>` before `_USER_GLOSSARY_`. The new tag uses the existing 64-bit FNV-1a algorithm over the UTF-8 JSON array of sorted entry IDs. Reordering the same checkboxes keeps the filename. A different set normally yields a different tag. Even a selection containing all entries is labeled SELECTED. A finite checksum cannot guarantee uniqueness among all possible subsets.

Tests exercise all eleven extensions, full locale codes, long multilingual labels, differing and reordered sets, selection metadata and count, and actual browser download names. The dialog shows the resulting filename and distinguishes a partial export from Complete scope. The [product specification](PRODUCT_SPEC.md) and [format guide](FORMATS.md) document the convention.

## Verification

Local macOS arm64, Node 24.21.0, npm 11.19.0, disposable PostgreSQL 17.12 and Playwright Chromium and WebKit. All data was synthetic.

| Command | Actual result |
| --- | --- |
| `npm ci --offline` | Clean lockfile install from local npm cache, 211 packages installed |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm test` | 36 passed, 7 Node and 29 Vitest |
| `npm run test:db` | 14 passed on all three migrations |
| `npm run test:backup` | 1 passed with PostgreSQL 17.12 client tools on PATH. Logical dump, restore into an empty database, table comparisons, access checks and post-restore write succeeded. |
| `npm run test:e2e` | 18 passed in 33.4 seconds, 9 per engine |
| `npm run build` | Passed. The existing on-demand PDF chunk remains 566.90 kB minified and triggers Vite’s size advisory. |

An initial duplicate regression fixture reused the stored row ID, which correctly triggered the self-edit exclusion. The test now uses distinct IDs. No duplicate rule changed. npm printed optional install-script notices and the Playwright workers printed the existing color and exit-hook warnings. All final commands returned success.

## Review and remaining gates

- For a database already at M2, verify a backup and apply **only migration 003** before using the revised app. Fresh installations require 001, 002 and 003 in that order. See [setup](../README.md) and [recovery](BACKUP_RESTORE.md).
- Changes are confined to the shared preview, batch migration, delimited parser/writer, export naming and dialog, their tests and documentation. Existing limits remain 4 MiB and 1,000 entries per transaction. Values-only workbooks, legacy XLS limits, bilingual TBX-Basic DCA, image-based PDF and backup architecture are unchanged.
- Live Supabase Auth and Data API, hosted recovery, real Windows 10/11 and branded browser checks, OS clipboard and file dialogs remain unverified. Browser tests used simulated Supabase HTTP transport backed by real local PostgreSQL.
- Review the three fixes and record the M2 decision. M3 remains on hold.
