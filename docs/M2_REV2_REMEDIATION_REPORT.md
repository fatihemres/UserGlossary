# M2 Rev2 independent audit remediation

17 December 2026 · [Pull request #1](https://github.com/fatihemres/UserGlossary/pull/1) · Review required

- Audit baseline on main — `9c89456b291efd15ec43871fc68928678afc4eb5`
- Final remediation commit — [f2469e0d54c8c929f2c0edd59d4e80dc5d2f6c09](https://github.com/fatihemres/UserGlossary/commit/f2469e0d54c8c929f2c0edd59d4e80dc5d2f6c09)
- Branch — `fix/m2-rev2-audit-remediation`. The following documentation commit adds only this report. Obtain the exact report commit with `git log -1 --diff-filter=A --format=%H -- docs/M2_REV2_REMEDIATION_REPORT.md`.

Local and GitHub main matched the audit SHA before branching. The starting tree was clean and GitHub identified the repository as public. The earlier private-publication report records a historical state. The independent report and extracted evidence directory were read outside Git. No original probe or log was changed or published.

## Closure matrix

All eight fixes passed the local checks below. Independent acceptance remains pending.

| Finding | Root cause | Remediation and local verification |
| --- | --- | --- |
| F-01 | Restore required a note on the incoming row regardless of the active alternative. | A reviewed base can return beside a noted alternative. Single restore, both batch orders, stale review, actor history, inactive parents, duplicates and failed restore retaining the archive passed. |
| F-02 | Edit bypassed the note rule and single writes lacked field checks. | One shared conflict test and database constraints now cover edits, creation, moves and restoration. Invalid edits and overlapping blank bases fail atomically. Browser tests reimport a real export after edits, move, archive and restore. |
| F-03 | Preview kept moving rows at obsolete positions and treated the later row as the alternative. | Remove original positions and evaluate destinations. SQL excludes only pending moves inside the transaction. Both orders, General to product, product to product, mixed General overlap and invalid moves were checked. |
| F-04 | Each mutation scanned and folded existing sources under the workspace lock. | A partial fixed-width lookup with exact comparison cut every local populated run below 0.42 seconds. Index plan and long-field evidence follow. |
| F-05 | SheetJS normalized decoded CRLF and interpreted literal escapes. Whole-file regexes matched harmless cell strings. | Escape literal code prefixes, recover original text runs and retain read-back verification. Inspect XML structure. Positive and hostile adapter and browser tests passed. |
| F-06 | ZIP directory sizes were trusted before unrestricted expansion. | Incremental byte accounting rejected the forged 20 MiB member before workbook parsing. Size, member count, path, duplicate, CRC, truncation and compression tests passed. |
| F-07 | Preview validated every cell, including discarded columns. | Only mapped values enter field validation and the candidate. Long, unrelated and control-containing ignored cells passed. Mapping those invalid cells failed. |
| F-08 | XML export checked term rows alone. | Validate term cells and metadata keys and values for XML and TBX. U+FFFE, U+FFFF, unsupported controls and invalid surrogates fail with correction guidance. Catalog writes have database checks. |

## Shared terminology rule

Within an account and locale pair, General overlaps every product. Different products are independent. Exact active duplicates retain the existing trimmed NFC, case-sensitive identity within one scope. For locale-folded matching sources with different canonical targets or notes, require review at the locked workspace revision. Two different translations with blank notes cannot overlap. A base can arrive before or after any number of noted alternatives. No note is inferred, cleared or added.

The editor requires an explicit checkbox for alternatives. Changing the form clears review. Import retains original row positions. Moves compare each proposed row with stationary entries and previously placed rows. Every moving pair is therefore checked at its destination. The authenticated caller cannot supply the private helper’s pending-ID array. Existing membership checks, RLS, active identity, parent checks, row revisions, history, attribution and rollback remain in force. New helpers have empty search paths and no client execution grants. The existing RPC signatures and grants are retained.

## Upgrade procedure

1. Use a verified [backup](BACKUP_RESTORE.md) and a restricted, disposable restore. Keep sensitive output and identifiers out of tickets and Git. For a fresh installation apply 001 through 004 once in order. For Rev1 apply only [004](../supabase/migrations/202612170004_integrity.sql). Migrations 001–003 are unchanged.
2. Preflight on the restored Rev1 copy. As database owner run the following read-only query to locate invalid text, including archived records. It returns identifiers and field names only.

```sql
with fields as (
  select 'account' kind,id,'name' field,name v from public.accounts
  union all select 'account',id,'notes',notes from public.accounts
  union all select 'product',id,'name',name from public.products
  union all select 'product',id,'notes',notes from public.products
  union all select 'term',id,'source',source from public.glossary_entries
  union all select 'term',id,'target',target from public.glossary_entries
  union all select 'term',id,'notes',notes from public.glossary_entries
)
select kind,id,field from fields
where length(v)>16000 or v collate pg_catalog."C" ~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F\FFFE\FFFF]';
```

3. Run 004 on the copy. It locks writes, checks all current and archived fields, builds the index and checks active blank-note overlaps. It reports a conflicting pair of IDs on failure. To dry-run in a transaction-capable SQL client, replace the last COMMIT with ROLLBACK in a temporary copy only. After an error roll back the failed transaction before retrying. The migration never edits terms or history.
4. Stop on incompatible data. Have the terminology owner review each original, choose accurate context, scope or corrected text, and explicitly edit through the existing revision-checked workflow. For archived data restore parents first, restore the record, correct and rearchive with history. If a legacy restore is blocked, leave the original intact and obtain a separately reviewed recovery procedure. Do not bypass constraints or edit history. Repeat preflight until clean.
5. After approval, pause writers, verify the backup again and apply the original 004 transaction to the approved target before the revised client. Compare counts, revisions and history with the backup and verify member access, denied access and a reviewed write on the copy. Keep the old client and schema together if upgrade fails. No hosted database was changed here.

## Local performance evidence

Same macOS arm64 host, embedded PostgreSQL 17.12, English to Turkish synthetic dataset and default timeout. Each fresh cluster imported 1,000 rows with notes every fifth row, then seeded 4,000 distinct rows and ran ANALYZE. Three timed 1,000-row create RPCs started with 5,000 active rows each. The harness checked history before rolling back each populated trial. Times include serialization and RPC execution and exclude final rollback. No CI time threshold was added.

| Schema | Empty batch, ms | Populated trials, ms | Populated range |
| --- | ---: | --- | --- |
| Rev1 | 8,424 | 44,532 / 40,120 / 42,821 | 40.120–44.532 s |
| Rev2 first run | 392 | 417 / 409 / 398 | 0.398–0.417 s |
| Rev2 final run | 263 | 368 / 309 / 307 | 0.307–0.368 s |

The independent 64.5-second result differed in magnitude. The local baseline reproduced the slowdown. The fixed 32-byte SHA-256 of the ICU-folded source is a candidate key only. Exact folded equality, scope overlap and canonical target/notes remain mandatory. A synthetic 16,000-code-point source mixing Turkish, Greek, Arabic, emoji and pseudo-random CJK occupied over 32,000 stored bytes and inserted successfully. Its duplicate was rejected.

Sanitized excerpt of EXPLAIN ANALYZE on the equivalent populated lookup, with the UUID and digest elided:

```text
Index Scan using active_fold_lookup on glossary_entries (actual time=0.035..0.035 rows=1 loops=1)
  Index Cond: account_id = … AND source_locale = 'en-US' AND target_locale = 'tr-TR'
              AND glossary_private.fold_key(source, source_locale) = …
  Filter: (glossary_private.fold(source, source_locale) = 'seed_7'::text)
Execution Time: 0.046 ms
```

## Text and workbook decisions

Use Unicode code points for the 16,000-character limit, counting combining marks separately and supplementary characters once. Catalog names retain their 100-character limit. Tab, CR, LF and CRLF survive storage. PostgreSQL UTF-8 rejects NUL and invalid scalar input. Other unsupported controls and XML-invalid BMP noncharacters are rejected on both sides. File byte, structure, heading, column and row limits remain independent of mapping.

SheetJS still writes genuine XLSX and BIFF8 and checks every exported cell against its original value. XLSX escapes literal OOXML sequences with the underscore escape and reads encoded carriage returns from original text runs. All scoped XLSX round trips matched, including CRLF, standalone CR, literal `_x000D_`, `_x000A_`, `TargetMode="External"` and `spreadsheetml.sheet.macroEnabled`. Existing Markdown newline normalization remains. See [format limits](FORMATS.md).

New direct dependency saxes 6.0.0 (ISC, with xmlchars) provides namespace-aware XML events and decoded attributes inside the worker. DOMParser is unavailable there and SheetJS does not inspect every package part. The parser checks UTF-8 or BOM-marked UTF-16 parts before SheetJS. It rejects actual formulas, external relationships, macro types, embedded objects, DTDs and processing instructions. SheetJS's unused binary default declaration is allowed only as a default for .bin. Binary members are rejected.

Existing fflate streams DEFLATE in 1 KiB input slices. Stored entries also pass through accounting. Validate classic ZIP layout, names, methods, local and central metadata, descriptors, bounds, overlaps, CRC and actual member and aggregate lengths. Stop on the first chunk over budget or declared size. Allocate the final member buffer from measured bytes only. Repack inspected parts only. The 4 MiB input, 16 MiB expansion, 200-member and ten-second worker limits remain. The expansion limit measures data, not total process memory. Complex external packages may require a fresh values-only workbook.

## Verification

Node 24.21.0, npm 11.19.0, PostgreSQL 17.12 client tools on PATH. All data synthetic. The browser harness simulates Supabase HTTP/Auth with actual local RPC execution.

| Command | Exit | Result |
| --- | ---: | --- |
| `npm ci --offline` | 0 | Clean lockfile install from cache, 213 packages |
| `npm run lint` | 0 | Passed |
| `npm run typecheck` | 0 | Passed |
| `npm run test` | 0 | 7 Node and 35 Vitest passed |
| `npm run test:db` | 0 | 19 passed including fresh installation, exact Rev1 upgrade, failure rollback, grants, revisions, conflict orders and long text |
| `npm run test:backup` | 0 | Logical dump and isolated restore passed with 004, including history, RLS and subsequent restore mutation |
| `npm run test:e2e` | 0 | 10 Chromium and 10 WebKit passed in 36.7 s |
| `npm run build` | 0 | Passed. Vite flagged on-demand Excel 505.97 kB and PDF 566.90 kB chunks |
| `node work/before.mjs` from workspace | 0 | Local Rev1 measurement before migration. Reproduce from project with `node tests/performance.mjs --rev1` |
| `node tests/performance.mjs` | 0 | Both Rev2 runs passed, including history and plan checks by inspection |
| `node ../../work/scoped.mjs` and local Python assertions | 0 | Targeted scratch adaptation of the supplied format probe. Assertions checked actual corrected values and rejection outcomes |

All 69 baseline cases retained, 13 added, **82 passed**. Two expectations changed to reflect the approved reviewed-base rule. The preview now expects a review warning beside a noted alternative. The existing rollback case explicitly withholds review. The original editor scenario now acknowledges alternatives. The upgrade test reproduces the old restore refusal and invalid edit, then proves failed upgrades leave the database intact. Equivalent database and browser scenarios assert new outcomes directly.

The scoped scratch probe reproduced the three XLSX failures, unmapped-cell rejection, malformed metadata, false move/restore rejection and forged-size bypass on Rev1. Its 27,819-byte fixture declared 16 bytes in both headers for 20 MiB of padding. Rev2 rejected it on actual expanded size. Both browser engines also rejected the hostile worker fixtures and completed a valid reimport afterward. The independent originals remain outside this repository.

The sandbox initially denied PostgreSQL shared memory (exit 1). Authorized local reruns succeeded. An offline dependency-add attempt missed cache metadata and was retried with registry access. Intermediate checks caught an editor event typing error and a false rejection of the unused binary default. Both were corrected before final verification. Install-script, color and exit-hook notices were nonfatal.

## Changed files and remaining gates

- Application — src/Editor.tsx, src/api.ts, src/domain/{glossary,preview}.ts, src/formats/{excel,ooxml,xml}.ts.
- Database — supabase/migrations/202612170004_integrity.sql.
- Dependencies — package.json and package-lock.json.
- Tests — tests/db.test.mjs, tests/postgres.mjs, tests/performance.mjs, tests/workbook-fixtures.ts, tests/unit/{m2-revision,rev2}.test.ts and tests/e2e/app.spec.mjs.
- Documentation — README.md and docs/{ARCHITECTURE,CHANGELOG,DECISIONS,FORMATS,PRODUCT_SPEC,ROADMAP,M2_REV2_REMEDIATION_REPORT}.md.

Independent PM and Antigravity verification and Product Owner approval are outstanding. Hosted Supabase performance, Auth, recovery, native file and clipboard interactions, real Windows and branded browser qualification remain unverified. F-09 through F-15 are outside this change. No deployment, CI/CD, infrastructure or M3 work was undertaken.
