# M3A Rev1 remediation record

18 December 2026 · [PR #4](https://github.com/fatihemres/UserGlossary/pull/4) · `feature/m3-release-preparation` → `main`

Ready for independent verification and Product Owner review. The pull request remains open. Deployment, hosted services and production release require separate approval.

## Review identity

| Record | Evidence |
| --- | --- |
| Audited M3A | [a969bc77917c6bb33a671c429ed496573d27665a](https://github.com/fatihemres/UserGlossary/commit/a969bc77917c6bb33a671c429ed496573d27665a) |
| Base on main | `790f9e3ab7ea4932e91905dcf909cf1b3cf874ce` |
| Remediation code and tests | [84d02e781f71c670ca1ad03303f7870070d4c163](https://github.com/fatihemres/UserGlossary/commit/84d02e781f71c670ca1ad03303f7870070d4c163) |
| Final review SHA | [PR #4 handoff and per-check links](https://github.com/fatihemres/UserGlossary/pull/4) |

The public repository, PR head and base, local HEAD and remote branch matched the audit. The three defects were reproduced against that baseline and passed their corrected regression cases in both engines. Independent acceptance is pending. All six [audited checks](https://github.com/fatihemres/UserGlossary/actions/runs/50239269095) passed. The tracked tree was clean. Thirteen untracked duplicate files matched existing Git objects. They were preserved separately before testing. The independent report, evidence and local logs remain outside the repository.

## Findings

| Finding | Root cause and correction | Regression evidence |
| --- | --- | --- |
| M3A-01 | The heartbeat excluded Export and overlooked manual copy, so the next snapshot dismissed them. Both now freeze on remote change. Only the top dialog shows the warning. A stale manual field becomes empty and disabled. Format, selection mode and surviving checked IDs are preserved. Closing the last affected dialog refreshes the view. | [Two-member tests](../tests/e2e/release.spec.mjs) keep the dialogs open after a remote edit, verify exactly one warning including nested Markdown fallback, prevent stale output and clear protected UI on denial. |
| M3A-02 | Per-file writes could leave a partially populated cache. Install now batches same-origin, credential-free, no-redirect integrity requests with Cache.addAll. It checks the exact entry count, expected keys, basic successful responses and SHA-256 bytes. It removes a failed candidate and validates prior contents before reuse. | [Installation test](../tests/e2e/shell.spec.mjs) injects corrupt icon bytes, asserts zero residual buckets, retries, plants a partial next cache and fails the next install with HTTP 503. The previous build still boots offline. A valid retry activates and boots offline. |
| M3A-03 | Forced activation immediately retired chunks still needed by another tab. The browser now waits for all old clients to leave. The banner asks users to save, close all tabs and installed windows, reopen and sign in. Activation brings first visits under control without a reload. Cleanup recognizes only obsolete application version keys. | [Two-build test](../tests/e2e/shell.spec.mjs) uses two tabs on one origin. The server drops old hashed assets. The second tab keeps an unsaved draft, runs the old lazy export and import code and encounters no 404s. After closing both tabs the test requires the new entry script, working exports and import, old cache retirement and an intact unrelated cache. |
| M3A-OBS-01 | The [operations guide](RELEASE.md) now requires live custom-domain HTTPS and HSTS checks, administrator-mediated password recovery with identity and session checks, and verification of managed-role filtering and transaction order in a separate restore target. | Documentation only. These remain mandatory hosted checks. |

### Reproduction and safety boundaries

The independent probes informed the scenarios. No original probe or log was edited. Before the fix, local Chromium runs observed the missing Export and Copy manually dialogs after a heartbeat, a versioned cache after a corrupt icon and a failed lazy Excel import in the secondary tab after forced activation. The [before screenshot](screenshots/m3a-rev1/update-before.png) shows the original forced update action. The revised tests assert corrected outcomes on both engines.

A generated file is checked after encoding and before download. The tests hold the PDF and Excel chunk requests while the second authenticated context updates a translation through the same disposable PostgreSQL instance. They cover both a heartbeat during generation and detection by the final check alone. A delayed earlier clipboard check cannot override a newer heartbeat. Row and Markdown copy check the revision before submitting to the clipboard and again before manual fallback. Network failure blocks delivery. Explicit offline events retain the existing fresh-snapshot requirement. Membership denial removes the workspace and dialogs.

These checks protect the current observed revision. As with any revision check, a change can occur after a successful check or before the next heartbeat while a native text selection is open. Already copied or downloaded material cannot be recalled. A disconnected client learns about revocation on reconnection.

The worker never calls skipWaiting or forces a reload. A hard interruption can prevent an error handler from running. A retry validates or replaces the interrupted version, and successful activation retires older application caches. A very fast reopen may still attach to the old controller. Save and close remaining instances before reopening. No broad storage purge or runtime caching was introduced.

## Verification

Local macOS host, Node 24.21.0, npm 11.19.0, disposable PostgreSQL 17 and PostgreSQL 17.12 client tools. Synthetic data only.

| Command | Exit | Result |
| --- | --- | --- |
| `npm ci --no-audit` | 0 | 213 packages, unchanged lockfile |
| `npm run lint`, `npm run typecheck` | 0 each | Clean |
| `npm run test` | 0 | 7 Node and 39 Vitest cases |
| `npm run test:db` | 0 | 20 cases including fresh schema, upgrades to 004 and 005, membership, RLS, revision and rollback |
| `npm run test:backup` | 0 | One drill with custom dump and split SQL restore paths |
| `npm run test:smoke` | 0 | Both lifecycle tests, also included in E2E |
| `npm run test:e2e` | 0 | 42 cases, 21 per engine |
| `npm run build` | 0 | Production bundle, worker and policy generated |
| `npm audit --json`, `npm audit --omit=dev` | 0 each | Zero known vulnerabilities reported |

109 distinct cases, including the original 97 and six new scenarios on each browser engine. There were no assertion bypasses, new skips or changes to CI. The test harness printed process-exit notices during teardown. The existing static-shell privacy test moved to the loopback server to exercise real controlled traffic. WebKit bypasses Playwright page routing after worker control. Tests with intercepted synthetic Auth/RPC therefore register outside the routed document's scope. The root-scope tests use real HTTP, synthetic Auth and PostgreSQL RPCs on loopback. Early runs exposed that routing limitation and a race when a browser reopened before activation. The final tests require the new document and cache retirement, even after an immediate reopen.

### Visual and privacy evidence

I inspected the rendered Chromium and WebKit captures in both themes at 1360 × 1020, 820 × 900 and 390 × 844. The review covered sign-in, loading, empty and offline states, multilingual and RTL fields, search, editing, import, export, validation, history, archive confirmation, restore, keyboard focus and the waiting banner. Long tables scroll within the table area. Tall import previews scroll vertically. The revised dialogs kept their headings and actions readable with a single warning. No new clipping or page overflow was observed.

| Surface | Synthetic captures |
| --- | --- |
| Export | [Desktop selection](screenshots/m3a-rev1/export-frozen.png), [narrow before the edit](screenshots/m3a-rev1/narrow-start.png), [narrow after the edit](screenshots/m3a-rev1/narrow-stale.png) |
| Manual copy | [Dark desktop](screenshots/m3a-rev1/manual-frozen.png), [light tablet](screenshots/m3a-rev1/tablet-stale.png) |
| Update | [Original prompt](screenshots/m3a-rev1/update-before.png), [waiting guidance](screenshots/m3a-rev1/waiting.png) |

Supplementary local Playwright runs used separate loopback origins for the built frontend and synthetic Auth/RPC with real SQL. Under the production policy each engine saw nine static entries, no private markers and no unexpected errors during sign-in, export and logout. WebKit blocked Playwright's injected screenshot style in a separate capture run. The same responsive interactions passed under the production policy without screenshot injection and under the E2E policy with screenshots. No production security exception was added.

Browser diagnostics cover console errors, page exceptions, failed requests and HTTP failures. Expected negative responses include revoked membership and deliberate failed shell installs. Cache Storage URLs and bytes, local and session storage and IndexedDB were checked for synthetic terms, identity and session markers. The application served only allowlisted shell entries from its cache. Signed-out and offline restarts did not reveal private records.

The production policy retains self-only executable scripts and workers, restricted connections and frame denial. The preview-only WebKit screenshot style hash is unchanged. Secret scanning and push protection were enabled at inspection. GitHub reported zero open CodeQL, secret scanning and Dependabot alerts. No change to dependencies, permissions or CSP. npm still flags install scripts for development tools and Vite reports large lazy Excel and PDF chunks. Registry audit coverage of SheetJS CDN and bundled PostgreSQL is limited. Continue [supplementary checks](M3A_IMPLEMENTATION_REPORT.md#supply-chain-and-protections).

## GitHub verification

The [implementation run](https://github.com/fatihemres/UserGlossary/actions/runs/50318365614) recorded passing Ubuntu 24.04, Windows Server 2025, npm audit, CodeQL (JS and TS) and CodeQL result checks. GitHub cancelled the macOS 15 job before assigning a runner. No test steps ran on that job. This interim run is separate from the review run.

The [PR handoff](https://github.com/fatihemres/UserGlossary/pull/4) identifies the documentation-inclusive SHA. Under the [CI handoff policy](../AGENTS.md#permanent-ci-handoff-policy), the Technical PM verifies all six results separately. Pending checks do not authorize merging. Match its SHA to the [PR checks](https://github.com/fatihemres/UserGlossary/pull/4/checks) before approval. Require successful Verify (ubuntu-24.04), Verify (windows-2025), Verify (macos-15), npm audit, CodeQL (JS and TS) and CodeQL checks for that revision.

## File inventory

- Application and worker — `src/Workspace.tsx`, `src/ExportDialog.tsx`, `src/Updates.tsx`, `shell-worker.js`.
- Browser coverage — `tests/e2e/harness.mjs`, `tests/e2e/release.spec.mjs`, `tests/e2e/shell.spec.mjs`.
- Documentation — `README.md`, `docs/ARCHITECTURE.md`, `docs/PRODUCT_SPEC.md`, `docs/RELEASE.md`, `docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/IMPLEMENTATION_REPORT.md`, `docs/M3A_IMPLEMENTATION_REPORT.md`, this report and the linked synthetic evidence in `docs/screenshots/m3a-rev1/`.
- No database changes. Migrations 001–005 remain unchanged. Existing installations require no data migration for Rev1.

## Release gates

Keep PR #4 open for Technical PM, independent and Product Owner review. Dependabot PR #3 remains separate. No M3B work, deployment or production approval. [Hosted qualification](RELEASE.md) still requires explicit authorization and isolated verification of Supabase Auth, RLS, Data API, concurrency, performance, backup and recovery, Pages security headers, deployment rollback and cost limits. Native qualification remains open for Windows 10/11 and macOS, supported Chrome, Edge and Safari, installed-PWA updates, native clipboard, IME and filesystem behavior. Browser-engine automation and hosted runners cannot certify those environments.
