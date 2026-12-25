# Release operations and qualification

## V2.0.1 production release

On 2026-12-25 at 07:37 UTC, Firebase Hosting published [v2.0.1](https://github.com/fatihemres/UserGlossary/tree/v2.0.1) to [web.app](https://user-glossary-prod.web.app/) and [firebaseapp.com](https://user-glossary-prod.firebaseapp.com/). The annotated tag and the Node 24 production build both use [`e566e57de090104f8b481e6c7e15e18f0cf4b25c`](https://github.com/fatihemres/UserGlossary/commit/e566e57de090104f8b481e6c7e15e18f0cf4b25c). The owner confirmed [Release qualification 51745216748](https://github.com/fatihemres/UserGlossary/actions/runs/51745216748) passed and authorized this frontend release.

After a mandatory password change, the app discards the previous session, signs in with the new password and then loads the member profile. If automatic sign-in fails, the user sees a prompt to sign in again. To activate the update, save drafts, close all User Glossary tabs and installed app windows for the site, then reopen it.

### Production verification

- Both domains redirected HTTP to HTTPS. All 11 files per domain matched the local SHA-256 digests. CSP restricts connections to the site and the production Supabase origin. HSTS, frame denial, MIME sniffing protection, referrer and permissions policies, and cache rules passed on both domains.
- The production public configuration was accepted. Email authentication was enabled, with signup and anonymous access disabled. The build contained no staging reference or privileged key.
- On each origin, two open Chromium tabs kept the previous worker active and the new worker waiting. The update notice appeared and the unsaved synthetic draft survived. After both tabs closed, the old cache retired. The ten verified static shell entries supported an offline, signed-out reload of `/#/admin/users`.
- Chromium and WebKit exercised the published scripts on each domain with synthetic, intercepted API responses. They verified a fresh session before profile access and the manual sign-in fallback. No production password was changed.
- Hosting was the only deployment target. Users, passwords, glossary records, migrations, Edge Functions and automatic backups were left in place. The backup schedule file and verifier retained their hashes.

The active shell is `79efc11b3d1abd709426b99773035b8d8b14dd347e2b7bfe0b98c74b8f64e78b`. The entry script `/assets/index-Q6XTJh7K.js` has SHA-256 `b0a267d191e80bf9689ed4aeff303c23c0bd42a233472a03f4fb9df0861b5f64`.

### Firebase rollback

If rollback is authorized, select the previous verified V2.0.0 Hosting deployment in the Firebase release history. Recheck both domains, worker activation, cache retirement and the signed-out screen. Keep the backend and backups in place. A frontend rollback also restores the previous password-change behavior. The historical Pages notes below apply only to that hosting platform.

## CI and release candidate qualification gate

1. Open a PR, run the [local checks](../README.md#run-locally-without-credentials) with synthetic data and resolve review conversations. Preserve branch protection and all applicable checks. Pushes, PRs and Dependabot updates have no automatic Actions workflow. Human review of dependencies is essential. A merge alone does not qualify a release.
2. After approval to qualify a candidate, record its full merged SHA. In Actions select [Release qualification](../.github/workflows/release-qualification.yml) and the intended ref, normally `main`. Confirm its tip before a single manual dispatch. The optional version label is for display only. Compare the run SHA to the recorded candidate, including after any intervening push. Avoid duplicate dispatches. Concurrency is grouped by ref.
3. Require all four Verify jobs, npm audit and CodeQL to succeed for that exact SHA in the same workflow run. Record the URL, SHA and any attempts. Independently review code scanning alerts, dependency advisories and [SheetJS coverage](CI_QUALITY_GATE_REPORT.md#sheetjs-supplementary-review). A completed scan alone cannot establish the absence of findings.
4. The Technical PM verifies the evidence. Obtain separate Product Owner approval for production and deploy only the qualified commit. Keep existing release tags immutable. Any candidate change requires new qualification. This workflow has no deployment step or production credentials.

### Platform and toolchain contract

Use the four standard [GitHub-hosted images](https://github.com/actions/runner-images#available-images) below. Review new stable image generations explicitly, including native Node, browser and PostgreSQL support. Fixed labels still receive image updates.

| Image | Native Node target | Disposable PostgreSQL 17 server and recovery tools |
| --- | --- | --- |
| `ubuntu-26.04` | `linux-x64` | Embedded server, versioned apt clients with PGDG fallback |
| `windows-2025` | `win32-x64` | Runner installation via `PGBIN` or the versioned Program Files directory, isolated initdb and pg_ctl |
| `macos-26` | `darwin-arm64` | Embedded server, checksum-verified universal Postgres.app clients |
| `macos-26-intel` | `darwin-x64` | Embedded server, same native universal clients |

Each 30-minute job checks the checkout, runtime and architecture, installs from the lockfile with optional dependencies, then runs lint, typecheck, unit tests, real PostgreSQL integration, custom and SQL recovery, Chromium and WebKit including smoke, and the production build. One worker per job isolates the loopback fixture. Browser retries are disabled. Matrix jobs continue independently. Only npm downloads are cached through setup-node. Keep browser binaries tied to the installed Playwright CLI.

Review [Node](../.node-version), lockfile, SHA-pinned actions and the macOS download digest when upgrading. Verify the replacement archive and both architectures. On Ubuntu, npm audit uses the public registry at the high threshold (5 minutes). CodeQL analyzes JS/TS without building (20 minutes). Only CodeQL receives security-event write access. Failure artifacts contain synthetic screenshots only and expire after three days.

### Handling incomplete or failed qualification

- **No runner assigned.** Check the job annotation and runner identity. An acquisition failure before checkout cannot be repaired by a longer test timeout. Keep the release blocked, retain the job URL and report repeated shortages to GitHub. When capacity returns, an explicitly authorized operator can [re-run the affected job](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) on the original SHA and ref. If unavailable, obtain approval for a fresh full qualification. Never substitute an older image, another architecture or a local pass.
- **Runner assigned.** Identify the first failed step. Distinguish package transfer failures from peer conflicts, PostgreSQL startup from SQL assertions, and system package installation from browser downloads and test failures. Record versions, elapsed time and sanitized diagnostics. Resolve deterministic errors in a PR and qualify the resulting SHA. Never override peers, skip engines or retry test assertions into a pass.
- **Cancelled, missing or timed out.** Treat the gate as incomplete. Never combine results across commits. No automated retries, polling or scheduled dispatches. See the [incident evidence](IMPLEMENTATION_REPORT.md#release-qualification-audit).

## Historical V1 Supabase cutover checklist

These steps describe the V1 baseline through migration 006. The current V2 environment already has migrations 001–015. Frontend-only releases do not run these steps.

- [ ] Obtain written scope, data residency, retention and cost approval. Use an isolated test project first. Follow [fresh setup and upgrades](../README.md#connect-an-approved-supabase-test-project), including a verified encrypted pre-change backup. Compare applied migrations to source. Install 001 through 006 in order on a fresh database. Apply only 006 on a verified M3A (005) database. Stop on error and investigate without modifying prior migrations.
- [ ] Verify PostgreSQL UTF-8, ICU and Data API grants. Expose only the required public schema. Keep glossary_private hidden. Confirm that all six app tables have RLS, that direct member DML is denied and that provisioned_members is inaccessible. Verify the schema cache sees glossary_revision, glossary_snapshot, glossary_write, glossary_batch and glossary_records.
- [ ] Disable open signup and anonymous sign-in. Limit Auth to approved methods. Follow [Auth configuration](https://supabase.com/docs/guides/auth/general-configuration). Provision confirmed accounts out of band, verify recipient identity and transmit initial access securely. Add each intended UUID to provisioned_members using the README statement. Verify an unprovisioned confirmed user, anonymous JWT and unauthenticated caller cannot read tables or execute protected workflows.
- [ ] Rehearse password reset with a synthetic user. The client uses `detectSessionInUrl: false` and has no recovery screen. A [Supabase recovery email](https://supabase.com/docs/reference/javascript/auth-resetpasswordforemail) redirect does not sign the user into this app. Verify the requester out of band against the approved identity record. An authorized administrator must use the [server-side Auth admin procedure](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid) in a trusted environment or a separately approved recovery flow. Deliver new access through a verified private channel. Revoke old sessions, verify the old password fails, test fresh sign-in and recheck membership. For suspected compromise suspend membership first and verify denial with outstanding tokens. Keep credentials and recovery URLs out of logs, tickets, the frontend and source control.
- [ ] Use two real sessions to reproduce the [browser matrix](../tests/e2e/release.spec.mjs). Check changes during a draft, overlapping writes, a stale import, archive/restore, disconnected view, reauthentication and actor history. Revoke membership with the README update, end Auth sessions, disable further login and confirm denial with the prior JWT including a revision request. Check that the UI clears on contact. Previously viewed, exported or copied data cannot be recalled.
- [ ] Measure snapshot size and latency, revision overhead and concurrent reads. Repeat the synthetic 1,000-row import into 5,000 entries. Inspect the indexed conflict plan, rollback, history and hosted timeout policy. Record ranges, limits and egress. Do not raise timeouts to hide failures.
- [ ] Execute the [hosted backup and recovery drill](BACKUP_RESTORE.md) into a separate approved target. Before running the transaction compare the roles export with provider-managed roles in the target. Preserve the original dump. Review and record the filtered roles script and exact execution order, then prove them on the isolated target before accepting any recovery objectives. Check role and Auth restoration, RLS, functions, counts, integrity queries, session revocation and Unicode history before accepting recovery time and data loss limits.

## Operating envelope

Check [Supabase plan limits](https://supabase.com/pricing) and [Pages limits](https://developers.cloudflare.com/pages/platform/limits/) again at launch. Planning assumptions include 500 MB database size, 5 GB ordinary egress and inactivity pauses for free Supabase projects. Do not assume an SLA, automatic recovery, unlimited resources or a permanently free plan. Inspect usage weekly. Watch growing history, archived data and full-snapshot transfer. A visible workspace makes about 240 scheduled revision requests per hour plus focus, reconnect and explicit actions. Reassess polling or snapshot size with measured traffic before adding complexity. Stop or reduce usage near limits and request separate approval for any spend.

## Historical Pages promotion and rollback plan

1. Use a dedicated root origin per environment. Prepare a protected build from the exact reviewed commit with Node 24, npm ci and npm run build. Set only the environment's VITE_SUPABASE_URL (bare HTTPS origin) and VITE_SUPABASE_PUBLISHABLE_KEY. Keep test and production databases separate. Do not give public PRs access to deployment credentials or production settings.
2. Inspect dist/_headers, index, manifest, icons, sw.js and hashed assets. Check the exact project origin in connect-src. The client uses HTTPS RPCs without WebSockets. Leave inline script, eval, external scripts and frames blocked. Disable content rewriting or injected analytics that could break integrity checks. Serve JavaScript and the manifest with correct MIME types. Confirm the worker loads the canonical root without redirects. [Pages redirects HTML filenames](https://developers.cloudflare.com/pages/configuration/serving-pages/), so the worker must never prefetch /index.html. Use Pages static [headers](https://developers.cloudflare.com/pages/configuration/headers/), with HTML and worker revalidation and year-long immutable hashed assets.
3. Future continuous delivery should build a reviewed SHA only after the manual four-platform `Release qualification` workflow (`windows-2025`, `ubuntu-26.04`, `macos-26`, `macos-26-intel`, plus `npm audit` and `CodeQL`) passes for that exact release candidate. Keep automatic production publishing off. Use a separately authorized preview with synthetic data first. A manual, protected promotion must record the Product Owner's explicit approval for that SHA and target. Use a narrowly scoped deployment credential only at that step. Confirm the approved build digest and publish only dist. Preserve prior artifact hashes and deployment IDs privately. No deployment workflow is configured by this change.
4. Compare actual HTTP response headers on root, manifest, worker and assets with the generated policy. On each custom domain test that plain HTTP redirects to HTTPS without serving the application. Verify certificate coverage and the effective [HSTS policy](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/) at the zone or origin. Inspect actual HTTPS responses for a single Strict-Transport-Security header with the approved positive max-age. Record subdomain and preload decisions. Require separate review of all affected hosts and rollback implications before expanding the policy. Keep HTTPS available throughout the cached lifetime, including after rollback. Local preview headers cannot prove these checks. Check frame denial, sign-in, RPCs, downloads, PDF, spreadsheet workers, CSP diagnostics, update prompts, clean offline reload and the acceptance matrix. Pause promotion if any check fails.
5. On regression halt changes and use [Pages rollback](https://developers.cloudflare.com/pages/configuration/rollbacks/) to a known compatible production deployment. If none exists, keep access suspended pending an approved rebuild. Verify worker update and cache retirement on existing devices as well as fresh browsers. Ask users to save drafts and close all tabs before relaunch. Keep compatible database upgrades in place. Never automatically reverse migrations or restore over live data. For data loss isolate writes, follow the recovery runbook and obtain separate cutover approval.

## Native qualification record

| OS | Browsers on supported versions | Browser workflows | Installed app and update |
| --- | --- | --- | --- |
| Windows 10 | Chrome, Edge | Pending | Pending |
| Windows 11 | Chrome, Edge | Pending | Pending |
| macOS | Chrome, Edge, Safari | Pending | Pending |

For every combination record date, build SHA, device, OS and browser version, supported installation method, tester, evidence and observed limitations. Confirm a supported install route per OS. Test desktop and narrow layouts, both themes and system changes, zoom, keyboard focus, Cmd or Ctrl search, IME and native editing. Verify copy with permission allowed and denied, file selection, drag and drop, cancellation, Unicode paths, all formats and real spreadsheet opening. Inspect Arabic, Greek and Turkish output. Run two-member synchronization, recovery and revocation. Verify standalone launch, multiple-tab update, logout and offline restart. Inspect Cache Storage, local/session storage and IndexedDB for synthetic markers. Require the [product acceptance criteria](PRODUCT_SPEC.md) and explicit release approval before production.
