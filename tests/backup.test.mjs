import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { startDatabase, member, outsider } from './postgres.mjs'

test('logical dump restores records, history, membership, RLS and working functions to an empty database', async () => {
  const db = await startDatabase()
  try {
    const c = await db.connect(member)
    const write = async (kind, action, item) =>
      (await c.query('select glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const accountId = await write('account', 'create', { name: 'Recovery' })
    const productId = await write('product', 'create', { accountId, name: 'Mobile' })
    const term = {
      accountId,
      productId,
      sourceLocale: 'tr-TR',
      targetLocale: 'ar-SA',
      source: 'Çay',
      target: 'شاي',
      notes: 'Τσάι',
    }
    const id = await write('term', 'create', term)
    await write('term', 'archive', { id, revision: 1 })
    await write('term', 'create', { ...term, source: 'Kahve', target: 'قهوة', productId: null })
    const env = {
      ...process.env,
      PGHOST: '127.0.0.1',
      PGPORT: String(db.admin.port),
      PGUSER: 'postgres',
      PGPASSWORD: db.admin.password,
      PGSSLMODE: 'disable',
    }
    const dump = execFileSync('pg_dump', ['-Fc', '-d', 'postgres'], { env })
    await db.admin.query('create database recovered template template0')
    execFileSync('pg_restore', ['--exit-on-error', '--single-transaction', '-d', 'recovered'], {
      input: dump,
      env,
    })
    // Also exercise the documented separate SQL restore in the same cluster.
    // Cluster roles already exist. Avoid persisting any dump on disk.
    const sqlDump = (mode) => execFileSync('pg_dump', [mode, '-d', 'postgres'], { env })
    await db.admin.query('create database sql_recovery template template0')
    execFileSync('psql', ['-X', '-1', '-v', 'ON_ERROR_STOP=on', '-d', 'sql_recovery', '-f', '-'], {
      input: Buffer.concat([
        sqlDump('--schema-only'),
        Buffer.from('\nSET LOCAL session_replication_role = replica;\n'),
        sqlDump('--data-only'),
      ]),
      env,
    })
    for (const database of ['recovered', 'sql_recovery']) {
      const restored = await db.connect(undefined, false, database)
      for (const table of [
        'accounts',
        'products',
        'categories',
        'language_pairs',
        'glossary_entries',
        'entry_history',
        'glossary_state',
        'provisioned_members',
        'member_grants',
        'admin_audit_log',
        'terminology_audit_log',
        'auth.users',
      ]) {
        const sql = 'select to_jsonb(t) from ' + table + ' t order by to_jsonb(t)'
        assert.deepEqual((await restored.query(sql)).rows, (await db.admin.query(sql)).rows)
      }
      for (const query of [
        'select m.user_id from provisioned_members m left join auth.users u on u.id=m.user_id where u.id is null',
        'select e.id from glossary_entries e left join accounts a on a.id=e.account_id ' +
          'left join products p on (p.account_id,p.id)=(e.account_id,e.product_id) ' +
          'left join categories c on c.id=e.category_id ' +
          'where a.id is null or c.id is null or (e.product_id is not null and p.id is null) or ' +
          '(e.archived_at is null and (a.archived_at is not null or p.archived_at is not null or c.archived_at is not null))',
        'select e.id from glossary_entries e left join entry_history h on h.entry_id=e.id and h.revision=e.revision where h.entry_id is null',
      ])
        assert.equal((await restored.query(query)).rowCount, 0)
      const guest = await db.connect(outsider, false, database)
      await assert.rejects(guest.query("select glossary_records_v2('{}')"), { code: '42501' })
      for (const table of [
        'glossary_entries',
        'accounts',
        'products',
        'categories',
        'language_pairs',
        'entry_history',
        'glossary_state',
        'admin_audit_log',
        'terminology_audit_log',
      ])
        assert.equal((await guest.query('select * from ' + table)).rowCount, 0)
      for (const sql of [
        'select glossary_revision()',
        'select glossary_me()',
        "select glossary_snapshot_v2(null,'en-US','tr-TR')",
        "select glossary_export_snapshot_v2(null,null,'en-US','tr-TR')",
        "select glossary_admin_audit_v2('{}')",
        "select glossary_admin_audit_page_v2('{}')",
        "select glossary_admin_audit_batch_v2('00000000-0000-4000-8000-000000000000'::uuid,1,25)",
        "select glossary_admin_access_audit_v2('{}')",
        "select glossary_write_v2('term','create','{}')",
        "select glossary_batch_v2('move','{}','[]')",
        'select * from provisioned_members',
        'select * from member_grants',
      ])
        await assert.rejects(guest.query(sql), { code: '42501' })
      const user = await db.connect(member, false, database)
      await user.query("select glossary_write_v2('term','restore',$1)", [{ id, revision: 2 }])
      assert.equal((await user.query('select count(*) from entry_history')).rows[0].count, '4')
      await assert.rejects(
        user.query("select glossary_write_v2('term','restore',$1)", [{ id, revision: 2 }]),
        /Stale revision/,
      )
    }
  } finally {
    await db.stop()
  }
})
