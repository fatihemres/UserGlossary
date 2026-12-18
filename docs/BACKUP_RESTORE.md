# Database recovery

**Exports are reference files.** They omit authentication, membership, deleted rows, revision history, policies and database functions. Use a logical backup for recovery. No scheduled job, cloud storage, paid feature or server key is bundled with the application.

## Approved Supabase project

1. The Product Owner designates a custodian and approves the storage location, retention and acceptable data loss before production. A starting proposal for a small pilot is one backup each working day and before schema changes. Keep seven daily copies and four weekly copies if confidentiality rules allow. Do not rely on paid retention or point-in-time recovery being available.
2. Use an access-controlled workstation, encrypted storage outside the repository, and a second encrypted copy in a separate approved failure domain. Restrict permissions to recovery operators. Keep encryption keys separately. Use an approved temporary database credential with enough privileges for the dump. Never put database passwords in Vite, logs, tickets or shell history. Do not use a service-role API key. Use TLS with certificate verification and a direct connection or session pooler.
3. Follow the [Supabase CLI backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) with a compatible CLI, local container runtime and PostgreSQL client. Check `supabase db dump --help` for your CLI version. Work in a new encrypted directory per UTC run. Link the CLI to the approved **source** using its interactive prompts, verify its project reference and use the linked remote. Restrict writes during the separate dumps. Do not print the database URL or log command output containing rows.

```sh
supabase db dump --linked --role-only -f roles.sql
supabase db dump --linked -f schema.sql
supabase db dump --linked --data-only --use-copy -x storage.buckets_vectors -x storage.vector_indexes -f data.sql
```

If the installed CLI uses `--remote` for linked projects, use that selector as documented for the installed version. Check each exit code and file size. Record SHA-256 checksums, database and CLI versions, migration filenames, current glossary_state revision, row counts and UTC time in a restricted manifest. Use encrypted authenticated backups. Verify the dump includes glossary_private, public application objects, grants and membership, plus the required Auth data. Keep the reviewed migrations separately. Record Auth settings, exposed schemas, provider configuration and migration history separately. Logical dumps do not restore platform configuration, signing secrets or Storage object bytes. This app uses no Storage buckets.

4. Test recovery in a **fresh, isolated, approved target** with compatible versions. Never overwrite the source or apply the app migrations on top of a restored schema. Check checksums and inspect trusted SQL before execution. Keep the target inaccessible to users. Set libpq connection parameters for the verified target via a secure service profile with a protected password file or prompt. Confirm the target host and database with `psql -X -c "\\conninfo"`. The following uses the Supabase managed-project restore sequence. The replica setting is transaction-local to the isolated restore and suppresses triggers, so verify referential integrity afterwards.

```sh
psql -X --single-transaction --set ON_ERROR_STOP=on --file roles.sql --file schema.sql --command "SET LOCAL session_replication_role = replica" --file data.sql
```

Stop on errors. Resolve managed-role differences using the provider guide and retry in a fresh target. Reapply disabled signup and anonymous login settings, restrict exposed schemas, revoke obsolete sessions and reconcile members with the current access list before enabling access. Re-establish custom login credentials independently. Verify migration history before any future schema push.

5. Compare counts for accounts, products, glossary_entries, entry_history, provisioned_members and glossary_state. Compare revision and sample Unicode text, product ownership, archived rows and ordered actor history. These queries must return zero rows.

```sql
select m.user_id from public.provisioned_members m left join auth.users u on u.id=m.user_id where u.id is null;
select e.id from public.glossary_entries e
left join public.accounts a on a.id=e.account_id
left join public.products p on (p.account_id,p.id)=(e.account_id,e.product_id)
where a.id is null or (e.product_id is not null and p.id is null)
or (e.archived_at is null and (a.archived_at is not null or p.archived_at is not null));
select e.id from public.glossary_entries e left join public.entry_history h
on h.entry_id=e.id and h.revision=e.revision where h.entry_id is null;
```

Test nonmember denial, authorized login, stale-save rejection and restore with a synthetic term. Record recovery time and outstanding issues. Obtain owner approval before cutover. Retain the prior source for rollback under the approved retention policy. Repeat recovery exercises after schema changes and periodically. Remove expired copies securely.

## Local verification

Install PostgreSQL 17 client tools and ensure `pg_dump --version`, `pg_restore --version` and `psql --version` resolve on PATH. Run `npm run test:backup` after `npm ci`. The test starts a password-protected temporary PostgreSQL cluster, runs migrations, writes synthetic data, takes a custom-format logical dump, restores it into an empty database in the same cluster in a single transaction, compares every application table, verifies RLS and performs an authorized restore. It also restores separate schema and COPY data SQL via psql with transaction-local replica mode into another empty database. For both targets it compares all seven tables, runs all three orphan/history queries above, verifies protected reads and RPC denials including glossary_revision, performs a restore and rejects a stale restore. Both paths use in-memory dumps and dispose of the cluster. Database roles already exist in the cluster. Supabase Auth helpers are simulated. Hosted recovery and role recreation require a separate release exercise.
