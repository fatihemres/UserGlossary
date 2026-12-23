// Opt-in local measurement. No absolute timing threshold on shared runners.
import { startDatabase, member } from './postgres.mjs'
import assert from 'node:assert/strict'

const rev1 = process.argv.includes('--rev1')
const db = await startDatabase(rev1)
try {
  const a = await db.connect(member)
  const writeFn = rev1 ? 'glossary_write' : 'glossary_write_v2'
  const batchFn = rev1 ? 'glossary_batch' : 'glossary_batch_v2'
  const id = (await a.query(`select ${writeFn}('account','create','{"name":"PerfAcct"}') id`))
    .rows[0].id
  const scope = { accountId: id, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' }
  async function measure(prefix) {
    const revision = (await a.query('select revision from glossary_state')).rows[0].revision
    const items = Array.from({ length: 1000 }, (_, i) => ({
      ...scope,
      source: prefix + '_Term_' + i,
      target: prefix + '_Çeviri_' + i,
      notes: i % 5 === 0 ? 'Contextual note for terminology entry ' + i : '',
    }))
    const start = performance.now()
    const res = await a.query(`select ${batchFn}('create',$1,$2) n`, [
      { ...scope, revision },
      JSON.stringify(items),
    ])
    console.log(rev1 ? 'Rev1' : 'Rev2', prefix, Math.round(performance.now() - start), 'ms')
    assert.equal(res.rows[0].n, 1000)
  }
  await measure('B0')
  await db.admin.query(
    `insert into glossary_entries(account_id,source_locale,target_locale,source,target,notes,updated_by)
      select $1,'en-US','tr-TR','Seed_'||i,'Tohum_'||i,'',$2 from generate_series(1,4000) i`,
    [id, member],
  )
  await db.admin.query('analyze glossary_entries')
  for (let i = 0; i < 3; i++) {
    assert.equal((await a.query('select count(*)::int n from glossary_entries')).rows[0].n, 5000)
    await a.query('begin')
    await measure('B5K')
    assert.equal((await a.query('select count(*)::int n from entry_history')).rows[0].n, 2000)
    await a.query('rollback')
  }
  if (!rev1) {
    const plan = await db.admin.query(
      `explain (analyze, costs off)
        select id from glossary_entries where account_id=$1 and source_locale='en-US'
        and target_locale='tr-TR' and archived_at is null
        and glossary_private.fold_key(source,source_locale)=glossary_private.fold_key('seed_7','en-US')
        and glossary_private.fold(source,source_locale)=glossary_private.fold('seed_7','en-US')`,
      [id],
    )
    console.log(plan.rows.map((r) => r['QUERY PLAN']).join('\n'))
  }
} finally {
  await db.stop()
}
