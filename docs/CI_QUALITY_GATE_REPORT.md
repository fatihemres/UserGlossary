# CI quality gate report

> Historical PR #2 evidence. The [release runbook](RELEASE.md#ci-and-release-candidate-qualification-gate) supersedes the trigger, matrix and merge instructions below.

17 December 2026 · [PR #2](https://github.com/fatihemres/UserGlossary/pull/2) · `chore/ci-quality-gates` → `main` · Awaiting technical and Product Owner review

## Accepted baseline

The Product Owner authorized a normal merge of [PR #1](https://github.com/fatihemres/UserGlossary/pull/1). GitHub confirmed a public repository owned by fatihemres, the expected source branch, an open, clean, mergeable PR, and both expected SHAs. The local tree was clean. The merge commit [4bc1e64217e63f71c76dbb231e6a91a95cc78cb2](https://github.com/fatihemres/UserGlossary/commit/4bc1e64217e63f71c76dbb231e6a91a95cc78cb2) has parents `9c89456b291efd15ec43871fc68928678afc4eb5` and `d4ffe864a68317b705fd6a10b1753a7e7fdde862`. Local main fast-forwarded. Ancestry and an empty tree diff against the reviewed head confirmed preservation. The CI branch starts at this merge.

The independent verification accepted F-01 through F-08, 82 tests, 16 spreadsheet cases, 21 hostile OOXML cases, 19 hostile ZIP cases, migration and security checks, and populated imports in 181–188 ms. Those figures come from the acceptance decision. No timing thresholds were added.

## CI review and runs

Final CI implementation review SHA — [44fa4a100021ccdb189d242cc08c45ccd6b91b3a](https://github.com/fatihemres/UserGlossary/commit/44fa4a100021ccdb189d242cc08c45ccd6b91b3a). This report and the quality policy follow in a documentation-only commit. Its own hash cannot be embedded in its contents. The [PR head and latest checks](https://github.com/fatihemres/UserGlossary/pull/2/checks) and handoff identify the final documentation-inclusive review revision. Retrieve it with `gh pr view 2 --json headRefOid --jq .headRefOid`.

[First run](https://github.com/fatihemres/UserGlossary/actions/runs/50138692946) on `478aaa1e7b5a37e0edc15ca3de04a25bc25ffaca` passed Ubuntu, CodeQL and npm audit. Windows failed during disposable server startup. The embedded wrapper rejected without an underlying message. The Windows job now uses the runner's PostgreSQL 17 binaries with a new temporary cluster per test harness, random credentials, loopback access and explicit shutdown. The existing service and data are untouched. macOS WebKit timed out selecting rows because the edit assertion could match the editor during refresh. The test now waits for the saved table value and checks both selections explicitly. No retries or skipped cases were introduced.

[Corrected run 50139412387](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387) passed all five workflow jobs. The logs confirmed pg_dump and pg_restore 17.12 and both smoke cases on each platform.

| Hosted job | Lint, types, build | Unit | PostgreSQL | Restore | Chromium | WebKit | Time |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Ubuntu 24.04](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387/job/154607570889) | Passed | 42 | 19 | 1 | 11 | 11 | 2m 47s |
| [Windows Server 2025](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387/job/154607570697) | Passed | 42 | 19 | 1 | 11 | 11 | 6m 14s |
| [macOS 15](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387/job/154607571106) | Passed | 42 | 19 | 1 | 11 | 11 | 2m 42s |

[CodeQL](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387/job/154607570694) completed in 57 s. GitHub recorded 87 rules and zero results. The separate CodeQL result check passed. [npm audit](https://github.com/fatihemres/UserGlossary/actions/runs/50139412387/job/154607571187) passed in 5 s. No test cases were skipped. Only inapplicable OS setup and failure-only artifact steps were skipped. The macOS runner warned about capacity and an unlinked Homebrew keg. The workflow selects its bin directory explicitly.

## Workflow and platform contract

[Quality gates](https://github.com/fatihemres/UserGlossary/blob/38ee15f43dc1615999e1ff36554759e37833d496/.github/workflows/quality.yml) runs on pull requests to main, pushes to main and manual dispatch. Superseded runs cancel per PR or ref. The three OS jobs run independently with a 25-minute limit, npm cache, Node 24 LTS, clean lockfile install, lint, typecheck, all unit tests, real PostgreSQL integration, backup/restore, Playwright installation, full smoke and regression suites, and a production build. npm audit has five minutes and CodeQL has twenty. Every matrix job runs the complete test set. Platform-specific setup steps run only on the matching OS.

- [Ubuntu 24.04](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md) uses embedded PostgreSQL 17 and [PGDG client packages](https://www.postgresql.org/download/linux/ubuntu/) because the image's default major is 16.
- [Windows Server 2025](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-Readme.md) uses PGBIN for [initdb](https://www.postgresql.org/docs/17/app-initdb.html), [pg_ctl](https://www.postgresql.org/docs/17/app-pg-ctl.html), pg_dump and pg_restore. UG_PG_BIN selects the installed server path. The password file is deleted immediately after initialization.
- [macOS 15](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md) uses embedded PostgreSQL 17 and the keg-only [libpq@17](https://formulae.brew.sh/formula/libpq@17) clients. Both client tools are checked for major 17 on each OS.
- [Node release schedule](https://nodejs.org/en/about/previous-releases), [Playwright requirements](https://playwright.dev/docs/intro), [browser installation](https://playwright.dev/docs/ci) and the [embedded package platform matrix](https://github.com/leinelissen/embedded-postgres) informed these choices. The existing lockfile includes the matching native packages. No package upgrades or new npm dependencies.

Only standard [GitHub-hosted runner labels](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) are used. [Public standard runner minutes are free](https://docs.github.com/en/billing/concepts/product-billing/github-actions). Review storage and billing before changing visibility, retention or runner class. No paid or hosted application services were created.

## Local verification

macOS arm64 27.2.1, Node 24.21.0, npm 11.19.0, PostgreSQL 17.12 and Playwright 1.66.0. Local database and browser processes ran with loopback and shared-memory access. No live Supabase or customer data.

| Local command | Exit | Result |
| --- | ---: | --- |
| `npm ci --no-audit` | 0 | Clean install of 213 packages. Audit ran separately. |
| `npm run lint` and `npm run typecheck` | 0 each | Passed |
| `npm run test` | 0 | 7 Node and 35 Vitest |
| `npm run test:db` | 0 | 19 real database cases |
| `npm run test:backup` | 0 | One logical dump, restore and verification |
| `npm run test:smoke` | 0 | Both engines passed in 10.9 s including setup |
| `npm run test:e2e` | 0 | 22 passed in 31.0 s, 11 per engine including smoke |
| `npm run build` | 0 | Production bundle succeeded. Vite reported 505.97 kB Excel and 566.90 kB PDF chunks. |
| `npm audit --json` | 0 | Online registry returned zero advisories at all severities |

84 distinct local tests passed, including all 82 accepted cases. Smoke is counted once per engine. Initial local diagnostics caught a React hook naming conflict in the harness, an editor synchronization issue in smoke and the WebKit layout regression. All were corrected. npm install-script notices and existing Playwright color and exit-hook notices were nonfatal.

## Rendered UI and visual evidence

[Smoke](../tests/e2e/smoke.spec.mjs) drives a production-mode Vite preview. The [shared harness](../tests/e2e/harness.mjs) intercepts synthetic authentication and RPC transport and executes real SQL. It exercises startup, sign-in, delayed loading, member access, account and product controls, equal-locale rejection then en-US to ar-SA selection, required fields, creation, edit, Ctrl+K focus, no matches, search, copy, spreadsheet paste, preview and commit, Markdown download and content, archive, restore, offline controls, reconnect and sign-out. Clipboard writes use a browser test double. Existing cases cover Cmd, fallback copy, file inputs, drag and drop, hostile inputs and multiple sessions. Smoke rejects browser console errors, uncaught page errors, failed requests and HTTP errors. Deliberate denials are isolated in their own tests.

Inspected Chromium and WebKit screenshots of login, loading, locale error, empty state, editor, import, populated workspace, export, archive confirmation and offline state. Checked alignment, readability, wrapping, button state, labels, focus and RTL Arabic with Turkish and Greek notes. Desktop 1360×1020, tablet 820×900 and narrow 390×844 were exercised. On narrow screens the table scrolls within the panel and the export filename wraps. The WebKit picker icons initially sat beneath the account and product text. A failing geometry assertion reproduced it. Flex layout now reserves icon space, and the assertion and visual recheck passed on both engines. This isolated CSS correction is the only application change. No universal pixel baseline or automatic acceptance is used.

[WebKit before](screenshots/ci/webkit-before.png) · [WebKit after](screenshots/ci/webkit-after.png) · [Chromium desktop](screenshots/ci/chromium-desktop.png)

## Security evidence

- The public-repository settings API confirmed secret scanning and push protection enabled. Dependabot alerts were enabled and verified. No live secret was planted to test enforcement. Security update automation and auto-merge remain off. [Weekly version proposals](../.github/dependabot.yml) cover npm and GitHub Actions, capped at three and two open PRs respectively.
- CodeQL uses advanced JavaScript/TypeScript analysis with no build. The read-only verification jobs have no secrets or persisted checkout credentials. The isolated analysis job alone has security event upload permission. No privileged PR event runs untrusted code. GitHub release tags resolved to full commit SHAs with verified GitHub signatures for checkout v7.0.1, setup-node v7.2.0, upload-artifact v7.0.2 and CodeQL v4.39.7.
- Playwright list output and GitHub annotations report failures. Only synthetic failure PNGs matching the explicit pattern are uploaded for three days. The first macOS failure produced an artifact. No raw traces, HTML bundles with embedded requests, environment files, credentials, dumps or entire output directories are uploaded.
- Online npm audit includes development dependencies. All severities are reported and high or critical findings fail CI. No affected package or severity was identified by the current checks. Do not treat a clean npm result as complete CDN coverage.

### SheetJS supplementary review

At each dependency review and before release, compare the exact xlsx version, resolved URL and SHA-512 integrity in package-lock.json with the [official CDN distribution](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/). Verify a clean install and inspect the installed package version. Search [GitHub reviewed advisories](https://github.com/advisories?query=ecosystem%3Anpm+affects%3Axlsx) and upstream SheetJS advisories by version and CVE. Record date, severity, affected ranges, evidence and mitigation. Review any mismatch before merge. For an affected version propose a separate approved upstream update and rerun workbook, hostile archive and full browser tests. Never use automatic audit fixes.

The 17 December check of the GitHub advisory API returned five ranges for xlsx. The locked CDN version 0.20.3 is outside both high ranges, [below 0.20.2](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9) and [below 0.19.3](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6), and all three moderate ranges below 0.17.0. npm registry releases and CDN versions have different coverage.

## Merge policy and outstanding work

After all three hosts and both security jobs succeeded, main protection was enabled. It requires an up-to-date PR and resolved review conversations. The minimum approval count is zero for single-maintainer operation. Force pushes and deletion are disallowed. The repository administrator retains emergency access. Routine changes must use the review path.

Required checks are bound to the observed GitHub apps. GitHub Actions supplies `Verify (ubuntu-24.04)`, `Verify (windows-2025)`, `Verify (macos-15)`, `npm audit` and `CodeQL (JS and TS)`. GitHub code scanning supplies `CodeQL`. Keep the names stable. Before renaming a job, publish and verify its replacement and update the required check in Settings → Branches → main. Never turn checks off to merge.

[AGENTS.md](../AGENTS.md#permanent-definition-of-done) requires regression, smoke, applicable database, functional and visual UI checks, both engines, console and network inspection, build, screenshot evidence, CI and explicit disclosure of gaps. Pure documentation changes require accuracy, link, example and diff review. Normal hosted PR checks remain in place.

The new workflow's push-to-main and [manual dispatch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) paths and [Dependabot version scheduling](https://docs.github.com/en/code-security/dependabot/dependabot-version-updates/configuring-dependabot-version-updates) require the files on the default branch. After approval and merge, verify the main run, run Quality gates manually on main, and inspect the dependency graph's Dependabot update logs for both ecosystems. No fork PR was created. Browser automation does not qualify Windows 10/11 desktops, branded browsers, installed PWAs, OS clipboard or native dialogs. No dark theme exists yet. See [M3 deferrals](ROADMAP.md#deferred-m3-items), including F-09–F-15 and both Rev2 observations. No M3 work or production deployment was authorized.
