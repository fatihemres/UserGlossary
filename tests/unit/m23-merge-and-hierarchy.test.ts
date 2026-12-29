import { describe, expect, it } from 'vitest'
import { AuthUnavailableError, explain, StaleSessionError } from '../../src/api'
import {
  planCustomerMerge,
  type AmbiguousResolution,
} from '../../src/domain/customerMerge'
import {
  computeCreateConflicts,
  computeMergeConflicts,
  hasUnapprovedConflicts,
  planMergeBatches,
  reconcileRemainingMergeItems,
  reconcileRemainingTerms,
  resolveMergeItemCategories,
  runChunkedImport,
  runChunkedMerge,
  toConflictMap,
} from '../../src/domain/importBatch'
import {
  availableLanguagePairs,
  DEFAULT_CATEGORY_ID,
  RECOMMENDED_LANGUAGE_PAIRS,
  type Entry,
  type Snapshot,
} from '../../src/domain/model'
import { mapping, preview } from '../../src/domain/preview'
import { parseDelimited } from '../../src/formats/text'
import type { Scope } from '../../src/domain/glossary'

const acctId = '11111111-1111-4111-8111-111111111111'
const studioId = '22222222-2222-4222-8222-222222222222'
const mobileId = '22222222-2222-4222-8222-222222222223'
const catUiId = '33333333-3333-4333-8333-333333333333'
const catArchivedId = '33333333-3333-4333-8333-333333333339'

const scope: Scope = {
  accountId: acctId,
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}

const existingEntries: Entry[] = [
  {
    ...scope,
    id: 'e-cust-save-v',
    revision: 2,
    productId: studioId,
    categoryId: catUiId,
    source: 'Save',
    target: 'Kaydet',
    partOfSpeech: 'verb',
    provenance: 'customer_glossary',
    examples: [{ mode: 'bilingual', source: 'Save file.', target: 'Dosyayı kaydet.' }],
    notes: 'Primary CTA verb',
    createdBy: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    createdAt: '2026-12-20T10:00:00Z',
  },
  {
    ...scope,
    id: 'e-cust-save-n',
    revision: 1,
    productId: studioId,
    categoryId: DEFAULT_CATEGORY_ID,
    source: 'Save',
    target: 'Kayıt',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [],
    notes: 'Noun homograph',
  },
  {
    ...scope,
    id: 'e-cust-single',
    revision: 3,
    productId: null,
    categoryId: catUiId,
    source: 'Billing cycle',
    target: 'Fatura dönemi',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [{ mode: 'target_only', target: 'Mevcut fatura dönemi sonunda.' }],
    notes: 'Existing guidance to preserve',
  },
  {
    ...scope,
    id: 'e-cust-unchanged',
    revision: 1,
    productId: null,
    categoryId: DEFAULT_CATEGORY_ID,
    source: 'API',
    target: 'API',
    partOfSpeech: 'abbreviation',
    provenance: 'customer_glossary',
    examples: [],
    notes: 'Do not translate',
  },
  {
    ...scope,
    id: 'e-user-deploy',
    revision: 1,
    productId: studioId,
    categoryId: catUiId,
    source: 'Deploy',
    target: 'Dağıt',
    partOfSpeech: 'verb',
    provenance: 'user_contribution',
    examples: [],
    notes: 'User glossary term',
  },
  {
    ...scope,
    id: 'e-cust-ctx-1',
    revision: 1,
    productId: null,
    categoryId: DEFAULT_CATEGORY_ID,
    source: 'Call',
    target: 'Arama',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [],
    notes: '',
  },
  {
    ...scope,
    id: 'e-cust-ctx-2',
    revision: 1,
    productId: null,
    categoryId: DEFAULT_CATEGORY_ID,
    source: 'Call',
    target: 'Çağrı',
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [],
    notes: 'Support center',
  },
]

const snapshot: Snapshot = {
  accountId: acctId,
  accounts: [{ id: acctId, name: 'Acme', notes: '', revision: 1 }],
  products: [
    { id: studioId, name: 'Studio', notes: '', revision: 1 },
    { id: mobileId, name: 'Mobile', notes: '', revision: 1 },
  ],
  categories: [
    { id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 },
    { id: catUiId, name: 'UI & Navigation', notes: '', isDefault: false, revision: 1 },
  ],
  archivedCategories: [{ id: catArchivedId, name: 'Legacy Hardware' }],
  languagePairs: [
    { accountId: acctId, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
    { accountId: acctId, productId: studioId, sourceLocale: 'en-US', targetLocale: 'de-DE' },
    { accountId: acctId, productId: studioId, sourceLocale: 'en-US', targetLocale: 'el-GR' },
    { accountId: acctId, productId: mobileId, sourceLocale: 'en-US', targetLocale: 'ar-SA' },
  ],
  entries: existingEntries,
  revision: 20,
  changedAt: '2026-12-23T09:00:00Z',
}

describe('M2.3 Customer Glossary Merge, Automatic Categories & Language Pair Hierarchy', () => {
  it('updates unambiguous customer entries while preserving omitted metadata, leaves unchanged untouched, and blocks User Glossary overwrites', () => {
    const raw =
      'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\n' +
      // 1. Partial metadata update: omits Category/POS/Notes/Examples -> preserves existing UI & Navigation, noun, example, notes!
      'Billing cycle\tFaturalama dönemi\tAll\t\t\t\n' +
      // 2. Identical existing customer entry -> Unchanged (zero write)
      'API\tAPI\tAll\tGeneral\tAbbreviation\tDo not translate\n' +
      // 3. New customer entry with new category (normalized duplicate at row 4)
      'Zero trust\tSıfır güven\tStudio\tCloud Security\tNoun\tNew term\n' +
      'Audit trail\tDenetim izi\tStudio\t  cloud security \tNoun\tShares new category\n' +
      // 4. Existing normalized active category reused (not proposed as new)
      'Sidebar\tKenar çubuğu\tStudio\t  ui & navigation \tNoun\tReuses active category\n' +
      // 5. Archived category -> Invalid (never silently reactivated)
      'Modem\tModem\tAll\tlegacy hardware\tNoun\tArchived cat\n' +
      // 6. Invalid missing target with bogus category -> Invalid AND category NOT proposed
      'BrokenTerm\t\tAll\tGhostCategory\tNoun\tMissing target\n' +
      // 7. Exact match against User Glossary entry -> Invalid (never overwrites User Glossary!)
      'Deploy\tDağıt\tStudio\tUI & Navigation\tVerb\tUser glossary term\n' +
      // 8. Homograph Save without POS -> Ambiguous (Conflict, never blind match by source alone!)
      'Save\tKaydetmek\tStudio\t\t\t\n' +
      // 9. Multiple contextual alternatives Call without matching note -> Ambiguous
      'Call\tTelefon görüşmesi\tAll\t\tNoun\t'

    const grid = parseDelimited(raw, '\t', true, 'txt')
    const map = mapping(grid, scope)
    const cands = preview(grid, map, snapshot, scope, {
      allowNewCategories: true,
      defaultProvenance: 'customer_glossary',
      preserveFileProvenance: false,
    })
    const plan = planCustomerMerge(cands, snapshot)

    expect(plan.counts).toMatchObject({
      added: 3, // Zero trust, Audit trail, Sidebar
      updated: 1, // Billing cycle
      unchanged: 1, // API
      ambiguous: 2, // Save (no POS), Call (multi-context)
      invalid: 3, // Archived cat, Missing target, User Glossary Deploy
    })
    expect(plan.hasUnresolvedAmbiguous).toBe(true)

    // Billing cycle preserves existing categoryId, partOfSpeech, examples, and notes!
    const billingRow = plan.rows[0]
    expect(billingRow.status).toBe('updated')
    expect(billingRow.term.categoryId).toBe(catUiId)
    expect(billingRow.term.partOfSpeech).toBe('noun')
    expect(billingRow.term.examples).toEqual(existingEntries[2].examples)
    expect(billingRow.term.notes).toBe('Existing guidance to preserve')
    expect(billingRow.changes).toEqual([
      { field: 'Target', before: 'Fatura dönemi', after: 'Faturalama dönemi' },
    ])

    // Unchanged API produces zero diff and is excluded from commitItems
    expect(plan.rows[1].status).toBe('unchanged')
    expect(plan.commitItems.some((i) => i.term.source === 'API')).toBe(false)

    // Proposed categories: ONLY "Cloud Security" (count 2); NOT "UI & Navigation", NOT "Legacy Hardware", NOT "GhostCategory"!
    expect(plan.proposedCategories).toEqual([
      { key: 'cloud security', name: 'Cloud Security', count: 2 },
    ])

    // Archived category row explicitly rejected
    expect(plan.rows[5].status).toBe('invalid')
    expect(plan.rows[5].error).toContain('archived')
    // User Glossary protection
    expect(plan.rows[7].status).toBe('invalid')
    expect(plan.rows[7].error).toContain('User Glossary')
    // Ambiguous matches expose ONLY Customer Glossary candidates
    expect(plan.rows[8].status).toBe('ambiguous')
    expect(plan.rows[8].ambiguousCandidates?.map((e) => e.id)).toEqual([
      'e-cust-save-v',
      'e-cust-save-n',
    ])

    // Explicit resolution: resolve Save -> update Verb, Call -> skip
    const resolutions: Record<number, AmbiguousResolution> = {
      8: { action: 'update', entryId: 'e-cust-save-v' },
      9: { action: 'skip' },
    }
    const resolved = planCustomerMerge(cands, snapshot, resolutions)
    expect(resolved.hasUnresolvedAmbiguous).toBe(false)
    expect(resolved.counts.updated).toBe(2)
    expect(resolved.counts.skipped).toBe(1)
    expect(resolved.rows[8].status).toBe('updated')
    expect(resolved.rows[8].term.partOfSpeech).toBe('verb')
    expect(resolved.rows[8].term.examples).toEqual(existingEntries[0].examples)
    expect(resolved.rows[8].changes).toEqual([
      { field: 'Target', before: 'Kaydet', after: 'Kaydetmek' },
    ])

    // Batch ordering places updates before creates & resolves pending category UUIDs cleanly
    const resolvedItems = resolveMergeItemCategories(
      resolved.commitItems,
      new Map([['cloud security', '44444444-4444-4444-8444-444444444444']]),
    )
    const batches = planMergeBatches(resolvedItems)
    expect(batches).toHaveLength(1)
    expect(batches[0].slice(0, 2).every((x) => x.mergeAction === 'update')).toBe(true)
    expect(batches[0].slice(2).every((x) => x.mergeAction === 'create')).toBe(true)
    // Partial update payload omits unprovided metadata keys so server preserves them defensively too
    expect(batches[0][0]).not.toHaveProperty('notes')
    expect(batches[0][0]).not.toHaveProperty('examples')
    expect(batches[0][0]).not.toHaveProperty('categoryId')
  })

  it('reconciles interrupted customer merge without duplicate terms or repeated updates', () => {
    const raw =
      'Source\tTarget\tProduct\tPart of Speech\tNotes\n' +
      'Billing cycle\tFaturalama dönemi\tAll\tNoun\tExisting guidance to preserve\n' +
      'NewTerm\tYeni terim\tAll\tNoun\tFresh'
    const grid = parseDelimited(raw, '\t', true, 'txt')
    const cands = preview(grid, mapping(grid, scope), snapshot, scope, {
      allowNewCategories: true,
      defaultProvenance: 'customer_glossary',
      preserveFileProvenance: false,
    })
    const plan = planCustomerMerge(cands, snapshot)
    expect(plan.commitItems).toHaveLength(2)

    // Simulate that the update already succeeded on server before network dropped, while create is still pending
    const postUpdateSnapshot: Snapshot = {
      ...snapshot,
      revision: 21,
      entries: snapshot.entries.map((e) =>
        e.id === 'e-cust-single' ? { ...e, target: 'Faturalama dönemi', revision: 4 } : e,
      ),
    }
    const reconciled = reconcileRemainingMergeItems(plan.commitItems, postUpdateSnapshot)
    expect(reconciled.alreadySaved).toHaveLength(1)
    expect(reconciled.remaining).toHaveLength(1)
    expect(reconciled.remaining[0].mergeAction).toBe('create')
    expect(reconciled.invalidCount).toBe(0)
  })

  it('A01: blocks resume instead of rebasing revision when a Customer Glossary entry was edited or moved concurrently', () => {
    const raw =
      'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\n' +
      // Omits Category, POS, Notes (partial metadata update)
      'Billing cycle\tFaturalama dönemi\tAll\t\t\t\n' +
      'Save\tKaydetmek\tStudio\t\tVerb\tPrimary CTA verb'
    const grid = parseDelimited(raw, '\t', true, 'txt')
    const cands = preview(grid, mapping(grid, scope), snapshot, scope, {
      allowNewCategories: true,
      defaultProvenance: 'customer_glossary',
      preserveFileProvenance: false,
    })
    const plan = planCustomerMerge(cands, snapshot)
    expect(plan.commitItems).toHaveLength(2)

    // 1. Colleague concurrently edited target on e-cust-single (rev 3 -> 4) while e-cust-save-v stayed at rev 2
    const concurrentTargetEdit: Snapshot = {
      ...snapshot,
      revision: 21,
      entries: snapshot.entries.map((e) =>
        e.id === 'e-cust-single'
          ? { ...e, target: 'Colleague concurrent target', revision: 4 }
          : e,
      ),
    }
    const r1 = reconcileRemainingMergeItems(plan.commitItems, concurrentTargetEdit)
    expect(r1.invalidCount).toBe(1)
    expect(r1.alreadySaved).toHaveLength(0)
    expect(r1.remaining).toHaveLength(1)
    expect(r1.remaining[0]).toMatchObject({
      mergeAction: 'update',
      id: 'e-cust-save-v',
      revision: 2, // Untouched entry retains exact original revision
    })

    // 2. Colleague concurrently edited an OMITTED metadata field (notes) on e-cust-single (rev 3 -> 4)
    const concurrentOmittedFieldEdit: Snapshot = {
      ...snapshot,
      revision: 21,
      entries: snapshot.entries.map((e) =>
        e.id === 'e-cust-single'
          ? { ...e, target: 'Faturalama dönemi', notes: 'Colleague updated note', revision: 4 }
          : e,
      ),
    }
    const r2 = reconcileRemainingMergeItems(plan.commitItems, concurrentOmittedFieldEdit)
    expect(r2.invalidCount).toBe(1)
    expect(r2.remaining.some((i) => i.mergeAction === 'update' && i.id === 'e-cust-single')).toBe(
      false,
    )

    // 3. Colleague concurrently moved e-cust-single from All (null) to Studio product (rev 3 -> 4)
    const concurrentProductMove: Snapshot = {
      ...snapshot,
      revision: 21,
      entries: snapshot.entries.map((e) =>
        e.id === 'e-cust-single'
          ? { ...e, productId: studioId, target: 'Faturalama dönemi', revision: 4 }
          : e,
      ),
    }
    const r3 = reconcileRemainingMergeItems(plan.commitItems, concurrentProductMove)
    expect(r3.invalidCount).toBe(1)

    // 4. Batch 1 applied e-cust-single (rev 3 -> 4) matching target state, THEN colleague edited rev 4 -> 5
    const postBatchConcurrentEdit: Snapshot = {
      ...snapshot,
      revision: 22,
      entries: snapshot.entries.map((e) =>
        e.id === 'e-cust-single'
          ? { ...e, target: 'Post-batch colleague override', revision: 5 }
          : e,
      ),
    }
    const r4 = reconcileRemainingMergeItems(plan.commitItems, postBatchConcurrentEdit)
    expect(r4.invalidCount).toBe(1)
    expect(r4.remaining.some((i) => i.mergeAction === 'update' && i.id === 'e-cust-single')).toBe(
      false,
    )
  })

  it('A01: detects newly introduced or modified contextual conflicts on resume while preserving approved unchanged conflicts and lost-ack records', () => {
    const raw =
      'Source\tTarget\tProduct\tCategory\tPart of Speech\tNotes\n' +
      // Deploy conflicts with existing User Glossary entry e-user-deploy at preview time
      'Deploy\tMüşteri dağıt\tStudio\tUI\tVerb\tCustomer deploy context\n' +
      // Brand new clean term with no conflict at preview time
      'Beta term\tBeta çeviri\tAll\tUI\tNoun\tInitial beta context'
    const grid = parseDelimited(raw, '\t', true, 'txt')
    const cands = preview(grid, mapping(grid, scope), snapshot, scope, {
      allowNewCategories: true,
      defaultProvenance: 'customer_glossary',
      preserveFileProvenance: false,
    })
    const plan = planCustomerMerge(cands, snapshot)
    expect(plan.commitItems).toHaveLength(2)
    expect(plan.hasConflicts).toBe(true)

    const initialConflicts = computeMergeConflicts(plan.commitItems, snapshot)
    expect(initialConflicts).toHaveLength(1)
    expect(initialConflicts[0].source).toBe('Deploy')
    const approvedMap = toConflictMap(initialConflicts)

    // 1. Unchanged snapshot: approved conflict set matches -> no renewal needed
    const unchanged = reconcileRemainingMergeItems(plan.commitItems, snapshot)
    expect(hasUnapprovedConflicts(unchanged.conflicts, approvedMap)).toBe(false)

    // 2. Colleague adds a brand-new contextual conflict on Beta term while paused -> MUST require renewal
    const newBetaConflictEntry: Entry = {
      id: 'e-beta-colleague',
      accountId: acctId,
      productId: null,
      categoryId: catUiId,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
      source: 'Beta term',
      target: 'Colleague Beta translation',
      partOfSpeech: 'noun',
      provenance: 'customer_glossary',
      notes: 'Colleague Beta context',
      examples: [],
      revision: 1,
      updatedAt: '2026-12-23T11:00:00Z',
    }
    const snapWithBetaConflict: Snapshot = {
      ...snapshot,
      revision: 25,
      entries: [...snapshot.entries, newBetaConflictEntry],
    }
    const rNewConflict = reconcileRemainingMergeItems(plan.commitItems, snapWithBetaConflict)
    expect(rNewConflict.invalidCount).toBe(0)
    expect(rNewConflict.hasConflicts).toBe(true)
    expect(rNewConflict.conflicts).toHaveLength(2)
    expect(hasUnapprovedConflicts(rNewConflict.conflicts, approvedMap)).toBe(true)

    // 3. Renew approval for { Checkout, Beta@rev1 }, then colleague edits Beta@rev1 -> rev2 -> MUST invalidate again
    const renewedMap = toConflictMap(rNewConflict.conflicts)
    expect(hasUnapprovedConflicts(rNewConflict.conflicts, renewedMap)).toBe(false)
    const snapBetaEdited: Snapshot = {
      ...snapWithBetaConflict,
      revision: 26,
      entries: snapWithBetaConflict.entries.map((e) =>
        e.id === 'e-beta-colleague' ? { ...e, target: 'Edited Beta v2', revision: 2 } : e,
      ),
    }
    const rEditedConflict = reconcileRemainingMergeItems(plan.commitItems, snapBetaEdited)
    expect(hasUnapprovedConflicts(rEditedConflict.conflicts, renewedMap)).toBe(true)

    // 4. Lost acknowledgment: Checkout was already committed in Batch 1, while Beta has no new conflict -> skipped cleanly
    const committedCheckout: Entry = {
      ...plan.commitItems[0].term,
      id: 'e-checkout-committed',
      revision: 1,
      updatedAt: '2026-12-23T11:05:00Z',
    }
    const snapLostAck: Snapshot = {
      ...snapshot,
      revision: 27,
      entries: [...snapshot.entries, committedCheckout],
    }
    const rLostAck = reconcileRemainingMergeItems(plan.commitItems, snapLostAck)
    expect(rLostAck.alreadySaved).toHaveLength(1)
    expect(rLostAck.remaining).toHaveLength(1)
    expect(rLostAck.remaining[0].term.source).toBe('Beta term')
    expect(rLostAck.hasConflicts).toBe(false)
    expect(hasUnapprovedConflicts(rLostAck.conflicts, approvedMap)).toBe(false)

    // 5. Create-import path also tracks reviewed conflict fingerprints identically
    const createTerms = plan.commitItems.map((i) => i.term)
    const initialCreateMap = toConflictMap(computeCreateConflicts(createTerms, snapshot))
    const rCreateNew = reconcileRemainingTerms(createTerms, snapWithBetaConflict)
    expect(rCreateNew.invalidCount).toBe(0)
    expect(hasUnapprovedConflicts(rCreateNew.conflicts, initialCreateMap)).toBe(true)
  })

  it('R1: distinguishes intentional Stop from terminal disposal in chunked create and merge execution', async () => {
    const terms = Array.from({ length: 4 }, (_, idx) => ({
      ...scope,
      id: '',
      source: `Term_${idx}`,
      target: `Hedef_${idx}`,
      notes: `Note ${idx}`,
      partOfSpeech: 'noun' as const,
      provenance: 'user_contribution' as const,
      categoryId: DEFAULT_CATEGORY_ID,
      examples: [],
    }))

    // 1. Intentional Stop halts cleanly between batches with status='cancelled' and progress notification
    let stopFlag = false
    const stopStatuses: string[] = []
    let stopBatches = 0
    const stopped = await runChunkedImport({
      scope,
      startRevision: 10,
      reviewed: false,
      terms,
      rowLimit: 2,
      isCancelled: () => stopFlag,
      isDisposed: () => false,
      isOnline: () => true,
      submitBatch: async () => {
        stopBatches += 1
        stopFlag = true
      },
      explainError: () => 'err',
      onProgress: (p) => stopStatuses.push(p.status),
    })
    expect(stopBatches).toBe(1)
    expect(stopped.status).toBe('cancelled')
    expect(stopped.committedTerms).toBe(2)
    expect(stopped.remainingTerms).toBe(2)
    expect(stopStatuses.at(-1)).toBe('cancelled')

    // 2. Terminal disposal halts immediately with status='disposed' and suppresses post-disposal progress/writes
    let disposedFlag = false
    const disposedEvents: string[] = []
    let disposedBatches = 0
    const disposedRes = await runChunkedImport({
      scope,
      startRevision: 10,
      reviewed: false,
      terms,
      rowLimit: 2,
      isCancelled: () => false,
      isDisposed: () => disposedFlag,
      isOnline: () => true,
      submitBatch: async () => {
        disposedBatches += 1
        disposedFlag = true
      },
      explainError: () => 'err',
      onProgress: (p) => disposedEvents.push(p.status),
    })
    expect(disposedBatches).toBe(1)
    expect(disposedRes.status).toBe('disposed')
    // Only the pre-batch 'running' notification fires; post-disposal completion/progress is suppressed
    expect(disposedEvents).toEqual(['running'])

    // 3. StaleSessionError from submitBatch in merge mode also terminates as 'disposed' without UI failure noise
    const mergeItems = terms.map((term) => ({ mergeAction: 'create' as const, term }))
    const mergeEvents: string[] = []
    let mergeBatches = 0
    const disposedMerge = await runChunkedMerge({
      scope,
      startRevision: 10,
      reviewed: false,
      items: mergeItems,
      rowLimit: 2,
      isCancelled: () => false,
      isDisposed: () => false,
      isOnline: () => true,
      submitBatch: async () => {
        mergeBatches += 1
        throw Object.assign(new Error('Session changed'), { staleSession: true })
      },
      explainError: () => 'unexpected',
      onProgress: (p) => mergeEvents.push(p.status),
    })
    expect(mergeBatches).toBe(1)
    expect(disposedMerge.status).toBe('disposed')
    expect(mergeEvents).toEqual(['running'])

    // 4. Recoverable AuthUnavailableError (transient refresh outage) publishes status='failed'
    // rather than 'disposed', preserving committed count and remaining terms for explicit Resume
    const unavailableEvents: string[] = []
    let unavailableBatches = 0
    const failedCreate = await runChunkedImport({
      scope,
      startRevision: 10,
      reviewed: false,
      terms,
      rowLimit: 2,
      isCancelled: () => false,
      isDisposed: () => false,
      isOnline: () => true,
      submitBatch: async () => {
        unavailableBatches += 1
        if (unavailableBatches === 2) throw new AuthUnavailableError()
      },
      explainError: explain,
      onProgress: (p) => unavailableEvents.push(p.status),
    })
    expect(unavailableBatches).toBe(2)
    expect(failedCreate.status).toBe('failed')
    expect(failedCreate.committedTerms).toBe(2)
    expect(failedCreate.remainingTerms).toBe(2)
    expect(failedCreate.lastError).toContain('Authentication service temporarily unavailable')
    expect(unavailableEvents.at(-1)).toBe('failed')
    expect(explain(new AuthUnavailableError())).toContain('Authentication service temporarily unavailable')
    expect(explain(new StaleSessionError())).toBe('')
  })

  it('R2: detects identical targets with different notes and invalidates approval on notes-only changes across multi-page conflicts', () => {
    // 12 existing entries where entry #12 has the EXACT same target as incoming but a different note and product scope
    const twelveExisting: Entry[] = Array.from({ length: 12 }, (_, idx) => ({
      ...scope,
      id: `e-r2-${idx}`,
      revision: 1,
      productId: idx === 11 ? mobileId : null,
      categoryId: DEFAULT_CATEGORY_ID,
      source: `R2Term_${idx}`,
      target: idx === 11 ? 'Ücret' : `ExistingTarget_${idx}`,
      partOfSpeech: 'noun',
      provenance: 'user_contribution',
      notes: idx === 11 ? 'Existing invoice context' : `Existing note ${idx}`,
      examples: [],
    }))
    const baseSnap: Snapshot = {
      ...snapshot,
      revision: 40,
      entries: [...snapshot.entries, ...twelveExisting],
    }
    const incomingItems = Array.from({ length: 12 }, (_, idx) => ({
      mergeAction: 'create' as const,
      term: {
        ...scope,
        id: '',
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: `R2Term_${idx}`,
        target: idx === 11 ? 'Ücret' : `IncomingTarget_${idx}`,
        partOfSpeech: 'noun' as const,
        provenance: 'customer_glossary' as const,
        notes: idx === 11 ? 'Incoming battery context' : `Incoming note ${idx}`,
        examples: [],
      },
    }))

    const mergeConflicts = computeMergeConflicts(incomingItems, baseSnap)
    expect(mergeConflicts).toHaveLength(12)
    const identicalTargetConflict = mergeConflicts.find((c) => c.source === 'R2Term_11')!
    expect(identicalTargetConflict.target).toBe('Ücret')
    expect(identicalTargetConflict.notes).toBe('Incoming battery context')
    expect(identicalTargetConflict.alternatives).toEqual([
      expect.objectContaining({
        id: 'e-r2-11',
        productId: mobileId,
        target: 'Ücret',
        notes: 'Existing invoice context',
      }),
    ])

    const approvedMap = toConflictMap(mergeConflicts)
    expect(hasUnapprovedConflicts(mergeConflicts, approvedMap)).toBe(false)

    // Notes-only change on existing alternative #12 (identical target 'Ücret', only note changes)
    const notesOnlyChangedSnap: Snapshot = {
      ...baseSnap,
      revision: 41,
      entries: baseSnap.entries.map((e) =>
        e.id === 'e-r2-11'
          ? { ...e, notes: 'Updated invoice context v2', revision: 2 }
          : e,
      ),
    }
    const mergeAfterNotesEdit = reconcileRemainingMergeItems(incomingItems, notesOnlyChangedSnap)
    expect(mergeAfterNotesEdit.invalidCount).toBe(0)
    expect(mergeAfterNotesEdit.conflicts).toHaveLength(12)
    expect(hasUnapprovedConflicts(mergeAfterNotesEdit.conflicts, approvedMap)).toBe(true)

    // Create-import path also detects identical targets with different notes and invalidates on notes-only edit
    const incomingTerms = incomingItems.map((i) => i.term)
    const createApproved = toConflictMap(computeCreateConflicts(incomingTerms, baseSnap))
    const createAfterNotesEdit = reconcileRemainingTerms(incomingTerms, notesOnlyChangedSnap)
    expect(createAfterNotesEdit.invalidCount).toBe(0)
    expect(createAfterNotesEdit.conflicts).toHaveLength(12)
    expect(hasUnapprovedConflicts(createAfterNotesEdit.conflicts, createApproved)).toBe(true)
  })

  it('computes Account > Product > Language pair hierarchy independently with All inheritance', () => {
    expect(RECOMMENDED_LANGUAGE_PAIRS.map((p) => `${p.sourceLocale}->${p.targetLocale}`)).toEqual(
      expect.arrayContaining(['en-US->tr-TR', 'en-US->ar-SA', 'en-US->el-GR', 'en-US->de-DE']),
    )

    // All products view shows every pair registered anywhere in the account
    const allPairs = availableLanguagePairs(snapshot.languagePairs, acctId, null)
    expect(allPairs.map((p) => p.key)).toEqual([
      'en-US->ar-SA',
      'en-US->de-DE',
      'en-US->el-GR',
      'en-US->tr-TR',
    ])

    // Studio product shows Studio's own pairs (de-DE, el-GR) + inherited All pair (tr-TR), NOT Mobile's ar-SA!
    const studioPairs = availableLanguagePairs(snapshot.languagePairs, acctId, studioId)
    expect(studioPairs.map((p) => [p.key, p.hasProductSpecific, p.hasAccountWide])).toEqual([
      ['en-US->de-DE', true, false],
      ['en-US->el-GR', true, false],
      ['en-US->tr-TR', false, true],
    ])

    // Mobile product shows Mobile's own pair (ar-SA) + inherited All pair (tr-TR), NOT Studio's pairs!
    const mobilePairs = availableLanguagePairs(snapshot.languagePairs, acctId, mobileId)
    expect(mobilePairs.map((p) => p.key)).toEqual(['en-US->ar-SA', 'en-US->tr-TR'])
  })

  it('indexed conflict scanning preserves Turkish folding, NFC, cross-scope & merge semantics while scaling cleanly to 2,200 rows', () => {
    const trScope: Scope = {
      accountId: acctId,
      productId: null,
      sourceLocale: 'tr-TR',
      targetLocale: 'en-US',
    }
    const edgeSnap: Snapshot = {
      ...snapshot,
      entries: [
        {
          ...trScope,
          id: 'tr-1',
          revision: 1,
          productId: null,
          categoryId: DEFAULT_CATEGORY_ID,
          source: 'I\u0307stanbul', // NFD dotted capital I -> folds to 'i' under tr-TR
          target: 'Istanbul',
          partOfSpeech: 'proper_noun',
          provenance: 'customer_glossary',
          examples: [],
          notes: 'Primary spelling',
        },
        {
          ...trScope,
          id: 'tr-2',
          revision: 1,
          productId: studioId,
          categoryId: DEFAULT_CATEGORY_ID,
          source: 'ISIK', // Turkish dotless I -> folds to 'ısık' under tr-TR, NOT 'isik'
          target: 'Light',
          partOfSpeech: 'noun',
          provenance: 'customer_glossary',
          examples: [],
          notes: 'Studio note',
        },
        {
          ...trScope,
          id: 'tr-3',
          revision: 1,
          productId: mobileId,
          categoryId: DEFAULT_CATEGORY_ID,
          source: 'caf\u00e9', // NFC
          target: 'Cafe',
          partOfSpeech: null,
          provenance: 'user_contribution',
          examples: [],
          notes: 'Mobile note',
        },
      ],
    }

    const edgeIncoming = [
      {
        ...trScope,
        id: 'new-tr-1',
        productId: studioId,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'istanbul',
        target: 'Constantinople (historical)',
        partOfSpeech: 'proper_noun' as const,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: 'Historical context',
      },
      {
        ...trScope,
        id: 'new-tr-2',
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'isik', // Dotted 'i' must NOT collide with Turkish dotless 'I' ('ısık')
        target: 'Isik',
        partOfSpeech: 'noun' as const,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: 'Distinct Turkish case',
      },
      {
        ...trScope,
        id: 'new-tr-3',
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'cafe\u0301', // NFD matches NFC 'café' on Mobile via All overlap + null POS
        target: 'Coffeehouse',
        partOfSpeech: 'noun' as const,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: 'All scope note',
      },
      {
        ...trScope,
        id: 'new-tr-4',
        productId: studioId,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'cafe\u0301', // Studio does NOT overlap Mobile, DOES overlap newly simulated All entry above
        target: 'Bistro',
        partOfSpeech: 'noun' as const,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: 'Studio cafe note',
      },
    ]

    const edgeConflicts = computeCreateConflicts(edgeIncoming, edgeSnap)
    expect(edgeConflicts.map((c) => [c.source, c.alternatives.map((a) => a.target)])).toEqual([
      ['istanbul', ['Istanbul']],
      ['cafe\u0301', ['Cafe']],
      ['cafe\u0301', ['Coffeehouse']],
    ])

    // 2,200-row create & reconcile path (mirrors large Xbench import E2E fixture)
    const emptySnap: Snapshot = { ...snapshot, entries: [] }
    const largeTerms = [
      {
        ...scope,
        id: 'bulk-0',
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'CrossBatch',
        target: 'Alternatif',
        partOfSpeech: null,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: 'Context note for alternative',
      },
      ...Array.from({ length: 2198 }, (_, idx) => ({
        ...scope,
        id: `bulk-${idx + 1}`,
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: `Term "${idx + 1}"`,
        target: `"Terim" ${idx + 1}`,
        partOfSpeech: null,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: (idx + 1) % 4 === 0 ? `Note ${idx + 1}` : '',
      })),
      {
        ...scope,
        id: 'bulk-2199',
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: 'CrossBatch',
        target: 'Temel',
        partOfSpeech: null,
        provenance: 'user_contribution' as const,
        examples: [],
        notes: '',
      },
    ]

    const createConflicts = computeCreateConflicts(largeTerms, emptySnap)
    expect(createConflicts).toHaveLength(1)
    expect(createConflicts[0].source).toBe('CrossBatch')
    expect(createConflicts[0].alternatives).toHaveLength(1)

    const partialSnap: Snapshot = {
      ...emptySnap,
      entries: largeTerms.slice(0, 500).map((t, i) => ({ ...t, id: `saved-${i}`, revision: 1 })),
    }
    const recCreate = reconcileRemainingTerms(largeTerms, partialSnap)
    expect(recCreate.alreadySaved).toHaveLength(500)
    expect(recCreate.remaining).toHaveLength(1700)
    expect(recCreate.invalidCount).toBe(0)
    expect(recCreate.conflicts).toHaveLength(1)
    expect(recCreate.conflicts[0].source).toBe('CrossBatch')

    // 2,200-row Customer Glossary merge (1,100 existing + 1,100 new + 1 conflict)
    const mergeSnap: Snapshot = {
      ...emptySnap,
      entries: Array.from({ length: 1100 }, (_, i) => ({
        ...scope,
        id: `m-exist-${i}`,
        revision: 1,
        productId: null,
        categoryId: DEFAULT_CATEGORY_ID,
        source: i === 0 ? 'MergeConflict' : `Existing ${i}`,
        target: i === 0 ? 'Mevcut' : `Eski ${i}`,
        partOfSpeech: 'noun' as const,
        provenance: 'customer_glossary' as const,
        examples: [],
        notes: i === 0 ? 'Base note' : '',
      })),
    }
    const mergeLines = ['Source\tTarget\tNotes', 'MergeConflict\tYeniAlternatif\tAlt context']
    for (let i = 1; i < 1100; i++) {
      mergeLines.push(`Existing ${i}\t${i % 2 === 0 ? `Guncel ${i}` : `Eski ${i}`}\t`)
    }
    for (let i = 1100; i < 2200; i++) {
      mergeLines.push(`NewTerm ${i}\tYeniTerim ${i}\t${i % 5 === 0 ? `Note ${i}` : ''}`)
    }
    const mergeGrid = parseDelimited(mergeLines.join('\r\n'), '\t', true, 'tsv')
    const mergeCands = preview(mergeGrid, mapping(mergeGrid, scope), mergeSnap, scope, {
      defaultProvenance: 'customer_glossary',
    })
    const mergePlan = planCustomerMerge(mergeCands, mergeSnap, { 0: { action: 'add' } })
    expect(mergePlan.counts.invalid).toBe(0)
    expect(mergePlan.counts.warnings).toBe(1)
    const mergeConflicts = computeMergeConflicts(mergePlan.commitItems, mergeSnap)
    expect(mergeConflicts).toHaveLength(1)
    expect(mergeConflicts[0].source).toBe('MergeConflict')
    const recMerge = reconcileRemainingMergeItems(mergePlan.commitItems, mergeSnap)
    expect(recMerge.invalidCount).toBe(0)
    expect(recMerge.conflicts).toHaveLength(1)
    expect(recMerge.conflicts[0].fingerprint).toBe(mergeConflicts[0].fingerprint)
  })
})
