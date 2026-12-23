import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startDatabase, member, colleague, outsider } from './postgres.mjs'

const DEFAULT_CAT = '00000000-0000-4000-8000-000000000001'

test('M2.1: live upgrade from exact V1.0.0 schema (001-006) to 007 preserves all data without fabricating POS or provenance', async () => {
  const db = await startDatabase(true)
  try {
    await db.upgrade()
    await db.release()
    await db.safeupdate()
    const a = await db.connect(member)
    const b = await db.connect(colleague)
    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write($1,$2,$3) id', [kind, action, item])).rows[0].id

    const acct = await write(a, 'account', 'create', { name: 'Legacy Client' })
    const prod = await write(a, 'product', 'create', { accountId: acct, name: 'Core' })
    const legacyId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Checkout',
      target: 'Ödeme',
      notes: 'V1 note',
    })
    // Colleague edits the V1 term BEFORE upgrading to 007
    await write(b, 'term', 'edit', {
      id: legacyId,
      revision: 1,
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Checkout',
      target: 'Ödeme Ekranı',
      notes: 'V1 note',
    })

    // Apply Migration 007 on populated V1.0.0 cluster
    await db.v2Terminology()

    const snap = (
      await a.query("select public.glossary_snapshot($1,'en-US','tr-TR') data", [acct])
    ).rows[0].data
    assert.equal(snap.categories.length, 1)
    assert.equal(snap.categories[0].id, DEFAULT_CAT)
    assert.equal(snap.categories[0].name, 'General')
    assert.equal(snap.categories[0].isDefault, true)

    const [entry] = snap.entries
    assert.equal(entry.id, legacyId)
    assert.equal(entry.categoryId, DEFAULT_CAT)
    assert.equal(entry.partOfSpeech, null)
    assert.equal(entry.provenance, null)
    assert.deepEqual(entry.examples, [])
    // created_by was accurately backfilled from entry_history(operation='create'), while updated_by stays colleague
    assert.equal(entry.createdBy, member)
    assert.equal(entry.updatedBy, colleague)
  } finally {
    await db.stop()
  }
})

test('M2.1: shared categories, immutable General, audited atomic reassignment on archive, and category RLS', async () => {
  const db = await startDatabase()
  try {
    const a = await db.connect(member)
    const b = await db.connect(colleague)
    const anon = await db.connect(null)
    const guest = await db.connect(outsider)
    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const read = async (c, acct) =>
      (await c.query("select public.glossary_snapshot_v2($1,'en-US','tr-TR') data", [acct])).rows[0].data

    // RLS & grant checks on public.categories and private helpers
    await assert.rejects(anon.query('select * from categories'), { code: '42501' })
    assert.equal((await guest.query('select * from categories')).rowCount, 0)
    await assert.rejects(a.query("insert into categories(name) values('Hack')"), { code: '42501' })
    await assert.rejects(a.query("select glossary_private.valid_examples('[]'::jsonb)"), {
      code: '42501',
    })

    // Default General category cannot be renamed or archived
    await assert.rejects(
      write(a, 'category', 'edit', { id: DEFAULT_CAT, revision: 1, name: 'Renamed' }),
      /Default category cannot be changed/,
    )
    await assert.rejects(
      write(a, 'category', 'archive', { id: DEFAULT_CAT, revision: 1 }),
      /Default category cannot be changed/,
    )
    await assert.rejects(write(a, 'category', 'create', { name: ' general ' }), { code: '23505' })

    // Create, rename & attach category across accounts
    const acct = await write(a, 'account', 'create', { name: 'Acme' })
    const legalId = await write(a, 'category', 'create', { name: 'Legal', notes: 'Contracts' })
    await write(a, 'category', 'edit', {
      id: legalId,
      revision: 1,
      name: 'Legal & Privacy',
      notes: 'Contracts & GDPR',
    })
    const termId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: null,
      categoryId: legalId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Consent',
      target: 'Onay',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      examples: [{ mode: 'bilingual', source: 'User consent.', target: 'Kullanıcı onayı.' }],
      notes: '',
    })

    // Archiving a category with active terms is blocked without explicit reassignment confirmation
    await assert.rejects(
      write(a, 'category', 'archive', { id: legalId, revision: 2 }),
      /Active dependents/,
    )

    // Confirmed atomic reassignment to General moves active terms, records history, preserves creator, and archives category
    await write(b, 'category', 'archive', {
      id: legalId,
      revision: 2,
      reassignToGeneral: true,
    })

    const snap = await read(a, acct)
    assert.equal(
      snap.categories.some((c) => c.id === legalId),
      false,
    )
    const [reassigned] = snap.entries
    assert.equal(reassigned.id, termId)
    assert.equal(reassigned.categoryId, DEFAULT_CAT)
    assert.equal(reassigned.revision, 2)
    assert.equal(reassigned.createdBy, member)
    assert.equal(reassigned.updatedBy, colleague)

    const hist = (
      await a.query('select operation, actor_id, snapshot from entry_history where entry_id=$1 order by revision', [
        termId,
      ])
    ).rows
    assert.deepEqual(
      hist.map((h) => h.operation),
      ['create', 'edit'],
    )
    assert.equal(hist[0].snapshot.category_id, legalId)
    assert.equal(hist[1].snapshot.category_id, DEFAULT_CAT)
    assert.equal(hist[1].actor_id, colleague)

    // Archived category appears in catalog Recycle Bin and can be restored cleanly
    const catalogTrash = (
      await a.query('select public.glossary_records_v2($1) rows', [{ accountId: acct, catalog: true }])
    ).rows[0].rows
    assert.equal(
      catalogTrash.some((r) => r.kind === 'category' && r.id === legalId),
      true,
    )
    await write(a, 'category', 'restore', { id: legalId, revision: 3 })
    assert.equal(
      (await read(a, acct)).categories.some((c) => c.id === legalId),
      true,
    )

    // Archived term referencing an archived category cannot be restored until category is restored
    await write(a, 'term', 'edit', {
      id: termId,
      revision: 2,
      accountId: acct,
      productId: null,
      categoryId: legalId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Consent',
      target: 'Onay',
      notes: '',
    })
    await write(a, 'term', 'archive', { id: termId, revision: 3 })
    await write(a, 'category', 'archive', { id: legalId, revision: 4 })
    await assert.rejects(write(a, 'term', 'restore', { id: termId, revision: 4 }), /Inactive category/)
    await write(a, 'category', 'restore', { id: legalId, revision: 5 })
    await write(a, 'term', 'restore', { id: termId, revision: 4 })
  } finally {
    await db.stop()
  }
})

test('M2.1: homographs by POS, creator immutability, example limits, and batch move metadata preservation', async () => {
  const db = await startDatabase()
  try {
    const a = await db.connect(member)
    const b = await db.connect(colleague)
    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const read = async (c, acct) =>
      (await c.query("select public.glossary_snapshot_v2($1,'en-US','tr-TR') data", [acct])).rows[0].data

    const acct = await write(a, 'account', 'create', { name: 'Lingua' })
    const prod = await write(a, 'product', 'create', { accountId: acct, name: 'App' })
    const cat = await write(a, 'category', 'create', { name: 'UI' })

    // Spoofed createdBy in payload is ignored; server records auth.uid()
    const verbId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: null,
      categoryId: cat,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kaydet',
      partOfSpeech: 'verb',
      provenance: 'user_contribution',
      createdBy: colleague,
      examples: [
        { mode: 'bilingual', source: 'Save changes.', target: 'Değişiklikleri kaydedin.' },
        { mode: 'target_only', target: 'Kaydet düğmesine basın.' },
      ],
      notes: '',
    })

    // Legitimate homograph with different POS ('noun') and blank notes succeeds with zero false conflict!
    const nounId = await write(b, 'term', 'create', {
      accountId: acct,
      productId: null,
      categoryId: cat,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kayıt',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      examples: [],
      notes: '',
    })
    assert.notEqual(verbId, nounId)

    // Exact duplicate within same POS ('verb') is strictly rejected
    await assert.rejects(
      write(a, 'term', 'create', {
        accountId: acct,
        productId: null,
        categoryId: cat,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Save',
        target: 'Kaydet',
        partOfSpeech: 'verb',
        notes: '',
      }),
      { code: '23505' },
    )

    // Overlapping different target within same POS ('verb') still requires note + review
    await assert.rejects(
      write(a, 'term', 'create', {
        accountId: acct,
        productId: null,
        categoryId: cat,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'save',
        target: 'Sakla',
        partOfSpeech: 'verb',
        reviewedRevision: (await read(a, acct)).revision,
        notes: '',
      }),
      /Review alternatives/,
    )

    // Invalid examples (5 items, incomplete bilingual, >4000 chars, control char) rejected by DB check constraint
    for (const badExamples of [
      Array.from({ length: 5 }, (_, i) => ({ mode: 'target_only', target: 'ex ' + i })),
      [{ mode: 'bilingual', source: 'Only source', target: '  ' }],
      [{ mode: 'target_only', source: 'Forbidden key', target: 'Target' }],
      [{ mode: 'target_only', target: 'a'.repeat(4001) }],
      [{ mode: 'target_only', target: 'Bad\u0007Char' }],
    ]) {
      await assert.rejects(
        write(a, 'term', 'create', {
          accountId: acct,
          productId: null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          source: 'ExTest',
          target: 'Deneme',
          partOfSpeech: 'noun',
          examples: badExamples,
          notes: '',
        }),
        { code: '23514' },
      )
    }

    // Colleague edits verbId; original created_by (member) and created_at stay immutable
    const beforeEdit = (await read(a, acct)).entries.find((e) => e.id === verbId)
    assert.equal(beforeEdit.createdBy, member)
    await write(b, 'term', 'edit', {
      id: verbId,
      revision: 1,
      accountId: acct,
      productId: null,
      categoryId: cat,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kaydet!',
      partOfSpeech: 'verb',
      provenance: 'user_contribution',
      examples: beforeEdit.examples,
      notes: 'Updated',
    })
    const afterEdit = (await read(a, acct)).entries.find((e) => e.id === verbId)
    assert.equal(afterEdit.createdBy, member)
    assert.equal(afterEdit.createdAt, beforeEdit.createdAt)
    assert.equal(afterEdit.updatedBy, colleague)

    // Direct admin SQL attempt to tamper with created_by is blocked by immutability trigger
    await assert.rejects(
      db.admin.query('update public.glossary_entries set created_by=$1 where id=$2', [
        colleague,
        verbId,
      ]),
      /Creator metadata is immutable/,
    )

    // Batch move preserves categoryId, partOfSpeech, provenance, examples and created_by
    const curSnap = await read(a, acct)
    await a.query('select public.glossary_batch_v2($1,$2,$3)', [
      'move',
      {
        accountId: acct,
        productId: null,
        destination: prod,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        revision: curSnap.revision,
        reviewed: false,
      },
      JSON.stringify([{ id: verbId, revision: afterEdit.revision }]),
    ])
    const afterMove = (await read(a, acct)).entries.find((e) => e.id === verbId)
    assert.equal(afterMove.productId, prod)
    assert.equal(afterMove.categoryId, cat)
    assert.equal(afterMove.partOfSpeech, 'verb')
    assert.equal(afterMove.provenance, 'user_contribution')
    assert.equal(afterMove.examples.length, 2)
    assert.equal(afterMove.createdBy, member)
  } finally {
    await db.stop()
  }
})
