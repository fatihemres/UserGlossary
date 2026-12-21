# User Glossary

Private shared terminology for localization teams. M1 Rev1 was approved. M2 Rev2 passed independent verification and was merged in [PR #1](https://github.com/fatihemres/UserGlossary/pull/1). The [CI foundation](docs/CI_QUALITY_GATE_REPORT.md) was accepted and merged in [PR #2](https://github.com/fatihemres/UserGlossary/pull/2). [M3A](docs/M3A_IMPLEMENTATION_REPORT.md) prepares the application for technical review. See the [M3B release checklist](docs/RELEASE.md). Production remains unauthorized. Public source includes synthetic fixtures only. The app uses React, TypeScript, Vite and the Supabase JS SDK. All active members share every account. Accounts separate terminology, not user permissions.

[Rev2 remediation and migration](docs/M2_REV2_REMEDIATION_REPORT.md) · [M2 remediation report](docs/M2_REMEDIATION_REPORT.md) · [M2 implementation report](docs/M2_IMPLEMENTATION_REPORT.md) · [Formats and workflow](docs/FORMATS.md) · [Recovery](docs/BACKUP_RESTORE.md)

[M1 Rev1 remediation report](docs/M1_REMEDIATION_REPORT.md) · [Implementation report](docs/IMPLEMENTATION_REPORT.md) · [Product requirements](docs/PRODUCT_SPEC.md) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Decisions](docs/DECISIONS.md) · [Changelog](docs/CHANGELOG.md)

## Run locally without credentials

Use Node.js 24 LTS with npm in the extracted project folder. The same commands apply in PowerShell and macOS Terminal. Keep npm optional dependencies enabled. The database tests use a temporary PostgreSQL 17 cluster with a generated password, loopback TCP and a fresh data directory. They require a non-root user, permission to start local processes and access to shared memory. No Docker, global database installation or cloud account is needed for these checks.

```sh
npm ci
npx playwright install chromium webkit
npm run lint
npm run typecheck
npm test
npm run test:db
npm run test:smoke
npm run test:e2e
npm run build
npm run dev
```

The smoke command runs one complete synthetic lifecycle in each engine. The full browser suite includes those cases, so CI invokes the full suite once. Inspect the generated PNGs in test-results/local before handoff. On Linux use `npx playwright install --with-deps chromium webkit`. The hosted Windows job sets `UG_PG_BIN` to the trusted PostgreSQL 17 tools directory to run a disposable cluster with initdb and pg_ctl. No existing service or database is used. See [the quality gates](AGENTS.md#permanent-definition-of-done).

For a separate recovery drill install PostgreSQL 17 client tools (pg_dump, pg_restore and psql) on PATH and run `npm run test:backup`. The ordinary suite only needs the temporary database package. A fresh install downloads SheetJS CE from the official SheetJS CDN.

Open the local address printed by Vite. Without configuration the app displays setup instructions. No sample credentials or demo storage exist in the app. Playwright runs a separate production build on 127.0.0.1 port 4183 with test-only synthetic data. It intercepts the SDK's Auth and RPC HTTP requests and runs the real SQL through test connections. To watch it interact, run `npm run test:e2e -- --headed --workers=1`. Stop the development server with Ctrl+C. Run `npm run preview` after building to inspect the ordinary production bundle locally.

## Connect an approved Supabase test project

Use only a fresh, approved test database and synthetic data. No project or deployment is included. Do not paste credentials into chat or commit environment files.

1. Use a Supabase PostgreSQL 17 UTF-8 database with ICU. Keep the Data API enabled with the public schema exposed. Keep glossary_private **out** of the exposed schemas. In Authentication settings enable email/password, disable **Allow new users to sign up** and **Allow anonymous sign-ins**, and disable unused providers. The app has no registration flow. Dashboard configuration is required independently of SQL.
2. In the project's SQL editor as postgres, run [202612170001_core.sql](supabase/migrations/202612170001_core.sql) once, in full. Then run [202612170002_management.sql](supabase/migrations/202612170002_management.sql) once to enable batch and recovery operations. Run [202612170003_import_order.sql](supabase/migrations/202612170003_import_order.sql) for order-independent imports. On an existing approved test database take a verified backup first and apply only missing migrations in order. Continue with [202612170004_integrity.sql](supabase/migrations/202612170004_integrity.sql). Follow the [004 preflight procedure](docs/M2_REV2_REMEDIATION_REPORT.md#upgrade-procedure) before upgrading legacy data. Apply [202612170005_sync.sql](supabase/migrations/202612170005_sync.sql) and finish with [202612210006_safeupdate.sql](supabase/migrations/202612210006_safeupdate.sql). From M3A (005) apply only 006. Check that a member can call glossary_revision and glossary_write and an outsider cannot before switching frontend versions. Each migration runs in one transaction. Do not rerun against an existing installation. If the RPCs are missing after a successful migration, refresh the schema cache with `notify pgrst, 'reload schema';`.
3. In Authentication → Users, use **Add user** to create confirmed synthetic email/password test users. Create two members and a third confirmed user for a denial test. Copy the first two user UUIDs. In the SQL editor run this for each intended member, replacing the placeholder. Leave the third user out.

```sql
insert into public.provisioned_members (user_id, active)
values ('REPLACE_WITH_AUTH_USER_UUID'::uuid, true)
on conflict (user_id) do update set active = true;
```

4. Duplicate `.env.example` as `.env.local` beside package.json using an editor. Use the project URL from Connect and the publishable key from Settings → API Keys. Set only these public values.

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME
```

5. Restart `npm run dev`. Rebuild after changing settings before using preview. Sign in with one confirmed member. A reload requires signing in again. A local Supabase stack can use its own loopback API URL and publishable key, with identical schema, membership and Auth restrictions.
6. Verify the third user sees access denied. Using two independent browser profiles, add an account, product, General term and a product term. Keep the second view visible and wait for automatic sync, open the same term in both, save in one and confirm the stale save is blocked in the other. Test the product export while a search hides a row. Verify both translations and the exact scope. Check the other account and another language pair are isolated.
7. Revoke one member in the SQL editor using the statement below. Refresh or attempt a write with their existing session and confirm denial. End that user's sessions in Auth as part of offboarding. Content already seen, downloaded or copied cannot be remotely recalled.

```sql
update public.provisioned_members set active = false
where user_id = 'REPLACE_WITH_AUTH_USER_UUID'::uuid;
```

See Supabase's [Auth configuration](https://supabase.com/docs/guides/auth/general-configuration), [API key guide](https://supabase.com/docs/guides/getting-started/api-keys), [API grants](https://supabase.com/docs/guides/api/securing-your-api) and [RLS documentation](https://supabase.com/docs/guides/database/postgres/row-level-security). Only publishable keys belong in the client. Never use a privileged key, database password or private token in Vite variables.

## Using User Glossary

- Add accounts and products via the selectors. Edit or archive with the pencil. Archive children before parents. Open the recycle bin to restore records. Use the history icon beside a term to see previous translations, notes and actors.
- Select a language pair, initially en-US → tr-TR. Use language, optional script and region, for example zh-Hant-TW. Account changes reset the product to All. Selection IDs and locales persist per user when browser storage is available.
- General applies across the account. Specific product views include General and their own terms. A product-specific translation takes precedence where applicable. Keep both visible and use notes for alternatives.
- Press Ctrl+K on Windows or Cmd+K on macOS to focus search. Click a column heading to sort source or target. Copy uses the browser clipboard with a manual fallback. Use HTTPS or localhost. Visible workspaces check for other members' changes every 15 seconds and on return. A changed workspace freezes the current dialog. Copy draft edits before closing and reviewing the new revision. Offline access is limited to the open, stale view.
- Select System, Light or Dark from the theme picker. On a supported browser, install from the browser’s app menu while online over HTTPS or loopback. When an update is waiting, save drafts in every tab and installed window. Close all User Glossary windows and tabs, then reopen and sign in. The worker runs only in built previews and hosted builds. Test each environment on its own origin.
- Export refreshes the full selected product and language scope. Select a format and check the count before downloading. Markdown can also be copied. Files and clipboard text may be confidential. Markdown is a reference export, not a database backup.

- Choose Import to open a file, drop a glossary or paste a spreadsheet range. Check mappings, scope and conflicts before confirming. Use row checkboxes or select all matches across pages to change scope, archive or export selected entries. See [formats and limits](docs/FORMATS.md).

### Export context and filenames

All includes the account notes and each active product’s nonblank notes, labeled by product. A product export includes the account notes and only that product’s notes. Ask for product context before choosing between conflicting translations. Going offline closes the export. Reconnect and choose Export again to load current data.

Complete scope uses `ACCOUNT__ALL__TAG_USER_GLOSSARY_SOURCE_TARGET.ext` or `ACCOUNT__PRODUCT-NAME__TAG_USER_GLOSSARY_SOURCE_TARGET.ext`. The tag distinguishes names that look alike after shortening or filesystem normalization. It stays stable across edits to terms and notes. Renaming the account or product changes it. Selected files add `__SELECTED-<selection tag>` before `_USER_GLOSSARY_`. Use Complete scope when replacing a full project source. Long stems may shorten in M3A. Check the scope tag, locales and count, then remove the superseded project attachment after verifying its replacement. See [format conventions](docs/FORMATS.md) for literal apostrophes and recovery of older unmarked files.

## Release limits

Windows 10/11 and macOS support in compatible Chrome, Edge and Safari, plus installation as a PWA on both platforms, are mandatory for V1. M3A uses automated Chromium and WebKit verification. See the [release checks](docs/PRODUCT_SPEC.md#mandatory-v1-cross-platform-acceptance-criteria-2026-12-17) and [test evidence](docs/M2_IMPLEMENTATION_REPORT.md). Live Supabase and hosted backup recovery, PWA installation and real-platform qualification remain open. No hosting, external resource creation or use of customer data is authorized by this guide.
