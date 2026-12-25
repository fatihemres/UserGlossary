# User Glossary · M1 implementation report

See [M3A Rev1 verification](M3A_REV1_REMEDIATION_REPORT.md) and the [original M3A results](M3A_IMPLEMENTATION_REPORT.md) for the current commands, results and outstanding checks. The report below records the M1 baseline.

> **Rev1 update.** The original results below describe the first M1 delivery. See [the remediation report](M1_REMEDIATION_REPORT.md) for the revised filename convention, notes, offline handling and verification commands.

**17 December 2026 · Ready for local review · M2 on hold**

The shared glossary is implemented through the M1 scope. **26 automated tests passed** on a macOS host, plus two unconfigured startup checks. The next decision is whether the Product Owner accepts M1 after review. Live Supabase configuration, actual platform qualification and release approval remain open. No paid resources, external services, remote repositories or deployments were created.

## What a reviewer can do

Run the [local checks](../README.md#run-locally-without-credentials) without credentials. Use the [Supabase setup](../README.md#connect-an-approved-supabase-test-project) for an interactive session against an approved database. The ordinary app shows setup guidance until configured. The screenshots below use synthetic data in a production-mode Playwright build.

![Synthetic English to Turkish glossary in Chromium](screenshots/glossary.png)

- Sign in with an administrator-provisioned email/password account, refresh and sign out. The app has no registration, anonymous sign-in or role administration. An authenticated user without active membership cannot read or write the glossary.
- Create, edit and archive accounts, products and terms. A change of account resets the product to All. General is stored as a null product. Selecting a product shows both its own entries and General. The glossary keeps both translations visible when a product overrides a shared term.
- Choose a full locale pair, initially en-US → tr-TR. The app remembers selection IDs and locale codes per user. Search source, target or both, toggle exact and case-sensitive matching, sort by either language, focus search with Ctrl+K or Cmd+K, and copy a target. Text direction follows the content. The table renders 100 rows at a time with a Show more control.
- Review contextual alternatives with scope and notes. Exact active duplicates are blocked. A new overlapping alternative requires a note and the reviewed workspace revision. An explicit edit can retain empty notes after review. Stale edits fail without overwriting another member's work.
- Export every active entry in the selected account, product and language scope, even with search active or rows outside the displayed page. Inspect the count, scope and filename, copy Markdown or download the same UTF-8 text. Metadata includes full locales, UTC export time, workspace revision and change time, account and selected product notes where provided, and usage and precedence guidance.

![Export confirmation with scope and stable filename](screenshots/export.png)

## Implementation and trade-offs

| Area | Decision and consequence |
| --- | --- |
| Application | One React/TypeScript/Vite browser application, standard HTML controls, plain CSS and Lucide icons. No separate API server or native application. A locked dependency tree and portable npm scripts support repeatable builds. |
| Access | Supabase JS calls Auth and two RPCs. The public read function uses invoker privileges and RLS. Direct table writes and direct membership access are revoked. A private, narrowly granted definer function checks the caller and performs mutations with an empty search path. No privileged client key. |
| Integrity | Composite product/account foreign key, active-name uniqueness, reserved product names, normalized SHA-256 comparison keys with null-safe unique indexing, locale checks and active-parent guards. Display spelling is preserved. PostgreSQL ICU handles case comparisons, including Turkish. |
| Concurrency | One transaction locks the workspace counter, checks the row revision and writes the change. A successful term mutation appends an immutable-to-clients snapshot with user, revision, operation and timestamp. The workspace counter includes archive and restore, including changes outside the current view. Short writes serialize across the whole dictionary. Review contention before scaling. |
| Recovery | Archive is reversible. The database supports restore with revision, parent, uniqueness and alternative checks. An active member can call glossary_write with action restore, kind account/product/term and the archived id and current revision. Restore parents first. Conflicting alternatives need review and a note. There is no restore interface in M1. |
| Reads | A single scalar JSON snapshot avoids REST row pagination. The browser holds one account and language pair for fast local search and cross-product conflict checks. Cost grows with the pair size. Explicit refresh, successful writes and export refetch data. Other sessions do not receive automatic updates. |
| Privacy | Auth tokens and glossary records stay in memory. A reload requires another sign-in. Browser storage retains only per-user selection IDs and locales. SDK fetches request no-store and no service worker is installed. Export files and clipboard contents leave the app under user control. |
| Portability | The project uses web clipboard, manual copy fallback, Blob downloads and portable filename components. Rev1 adds a deterministic scope tag to disambiguate sanitized names. Review the displayed scope before replacing an existing file. No native wrappers. |

These implementation choices are recorded in [DECISIONS.md](DECISIONS.md). All active members have equal access to every account. Account filtering protects scope boundaries within terminology workflows. It does not isolate customers from other authorized team members.

## Verification evidence

Local host reported macOS 27.2.1 on Apple silicon, Node 24.21.0 and npm 11.19.0. PostgreSQL 17.12 ran in temporary loopback-only clusters. Playwright 1.66.0 ran Chromium 160.0.8195.19 and WebKit 27.2. All fixtures were synthetic.

| Command or check | Result |
| --- | --- |
| `node --experimental-strip-types --test tests/glossary.test.ts` before implementation | 7/7 passed. Starter source and tests retained unchanged. |
| `npm ci --offline` in a separate clean folder | Passed using the local npm cache and committed-format lockfile. The clean folder also passed lint, typecheck, unit tests and build. |
| `npm run lint` and `npm run typecheck` | Passed with no errors. |
| `npm test` | 12/12 passed, comprising the original seven Node tests and five Vitest cases for Markdown scope, escaping, UTC metadata, portable filenames, 1,105 rows and locale validation. |
| `npm run test:db` | 8/8 passed against the migration. Includes revoked, anonymous, anonymous-JWT and uninvited access, membership tampering, direct writes, cross-account products, duplicate and stale-edit races, transactional history, archive/child races, restoration, Turkish comparisons, long notes and a 1,002-entry snapshot. |
| `npx playwright install chromium webkit` and `npm run test:e2e` | 6/6 passed in the final run, three scenarios per engine. Final duration 12.4 seconds. The suite builds the app with synthetic public configuration and serves it on loopback. |
| `npm run build` | Passed. Unconfigured output contained 245.95 kB JavaScript and 6.73 kB CSS. The SDK-enabled test build produced 466,711 bytes of JavaScript. No deployment performed. |
| Additional unconfigured preview smoke check | Both engines displayed setup guidance and made only loopback requests. This was a one-off Playwright check outside the six browser tests. |

The browser scenarios verify access denial, edits, contextual warnings and duplicate prevention, product filtering and account reset, search, identical copied and downloaded Markdown, archive behavior, Arabic direction, offline controls, remembered selections, sign-out, and two independent sessions reading shared changes and rejecting stale writes. WebKit also checked a narrow viewport and Cmd+K. Both engines exercised Ctrl+K.

**Test boundary.** PostgreSQL executed the schema, functions, permissions, RLS policies and concurrent queries. Tests supplied stand-ins for Supabase roles, auth.users, auth.uid() and auth.jwt(). Playwright intercepted Auth and PostgREST HTTP requests from the real SDK, then passed RPC arguments to PostgreSQL. The tests did not exercise live JWT issuance, gateway permissions, email delivery or a hosted project. Clipboard writes were captured through a browser stub and a denial fallback was tested. Downloads were real browser downloads checked byte-for-byte against the prepared Markdown. No real OS clipboard was altered.

Initial verification identified an ICU collation mismatch in the migration, a Markdown punctuation escape and browser test selectors that could match an unsaved form. These were corrected before the passing runs. npm reported install-script notices for optional platform packages. Playwright workers printed exit-hook notices from the temporary database helper. The harness explicitly closed connections and stopped disposable clusters. The test runner exited successfully.

## Files

| Change | Paths |
| --- | --- |
| Updated repository instructions and requirements | `AGENTS.md`, `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md` |
| Updated handoff and project record | `README.md`, `docs/DECISIONS.md`, `docs/CHANGELOG.md` |
| Added build and development configuration | `.env.example`, `index.html`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `eslint.config.js`, `playwright.config.ts` |
| Added application | `src/main.tsx`, `src/Workspace.tsx`, `src/Editor.tsx`, `src/api.ts`, `src/domain/model.ts`, `src/domain/markdown.ts`, `src/style.css` |
| Added database | `supabase/migrations/202612170001_core.sql` |
| Added verification | `tests/unit/markdown.test.ts`, `tests/postgres.mjs`, `tests/db.test.mjs`, `tests/e2e/app.spec.mjs` |
| Added review artifacts | `docs/IMPLEMENTATION_REPORT.md`, `docs/screenshots/glossary.png`, `docs/screenshots/export.png` |
| Preserved | `CODEX_START.md`, `.gitignore`, `src/domain/glossary.ts`, `tests/glossary.test.ts` |

The kickoff archive contained no Git metadata. The inventory compares against the supplied archive. The source package excludes installed dependencies, generated builds, test output and local environment files.

## Open requirements and blockers

| Gate | Evidence still needed |
| --- | --- |
| Supabase | No configured project, local Supabase stack or credentials were supplied. Apply the migration in an approved environment. Verify signup disabled, anonymous sessions disabled, Data API schema exposure, real member and nonmember JWTs, revocation, stale writes and two-user refresh. |
| Windows 10 and 11 | Run the shared code on each OS in compatible, supported Chrome and Edge. Verify Ctrl shortcuts, native clipboard permissions, downloads, file operations and installation. Neither Windows version was tested. |
| macOS | Local headless engines passed. Actual Chrome, Edge and Safari, clipboard prompts, native file dialogs and installation remain unverified. Playwright WebKit is engine-level evidence only. |
| M2 after approval | Import, file picker, drag-and-drop, mapping, preview, bulk/selection actions, restore/history UI, remaining export formats including optional-in-M1 CSV/TSV, and backup/restore procedure. Markdown exports exclude history and cannot restore the database. |
| M3 before V1 | PWA installation and updates, private offline cache inspection, broader shortcuts, dark mode, responsive/RTL polish, automatic refresh strategy, backup recovery exercise, security review and the full [cross-platform acceptance matrix](PRODUCT_SPEC.md#mandatory-v1-cross-platform-acceptance-criteria-2026-12-17). |

## Product Owner actions and recommended next steps

1. Review the screenshots, scope rules and M1 evidence with the technical PM and QA lead. Confirm the shared-access model, current locale subset (language, optional script and region), in-memory sessions, global change counter and manual refresh are appropriate for the pilot.
2. For live verification, authorize or identify an approved synthetic-data test environment. Have the administrator follow the [setup and revocation steps](../README.md#connect-an-approved-supabase-test-project). Keep secrets outside chat and source control. Record the live checks separately from these local results.
3. Confirm confidentiality requirements, hosting approval and recovery expectations before any real data or deployment. No spend or external provisioning is necessary to review the local result.
4. Record M1 acceptance or request corrections. **M2 remains paused until explicit review and approval.**

## macOS release qualification

On 2026-12-25 we reviewed [run 51601118874](https://github.com/fatihemres/UserGlossary/actions/runs/51601118874). Homebrew source builds exhausted the Intel job timeout. GitHub could not allocate an arm64 runner. The new macOS step verified the [Postgres.app 2.9.7](https://github.com/PostgresApp/PostgresApp/releases/tag/v2.9.7) image and prepared PostgreSQL 17.12 in 17 seconds locally. A corrupt image failed before mounting.

Local checks passed on Apple Silicon with Node 24 and synthetic data.

- `npm ci --no-audit --offline`, `npm run lint`, `npm run typecheck`, `npm test` (82), `npm run test:db` (33), `npm run build` and `npm audit --audit-level=high --registry=https://registry.npmjs.org` (zero vulnerabilities).
- `npm run test:backup` passed with native arm64 clients and again with x86_64 clients under Rosetta. Hosted macOS 26 and native Intel remain unverified.
- `npm run test:smoke` (2) and `npm run test:e2e` (62) passed in Chromium and WebKit. Desktop, tablet and narrow screenshots showed aligned controls and readable Arabic text in both themes.

## Oversized import fixture

In [the Intel job](https://github.com/fatihemres/UserGlossary/actions/runs/51742018044/job/159954899823), both engines resolved the file input and timed out during `setInputFiles`. The Chromium screenshot showed the size error unique to `large.txt` in this loop. WebKit had no screenshot. The test now passes a temporary file path, verifies its size of 16,777,217 bytes and checks the exact error and absence of a preview.

On Apple Silicon with 20× Chromium CPU throttling, the original buffer transfer exceeded 5,000 ms. The same file by path took 95 ms, so the action timeout stays unchanged. A simulated picker failure confirmed cleanup. `npm run test:e2e -- --grep 'all file adapters' --repeat-each=3` passed all six cases across Chromium and WebKit. The subsequent [V2.0.1 qualification and deployment](RELEASE.md#v201-production-release) closed the Intel verification item.

Local verification passed with `npm ci --no-audit --offline`, `npm run lint`, `npm run typecheck`, `npm test` (82), `npm run test:db` (33), `npm run test:backup`, `npm run build`, `npm run test:smoke` (2) and `npm run test:e2e` (62). Both engines showed legible Arabic text and aligned controls in desktop, tablet and narrow screenshots. No temporary fixture remained.

## V2.0.1 deployment

The release used a clean detached checkout of `e566e57de090104f8b481e6c7e15e18f0cf4b25c`, Node 24, `npm ci --offline --no-audit` and `npm run build`. The Firebase CLI deployed only Hosting with `--only hosting --project user-glossary-prod`. The [release record](RELEASE.md#v201-production-release) describes the live checks and the synthetic authentication boundary. The push preserved prior tags and the remote annotated tag `v2.0.1` resolves to the deployed commit.
