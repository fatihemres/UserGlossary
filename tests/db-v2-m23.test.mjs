import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startDatabase, member, colleague, outsider } from './postgres.mjs'

test('M2.3 DB: upgrade 007->008 backfills language_pairs, enforces RLS/safeupdate, and isolates pairs without duplicating products', async () => {
  const db = await startDatabase(true)
  try {
    await db.upgrade()
    await db.release()
    await db.safeupdate()
    await db.v2Terminology()

    const a = await db.connect(member)
    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write($1,$2,$3) id', [kind, action, item])).rows[0].id

    const acct = await write(a, 'account', 'create', { name: 'MultiLang Co' })
    const prod = await write(a, 'product', 'create', { accountId: acct, name: 'Studio' })
    await write(a, 'term', 'create', {
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kaydet',
      partOfSpeech: 'verb',
      provenance: 'customer_glossary',
      notes: '',
    })
    await write(a, 'term', 'create', {
      accountId: acct,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'de-DE',
      source: 'Save',
      target: 'Speichern',
      partOfSpeech: 'verb',
      provenance: 'customer_glossary',
      notes: '',
    })

    // Upgrade from 007 -> 008 on populated database
    await db.v2M23()

    // Verify pg-safeupdate compliance (zero unqualified UPDATE/DELETE) across every active function
    const fns = (
      await db.admin.query(`
        select n.nspname, p.proname, p.proconfig, pg_get_functiondef(p.oid) as def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('glossary_private','public') and p.proname not like 'pg_%'
      `)
    ).rows
    for (const fn of fns) {
      assert.deepEqual(fn.proconfig, ['search_path=""'])
      const clean = fn.def.replace(/--[^\n]*/g, '')
      for (const raw of clean.split(';')) {
        const s = raw.replace(/\s+/g, ' ').trim()
        const m = s.match(/\b(?:update\s+(?:only\s+)?[\w."]+\s+set|delete\s+from\s+[\w."]+)\b.*/i)
        if (m) assert.match(m[0], /\bwhere\b/i, `${fn.nspname}.${fn.proname}: ${m[0]}`)
      }
    }

    // RLS & grant checks on public.language_pairs
    const anon = await db.connect(null)
    const guest = await db.connect(outsider)
    await assert.rejects(anon.query('select * from public.language_pairs'), { code: '42501' })
    assert.equal((await guest.query('select * from public.language_pairs')).rowCount, 0)
    await assert.rejects(
      a.query(
        "insert into public.language_pairs(account_id,source_locale,target_locale) values($1,'en-US','fr-FR')",
        [acct],
      ),
      { code: '42501' },
    )

    // Add additional pairs (ar-SA, el-GR) on the SAME product without duplicating accounts or products
    const arPairId = await write(a, 'language_pair', 'create', {
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'ar-SA',
    })
    await write(a, 'language_pair', 'create', {
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'el-GR',
    })
    // Idempotent re-add returns the same ID without duplicating or bumping revision unnecessarily
    const revBefore = Number((await a.query('select glossary_revision() r')).rows[0].r)
    const arPairId2 = await write(a, 'language_pair', 'create', {
      accountId: acct,
      productId: prod,
      sourceLocale: 'en-US',
      targetLocale: 'ar-SA',
    })
    assert.equal(arPairId2, arPairId)
    assert.equal(Number((await a.query('select glossary_revision() r')).rows[0].r), revBefore)

    // Verify all 4 mandatory pairs appear under the single account & product, while entries stay strictly pair-isolated
    const snapTr = (
      await a.query("select public.glossary_snapshot($1,'en-US','tr-TR') data", [acct])
    ).rows[0].data
    assert.equal(snapTr.accounts.length, 1)
    assert.equal(snapTr.products.length, 1)
    assert.equal(snapTr.languagePairs.length, 4)
    assert.equal(snapTr.entries.length, 1)
    assert.equal(snapTr.entries[0].target, 'Kaydet')

    // All (productId=null) entry in de-DE appears ONLY in de-DE, never in tr-TR
    const snapDe = (
      await a.query("select public.glossary_snapshot($1,'en-US','de-DE') data", [acct])
    ).rows[0].data
    assert.equal(snapDe.entries.length, 1)
    assert.equal(snapDe.entries[0].productId, null)
    assert.equal(snapDe.entries[0].target, 'Speichern')

    // Archived categories cannot be silently shadowed/reactivated via create
    const oldCat = await write(a, 'category', 'create', { name: 'Legacy Hardware' })
    await write(a, 'category', 'archive', { id: oldCat, revision: 1 })
    const snapWithArchived = (
      await a.query("select public.glossary_snapshot($1,'en-US','tr-TR') data", [acct])
    ).rows[0].data
    assert.deepEqual(snapWithArchived.archivedCategories, [{ id: oldCat, name: 'Legacy Hardware' }])
    await assert.rejects(
      write(a, 'category', 'create', { name: ' legacy hardware ' }),
      /Archived category exists/,
    )
  } finally {
    await db.stop()
  }
})

test('M2.3 DB: merge_customer atomically updates customer terms, preserves metadata & creator, and refuses overwriting user/legacy entries', async () => {
  const db = await startDatabase()
  try {
    const a = await db.connect(member)
    const b = await db.connect(colleague)
    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const read = async (c, acct) =>
      (await c.query("select public.glossary_snapshot_v2($1,'en-US','tr-TR') data", [acct])).rows[0].data

    const acct = await write(a, 'account', 'create', { name: 'Customer Merge Co' })
    const prod = await write(a, 'product', 'create', { accountId: acct, name: 'Core' })
    const catUi = await write(a, 'category', 'create', { name: 'UI' })

    const custId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: prod,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kaydet',
      partOfSpeech: 'verb',
      provenance: 'customer_glossary',
      examples: [{ mode: 'bilingual', source: 'Save now.', target: 'Şimdi kaydet.' }],
      notes: 'Keep this note',
    })
    const absentCustId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: prod,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Untouched',
      target: 'Dokunulmamış',
      partOfSpeech: 'adjective',
      provenance: 'customer_glossary',
      notes: '',
    })
    const userId = await write(a, 'term', 'create', {
      accountId: acct,
      productId: prod,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Deploy',
      target: 'Dağıt',
      partOfSpeech: 'verb',
      provenance: 'user_contribution',
      notes: 'User term',
    })

    const before = await read(a, acct)
    const origCust = before.entries.find((e) => e.id === custId)

    // 1. Direct attempt to overwrite a User Glossary entry via merge_customer MUST fail atomically!
    await assert.rejects(
      b.query("select public.glossary_batch_v2('merge_customer',$1,$2)", [
        {
          accountId: acct,
          productId: null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          revision: before.revision,
          reviewed: false,
        },
        JSON.stringify([
          {
            mergeAction: 'update',
            id: userId,
            revision: 1,
            source: 'Deploy',
            target: 'Hacked',
          },
          {
            mergeAction: 'create',
            accountId: acct,
            productId: prod,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            source: 'ShouldRollback',
            target: 'GeriAl',
            partOfSpeech: 'noun',
            notes: '',
          },
        ]),
      ]),
      /Cannot overwrite non-customer glossary entry/,
    )
    // Confirm rollback: ShouldRollback was NOT inserted and revision did NOT change
    const afterFailed = await read(a, acct)
    assert.equal(afterFailed.revision, before.revision)
    assert.equal(afterFailed.entries.length, 3)

    // 2. Valid merge_customer by colleague: partial update of custId + create new customer term
    await b.query("select public.glossary_batch_v2('merge_customer',$1,$2)", [
      {
        accountId: acct,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        revision: before.revision,
        reviewed: false,
      },
      JSON.stringify([
        {
          mergeAction: 'update',
          id: custId,
          revision: 1,
          source: 'Save',
          target: 'Kaydetmek',
          // Intentionally omit categoryId, partOfSpeech, examples, notes -> server preserves all!
        },
        {
          mergeAction: 'create',
          accountId: acct,
          productId: prod,
          categoryId: catUi,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          source: 'Publish',
          target: 'Yayımla',
          partOfSpeech: 'verb',
          provenance: 'user_contribution', // Server forces 'customer_glossary' in merge_customer!
          examples: [],
          notes: 'New customer term',
        },
      ]),
    ])

    const after = await read(a, acct)
    assert.equal(after.entries.length, 4)
    const updatedCust = after.entries.find((e) => e.id === custId)
    assert.equal(updatedCust.target, 'Kaydetmek')
    assert.equal(updatedCust.categoryId, catUi)
    assert.equal(updatedCust.partOfSpeech, 'verb')
    assert.deepEqual(updatedCust.examples, origCust.examples)
    assert.equal(updatedCust.notes, 'Keep this note')
    assert.equal(updatedCust.revision, 2)
    // Creator immutability & history audit
    assert.equal(updatedCust.createdBy, member)
    assert.equal(updatedCust.createdAt, origCust.createdAt)
    assert.equal(updatedCust.updatedBy, colleague)

    const hist = (
      await a.query('select operation, actor_id, revision from entry_history where entry_id=$1 order by revision', [
        custId,
      ])
    ).rows
    assert.deepEqual(hist, [
      { operation: 'create', actor_id: member, revision: 1 },
      { operation: 'edit', actor_id: colleague, revision: 2 },
    ])

    // Absent customer entry untouched & User Glossary entry untouched
    assert.equal(after.entries.find((e) => e.id === absentCustId).revision, 1)
    assert.equal(after.entries.find((e) => e.id === userId).target, 'Dağıt')

    // Newly created entry forced to customer_glossary
    const createdPub = after.entries.find((e) => e.source === 'Publish')
    assert.equal(createdPub.provenance, 'customer_glossary')
    assert.equal(createdPub.createdBy, colleague)
  } finally {
    await db.stop()
  }
})
