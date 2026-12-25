import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  startDatabase,
  allocateLoopbackPort,
  normalizeStartupError,
  withStartupRetry,
  member,
  colleague,
  outsider,
} from './postgres.mjs'

let db, a, b, accountId, productId
const write = async (client, kind, action, item, v2 = true) =>
  (
    await client.query(`select public.glossary_write${v2 ? '_v2' : ''}($1,$2,$3) id`, [
      kind,
      action,
      item,
    ])
  ).rows[0].id
const read = async (c, account = accountId, source = 'en-US', target = 'tr-TR', v2 = true) =>
  (
    await c.query(`select public.glossary_snapshot${v2 ? '_v2' : ''}($1,$2,$3) data`, [
      account,
      source,
      target,
    ])
  ).rows[0].data
const term = (patch = {}) => ({
  accountId,
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
  source: 'Café',
  target: 'Kafe',
  notes: '',
  ...patch,
})
before(async () => {
  db = await startDatabase()
  a = await db.connect(member)
  b = await db.connect(colleague)
  accountId = await write(a, 'account', 'create', { name: 'Test' })
  productId = await write(a, 'product', 'create', { accountId, name: 'Web' })
})
after(async () => db?.stop())

test('no anonymous, anonymous-JWT, uninvited or revoked access', async () => {
  const anon = await db.connect(null)
  await assert.rejects(read(anon), { code: '42501' })
  await assert.rejects(anon.query('select * from accounts'), { code: '42501' })
  await assert.rejects(write(anon, 'account', 'create', { name: 'No' }), { code: '42501' })
  await db.admin.query('update provisioned_members set active=false where user_id=$1', [colleague])
  try {
    for (const client of [await db.connect(member, true), await db.connect(outsider), b]) {
      assert.equal((await client.query('select * from accounts')).rowCount, 0)
      await assert.rejects(read(client), { code: '42501' })
      await assert.rejects(write(client, 'account', 'create', { name: 'No' }), { code: '42501' })
      await assert.rejects(client.query('insert into provisioned_members(user_id) values(auth.uid())'), {
        code: '42501',
      })
      await assert.rejects(client.query('update provisioned_members set active=true'), { code: '42501' })
    }
  } finally {
    await db.admin.query('update provisioned_members set active=true where user_id=$1', [colleague])
  }
})
test('members cannot change membership, bypass revisions, delete data or forge history', async () => {
  for (const sql of [
    'select * from provisioned_members',
    'update provisioned_members set active=true',
    'insert into provisioned_members(user_id) values(auth.uid())',
    'delete from accounts',
    "update products set name='x'",
    'insert into glossary_entries default values',
    'delete from entry_history',
    'truncate glossary_state',
  ])
    await assert.rejects(a.query(sql), { code: '42501' })
})
test('parent scope, locale isolation, reserved names, archived parents and stale catalog writes', async () => {
  for (const name of [' All ', 'GENERAL'])
    await assert.rejects(write(a, 'product', 'create', { accountId, name }), { code: '23514' })
  const id = await write(a, 'account', 'create', { name: 'Other' })
  await assert.rejects(write(a, 'term', 'create', term({ accountId: id, productId })), { code: '23503' })
  await assert.rejects(write(a, 'term', 'create', term({ targetLocale: 'tr' })), { code: '23514' })
  await write(a, 'account', 'edit', { id, revision: 1, name: 'Other 2' })
  await assert.rejects(write(b, 'account', 'archive', { id, revision: 1 }), /Stale revision/)
  await write(b, 'account', 'archive', { id, revision: 2 })
  await assert.rejects(write(a, 'term', 'create', term({ accountId: id })), /Inactive/)
  await assert.rejects(write(a, 'product', 'create', { accountId: id, name: 'x' }), /Inactive/)
  await assert.rejects(write(a, 'account', 'archive', { id: accountId, revision: 1 }), /dependents/)
  await write(b, 'account', 'restore', { id, revision: 3 })
  await write(a, 'term', 'create', term({ accountId: id, targetLocale: 'ar-SA', target: 'قهوة' }))
  assert.equal((await read(b, id)).entries.length, 0)
  assert.equal((await read(b, id, 'en-US', 'ar-SA')).entries[0].target, 'قهوة')
  assert.equal((await read(b, accountId, 'en-US', 'ar-SA')).entries.length, 0)
})
test('concurrent null-scope NFC duplicates and stale edits have one winner, with atomic history', async () => {
  const results = await Promise.allSettled([
    write(a, 'term', 'create', term()),
    write(b, 'term', 'create', term({ source: '\tCafe\u0301\u00a0' })),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, '23505')
  const [row] = (await read(b)).entries
  const edits = await Promise.allSettled(
    [a, b].map((c, i) => write(c, 'term', 'edit', { ...row, target: 'Edit' + i })),
  )
  assert.equal(edits.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(edits.find((r) => r.status === 'rejected').reason.message, /Stale revision/)
  const before = await read(a)
  await write(b, 'term', 'archive', { id: row.id, revision: 2 })
  const archived = await read(a)
  assert.equal(archived.revision, before.revision + 1)
  assert.equal(archived.entries.length, 0)
  await write(a, 'term', 'restore', { id: row.id, revision: 3 })
  const history = (
    await a.query('select * from entry_history where entry_id=$1 order by revision', [row.id])
  ).rows
  assert.deepEqual(
    history.map((r) => r.operation),
    ['create', 'edit', 'archive', 'restore'],
  )
  assert.equal(history[2].actor_id, colleague)
  assert.equal(history[3].snapshot.revision, 4)
  assert.equal(history[3].snapshot.archived_at, null)
  await write(a, 'term', 'archive', { id: row.id, revision: 4 })
  await write(a, 'term', 'create', before.entries[0])
  await assert.rejects(write(b, 'term', 'restore', { id: row.id, revision: 5 }), { code: '23505' })
})
test('overlapping alternatives require current review and a note, unrelated scopes remain valid', async () => {
  const variant = term({ source: 'call', target: 'Çağrı', productId })
  await write(a, 'term', 'create', variant)
  const other = await write(a, 'product', 'create', { accountId, name: 'Mobile' })
  await write(b, 'term', 'create', { ...variant, productId: other, target: 'Arama' })
  const general = term({ source: 'Call', target: 'Ara', reviewedRevision: (await read(b)).revision })
  await assert.rejects(write(b, 'term', 'create', general), /Review alternatives/)
  await assert.rejects(
    write(b, 'term', 'create', { ...general, reviewedRevision: 0, notes: 'Verb' }),
    /Review alternatives/,
  )
  await write(b, 'term', 'create', { ...general, notes: 'Verb' })
  await assert.rejects(write(a, 'product', 'archive', { id: productId, revision: 1 }), /dependents/)
})
test('concurrent archive and child creation cannot leave an active orphan', async () => {
  const id = await write(a, 'product', 'create', { accountId, name: 'Race' })
  const results = await Promise.allSettled([
    write(b, 'product', 'archive', { id, revision: 1 }),
    write(a, 'term', 'create', term({ productId: id, source: 'Race' })),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(
    (
      await a.query(
        'select 1 from products p join glossary_entries e on e.product_id=p.id where p.archived_at is not null and e.archived_at is null',
      )
    ).rowCount,
    0,
  )
})

test('product restore and duplicate guards preserve scope after archive', async () => {
  const id = await write(a, 'product', 'create', { accountId, name: 'Recovery' })
  const input = term({ source: 'Help', target: 'Yardım', productId: id })
  const termId = await write(a, 'term', 'create', input)
  await write(a, 'term', 'archive', { id: termId, revision: 1 })
  await write(a, 'product', 'archive', { id, revision: 1 })
  await assert.rejects(write(a, 'term', 'restore', { id: termId, revision: 2 }), /Inactive/)
  await write(a, 'product', 'restore', { id, revision: 2 })
  await write(b, 'term', 'restore', { id: termId, revision: 2 })
  await assert.rejects(write(a, 'term', 'create', input), { code: '23505' })
  await write(a, 'term', 'create', { ...input, source: 'HELP' })
  assert.equal((await read(a)).entries.filter((t) => t.productId === id).length, 2)
})

test('Turkish comparisons, long notes and complete snapshots over 1,000 rows', async () => {
  const input = term({
    sourceLocale: 'tr-TR',
    targetLocale: 'en-US',
    source: 'İletişim',
    target: 'Contact',
    notes: 'Σ'.repeat(4000),
  })
  await write(a, 'term', 'create', input)
  await assert.rejects(
    write(b, 'term', 'create', { ...input, source: 'iletişim', target: 'Communication' }),
    /Review alternatives/,
  )
  await db.admin.query(
    `insert into glossary_entries(account_id,source_locale,target_locale,source,target,updated_by)
    select $1,'tr-TR','en-US','Kaynak '||i,'Target '||i,$2 from generate_series(1,1001) i`,
    [accountId, member],
  )
  const { entries } = await read(b, accountId, 'tr-TR', 'en-US')
  assert.equal(entries.length, 1002)
  assert.equal(entries.find((t) => t.source === input.source).notes, input.notes)
})

const batch = async (client, op, context, items, v2 = true) =>
  (
    await client.query(`select glossary_batch${v2 ? '_v2' : ''}($1,$2,$3) n`, [
      op,
      context,
      JSON.stringify(items),
    ])
  ).rows[0].n
const records = async (client, ctx, v2 = true) =>
  (await client.query(`select glossary_records${v2 ? '_v2' : ''}($1) records`, [ctx])).rows[0]
    .records
async function context() {
  return {
    accountId,
    productId: null,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    revision: (await read(a)).revision,
  }
}
test('management RPCs reject anonymous, uninvited and anonymous JWT callers', async () => {
  const ctx = await context()
  for (const c of [await db.connect(null), await db.connect(outsider), await db.connect(member, true)]) {
    await assert.rejects(batch(c, 'create', ctx, [term()]), { code: '42501' })
    await assert.rejects(records(c, ctx), { code: '42501' })
  }
})
test('batch rollback covers history, state, duplicates, unreviewed alternatives and isolation', async () => {
  const ctx = await context()
  const input = term({ source: 'Bulk' })
  const before = (await a.query('select count(*) from entry_history')).rows
  for (const second of [
    input,
    { ...input, target: 'Different', notes: 'Context' },
    term({ accountId: member }),
    term({ sourceLocale: 'tr-TR' }),
    term({ productId: member }),
  ]) {
    await assert.rejects(batch(a, 'create', ctx, [input, second]))
    assert.equal((await context()).revision, ctx.revision)
    assert.deepEqual((await a.query('select count(*) from entry_history')).rows, before)
  }
  assert.equal(
    await batch(a, 'create', { ...ctx, reviewed: true }, [
      input,
      { ...input, target: 'Different', notes: 'Verb' },
    ]),
    2,
  )
})
test('concurrent batches serialize, stale rows roll back, history and trash retain actor and scope', async () => {
  const ctx = await context()
  const run = await Promise.allSettled(
    [a, b].map((c, i) =>
      batch(c, 'create', ctx, [
        term({ source: 'Race A', target: String(i) }),
        term({ source: 'Race B' }),
      ]),
    ),
  )
  assert.equal(run.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(run.find((r) => r.status === 'rejected').reason.message, /Stale/)
  const rows = async () => (await read(a)).entries.filter((r) => /^Race [AB]$/.test(r.source))
  const active = await rows()
  assert.equal(active.length, 2)
  const move = { ...(await context()), destination: productId }
  await assert.rejects(batch(a, 'move', move, [active[0], { ...active[1], revision: 99 }]), /Stale/)
  await assert.rejects(batch(a, 'move', { ...move, accountId: member }, active), /Stale/)
  assert.equal((await rows())[0].productId, null)
  await batch(a, 'move', move, active)
  const moved = await rows()
  assert.ok(moved.every((t) => t.productId === productId))
  await batch(b, 'archive', await context(), moved)
  const archived = (await records(a, ctx)).filter((t) => /^Race [AB]$/.test(t.source))
  assert.equal(archived.length, 2)
  await batch(b, 'restore', await context(), archived)
  const history = await records(a, { ...ctx, entryId: archived[0].id })
  assert.deepEqual(
    history.map((h) => h.operation),
    ['restore', 'archive', 'edit', 'create'],
  )
  assert.equal(history[0].actor, colleague)
  assert.equal(history[3].scope, 'General')
  assert.deepEqual(await records(a, { ...ctx, entryId: archived[0].id, accountId: member }), [])
})

for (const reverse of [false, true])
  test(
    'batch imports base, same-scope and product alternatives with raw notes, reversed=' + reverse,
    async () => {
      const source = reverse ? 'Call reversed' : 'Call forward'
      const base = term({ source, target: 'Arama', notes: '\u00a0 ' })
      const rows = [
        base,
        { ...base, target: 'Çağrı', notes: 'Technical context' },
        { ...base, productId, target: 'Ara', notes: 'Button' },
      ]
      if (reverse) rows.reverse()
      const ctx = await context()
      await assert.rejects(batch(a, 'create', ctx, rows), /Review alternatives/)
      assert.equal((await context()).revision, ctx.revision)
      assert.equal(await batch(a, 'create', { ...ctx, reviewed: true }, rows), 3)
      const created = (await read(b)).entries.filter((t) => t.source === source)
      assert.equal(created.length, 3)
      for (const {
        id,
        revision,
        categoryId,
        partOfSpeech,
        provenance,
        examples,
        createdAt,
        createdBy,
        createdByName,
        updatedAt,
        updatedBy,
        updatedByName,
        ...fields
      } of created) {
        assert.ok(rows.some((t) => t.target === fields.target))
        assert.deepEqual(
          fields,
          rows.find((t) => t.target === fields.target),
        )
        assert.equal(createdByName, 'Alex Morgan')
        assert.equal(updatedByName, 'Alex Morgan')
        assert.equal(categoryId, '00000000-0000-4000-8000-000000000001')
        assert.equal(partOfSpeech, null)
        assert.equal(provenance, null)
        assert.deepEqual(examples, [])
        assert.ok(createdAt && updatedAt)
        assert.equal(createdBy, member)
        assert.equal(updatedBy, member)
        assert.equal(revision, 1)
        const history = await records(b, { ...ctx, entryId: id })
        assert.equal(history.length, 1)
        assert.equal(history[0].actor, member)
      }
      await assert.rejects(batch(b, 'create', { ...ctx, reviewed: true }, rows), /Stale revision/)
    },
  )
test('reordered batch rolls back base, revision and history on a late duplicate or existing conflict', async () => {
  const noted = term({ source: 'Existing note', target: 'Çağrı', notes: 'Technical context' })
  await write(a, 'term', 'create', noted)
  const ctx = { ...(await context()), reviewed: true }
  const fresh = term({ source: 'Rollback base', target: 'Arama' })
  const before = (await a.query('select count(*) from entry_history')).rows
  await assert.rejects(batch(b, 'create', ctx, [noted, fresh]), { code: '23505' })
  await assert.rejects(
    batch(b, 'create', { ...ctx, reviewed: false }, [fresh, { ...noted, notes: '', target: 'Arama' }]),
    /Review alternatives/,
  )
  assert.equal((await context()).revision, ctx.revision)
  assert.deepEqual((await a.query('select count(*) from entry_history')).rows, before)
  assert.ok(!(await read(b)).entries.some((t) => t.source === fresh.source))
})

test('Rev1 upgrade fails safely on legacy text and conflicts, then preserves corrections and history', async () => {
  const old = await startDatabase(true)
  try {
    const c = await old.connect(member)
    const id = await write(c, 'account', 'create', { name: 'Upgrade' }, false)
    const base = term({ accountId: id, source: 'Upgrade' })
    const first = await write(c, 'term', 'create', base, false)
    const rev = async () => (await read(c, id, 'en-US', 'tr-TR', false)).revision
    const second = await write(
      c,
      'term',
      'create',
      {
        ...base,
        target: 'Alternative',
        notes: 'Context',
        reviewedRevision: await rev(),
      },
      false,
    )
    await write(c, 'term', 'archive', { id: first, revision: 1 }, false)
    await assert.rejects(
      write(c, 'term', 'restore', { id: first, revision: 2, reviewedRevision: await rev() }, false),
      /Review alternatives/,
    )
    await write(c, 'term', 'archive', { id: second, revision: 1 }, false)
    await write(c, 'term', 'restore', { id: first, revision: 2 }, false)
    await write(
      c,
      'term',
      'restore',
      { id: second, revision: 2, reviewedRevision: await rev() },
      false,
    )
    const edit = { ...base, id: second, target: 'Alternative', revision: 3 }
    await write(c, 'term', 'edit', { ...edit, reviewedRevision: await rev() }, false)
    const bad = await write(c, 'term', 'create', { ...base, source: 'Legacy', notes: '\u0007' }, false)
    async function blocked(pattern) {
      const before = await read(c, id, 'en-US', 'tr-TR', false)
      await assert.rejects(old.upgrade(), pattern)
      await old.admin.query('rollback')
      assert.deepEqual(await read(c, id, 'en-US', 'tr-TR', false), before)
      assert.equal((await c.query("select to_regclass('active_fold_lookup') idx")).rows[0].idx, null)
    }
    await blocked(/term_safe_text/)
    await write(
      c,
      'term',
      'edit',
      {
        ...base,
        source: 'Legacy',
        id: bad,
        revision: 1,
        notes: 'Reviewed',
      },
      false,
    )
    await blocked(/overlapping blank-note/)
    await write(
      c,
      'term',
      'edit',
      {
        ...edit,
        revision: 4,
        notes: 'Context',
        reviewedRevision: await rev(),
      },
      false,
    )
    const history = async () =>
      (await c.query('select * from entry_history order by entry_id,revision')).rows
    const before = await history()
    await old.upgrade()
    assert.deepEqual(await history(), before)
    await write(c, 'term', 'archive', { id: first, revision: 3 }, false)
    await write(
      c,
      'term',
      'restore',
      { id: first, revision: 4, reviewedRevision: await rev() },
      false,
    )
    assert.equal((await history()).length, before.length + 2)
    await assert.rejects(c.query("select glossary_private.apply_change('term','create','{}','{}')"), {
      code: '42501',
    })
  } finally {
    await old.stop()
  }
})

for (const reverse of [true, false])
  test('reviewed edits, moves, restore and reimport, reverse=' + reverse, async () => {
    const source = 'Move ' + reverse
    const other = await write(a, 'product', 'create', { accountId, name: 'Other ' + reverse })
    const rows = async () =>
      (await read(a)).entries
        .filter((t) => t.source === source)
        .sort((l, r) => l.notes.length - r.notes.length)
    const order = (list) => (reverse ? [...list].reverse() : list)
    const reviewed = async () => ({ ...(await context()), reviewed: true })
    const base = await write(a, 'term', 'create', term({ source }))
    const alt = await write(
      a,
      'term',
      'create',
      term({ source, target: 'Second', notes: 'Context', reviewedRevision: (await context()).revision }),
    )
    const edit = (await rows())[1]
    await assert.rejects(
      write(a, 'term', 'edit', { ...edit, notes: ' ', reviewedRevision: (await context()).revision }),
      /Review alternatives/,
    )
    await write(a, 'term', 'edit', {
      ...edit,
      notes: 'Updated context',
      reviewedRevision: (await context()).revision,
    })
    for (const destination of [productId, other]) {
      const items = order(await rows())
      await assert.rejects(
        batch(a, 'move', { ...(await context()), destination }, items),
        /Review alternatives/,
      )
      await batch(b, 'move', { ...(await reviewed()), destination }, items)
      assert.ok((await rows()).every((t) => t.productId === destination))
    }
    await write(a, 'term', 'archive', { id: base, revision: 3 })
    const restore = { id: base, revision: 4 }
    await assert.rejects(
      write(a, 'term', 'restore', { ...restore, reviewedRevision: (await context()).revision - 1 }),
      /Review alternatives/,
    )
    await write(b, 'term', 'restore', { ...restore, reviewedRevision: (await context()).revision })
    const saved = await rows()
    await batch(a, 'archive', await context(), saved)
    const archived = order(saved.map((t) => ({ id: t.id, revision: t.revision + 1 })))
    await batch(b, 'restore', await reviewed(), archived)
    const latest = await rows()
    assert.deepEqual(
      latest.map((t) => [t.id, t.notes]),
      [
        [base, ''],
        [alt, 'Updated context'],
      ],
    )
    const history = await a.query(
      "select * from entry_history where entry_id=$1 and operation='restore'",
      [base],
    )
    assert.equal(history.rowCount, 2)
    assert.ok(history.rows.every((r) => r.actor_id === colleague))
    await batch(a, 'archive', await context(), latest)
    await batch(a, 'create', await reviewed(), order(latest))
    assert.deepEqual(
      (await rows()).map((t) => [t.target, t.notes, t.productId]),
      latest.map((t) => [t.target, t.notes, t.productId]),
    )
  })

test('independent blank bases cannot be collapsed or restored into overlap, even reviewed', async () => {
  const other = await write(a, 'product', 'create', { accountId, name: 'Separate' })
  const first = term({ source: 'Collision', productId })
  const second = { ...first, productId: other, target: 'Other' }
  const one = await write(a, 'term', 'create', first)
  const two = await write(a, 'term', 'create', second)
  const ctx = { ...(await context()), reviewed: true, destination: null }
  const items = [
    { id: one, revision: 1 },
    { id: two, revision: 1 },
  ]
  const count = async () => (await a.query('select count(*) from entry_history')).rows
  const before = await count()
  for (const order of [items, [...items].reverse()])
    await assert.rejects(batch(b, 'move', ctx, order), /Review alternatives/)
  assert.deepEqual(await count(), before)
  assert.equal((await context()).revision, ctx.revision)
  await write(a, 'term', 'archive', items[0])
  await batch(a, 'move', { ...(await context()), destination: null, reviewed: true }, [items[1]])
  await assert.rejects(
    write(a, 'term', 'restore', { id: one, revision: 2, reviewedRevision: (await context()).revision }),
    /Review alternatives/,
  )
  assert.ok((await records(a, await context())).some((t) => t.id === one))
})

test('code-point boundaries, controls and XML-safe fields enforced on all write paths', async () => {
  let seed = 73
  const long = Array.from({ length: 16000 }, (_, i) => {
    if (i < 4) return ['İ', 'Ω', 'ع', '😀'][i]
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return String.fromCodePoint(0x4e00 + (seed % 20000))
  }).join('')
  const text = '😀'.repeat(15989) + 'E\u0301İΩع\t\r\nabc'
  assert.equal([...text].length, 16000)
  const input = term({ source: long, notes: text, target: text })
  const id = await write(a, 'term', 'create', input)
  const stored = await a.query('select length(source) n, pg_column_size(source) bytes from glossary_entries where id=$1', [id])
  assert.equal(stored.rows[0].n, 16000)
  assert.ok(stored.rows[0].bytes > 32000)
  assert.equal((await read(a)).entries.find((t) => t.id === id).notes, text)
  await assert.rejects(write(a, 'term', 'create', input), { code: '23505' })
  await batch(a, 'create', await context(), [{ ...input, source: text }])
  for (const invalid of [text + 'x', '\u0007', '\u0085', '\u007f', '\uFFFE', '\uFFFF']) {
    const bad = term({ source: 'Bad', notes: invalid })
    await assert.rejects(write(a, 'term', 'create', bad), { code: '23514' })
    await assert.rejects(batch(b, 'create', await context(), [bad]))
    await assert.rejects(write(a, 'account', 'create', { name: 'Bad', notes: invalid }), {
      code: '23514',
    })
    await assert.rejects(write(a, 'product', 'create', { accountId, name: 'P' + invalid }), {
      code: '23514',
    })
  }
})

test('004 upgrade, membership heartbeat and repeated IDs reject without touching history', async () => {
  const old = await startDatabase(true)
  try {
    await old.upgrade()
    const user = await old.connect(member)
    const owner = await write(user, 'account', 'create', { name: 'Upgrade' }, false)
    const id = await write(user, 'term', 'create', term({ accountId: owner }), false)
    const dest = await write(user, 'product', 'create', { accountId: owner, name: 'Desktop' }, false)
    const before = await read(user, owner, 'en-US', 'tr-TR', false)
    await old.release()
    const heartbeat = 'select glossary_revision() revision'
    assert.equal(Number((await user.query(heartbeat)).rows[0].revision), before.revision)
    for (const guest of [await old.connect(null), await old.connect(outsider), await old.connect(member, true)])
      await assert.rejects(guest.query(heartbeat), { code: '42501' })
    const ctx = { ...term(), accountId: owner, destination: dest, revision: before.revision }
    for (const op of ['move', 'archive', 'restore']) {
      const items = [{ id, revision: 1 }, { id: id.toUpperCase(), revision: 2 }]
      await assert.rejects(user.query('select glossary_batch($1,$2,$3)', [op, ctx, JSON.stringify(items)]), /distinct ID/)
    }
    assert.deepEqual(await read(user, owner, 'en-US', 'tr-TR', false), before)
    assert.equal((await user.query('select * from entry_history')).rowCount, 1)
    await old.admin.query('update provisioned_members set active=false')
    await assert.rejects(user.query(heartbeat), { code: '42501' })
  } finally {
    await old.stop()
  }
})

test('006 upgrade qualifies every active UPDATE/DELETE for safeupdate and preserves history, locks and grants', async () => {
  const old = await startDatabase(true)
  try {
    await old.upgrade()
    await old.release()
    const user = await old.connect(member)
    const peer = await old.connect(colleague)
    const owner = await write(user, 'account', 'create', { name: 'SafeUpdateAcct', notes: 'Pre-006' }, false)
    const prod = await write(user, 'product', 'create', { accountId: owner, name: 'App' }, false)
    const id = await write(
      user,
      'term',
      'create',
      term({ accountId: owner, productId: prod, source: 'Save', target: 'Kaydet' }),
      false,
    )
    const applySig = 'glossary_private.apply_change(text,text,jsonb,uuid[])'
    const findUnqualified = (def) => {
      const hits = []
      const clean = def.replace(/--[^\n]*/g, '')
      for (const raw of clean.split(';')) {
        const s = raw.replace(/\s+/g, ' ').trim()
        const m = s.match(/\b(?:update\s+(?:only\s+)?[\w."]+\s+set|delete\s+from\s+[\w."]+)\b.*/i)
        if (m && !/\bwhere\b/i.test(m[0])) hits.push(m[0])
      }
      return hits
    }
    const defBefore = (
      await old.admin.query('select pg_get_functiondef($1::regprocedure) def', [applySig])
    ).rows[0].def
    assert.equal(findUnqualified(defBefore).length, 1)
    assert.match(findUnqualified(defBefore)[0], /^update public\.glossary_state set /i)

    const dumpTables = async () => {
      const out = {}
      for (const tbl of [
        'accounts',
        'products',
        'glossary_entries',
        'entry_history',
        'glossary_state',
        'provisioned_members',
      ]) {
        out[tbl] = (
          await old.admin.query('select to_jsonb(t) from public.' + tbl + ' t order by to_jsonb(t)')
        ).rows
      }
      return out
    }
    const tablesBefore = await dumpTables()
    const revBefore = Number((await user.query('select glossary_revision() r')).rows[0].r)

    await old.safeupdate()

    // State, revision counter, and history remain byte-identical across upgrade.
    assert.deepEqual(await dumpTables(), tablesBefore)
    assert.equal(Number((await user.query('select glossary_revision() r')).rows[0].r), revBefore)

    // Verify ownership, search_path, grants, and pg-safeupdate compliance on every active function.
    const fns = (
      await old.admin.query(`
        select n.nspname, p.proname, pg_get_userbyid(p.proowner) as owner,
               p.prosecdef, p.proconfig, pg_get_functiondef(p.oid) as def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('glossary_private','public') and p.proname not like 'pg_%'
        order by n.nspname, p.proname
      `)
    ).rows
    assert.equal(fns.length, 14)
    const unqualified = []
    for (const fn of fns) {
      assert.equal(fn.owner, 'postgres')
      assert.deepEqual(fn.proconfig, ['search_path=""'])
      for (const hit of findUnqualified(fn.def)) unqualified.push(`${fn.nspname}.${fn.proname}: ${hit}`)
    }
    assert.deepEqual(unqualified, [])

    const applyFn = fns.find((f) => f.nspname === 'glossary_private' && f.proname === 'apply_change')
    assert.equal(applyFn.prosecdef, true)
    assert.match(
      applyFn.def,
      /update public\.glossary_state set revision=revision\+1,changed_at=stamp where singleton = true;/i,
    )
    for (const caller of [
      user,
      await old.connect(null),
      await old.connect(outsider),
      await old.connect(member, true),
    ]) {
      await assert.rejects(
        caller.query("select glossary_private.apply_change('account','create','{}'::jsonb,'{}'::uuid[])"),
        { code: '42501' },
      )
    }

    // Verify single writes, batch writes, stale rejection, rollback and RLS after 006.
    await write(user, 'account', 'edit', { id: owner, revision: 1, name: 'SafeUpdateAcct2', notes: 'Post-006' }, false)
    await write(
      peer,
      'term',
      'edit',
      {
        accountId: owner,
        productId: prod,
        id,
        revision: 1,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Save',
        target: 'Sakla',
        notes: 'Edited',
      },
      false,
    )
    assert.equal(Number((await user.query('select glossary_revision() r')).rows[0].r), revBefore + 2)
    await assert.rejects(
      write(
        user,
        'term',
        'edit',
        {
          accountId: owner,
          productId: prod,
          id,
          revision: 1,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          source: 'Save',
          target: 'Stale',
          notes: '',
        },
        false,
      ),
      /Stale revision/,
    )
    assert.equal(Number((await user.query('select glossary_revision() r')).rows[0].r), revBefore + 2)

    const ctx = {
      accountId: owner,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      revision: revBefore + 2,
    }
    assert.equal(
      await batch(
        user,
        'create',
        ctx,
        [term({ accountId: owner, productId: null, source: 'BatchSafe', target: 'Toplu' })],
        false,
      ),
      1,
    )
    assert.equal(Number((await user.query('select glossary_revision() r')).rows[0].r), revBefore + 3)
    await assert.rejects(user.query('update public.glossary_state set revision=99 where singleton=true'), {
      code: '42501',
    })
  } finally {
    await old.stop()
  }
})

test('test database bootstrap allocates free loopback ports, retries early exits and never rejects with undefined', async () => {
  const port = await allocateLoopbackPort()
  assert.equal(Number.isInteger(port), true)
  assert.ok(port > 0 && port <= 65535)

  const wrapped = normalizeStartupError(undefined, port, ['FATAL: address already in use'])
  assert.ok(wrapped instanceof Error)
  assert.match(wrapped.message, new RegExp(`127\\.0\\.0\\.1:${port}`))
  assert.match(wrapped.message, /address already in use/)

  let attempts = 0
  const recovered = await withStartupRetry(async (attempt) => {
    attempts = attempt
    if (attempt === 1) throw undefined
    if (attempt === 2) throw new Error('connect ECONNREFUSED 127.0.0.1:' + port)
    return 'ready'
  }, 4)
  assert.equal(recovered, 'ready')
  assert.equal(attempts, 3)

  await assert.rejects(
    withStartupRetry(async () => {
      throw undefined
    }, 2),
    (err) => err instanceof Error && /PostgreSQL exited during startup/.test(err.message),
  )

  const disposable = await startDatabase()
  await disposable.stop()
  await disposable.stop()
  await assert.rejects(disposable.connect(member), /has been stopped/)
})

test('database bootstrap fails immediately on installation, authentication and cleanup errors', async () => {
  for (const failure of [
    new Error('initdb: missing executable'),
    new Error('password authentication failed'),
    new AggregateError([new Error('could not stop cluster')], 'cleanup failed after ECONNREFUSED'),
  ]) {
    let attempts = 0
    await assert.rejects(
      withStartupRetry(async () => {
        attempts++
        throw failure
      }),
      (error) => error === failure,
    )
    assert.equal(attempts, 1)
  }
})
