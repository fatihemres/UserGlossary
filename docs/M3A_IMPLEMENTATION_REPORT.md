# M3A application release preparation

18 December 2026 · [PR #4](https://github.com/fatihemres/UserGlossary/pull/4) · `feature/m3-release-preparation` → `main` · Awaiting independent technical and Product Owner review

This report records the audited M3A baseline. [M3A Rev1](M3A_REV1_REMEDIATION_REPORT.md) supersedes its copy, export and worker update behavior.

Production remains unauthorized. No hosted project, credential, paid resource, deployment or automatic publishing was created. Only synthetic fixtures were used.

## Review baseline

| Record | Verified value |
| --- | --- |
| Main before PR #2 | `4bc1e64217e63f71c76dbb231e6a91a95cc78cb2` |
| Accepted CI head | `46ea745bcd820731bfff96822a53941cc72f59e5` |
| [PR #2](https://github.com/fatihemres/UserGlossary/pull/2) merge and M3A start | `790f9e3ab7ea4932e91905dcf909cf1b3cf874ce` |
| Initial M3A implementation | `678888d13af0ad886d03a42b77d625a9b6d78460` |
| Final application and test revision | `f318bdac874c5ca97e01fedbd2100a0a9549ae30` |
| Documentation-inclusive review SHA | See the [PR handoff](https://github.com/fatihemres/UserGlossary/pull/4) for the commit containing this report and its final check links. |

Verified the public repository, clean working tree, open and mergeable PR, exact base, exact head and all six required checks. Merged with a normal merge commit. Both parents and the identical reviewed tree were verified after fast-forwarding local main. No branch protection bypass, history rewrite or change to CI permissions.

The [manual dispatch](https://github.com/fatihemres/UserGlossary/actions/runs/50143862472) passed all five jobs. It superseded the initial [main push run](https://github.com/fatihemres/UserGlossary/actions/runs/50143837376) through the existing shared concurrency group. A rerun passed on Windows and Ubuntu but GitHub could not assign the macOS job. Retrying the failed job preserved the same SHA. Attempt 3 completed successfully, with all five jobs green. Main CodeQL reported 87 rules and zero results.

The [npm update job](https://github.com/fatihemres/UserGlossary/actions/runs/50143844810) and [Actions update job](https://github.com/fatihemres/UserGlossary/actions/runs/50143845989) both succeeded following adoption on main. These were observed initial jobs. The next weekly schedule was not observed. The separate [TypeScript proposal](https://github.com/fatihemres/UserGlossary/pull/3) failed clean installation on its own CI run and remains untouched. M3A leaves dependencies and the package lock unchanged.

## Finding disposition

The following are engineering results for review. M2 Rev2 findings F-01 through F-08 retain their existing regression coverage. The original SQL migrations are unchanged. The accepted 84 cases remain in the suite. Assertions were updated for term-specific accessible names, platform shortcuts, asynchronous copy verification and intentional source ordering.

| Item | Cause and M3A correction | Evidence and boundary |
| --- | --- | --- |
| F-09 | Independent caps ignored total length and decomposition. Keep short stems and original checksum inputs. Shorten labels only as needed for a 160-unit and 200-byte NFC/NFD budget with five extension positions reserved. | ASCII, reserved strings, Korean, Vietnamese, supplementary characters and selected names. See [replacement instructions](FORMATS.md#portable-filenames-and-order). Long destination paths still matter. |
| F-10 | Hardcoded surfaces lacked theme support. CSS tokens, native color scheme, focus and state styling now follow System, Light or Dark. | System changes, explicit selections, non-sensitive storage, representative contrast ratios and visual checks below. Native menus and tooltips remain browser-controlled. |
| F-11 | Search captured both platform modifiers. Require Cmd on Apple platforms or Ctrl elsewhere. Ignore unrelated modifiers, composition, editing and dialogs. | Both engines, focused search and editable content, Tab, Escape and guarded key events. Native IME qualification remains open. |
| F-12 | Invalid saved IDs or equal locales could block loading. Canonicalize full locale pairs and validate UUIDs. Recover from obsolete selections, unavailable storage and invalid JSON. Guard unexpected errors. | Startup and Refresh tests plus null, undefined and non-string error tests. No origin-wide storage reset. |
| F-13 | Disabled states, names, guidance and ordering diverged. Keep stale data visible on transient loss. Guard network actions. Identify repeated actions by term, translation and scope. Render PDF guidance separately from the product name. Use one locale comparator with ID ties and suppress whitespace-only guidance. | Offline matrix, stale export and dialog tests, Arabic note canvas direction and PDF image ink, file round trips, ordering and note assertions. |
| F-14 | Registry scanning alone misses distribution and binary risks. Verified locked sources and advisory coverage below. | No new dependency. Public scanning and recurring human review retained. |
| F-15 | Recovery coverage differed from operations. Exercise two restore paths, integrity checks and denial matrix. Guard showModal and close on disposal. Measured secondary lookups before deciding against new indexes. | Backup, browser lifecycle and SQL measurements below. Managed roles and hosted recovery remain open. |
| REV2-OBS-01 | Successive revisions of one ID could create duplicate edit history. Migration 005 rejects missing or repeated parsed UUIDs in move, archive and restore before any writes. | Upgrade test submits different spellings and incremental revisions. Snapshot and history remain unchanged. Existing locking, membership and rollback tests pass. |
| REV2-OBS-02 | Unclassified parser failures could reveal decompression messages. Preserve known validation guidance and replace other reader errors with a damaged-workbook recovery message. | Unit and browser corrupt stream cases, hostile ZIP, XML, links, macros and formula tests. Existing resource limits and read-back verification retained. |

## Shared workspace and migration

The [architecture](ARCHITECTURE.md#m3a-synchronization-and-privacy) uses an RLS-protected scalar check every 15 seconds while visible and online. A global counter already covers relevant writes. This avoids maintaining Realtime channels, publications and reconnect recovery for a small team. A changed counter causes a snapshot read or freezes the current review. Unrelated writes can also invalidate a dialog. Keep a copy of unsaved work before explicitly closing it. Focus, visibility and reconnection notifications are coalesced. No offline writes are queued.

Two independent contexts with distinct synthetic members shared real PostgreSQL. A catalog change arrived by interval alone. Concurrent creations, simultaneous edits, stale-save rejection, archive, restore, stale import and bulk confirmation, preserved draft and search, selection pruning, reconnection and membership denial were exercised. The stale warning appears once inside the active dialog. An authorization failure removes the workspace. Revocation cannot be detected while disconnected. The tests simulate Auth and the HTTP transport. They do not qualify live Supabase.

Apply [005](../supabase/migrations/202612170005_sync.sql) once after 004 and before the new UI. For a fresh installation run 001–005 in numeric order. Take a verified backup first. Check member access to glossary_revision and outsider denial. The invoker function uses the existing membership policy and empty search path. The private batch function retains the workspace lock and grants. No table rewrite, new index or history migration. See [setup and provisioning](../README.md#connect-an-approved-supabase-test-project).

A scratch measurement used six synthetic 1,000-row batches and archived 1,000 rows. After ANALYZE and one warmup, five local EXPLAIN ANALYZE executions took 0.271–0.565 ms for an empty product dependency check (sequential scan) and 2.493–2.728 ms for the archived records RPC. These are local observations only. Revisit indexes if pilot volume or plans show pressure.

The [recovery test](../tests/backup.test.mjs) uses a custom dump and a separate schema plus COPY data restore under transaction-local replica mode. It compares all application tables and synthetic Auth users, checks membership orphans, term parents and matching history, verifies denial for outsiders across tables and RPCs, restores an archived record and rejects a stale restore. Roles already exist in the local cluster. [Managed role and Auth recreation](BACKUP_RESTORE.md) remains a separate drill.

## UI and browser evidence

The built application ran under Playwright on Chromium and WebKit. I inspected rendered login, workspace, language errors, empty/loading states, RTL editor, import preview, export, history, archive and restore, offline state, stale review and update screenshots. I checked controls, borders, contrast, focus and wrapping. The narrow layout keeps horizontal scrolling inside the table. Long management dialogs scroll vertically. Native popup rendering and assistive technology remain device checks. Automated smoke diagnostics caught no unexpected console, page or request failures on passing runs. Explicit denial tests expect negative responses.

| Viewport | Light | Dark |
| --- | --- | --- |
| Desktop 1360 × 1020 | [Workspace](screenshots/m3a/desktop.png) | [Workspace](screenshots/m3a/desktop-dark.png) |
| Tablet 820 × 900 | [Workspace](screenshots/m3a/tablet.png) | [Workspace](screenshots/m3a/tablet-dark.png) |
| Narrow 390 × 844 | [Workspace](screenshots/m3a/mobile.png) | [Workspace](screenshots/m3a/mobile-dark.png) |

Compare the [accepted earlier workspace](screenshots/ci/webkit-after.png) with the new captures. Further evidence includes [editing](screenshots/m3a/editor-dark.png), [recycle bin](screenshots/m3a/trash-dark.png), [stale draft](screenshots/m3a/stale.png), [stale preview](screenshots/m3a/import-stale.png), [disconnected workspace](screenshots/m3a/offline-dark.png), [offline shell](screenshots/m3a/offline-shell.png) and [update prompt](screenshots/m3a/update.png). Review found duplicate stale warnings behind dialogs. The background copy is suppressed and each affected scenario asserts exactly one matching alert in the DOM.

## PWA, storage and browser policy

The root-scoped standalone manifest includes 192 and 512 pixel icons. The production build binds the static shell to SHA-256 hashes. Installation omits credentials and rejects redirects. The final worker uses the canonical root instead of fetching an additional /index.html, which could redirect on [Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/serving-pages/). It never populates the cache from runtime traffic. Waiting workers activate after old clients close or explicit acceptance. Save across tabs first. The update test induces a new script URL locally. It verifies the prompt, reload and retirement of an obsolete cache while preserving an unrelated one.

[Browser tests](../tests/e2e/release.spec.mjs) inspected cache paths and response bodies, localStorage, sessionStorage and IndexedDB while signed in, after logout and after an offline reload from a signed-in view. No synthetic private markers or tokens appeared. Session storage and the IndexedDB database list were empty. Only non-content preferences remain in local storage. The offline restart displayed sign-in with no recoverable records. Downloaded files and OS clipboard contents stay under user control.

Vite generates dist/_headers. CSP limits scripts, styles, manifest and workers to self, allows image data for PDF checks and limits connections to self and the configured Supabase origin. Framing, MIME sniffing, referrers and unnecessary device permissions are restricted. HTML, manifest and worker revalidate. Hashed assets are immutable. The E2E preview alone adds the hash of WebKit automation's empty CSS rule. No production unsafe-inline or unsafe-eval exception. A separate local production-mode check used distinct loopback frontend and synthetic Auth/RPC origins with real SQL. After worker activation and navigation both engines signed in, exported and signed out with nine static cache entries, no private markers and no unexpected browser errors. No provider header behavior or installed-app support is inferred.

## Supply chain and protections

- Clean lockfile installation. Full and production-only npm audit returned zero known vulnerabilities. No automatic fixes. Secret scanning and push protection enabled. Open Dependabot, secret scanning and CodeQL alert counts were zero at inspection. Six source-bound checks, strict up-to-date requirement and conversation resolution remain in place. Force push and deletion are disabled.
- [SheetJS CE 0.20.3](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/) is Apache-2.0. The [distribution](https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz) independently hashed to the lock value `sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==`. GitHub's reviewed npm advisories returned [high below 0.20.2](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9), [high below 0.19.3](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6) and three moderate ranges below 0.17.0. None cover this version. Registry auditing alone cannot certify the CDN package.
- Development only, [embedded-postgres 17.12.0-beta.19](https://registry.npmjs.org/embedded-postgres/17.12.0-beta.19), MIT. Registry and lock agree on `sha512-EcUjFpjOpPK+bD4KSaLcheftEL63mFwcTT/hwMepNRxqjVpxZFR+GpUez5wevyNM6uP6qJEXLq494u3x+PX/wg==`. Platform packages share this pinned version and have individual SHA-512 entries in [package-lock.json](../package-lock.json). macOS arm64 installation includes the package's symlink hydration hook. npm also warned about fsevents install scripts. These are development tooling risks. Use isolated runners with synthetic data. GitHub's npm advisory query returned no wrapper advisories. Checked the [PostgreSQL 17 security list](https://www.postgresql.org/support/security/17/) separately for server fixes through 17.12. A registry version check found only prereleases on the 17 line.
- Repeat upstream advisory and registry checks at each release, including native binaries, package scripts, exact version and digest. Quarantine mismatches. Review updates on separate PRs with real database and hostile workbook regression tests. See [CI governance](CI_QUALITY_GATE_REPORT.md). No scanner proves absence of vulnerabilities.

## Verification record

Local Apple silicon macOS, Node 24.21.0, npm 11.19.0, disposable PostgreSQL 17 and locally compiled 17.12 client tools. Commands were run from the repository with pg_dump, pg_restore and psql available on PATH.

| Command | Exit | Local result |
| --- | --- | --- |
| `npm ci --no-audit` | 0 | 213 packages installed |
| `npm run lint` and `npm run typecheck` | 0 each | Clean |
| `npm run test` | 0 | 7 Node and 39 Vitest cases |
| `npm run test:db` | 0 | 20, including fresh install, upgrade, RLS and rollback |
| `npm run test:backup` | 0 | One drill covering both restore paths |
| `npm run test:smoke` | 0 | Two lifecycles, also in full browser count |
| `npm run test:e2e` | 0 | 30, split evenly between Chromium and WebKit |
| `npm run build` | 0 | Production build including worker and policy |
| `npm audit --json` and `npm audit --omit=dev` | 0 each | Zero reported vulnerabilities |

97 distinct automated cases. No test skips introduced. Vite still warns about the Excel and PDF chunks exceeding 500 kB. The Playwright harness also prints process-exit notices during teardown. Earlier local iterations caught bigint transport serialization, asynchronous clipboard timing, testing CSS injection, initial worker interception and order-sensitive fixture expectations. Final tests preserve the underlying checks.

## Hosted verification

The [implementation run](https://github.com/fatihemres/UserGlossary/actions/runs/50238215079) covers the initial PR revision. All six required checks passed. Ubuntu 24.04 took 3m53s, Windows Server 2025 took 7m17s and macOS 15 took 2m33s. npm audit passed in 10s, the CodeQL job in 1m01s and the CodeQL result check in 2s. Analysis reported zero results across 87 rules. The canonical-root adjustment and this report require another full PR run. For the authoritative final review, use the [PR checks](https://github.com/fatihemres/UserGlossary/pull/4/checks) and match the head SHA in the handoff. A Git commit cannot embed its own SHA. The post-run handoff records the SHA and individual outcomes without changing that verified tree.

## Changed file inventory

All paths are relative to the repository root. Braces group filenames under the same directory.

- Configuration and shell — `.env.example`, `index.html`, `vite.config.ts`, `shell-worker.js`, `public/{icon-192.png,icon-512.png,manifest.webmanifest}`.
- Application — `src/{Editor,ExportDialog,Management,Updates,Workspace,main}.tsx`, `src/api.ts`, `src/style.css`, `src/domain/{exportFilename,glossary,markdown}.ts` and `src/formats/{common,excel,ooxml,pdf}.ts`.
- Database — `supabase/migrations/202612170005_sync.sql`.
- Tests — `tests/{backup.test,db.test,postgres}.mjs`, `tests/e2e/{app.spec,harness,release.spec,smoke.spec}.mjs` and `tests/unit/{errors,exportFilename,formats,m2-revision,rev2}.test.ts`.
- Documentation — `README.md`, `docs/{ARCHITECTURE,BACKUP_RESTORE,CHANGELOG,DECISIONS,FORMATS,IMPLEMENTATION_REPORT,M3A_IMPLEMENTATION_REPORT,PRODUCT_SPEC,RELEASE,ROADMAP}.md` and the 13 [synthetic screenshots](screenshots/m3a) linked above.

## Review and release gates

Review the exact SHA, migration, release checklist and synthetic evidence. Keep PR #4 open until separate approval. [M3B prerequisites and native qualification matrix](RELEASE.md) remain outstanding. They include approved project access, live Supabase Auth, grants, RLS, Data API, performance and recovery, Pages header and rollback checks, real Windows 10/11 and macOS Chrome, Edge and Safari where supported, actual app installation, updates, clipboard permissions, native files and opening exports in desktop applications. Hosted Windows Server and macOS engine automation cannot certify these user environments. The Product Owner must separately authorize infrastructure, data handling, promotion and release.
