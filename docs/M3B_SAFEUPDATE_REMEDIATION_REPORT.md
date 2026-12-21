# M3B Live Supabase Safeupdate Remediation (Migration 006)

21 December 2026 · Branch `fix/m3b-safeupdate-migration` → `main` (base `a44553e504d7a943bb2fa5a4aa5b13bea4d1a16c`)

Production remains unauthorized. No hosted migration has been applied by this change; apply `006` only after review and approval. Only synthetic data was used.

## Incident & Root Cause

During initial M3B live Supabase qualification (`PostgreSQL 17.12`, UTF-8, ICU, migrations `001`–`005` applied), authenticated reads (`glossary_snapshot`, `glossary_revision`) succeeded while the first write RPC (`public.glossary_write('account', 'create', ...)`) failed with:

- **SQLSTATE:** `21000`
- **Message:** `UPDATE requires a WHERE clause`

**Root cause:** Hosted Supabase enforces `pg-safeupdate`, which rejects unqualified `UPDATE` and `DELETE` statements. In [202612170004_integrity.sql](../supabase/migrations/202612170004_integrity.sql#L140), `glossary_private.apply_change(text,text,jsonb,uuid[])` executed:

```sql
update public.glossary_state set revision=revision+1,changed_at=stamp;
```

Local disposable `embedded-postgres` clusters do not load `pg-safeupdate`, so this failure only surfaced during live hosted Supabase testing.

## Active Function `UPDATE` / `DELETE` Audit

Audited all 14 active functions across `public` and `glossary_private` (migrations `001`–`005`):

- **0 `DELETE` statements** exist in any active function.
- All 4 remaining `UPDATE` statements inside `glossary_private.apply_change` (`accounts`, `products`, `glossary_entries` edit, and `glossary_entries` archive/restore) already include explicit `WHERE` predicates.
- `update public.glossary_state` was the sole unqualified `UPDATE` in the active schema.

## Remediation

- Added append-only migration [202612210006_safeupdate.sql](../supabase/migrations/202612210006_safeupdate.sql) wrapped in `begin; ... commit;`:
  - Replaces `glossary_private.apply_change(text,text,jsonb,uuid[])` with a single SQL predicate addition on line 94:
    `update public.glossary_state set revision=revision+1,changed_at=stamp where singleton = true;`
  - Preserves `SECURITY DEFINER`, `set search_path = ''`, `public.glossary_state` row lock (`for update`), conflict/duplicate/history/revision semantics, and re-asserts `revoke all on function glossary_private.apply_change(text,text,jsonb,uuid[]) from public, anon, authenticated;`.
  - Preserves migrations `001`–`005` byte-for-byte (`0` diff lines).
  - Does not disable `pg-safeupdate` or weaken hosted security controls.
- Added automated regression coverage:
  - [tests/postgres.mjs](../tests/postgres.mjs): applies `202612210006_safeupdate.sql` on fresh setups and exposes `safeupdate()` for upgrade verification.
  - [tests/db.test.mjs](../tests/db.test.mjs): verifies `005` → `006` upgrade preserves all 6 application tables, revision counter, and history byte-for-byte; asserts pre-`006` triggers the unqualified-`UPDATE` detector while post-`006` has `0` unqualified `UPDATE`/`DELETE` statements across all 14 active functions; re-verifies `postgres` ownership, `search_path=""`, `apply_change` denial (`42501`), RLS, single/batch writes, and stale-revision rollback.
- Updated migration sequence documentation in [README.md](../README.md), [docs/RELEASE.md](RELEASE.md), and [docs/CHANGELOG.md](CHANGELOG.md).

## Local Verification (`AGENTS.md` Gates — 110/110 Automated Cases Passed)

Host: macOS `27.2.1` (`arm64`), Node.js `v24.21.0`, npm `11.19.0`, disposable PostgreSQL `17.12`, PostgreSQL `17.12` `pg_dump`/`pg_restore`/`psql`, Playwright Chromium & WebKit. Synthetic fixtures only.

| Command | Exit | Result |
|---|---:|---|
| `npm run lint` & `npm run typecheck` | `0` | Clean (0 errors, 0 warnings) |
| `npm test` | `0` | 46/46 (7 Node starter + 39 Vitest unit tests) |
| `npm run test:db` | `0` | 21/21 PostgreSQL 17.12 integration tests (including new `006` upgrade & safeupdate audit) in 4.14s |
| `npm run test:backup` | `0` | 1/1 custom-format + 2-stage SQL (`psql` replica mode) restore + all 3 integrity queries + full RLS/RPC matrix in 1.46s |
| `npm run test:e2e` (includes `smoke.spec.mjs`) | `0` | 42/42 (21 Chromium + 21 WebKit) in 1.7m |
| `npm run build` | `0` | Built in 309ms |

- Visually inspected freshly generated Chromium and WebKit smoke screenshots across desktop, tablet, and narrow viewports in light and dark themes (clean alignment, RTL rendering, zero overflow/clipping).

## Apply Procedure (After Review & Approval)

- **Existing M3A (`005`) test database:** Take a verified backup first, then execute [202612210006_safeupdate.sql](../supabase/migrations/202612210006_safeupdate.sql) once in full as `postgres` in the Supabase SQL Editor. Confirm `glossary_write` succeeds for an active provisioned member and denies unprovisioned/revoked callers.
- **Fresh database:** Execute migrations `001` through `006` in numeric order.
- **CI handoff:** Per [AGENTS.md](../AGENTS.md#permanent-ci-handoff-policy), CI is triggered by pushing this branch / opening the PR and verified separately by the Technical PM before merge.
