import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { startDatabase, member, outsider } from './postgres.mjs'

test('logical dump restores records, history, membership, RLS and working functions to an empty database', async () => {
  const db = await startDatabase()
  try {
    const c = await db.connect(member)
    const write = async (kind, action, item) =>
      (await c.query('select glossary_write($1,$2,$3) id', [kind, action, item])).rows[0].id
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
    const restored = await db.connect(undefined, false, 'recovered')
    for (const table of [
      'accounts',
      'products',
      'glossary_entries',
      'entry_history',
      'glossary_state',
      'provisioned_members',
      'auth.users',
    ]) {
      const sql = 'select to_jsonb(t) from ' + table + ' t order by to_jsonb(t)'
      assert.deepEqual((await restored.query(sql)).rows, (await db.admin.query(sql)).rows)
    }
    const guest = await db.connect(outsider, false, 'recovered')
    await assert.rejects(guest.query("select glossary_records('{}')"), { code: '42501' })
    assert.equal((await guest.query('select * from glossary_entries')).rowCount, 0)
    const user = await db.connect(member, false, 'recovered')
    await user.query("select glossary_write('term','restore',$1)", [{ id, revision: 2 }])
    assert.equal((await user.query('select count(*) from entry_history')).rows[0].count, '4')
  } finally {
    await db.stop()
  }
})
