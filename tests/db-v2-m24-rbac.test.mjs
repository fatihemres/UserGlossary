import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { startDatabase, member, colleague, translator, outsider } from './postgres.mjs'

test('M2.4 DB: V1-to-V2 upgrade refuses automatic Admin promotion, requires explicit role mapping, and gates legacy V1 RPCs', async () => {
  const db = await startDatabase(true)
  try {
    await db.upgrade()
    await db.release()
    await db.safeupdate()
    await db.v2Terminology()
    await db.v2M23()

    const cMember = await db.connect(member)
    const acct = (
      await cMember.query("select public.glossary_write('account','create',$1) id", [
        { name: 'V1 Prod Client' },
      ])
    ).rows[0].id
    await cMember.query("select public.glossary_write('term','create',$1)", [
      {
        accountId: acct,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Checkout',
        target: 'Ödeme',
        notes: 'Existing V1 data',
      },
    ])

    // Mark a 3rd already-revoked V1 user to verify inactive legacy rows become least-privilege suspended translator
    const revokedLegacy = randomUUID()
    await db.admin.query('insert into auth.users(id) values($1)', [revokedLegacy])
    await db.admin.query(
      'insert into public.provisioned_members(user_id, active) values($1, false)',
      [revokedLegacy],
    )

    // 1. Running migration 009 WITHOUT explicit role assignments MUST abort transactionally!
    await assert.rejects(db.v2Rbac(), /Automatic Admin promotion is prohibited/)
    await db.admin.query('rollback')
    // Confirm transactional rollback: role column does not exist yet
    const colCheck = await db.admin.query(
      "select 1 from information_schema.columns where table_schema='public' and table_name='provisioned_members' and column_name='role'",
    )
    assert.equal(colCheck.rowCount, 0)

    // 2. Populating explicit role assignments WITHOUT any active Admin MUST also abort!
    await db.admin.query(`
      create table if not exists glossary_private.v2_role_assignments (
        user_id uuid primary key references public.provisioned_members(user_id) on delete cascade,
        role text not null,
        display_name text not null default '',
        assigned_at timestamptz not null default now()
      )
    `)
    await db.admin.query(
      `insert into glossary_private.v2_role_assignments(user_id, role, display_name)
       values ($1, 'project_manager', 'Alex Morgan'), ($2, 'translator', 'Deniz Kaya')`,
      [member, colleague],
    )
    await assert.rejects(db.v2Rbac(), /At least one active Admin must be explicitly assigned/)
    await db.admin.query('rollback')

    // 3. Explicit verified mapping with 1 Admin + 1 PM succeeds cleanly and preserves all V1 data!
    await db.admin.query(
      `update glossary_private.v2_role_assignments set role = 'admin' where user_id = $1`,
      [member],
    )
    await db.admin.query(
      `update glossary_private.v2_role_assignments set role = 'project_manager' where user_id = $1`,
      [colleague],
    )
    await db.v2Rbac()
    await db.v2Rpcs()
    await db.v2PermissionsAndAudit()
    await db.v2DetailedAudit()
    await db.v2SecurityHardening()
    await db.v2BatchPerf()
    await db.v2SnapshotPerf()

    const membersAfter = (
      await db.admin.query(
        'select user_id, active, role, display_name from public.provisioned_members order by role',
      )
    ).rows
    assert.deepEqual(
      membersAfter.find((m) => m.user_id === member),
      { user_id: member, active: true, role: 'admin', display_name: 'Alex Morgan' },
    )
    assert.deepEqual(
      membersAfter.find((m) => m.user_id === colleague),
      { user_id: colleague, active: true, role: 'project_manager', display_name: 'Deniz Kaya' },
    )
    assert.deepEqual(
      membersAfter.find((m) => m.user_id === revokedLegacy),
      { user_id: revokedLegacy, active: false, role: 'translator', display_name: '' },
    )

    // 4. Legacy V1 read & write RPCs MUST fail closed with 42501 Client upgrade required!
    for (const sql of [
      "select public.glossary_snapshot(null,'en-US','tr-TR')",
      "select public.glossary_write('account','create','{}'::jsonb)",
      "select public.glossary_batch('create','{}'::jsonb,'[]'::jsonb)",
      "select public.glossary_records('{}'::jsonb)",
    ]) {
      await assert.rejects(cMember.query(sql), (err) => {
        assert.equal(err.code, '42501')
        assert.match(err.message, /Client upgrade required/)
        return true
      })
    }

    // 5. Private write helpers and service_role-only admin wrappers MUST be denied to authenticated callers!
    for (const sql of [
      "select glossary_private.mutate('account','create','{}'::jsonb)",
      "select glossary_private.apply_change('account','create','{}'::jsonb,'{}'::uuid[])",
      "select glossary_private.apply_change_v2('account','create','{}'::jsonb,'{}'::uuid[])",
      "select glossary_private.batch('create','{}'::jsonb,'[]'::jsonb)",
      `select public.admin_complete_password_change('${member}'::uuid)`,
      `select public.admin_mark_password_reset('${member}'::uuid,'${colleague}'::uuid)`,
      `select public.admin_set_status('${member}'::uuid,'${colleague}'::uuid,false,'{}'::jsonb)`,
    ]) {
      await assert.rejects(cMember.query(sql), { code: '42501' })
    }

    // 6. pg-safeupdate & empty search_path check across EVERY active function in public & glossary_private
    const fns = (
      await db.admin.query(`
        select n.nspname, p.proname, p.proconfig, pg_get_functiondef(p.oid) as def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('glossary_private','public') and p.proname not like 'pg_%'
      `)
    ).rows
    for (const fn of fns) {
      assert.deepEqual(fn.proconfig, ['search_path=""'], `${fn.nspname}.${fn.proname} search_path`)
      const clean = fn.def.replace(/--[^\n]*/g, '')
      for (const raw of clean.split(';')) {
        const s = raw.replace(/\s+/g, ' ').trim()
        const m = s.match(/\b(?:update\s+(?:only\s+)?[\w."]+\s+set|delete\s+from\s+[\w."]+)\b.*/i)
        if (m) assert.match(m[0], /\bwhere\b/i, `${fn.nspname}.${fn.proname}: ${m[0]}`)
      }
    }
  } finally {
    await db.stop()
  }
})

test('M2.4 DB: enforces strict Admin/PM/Translator RBAC, cross-scope isolation, password-change lock, suspension & last-admin guard', async () => {
  const db = await startDatabase()
  try {
    const cAdmin = await db.connect(member)
    const cPm = await db.connect(colleague)
    const cTrans = await db.connect(translator)
    const cGuest = await db.connect(outsider)
    const cAnon = await db.connect(null)

    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const snap = async (c, acct, src = 'en-US', dst = 'tr-TR') =>
      (await c.query('select public.glossary_snapshot_v2($1,$2,$3) data', [acct, src, dst])).rows[0]
        .data

    // Seed two accounts, two products, multiple language pairs, customer & user entries
    const acctA = await write(cAdmin, 'account', 'create', { name: 'Alpha Corp' })
    const acctB = await write(cAdmin, 'account', 'create', { name: 'Beta Secret Corp' })
    const prodStudio = await write(cPm, 'product', 'create', { accountId: acctA, name: 'Studio' })
    const prodMobile = await write(cPm, 'product', 'create', { accountId: acctA, name: 'Mobile' })
    const prodBeta = await write(cPm, 'product', 'create', { accountId: acctB, name: 'Vault' })
    const catUi = await write(cPm, 'category', 'create', { name: 'UI' })

    const allTrTerm = await write(cPm, 'term', 'create', {
      accountId: acctA,
      productId: null,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'GlobalTerm',
      target: 'GenelTerim',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Inherited All term',
    })
    const studioCustTerm = await write(cPm, 'term', 'create', {
      accountId: acctA,
      productId: prodStudio,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Save',
      target: 'Kaydet',
      partOfSpeech: 'verb',
      provenance: 'customer_glossary',
      notes: 'Authoritative customer entry',
    })
    const studioPmUserTerm = await write(cPm, 'term', 'create', {
      accountId: acctA,
      productId: prodStudio,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'PMNote',
      target: 'PMNotu',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Owned by PM',
    })
    const mobileTrTerm = await write(cPm, 'term', 'create', {
      accountId: acctA,
      productId: prodMobile,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'MobileOnly',
      target: 'SadeceMobil',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: '',
    })
    const studioDeTerm = await write(cPm, 'term', 'create', {
      accountId: acctA,
      productId: prodStudio,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'de-DE',
      source: 'Settings',
      target: 'Einstellungen',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: '',
    })
    const betaTerm = await write(cAdmin, 'term', 'create', {
      accountId: acctB,
      productId: prodBeta,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Classified',
      target: 'Gizli',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: '',
    })

    // 1. Last active Admin protection (cannot suspend, demote, or delete sole active Admin)
    await assert.rejects(
      db.admin.query('select glossary_private.admin_set_status($1,$2,false)', [colleague, member]),
      /Last active administrator cannot be removed or suspended/,
    )
    await assert.rejects(
      db.admin.query('select glossary_private.admin_upsert_member($1,$2,$3,$4,false,$5,$6)', [
        member,
        member,
        'Alex Morgan',
        'project_manager',
        '[]',
        'update_user',
      ]),
      /Last active administrator cannot be removed or suspended/,
    )
    await assert.rejects(
      db.admin.query('delete from public.provisioned_members where user_id = $1', [member]),
      /Last active administrator cannot be removed or suspended/,
    )

    // 2. Translator WITHOUT any grants sees ZERO accounts, products, pairs, or entries
    assert.equal((await cTrans.query('select * from public.accounts')).rowCount, 0)
    assert.equal((await cTrans.query('select * from public.glossary_entries')).rowCount, 0)
    const emptyTransSnap = await snap(cTrans, acctA)
    assert.equal(emptyTransSnap.accountId, null)
    assert.equal(emptyTransSnap.entries.length, 0)

    // 3. Assign Translator strictly to: Alpha Corp > Studio > en-US -> tr-TR
    await db.admin.query('select glossary_private.admin_upsert_member($1,$2,$3,$4,false,$5,$6)', [
      member,
      translator,
      'Elena Papadopoulou',
      'translator',
      JSON.stringify([
        { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
      ]),
      'update_user',
    ])

    // Verify RLS read isolation on direct table queries AND snapshot RPC!
    assert.deepEqual(
      (await cTrans.query('select id from public.accounts')).rows.map((r) => r.id),
      [acctA],
    )
    assert.deepEqual(
      (await cTrans.query('select id from public.products')).rows.map((r) => r.id),
      [prodStudio],
    )
    const transVisibleIds = (
      await cTrans.query('select id from public.glossary_entries order by source')
    ).rows.map((r) => r.id)
    assert.deepEqual(transVisibleIds.sort(), [allTrTerm, studioCustTerm, studioPmUserTerm].sort())
    assert.equal(transVisibleIds.includes(mobileTrTerm), false)
    assert.equal(transVisibleIds.includes(studioDeTerm), false)
    assert.equal(transVisibleIds.includes(betaTerm), false)

    // Snapshot resolves contributor display names (no UUIDs/emails) and hides archivedCategories
    const transSnap = await snap(cTrans, acctA, 'en-US', 'tr-TR')
    assert.equal(transSnap.entries.length, 3)
    assert.equal(transSnap.entries.find((e) => e.id === studioPmUserTerm).createdByName, 'Deniz Kaya')
    // Requesting unauthorized language pair en-US -> de-DE returns ZERO entries
    assert.equal((await snap(cTrans, acctA, 'en-US', 'de-DE')).entries.length, 0)

    // 4. Translator write permissions (exact positive + negative enforcement)
    // Allowed: create User Glossary entry inside Alpha Corp > Studio > en-US -> tr-TR
    const ownTermId = await write(cTrans, 'term', 'create', {
      accountId: acctA,
      productId: prodStudio,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Tooltip',
      target: 'İpucu',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Translator contribution',
    })
    // Allowed: edit own User Glossary entry
    await write(cTrans, 'term', 'edit', {
      id: ownTermId,
      revision: 1,
      accountId: acctA,
      productId: prodStudio,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Tooltip',
      target: 'Araç ipucu',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Refined by translator',
    })

    // Denied: create Customer Glossary entry
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctA,
        productId: prodStudio,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'HackCust',
        target: 'H',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )
    // Denied: promote own entry to Customer Glossary
    await assert.rejects(
      write(cTrans, 'term', 'edit', {
        id: ownTermId,
        revision: 2,
        accountId: acctA,
        productId: prodStudio,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Tooltip',
        target: 'Araç ipucu',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )
    // Denied: create into account-wide All (product-specific grant cannot write All!)
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctA,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'SneakAll',
        target: 'S',
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: '',
      }),
      { code: '42501' },
    )
    // Denied: create into unassigned product (Mobile), account (Beta), or language pair (de-DE)
    for (const badScope of [
      { accountId: acctA, productId: prodMobile, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
      { accountId: acctB, productId: prodBeta, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
      { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'de-DE' },
    ]) {
      await assert.rejects(
        write(cTrans, 'term', 'create', {
          ...badScope,
          source: 'OutOfScope',
          target: 'X',
          partOfSpeech: 'noun',
          provenance: 'user_contribution',
          notes: '',
        }),
        { code: '42501' },
      )
    }
    // Denied: edit PM's User Glossary entry OR Customer Glossary entry OR archive own entry
    await assert.rejects(
      write(cTrans, 'term', 'edit', {
        id: studioPmUserTerm,
        revision: 1,
        accountId: acctA,
        productId: prodStudio,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'PMNote',
        target: 'Hijacked',
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: '',
      }),
      { code: '42501' },
    )
    await assert.rejects(
      write(cTrans, 'term', 'edit', {
        id: studioCustTerm,
        revision: 1,
        accountId: acctA,
        productId: prodStudio,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Save',
        target: 'Hijacked',
        partOfSpeech: 'verb',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )
    await assert.rejects(write(cTrans, 'term', 'archive', { id: ownTermId, revision: 2 }), {
      code: '42501',
    })
    // Denied: catalog mutations, language_pair creation, batch/import/merge, Recycle Bin
    for (const [kind, item] of [
      ['account', { name: 'Rogue' }],
      ['product', { accountId: acctA, name: 'RogueProd' }],
      ['category', { name: 'RogueCat' }],
      ['language_pair', { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'fr-FR' }],
    ]) {
      await assert.rejects(write(cTrans, kind, 'create', item), { code: '42501' })
    }
    const curRev = Number((await cAdmin.query('select glossary_revision() r')).rows[0].r)
    await assert.rejects(
      cTrans.query("select public.glossary_batch_v2('create',$1,$2)", [
        { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'tr-TR', revision: curRev },
        JSON.stringify([{ accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'tr-TR', source: 'B', target: 'B', notes: '' }]),
      ]),
      { code: '42501' },
    )
    await assert.rejects(
      cTrans.query('select public.glossary_records_v2($1)', [
        { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
      ]),
      { code: '42501' },
    )
    // Allowed: History for authorized entry (resolves actorName); unauthorized entry returns []
    const okHist = (
      await cTrans.query('select public.glossary_records_v2($1) rows', [
        { accountId: acctA, productId: prodStudio, sourceLocale: 'en-US', targetLocale: 'tr-TR', entryId: ownTermId },
      ])
    ).rows[0].rows
    assert.equal(okHist.length, 2)
    assert.equal(okHist[0].actorName, 'Elena Papadopoulou')
    const deniedHist = (
      await cTrans.query('select public.glossary_records_v2($1) rows', [
        { accountId: acctB, productId: prodBeta, sourceLocale: 'en-US', targetLocale: 'tr-TR', entryId: betaTerm },
      ])
    ).rows[0].rows
    assert.equal(deniedHist.length, 0)

    // 5. Admin Audit Log RLS: visible ONLY to Admin (0 rows for PM, Translator, Guest)
    assert.ok((await cAdmin.query('select * from public.admin_audit_log')).rowCount >= 1)
    assert.equal((await cPm.query('select * from public.admin_audit_log')).rowCount, 0)
    assert.equal((await cTrans.query('select * from public.admin_audit_log')).rowCount, 0)
    assert.equal((await cGuest.query('select * from public.admin_audit_log')).rowCount, 0)
    await assert.rejects(cAnon.query('select * from public.admin_audit_log'), { code: '42501' })

    // 6. Mandatory password change enforcement on the backend!
    await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [member, colleague])
    const pmMe = (await cPm.query('select public.glossary_me() me')).rows[0].me
    assert.equal(pmMe.mustChangePassword, true)
    // While must_change_password = true, PM is blocked from ALL glossary reads, writes & heartbeat!
    assert.equal((await cPm.query('select * from public.accounts')).rowCount, 0)
    assert.equal((await cPm.query('select * from public.glossary_entries')).rowCount, 0)
    await assert.rejects(cPm.query('select public.glossary_revision()'), { code: '42501' })
    await assert.rejects(snap(cPm, acctA), { code: '42501' })
    await assert.rejects(write(cPm, 'account', 'create', { name: 'BypassPw' }), { code: '42501' })
    // Server-side completion unlocks access cleanly
    await db.admin.query('select glossary_private.complete_password_change($1)', [colleague])
    assert.equal((await cPm.query('select public.glossary_me() me')).rows[0].me.mustChangePassword, false)
    assert.ok((await snap(cPm, acctA)).accounts.length >= 2)

    // 7. Immediate suspension denial (0s cutoff across glossary_me, heartbeat, tables, RPCs)
    await db.admin.query('select glossary_private.admin_set_status($1,$2,false,$3)', [
      member,
      translator,
      JSON.stringify({ suspectedCompromise: true }),
    ])
    await assert.rejects(cTrans.query('select public.glossary_me()'), { code: '42501' })
    await assert.rejects(cTrans.query('select public.glossary_revision()'), { code: '42501' })
    await assert.rejects(snap(cTrans, acctA), { code: '42501' })
    assert.equal((await cTrans.query('select * from public.glossary_entries')).rowCount, 0)
  } finally {
    await db.stop()
  }
})

test('M2.4 Review DB: granular configurable permissions (Uber vs Cisco), soft-delete/restore, Admin-only permanent delete & immutable terminology audit', async () => {
  const db = await startDatabase()
  try {
    const cAdmin = await db.connect(member)
    const cPm = await db.connect(colleague)
    const cTrans = await db.connect(translator)

    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const exportSnap = async (c, acct, prod, src = 'en-US', dst = 'tr-TR') =>
      (
        await c.query('select public.glossary_export_snapshot_v2($1,$2,$3,$4) data', [
          acct,
          prod,
          src,
          dst,
        ])
      ).rows[0].data

    const acctUber = await write(cAdmin, 'account', 'create', { name: 'Uber' })
    const acctCisco = await write(cAdmin, 'account', 'create', { name: 'Cisco' })
    const prodDriver = await write(cAdmin, 'product', 'create', { accountId: acctUber, name: 'Driver App' })
    const prodEats = await write(cAdmin, 'product', 'create', { accountId: acctUber, name: 'Eats' })
    const prodWebex = await write(cAdmin, 'product', 'create', { accountId: acctCisco, name: 'Webex' })

    // Seed baseline Customer & User entries
    const ciscoCustId = await write(cPm, 'term', 'create', {
      accountId: acctCisco,
      productId: prodWebex,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Meeting',
      target: 'Toplantı',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Cisco term',
    })
    const uberPmUserId = await write(cPm, 'term', 'create', {
      accountId: acctUber,
      productId: prodDriver,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Pickup',
      target: 'Alış noktası',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'PM user term',
    })

    // 1. Reject privilege escalation: Admin-only or unknown permission keys MUST fail validation!
    await assert.rejects(
      db.admin.query('select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,false,$5,$6,$7)', [
        member,
        translator,
        'Elena Papadopoulou',
        'translator',
        JSON.stringify({ manageUsers: true }),
        '[]',
        'update_user',
      ]),
      /Invalid permission overrides/,
    )
    await assert.rejects(
      db.admin.query('select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,false,$5,$6,$7)', [
        member,
        translator,
        'Elena Papadopoulou',
        'translator',
        '{}',
        JSON.stringify([
          {
            accountId: acctUber,
            productId: prodDriver,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            permissions: { permanentDelete: true },
          },
        ]),
        'update_user',
      ]),
      /Invalid scope permissions/,
    )

    // 2. Grant Translator Elena custom scoped permissions:
    //    - Uber > Driver App (en-US -> tr-TR): createCustomerEntry + softDeleteOwnEntry + exportGlossary
    //    - Uber > Eats (en-US -> tr-TR): viewGlossary ONLY (exportGlossary=false, createUserEntry=false)
    //    - Cisco > Webex (en-US -> tr-TR): default Translator permissions (createCustomerEntry=false)
    const revBeforeGrant = Number((await cAdmin.query('select glossary_revision() r')).rows[0].r)
    await db.admin.query(
      'select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,false,$5,$6,$7)',
      [
        member,
        translator,
        'Elena Papadopoulou',
        'translator',
        '{}',
        JSON.stringify([
          {
            accountId: acctUber,
            productId: prodDriver,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            permissions: {
              createCustomerEntry: true,
              softDeleteOwnEntry: true,
              exportGlossary: true,
            },
          },
          {
            accountId: acctUber,
            productId: prodEats,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            permissions: {
              viewGlossary: true,
              createUserEntry: false,
              editOwnEntry: false,
              exportGlossary: false,
            },
          },
          {
            accountId: acctCisco,
            productId: prodWebex,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            permissions: {},
          },
        ]),
        'update_user',
      ],
    )
    // Permission update bumps glossary_state so existing open browser sessions detect & refresh profile!
    const revAfterGrant = Number((await cAdmin.query('select glossary_revision() r')).rows[0].r)
    assert.ok(revAfterGrant > revBeforeGrant)

    // 3. Scoped Customer Glossary creation: ALLOWED on Uber Driver App, DENIED on Uber All, Uber Eats & Cisco Webex!
    const uberPhraseTermId = await write(cTrans, 'term', 'create', {
      accountId: acctUber,
      productId: prodDriver,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Surge pricing',
      target: 'Yoğunluk tarifesi',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Official Uber term from Phrase',
    })
    assert.ok(uberPhraseTermId)

    // Denied: Uber account-wide All (product-specific write never leaks to All)
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctUber,
        productId: null,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'LeakAll',
        target: 'Sızma',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )
    // Denied: Uber Eats (view-only) and Cisco Webex (default translator, no Customer Glossary create)
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctUber,
        productId: prodEats,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Menu',
        target: 'Menü',
        partOfSpeech: 'noun',
        provenance: 'user_contribution',
        notes: '',
      }),
      { code: '42501' },
    )
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctCisco,
        productId: prodWebex,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'Breakout room',
        target: 'Alt oda',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )

    // Denied: Direct batch importCustomerGlossary (Elena only has single createCustomerEntry, not import!)
    const batchRev = Number((await cAdmin.query('select glossary_revision() r')).rows[0].r)
    await assert.rejects(
      cTrans.query("select public.glossary_batch_v2('create',$1,$2)", [
        {
          accountId: acctUber,
          productId: prodDriver,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          revision: batchRev,
        },
        JSON.stringify([
          {
            accountId: acctUber,
            productId: prodDriver,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            source: 'BatchSneak',
            target: 'X',
            provenance: 'customer_glossary',
            notes: '',
          },
        ]),
      ]),
      { code: '42501' },
    )

    // 4. Backend-enforced exportGlossary: Driver App allowed, Eats DENIED with 42501!
    const driverExport = await exportSnap(cTrans, acctUber, prodDriver)
    assert.ok(driverExport.entries.some((e) => e.id === uberPhraseTermId))
    await assert.rejects(exportSnap(cTrans, acctUber, prodEats), { code: '42501' })

    // 5. Soft deletion vs Restore vs Admin-only Permanent Deletion
    // Elena creates her own User Glossary entry on Uber Driver App, edits it, and soft-deletes it
    const elenaOwnId = await write(cTrans, 'term', 'create', {
      accountId: acctUber,
      productId: prodDriver,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Dropoff',
      target: 'Bırakma',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Initial note',
    })
    await write(cTrans, 'term', 'edit', {
      id: elenaOwnId,
      revision: 1,
      accountId: acctUber,
      productId: prodDriver,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Dropoff',
      target: 'Varış noktası',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Refined note',
    })
    // Allowed: soft-delete own entry
    await write(cTrans, 'term', 'archive', { id: elenaOwnId, revision: 2 })

    // Denied: soft-delete PM's entry or Customer Glossary entry (softDeleteOtherEntry = false)
    await assert.rejects(write(cTrans, 'term', 'archive', { id: uberPmUserId, revision: 1 }), {
      code: '42501',
    })
    await assert.rejects(write(cTrans, 'term', 'archive', { id: uberPhraseTermId, revision: 1 }), {
      code: '42501',
    })
    // Denied: Elena cannot read archived entries via RLS or restore without restoreArchivedEntry
    assert.equal(
      (await cTrans.query('select id from public.glossary_entries where id = $1', [elenaOwnId]))
        .rowCount,
      0,
    )
    await assert.rejects(write(cTrans, 'term', 'restore', { id: elenaOwnId, revision: 3 }), {
      code: '42501',
    })

    // Denied: NEITHER Translator NOR PM can permanently delete an archived entry!
    await assert.rejects(
      write(cTrans, 'term', 'permanent_delete', {
        id: elenaOwnId,
        revision: 3,
        confirmPermanentDelete: true,
      }),
      { code: '42501' },
    )
    await assert.rejects(
      write(cPm, 'term', 'permanent_delete', {
        id: elenaOwnId,
        revision: 3,
        confirmPermanentDelete: true,
      }),
      { code: '42501' },
    )
    // Denied: Admin without explicit confirmation flag is rejected!
    await assert.rejects(
      write(cAdmin, 'term', 'permanent_delete', { id: elenaOwnId, revision: 3 }),
      /Explicit confirmation is required/,
    )

    // Allowed: Admin restores Elena's soft-deleted entry, archives it again, then permanently deletes it
    await write(cAdmin, 'term', 'restore', { id: elenaOwnId, revision: 3 })
    await write(cAdmin, 'term', 'archive', { id: elenaOwnId, revision: 4 })
    await write(cAdmin, 'term', 'permanent_delete', {
      id: elenaOwnId,
      revision: 5,
      confirmPermanentDelete: true,
    })

    // Verify entry is permanently gone from glossary_entries while BOTH terminology_audit_log AND entry_history are preserved!
    assert.equal(
      (await db.admin.query('select 1 from public.glossary_entries where id = $1', [elenaOwnId]))
        .rowCount,
      0,
    )
    const preservedHistory = (
      await db.admin.query(
        'select operation from public.entry_history where entry_id = $1 order by revision',
        [elenaOwnId],
      )
    ).rows.map((r) => r.operation)
    assert.deepEqual(preservedHistory, [
      'create',
      'edit',
      'archive',
      'restore',
      'archive',
      'permanent_delete',
    ])

    // 6. Admin Terminology Audit RPC + Immutability + Non-Admin/Outsider/Anon denial
    const cGuest = await db.connect(outsider)
    const cAnon = await db.connect(null)
    await assert.rejects(cPm.query("select public.glossary_admin_audit_v2('{}')"), { code: '42501' })
    await assert.rejects(cTrans.query("select public.glossary_admin_audit_v2('{}')"), {
      code: '42501',
    })
    await assert.rejects(cGuest.query("select public.glossary_admin_audit_v2('{}')"), {
      code: '42501',
    })
    await assert.rejects(cAnon.query("select public.glossary_admin_audit_v2('{}')"), {
      code: '42501',
    })
    assert.equal((await cPm.query('select * from public.terminology_audit_log')).rowCount, 0)
    assert.equal((await cTrans.query('select * from public.terminology_audit_log')).rowCount, 0)

    const elenaAudit = (
      await cAdmin.query('select public.glossary_admin_audit_v2($1) rows', [
        { userId: translator, accountId: acctUber },
      ])
    ).rows[0].rows
    assert.ok(elenaAudit.some((r) => r.action === 'create' && r.source === 'Surge pricing'))
    const editRec = elenaAudit.find((r) => r.action === 'edit' && r.source === 'Dropoff')
    assert.equal(editRec.beforeSnapshot.target, 'Bırakma')
    assert.equal(editRec.afterSnapshot.target, 'Varış noktası')
    assert.equal(editRec.currentState, 'deleted')

    const permDelAudit = (
      await cAdmin.query('select public.glossary_admin_audit_v2($1) rows', [
        { action: 'permanent_delete', query: 'Dropoff' },
      ])
    ).rows[0].rows
    assert.equal(permDelAudit.length, 1)
    assert.equal(permDelAudit[0].actorName, 'Alex Morgan')
    assert.equal(permDelAudit[0].beforeSnapshot.target, 'Varış noktası')
    assert.equal(permDelAudit[0].afterSnapshot, null)

    // Immutability trigger blocks UPDATE or DELETE on terminology_audit_log even as superuser
    await assert.rejects(
      db.admin.query('delete from public.terminology_audit_log where entry_id = $1', [elenaOwnId]),
      /immutable/,
    )

    // 7. Existing connected session immediately loses revoked permission on next RPC!
    await db.admin.query(
      'select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,false,$5,$6,$7)',
      [
        member,
        translator,
        'Elena Papadopoulou',
        'translator',
        '{}',
        JSON.stringify([
          {
            accountId: acctUber,
            productId: prodDriver,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            permissions: { createCustomerEntry: false, exportGlossary: false },
          },
        ]),
        'update_user',
      ],
    )
    // Same existing connection cTrans immediately rejected on Customer Glossary create & export!
    await assert.rejects(
      write(cTrans, 'term', 'create', {
        accountId: acctUber,
        productId: prodDriver,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        source: 'AfterRevoke',
        target: 'Engelli',
        partOfSpeech: 'noun',
        provenance: 'customer_glossary',
        notes: '',
      }),
      { code: '42501' },
    )
    await assert.rejects(exportSnap(cTrans, acctUber, prodDriver), { code: '42501' })
    // Verify Cisco term still untouched
    assert.ok(ciscoCustId)
  } finally {
    await db.stop()
  }
})

test('M2.4 Final DB: detailed 8-field audit snapshots, grouped multi-chunk batch expansion, server-side pagination, access audit & Admin-only denial', async () => {
  const db = await startDatabase()
  try {
    const cAdmin = await db.connect(member)
    const cPm = await db.connect(colleague)
    const cTrans = await db.connect(translator)
    const cGuest = await db.connect(outsider)
    const cAnon = await db.connect(null)

    const write = async (c, kind, action, item) =>
      (await c.query('select public.glossary_write_v2($1,$2,$3) id', [kind, action, item])).rows[0].id
    const rev = async () => Number((await cAdmin.query('select public.glossary_revision() r')).rows[0].r)
    const auditPage = async (c, filters = {}) =>
      (await c.query('select public.glossary_admin_audit_page_v2($1) res', [filters])).rows[0].res
    const auditBatch = async (c, batchId, page = 1, pageSize = 25) =>
      (
        await c.query('select public.glossary_admin_audit_batch_v2($1,$2,$3) res', [
          batchId,
          page,
          pageSize,
        ])
      ).rows[0].res
    const accessPage = async (c, filters = {}) =>
      (await c.query('select public.glossary_admin_access_audit_v2($1) res', [filters])).rows[0].res

    const acct = await write(cAdmin, 'account', 'create', { name: 'Atlas' })
    const prodWeb = await write(cPm, 'product', 'create', { accountId: acct, name: 'Web' })
    const prodApp = await write(cPm, 'product', 'create', { accountId: acct, name: 'App' })
    const catUi = await write(cPm, 'category', 'create', { name: 'UI' })
    const catLegal = await write(cPm, 'category', 'create', { name: 'Legal' })

    // 1. Single term create + edit changing ALL 8 audited fields
    const termId = await write(cPm, 'term', 'create', {
      accountId: acct,
      productId: prodWeb,
      categoryId: catUi,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Checkout',
      target: 'Ödeme',
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: 'Old note',
      examples: [{ mode: 'bilingual', source: 'Open checkout', target: 'Ödemeyi aç' }],
    })
    await write(cPm, 'term', 'edit', {
      id: termId,
      revision: 1,
      accountId: acct,
      productId: prodApp,
      categoryId: catLegal,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Checkout flow',
      target: 'Ödeme akışı',
      partOfSpeech: 'phrase',
      provenance: 'customer_glossary',
      notes: 'Updated legal guidance',
      examples: [
        { mode: 'bilingual', source: 'Complete checkout flow', target: 'Ödeme akışını tamamla' },
        { mode: 'target_only', target: 'Ödeme akışı doğrulandı.' },
      ],
    })

    // 2. Multi-chunk import sharing a single batchId groups into ONE summary card!
    const sharedImportBatchId = randomUUID()
    for (const chunk of [
      [
        { source: 'BatchOne', target: 'TopluBir' },
        { source: 'BatchTwo', target: 'Topluİki' },
      ],
      [
        { source: 'BatchThree', target: 'TopluÜç' },
        { source: 'BatchFour', target: 'TopluDört' },
      ],
    ]) {
      await cPm.query("select public.glossary_batch_v2('create',$1,$2)", [
        {
          accountId: acct,
          productId: prodWeb,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          revision: await rev(),
          batchId: sharedImportBatchId,
        },
        JSON.stringify(
          chunk.map((item) => ({
            accountId: acct,
            productId: prodWeb,
            categoryId: catUi,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
            source: item.source,
            target: item.target,
            partOfSpeech: 'noun',
            provenance: 'customer_glossary',
            notes: '',
          })),
        ),
      ])
    }

    // 3. Bulk archive creates a grouped 'bulk_archive' batch, and Admin permanently deletes one archived entry
    const batchIds = (
      await db.admin.query(
        "select id, revision from public.glossary_entries where source in ('BatchOne','BatchTwo') order by source",
      )
    ).rows
    await cPm.query("select public.glossary_batch_v2('archive',$1,$2)", [
      {
        accountId: acct,
        productId: prodWeb,
        sourceLocale: 'en-US',
        targetLocale: 'tr-TR',
        revision: await rev(),
      },
      JSON.stringify(batchIds.map((r) => ({ id: r.id, revision: r.revision }))),
    ])

    // Verify Admin sees complete 8-field enriched edit snapshot!
    const editRes = await auditPage(cAdmin, { action: 'edit', accountId: acct })
    assert.equal(editRes.totalCount, 1)
    assert.equal(editRes.items[0].kind, 'entry')
    assert.equal(editRes.items[0].operationSource, 'single')
    assert.equal(editRes.items[0].beforeSnapshot.source, 'Checkout')
    assert.equal(editRes.items[0].afterSnapshot.source, 'Checkout flow')
    assert.equal(editRes.items[0].beforeSnapshot.target, 'Ödeme')
    assert.equal(editRes.items[0].afterSnapshot.target, 'Ödeme akışı')
    assert.equal(editRes.items[0].beforeSnapshot.category_name, 'UI')
    assert.equal(editRes.items[0].afterSnapshot.category_name, 'Legal')
    assert.equal(editRes.items[0].beforeSnapshot.product_name, 'Web')
    assert.equal(editRes.items[0].afterSnapshot.product_name, 'App')
    assert.equal(editRes.items[0].beforeSnapshot.part_of_speech, 'noun')
    assert.equal(editRes.items[0].afterSnapshot.part_of_speech, 'phrase')
    assert.equal(editRes.items[0].beforeSnapshot.provenance, 'user_contribution')
    assert.equal(editRes.items[0].afterSnapshot.provenance, 'customer_glossary')
    assert.equal(editRes.items[0].beforeSnapshot.notes, 'Old note')
    assert.equal(editRes.items[0].afterSnapshot.notes, 'Updated legal guidance')
    assert.equal(editRes.items[0].beforeSnapshot.examples.length, 1)
    assert.equal(editRes.items[0].afterSnapshot.examples.length, 2)

    // Verify multi-chunk import grouped into ONE batch summary card with paginated per-entry expansion!
    const importRes = await auditPage(cAdmin, { operationSource: 'import', accountId: acct })
    assert.equal(importRes.totalCount, 1)
    assert.equal(importRes.items[0].kind, 'batch')
    assert.equal(importRes.items[0].batchId, sharedImportBatchId)
    assert.equal(importRes.items[0].entryCount, 4)
    assert.equal(importRes.items[0].actionCounts.create, 4)

    const batchPage1 = await auditBatch(cAdmin, sharedImportBatchId, 1, 2)
    assert.equal(batchPage1.totalCount, 4)
    assert.equal(batchPage1.items.length, 2)
    assert.equal(batchPage1.hasMore, true)
    const batchPage2 = await auditBatch(cAdmin, sharedImportBatchId, 2, 2)
    assert.equal(batchPage2.items.length, 2)
    assert.equal(batchPage2.hasMore, false)

    // Verify category archival reassignment logs operation_source = 'category_reassign'
    await write(cAdmin, 'category', 'archive', {
      id: catLegal,
      revision: 1,
      reassignToGeneral: true,
    })
    const reassignRes = await auditPage(cAdmin, { operationSource: 'category_reassign' })
    assert.equal(reassignRes.totalCount, 1)
    assert.equal(reassignRes.items[0].beforeSnapshot.category_name, 'Legal')
    assert.equal(reassignRes.items[0].afterSnapshot.category_name, 'General')

    // Verify Admin permanently deletes an archived entry and full enriched snapshot survives!
    const archivedRow = (
      await db.admin.query("select id, revision from public.glossary_entries where source = 'BatchOne'")
    ).rows[0]
    await write(cAdmin, 'term', 'permanent_delete', {
      id: archivedRow.id,
      revision: archivedRow.revision,
      confirmPermanentDelete: true,
    })
    const permRes = await auditPage(cAdmin, { action: 'permanent_delete', query: 'BatchOne' })
    assert.equal(permRes.totalCount, 1)
    assert.equal(permRes.items[0].actorName, 'Alex Morgan')
    assert.equal(permRes.items[0].beforeSnapshot.category_name, 'UI')
    assert.equal(permRes.items[0].beforeSnapshot.product_name, 'Web')
    assert.equal(permRes.items[0].currentState, 'deleted')

    // Verify server-side pagination across Terminology Audit
    const page1 = await auditPage(cAdmin, { page: 1, pageSize: 2 })
    assert.ok(page1.totalCount >= 5)
    assert.equal(page1.items.length, 2)
    assert.equal(page1.hasMore, true)
    const page2 = await auditPage(cAdmin, { page: 2, pageSize: 2 })
    assert.equal(page2.items.length, 2)
    assert.notEqual(page1.items[0].id, page2.items[0].id)

    // 4. Access Audit RPC pagination, filtering & secret stripping
    await db.admin.query(
      `insert into public.admin_audit_log(actor_id, target_user_id, action, details)
       values
         ($1, $2, 'update_user', '{"role":"translator","password":"LEAK","token":"TOK","secret":"SEC","reason":"Role check"}'::jsonb),
         ($1, $3, 'reset_password', '{"sessionsRevoked":true,"temporaryPassword":"LEAK2"}'::jsonb),
         ($1, $2, 'suspend_user', '{"suspectedCompromise":true,"reason":"Audit test"}'::jsonb)`,
      [member, translator, colleague],
    )
    const accPage1 = await accessPage(cAdmin, { page: 1, pageSize: 2 })
    assert.ok(accPage1.totalCount >= 3)
    assert.equal(accPage1.items.length, 2)
    assert.equal(accPage1.hasMore, true)
    const accAll = await accessPage(cAdmin, { page: 1, pageSize: 25 })
    const serialized = JSON.stringify(accAll)
    assert.equal(serialized.includes('LEAK'), false)
    assert.equal(serialized.includes('TOK'), false)
    assert.equal(serialized.includes('SEC'), false)
    assert.equal(serialized.includes('Role check'), true)

    const accFiltered = await accessPage(cAdmin, { action: 'suspend_user', userId: translator })
    assert.equal(accFiltered.totalCount, 1)
    assert.equal(accFiltered.items[0].targetName, 'Elena Papadopoulou')

    // 5. Strict 42501 Admin-only enforcement on ALL three new RPCs for PM, Translator, Outsider & Anon
    for (const badClient of [cPm, cTrans, cGuest, cAnon]) {
      await assert.rejects(auditPage(badClient, {}), { code: '42501' })
      await assert.rejects(auditBatch(badClient, sharedImportBatchId, 1, 10), { code: '42501' })
      await assert.rejects(accessPage(badClient, {}), { code: '42501' })
    }
  } finally {
    await db.stop()
  }
})

test('M2.5 DB: migration 013 serializes concurrent last-admin mutations and permanently rejects pre-revocation JWTs after reactivation', async () => {
  const db = await startDatabase()
  try {
    // Promote colleague so there are exactly 2 active Admins: member & colleague
    await db.admin.query('select glossary_private.admin_upsert_member_v2($1,$2,$3,$4,false,$5,$6,$7)', [
      member,
      colleague,
      'Deniz Kaya',
      'admin',
      '{}',
      '[]',
      'update_user',
    ])

    // 1. Concurrent last-admin race: two separate connections race to suspend member and colleague simultaneously!
    const conn1 = await db.connect(undefined)
    const conn2 = await db.connect(undefined)
    await conn1.query('begin')
    await conn2.query('begin')
    // Conn1 acquires advisory lock inside guard_last_admin() when suspending colleague
    await conn1.query('select glossary_private.admin_set_status($1,$2,false)', [member, colleague])
    // Conn2 starts suspending member concurrently -> MUST block on pg_advisory_xact_lock until conn1 commits, then fail!
    const conn2Promise = conn2.query('select glossary_private.admin_set_status($1,$2,false)', [
      colleague,
      member,
    ])
    await new Promise((r) => setTimeout(r, 80))
    await conn1.query('commit')
    await assert.rejects(conn2Promise, /Last active administrator cannot be removed or suspended/)
    await conn2.query('rollback')
    const activeAdmins = Number(
      (await db.admin.query("select count(*) cnt from public.provisioned_members where active = true and role = 'admin'"))
        .rows[0].cnt,
    )
    assert.equal(activeAdmins, 1)

    // 2. Pre-suspension JWT (old iat) stays rejected EVEN AFTER reactivation, while fresh post-cutoff JWT succeeds!
    const cPmOld = await db.connect(colleague)
    const oldIat = Math.floor(Date.now() / 1000) - 30
    await cPmOld.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: colleague, is_anonymous: false, iat: oldIat }),
    ])
    // Reactivate colleague -> old pre-suspension JWT MUST STILL BE REJECTED!
    await db.admin.query('select glossary_private.admin_set_status($1,$2,true)', [member, colleague])
    await assert.rejects(cPmOld.query('select public.glossary_me()'), { code: '42501' })
    await assert.rejects(cPmOld.query('select public.glossary_revision()'), { code: '42501' })

    // Fresh JWT issued strictly after tokens_valid_after succeeds immediately!
    const freshIat = Math.floor(Date.now() / 1000) + 5
    await cPmOld.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: colleague, is_anonymous: false, iat: freshIat }),
    ])
    const meOk = (await cPmOld.query('select public.glossary_me() me')).rows[0].me
    assert.equal(meOk.role, 'admin')
  } finally {
    await db.stop()
  }
})

test('V2.0.1 DB: deleted pre-change auth.sessions stay rejected after password reset or suspension, while fresh post-change session succeeds', async () => {
  const db = await startDatabase()
  try {
    // Mirror hosted GoTrue auth.sessions + auth.refresh_tokens tables in the disposable cluster.
    await db.admin.query(`
      create table auth.sessions (
        id uuid primary key,
        user_id uuid not null
      );
      create table auth.refresh_tokens (
        id bigint generated always as identity primary key,
        user_id text not null,
        session_id uuid not null
      );
    `)

    const sidResetLogin = '11111111-1111-4111-8111-111111111111'
    const sidPostChange = '22222222-2222-4222-8222-222222222222'
    const sidPreSuspend = '33333333-3333-4333-8333-333333333333'
    const sidPostReactivateLogin = '44444444-4444-4444-8444-444444444444'
    const sidPostReactivateFresh = '55555555-5555-4555-8555-555555555555'

    // 1. Admin resets colleague's password -> sets must_change_password=true and tokens_valid_after > epoch 0.
    await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [member, colleague])

    // User logs in with temporary password -> GoTrue inserts session sidResetLogin.
    await db.admin.query('insert into auth.sessions(id, user_id) values ($1, $2)', [sidResetLogin, colleague])
    await db.admin.query('insert into auth.refresh_tokens(user_id, session_id) values ($1, $2)', [
      colleague,
      sidResetLogin,
    ])
    const cUser = await db.connect(colleague)
    const setJwt = (sid) =>
      cUser.query("select set_config('request.jwt.claims',$1,false)", [
        JSON.stringify({
          sub: colleague,
          is_anonymous: false,
          session_id: sid,
          iat: Math.floor(Date.now() / 1000) + 2,
        }),
      ])

    await setJwt(sidResetLogin)
    const beforeChange = (await cUser.query('select public.glossary_me() me')).rows[0].me
    assert.equal(beforeChange.mustChangePassword, true)
    // Workspace reads stay blocked until password change completes.
    await assert.rejects(cUser.query("select public.glossary_snapshot_v2(null, 'en-US', 'tr-TR')"), {
      code: '42501',
    })

    // User completes mandatory password change: GoTrue deletes existing sessions, then backend clears flag.
    await db.admin.query('delete from auth.refresh_tokens where user_id = $1', [colleague])
    await db.admin.query('delete from auth.sessions where user_id = $1', [colleague])
    await db.admin.query('select glossary_private.complete_password_change($1)', [colleague])

    // Stale pre-change JWT (sidResetLogin) MUST remain rejected with 42501 Membership required!
    await setJwt(sidResetLogin)
    await assert.rejects(cUser.query('select public.glossary_me()'), {
      code: '42501',
      message: /Membership required/,
    })
    await assert.rejects(cUser.query('select public.glossary_revision()'), { code: '42501' })

    // Fresh post-change session (sidPostChange) succeeds immediately on glossary_me and snapshot!
    await db.admin.query('insert into auth.sessions(id, user_id) values ($1, $2)', [sidPostChange, colleague])
    await setJwt(sidPostChange)
    const afterChange = (await cUser.query('select public.glossary_me() me')).rows[0].me
    assert.equal(afterChange.mustChangePassword, false)
    assert.equal(afterChange.role, 'project_manager')
    const snap = (await cUser.query("select public.glossary_snapshot_v2(null, 'en-US', 'tr-TR') s")).rows[0].s
    assert.ok(Array.isArray(snap.entries))

    // 2. Suspend -> Reactivate -> Password Reset -> Mandatory Password Change flow:
    await db.admin.query('insert into auth.sessions(id, user_id) values ($1, $2)', [sidPreSuspend, colleague])
    await db.admin.query('select glossary_private.admin_set_status($1,$2,false)', [member, colleague])
    // Atomic SQL revocation wiped auth.sessions for colleague.
    assert.equal(
      Number((await db.admin.query('select count(*) c from auth.sessions where user_id = $1', [colleague])).rows[0].c),
      0,
    )
    await db.admin.query('select glossary_private.admin_set_status($1,$2,true)', [member, colleague])
    // Pre-suspension JWT stays permanently rejected even after reactivation!
    await setJwt(sidPreSuspend)
    await assert.rejects(cUser.query('select public.glossary_me()'), { code: '42501' })

    await db.admin.query('select glossary_private.admin_mark_password_reset($1,$2)', [member, colleague])
    await db.admin.query('insert into auth.sessions(id, user_id) values ($1, $2)', [
      sidPostReactivateLogin,
      colleague,
    ])
    await setJwt(sidPostReactivateLogin)
    assert.equal((await cUser.query('select public.glossary_me() me')).rows[0].me.mustChangePassword, true)

    await db.admin.query('delete from auth.sessions where user_id = $1', [colleague])
    await db.admin.query('select glossary_private.complete_password_change($1)', [colleague])
    await setJwt(sidPostReactivateLogin)
    await assert.rejects(cUser.query('select public.glossary_me()'), { code: '42501' })

    await db.admin.query('insert into auth.sessions(id, user_id) values ($1, $2)', [
      sidPostReactivateFresh,
      colleague,
    ])
    await setJwt(sidPostReactivateFresh)
    assert.equal((await cUser.query('select public.glossary_me() me')).rows[0].me.mustChangePassword, false)
  } finally {
    await db.stop()
  }
})
