import { assess, type Scope, type Term } from './glossary'
import {
  collectProposedCategories,
  resolveCategoryId,
  review,
  type Candidate,
  type ProposedCategory,
} from './preview'
import {
  computeTermDiffs,
  type CustomerMergeItem,
} from './customerMerge'
import type { Snapshot } from './model'
import { maxBatchBytes, maxBatchRows, type Grid } from '../formats/common'

const encoder = new TextEncoder()
const csvFormulaRisk = /^(?:[\s\uFEFF]*[=+@\-＝＋＠－]|[\t\r\n]|')/

export type RejectedImportRow = {
  rawRowIndex: number
  rowNumber: number
  reason: string
}

/**
 * Revalidate strictly the non-error subset of preview rows against the live
 * snapshot so duplicates, blank-note conflicts, contextual alternatives, and
 * proposed new categories reflect the exact remaining entries to be committed.
 */
export function revalidateValidEntries(
  checks: readonly (Candidate & { warning: string })[],
  snapshot: Snapshot,
) {
  const rejected: RejectedImportRow[] = []
  const validSourceIndices: number[] = []
  const validCandidates: Candidate[] = []

  for (let i = 0; i < checks.length; i++) {
    const c = checks[i]
    if (c.error) {
      rejected.push({ rawRowIndex: i, rowNumber: i + 1, reason: c.error })
    } else {
      validSourceIndices.push(i)
      validCandidates.push({
        term: c.term,
        error: '',
        provided: c.provided,
        pendingCategory: c.pendingCategory,
      })
    }
  }

  const revalidatedChecks = review(validCandidates, snapshot, true)
  const remainingInvalid = revalidatedChecks.filter((c) => Boolean(c.error)).length
  const warningCount = revalidatedChecks.filter((c) => Boolean(c.warning)).length
  const validTerms = revalidatedChecks.filter((c) => !c.error).map((c) => c.term)
  const proposedCategories: ProposedCategory[] = collectProposedCategories(
    revalidatedChecks.map((c) => ({
      committable: !c.error,
      categoryId: c.term.categoryId,
      pendingCategory: c.pendingCategory,
    })),
  )

  return {
    rejected,
    validSourceIndices,
    revalidatedChecks,
    validTerms,
    proposedCategories,
    remainingInvalid,
    warningCount,
    hasConflicts: warningCount > 0,
  }
}

/**
 * Build a UTF-8 (with BOM) formula-safe CSV report of rejected import rows,
 * preserving each row's 1-based original row number, exact rejection reason,
 * and verbatim original columns so users can correct and re-import them.
 */
export function buildRejectedRowsCsv(
  grid: Grid,
  rejected: readonly RejectedImportRow[],
): string {
  const escapeCsvCell = (s: string) =>
    '"' + (csvFormulaRisk.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'
  const headerRow = ['Original row', 'Rejection reason', ...grid.columns]
  const dataRows = rejected.map((r) => [
    String(r.rowNumber),
    r.reason,
    ...(grid.rows[r.rawRowIndex] ?? []),
  ])
  return (
    '\uFEFF' +
    [headerRow, ...dataRows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')
  )
}

/**
 * Resolve pending category placeholders on Terms before persisting.
 */
export function resolveTermCategories(
  terms: readonly Term[],
  createdByFold: ReadonlyMap<string, string>,
): Term[] {
  return terms.map((t) => ({
    ...t,
    categoryId: resolveCategoryId(t.categoryId, createdByFold),
  }))
}

/**
 * Resolve pending category placeholders on CustomerMergeItems before persisting.
 */
export function resolveMergeItemCategories(
  items: readonly CustomerMergeItem[],
  createdByFold: ReadonlyMap<string, string>,
): CustomerMergeItem[] {
  return items.map((item) => ({
    ...item,
    term: {
      ...item.term,
      categoryId: resolveCategoryId(item.term.categoryId, createdByFold),
    },
  }))
}

/**
 * Order terms so blank-note base translations precede noted alternatives across
 * batch boundaries, then partition into bounded batches obeying <= 500 rows
 * and <= 4 MiB serialized JSON.
 */
export function planImportBatches(
  terms: readonly Term[],
  rowLimit = maxBatchRows,
  byteLimit = maxBatchBytes,
): Term[][] {
  if (terms.length === 0) return []
  const ordered = [
    ...terms.filter((t) => !t.notes.trim()),
    ...terms.filter((t) => Boolean(t.notes.trim())),
  ]
  const batches: Term[][] = []
  let current: Term[] = []
  let currentBytes = 2

  for (const term of ordered) {
    const itemBytes = encoder.encode(JSON.stringify(term)).length + 1
    if (
      current.length > 0 &&
      (current.length >= rowLimit || currentBytes + itemBytes > byteLimit)
    ) {
      batches.push(current)
      current = []
      currentBytes = 2
    }
    current.push(term)
    currentBytes += itemBytes
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export type MergeBatchPayload = Record<string, unknown>

export function serializeMergeItem(item: CustomerMergeItem): MergeBatchPayload {
  if (item.mergeAction === 'create') {
    return {
      mergeAction: 'create',
      accountId: item.term.accountId,
      productId: item.term.productId,
      categoryId: item.term.categoryId,
      sourceLocale: item.term.sourceLocale,
      targetLocale: item.term.targetLocale,
      source: item.term.source,
      target: item.term.target,
      partOfSpeech: item.term.partOfSpeech ?? null,
      provenance: 'customer_glossary',
      examples: item.term.examples ?? [],
      notes: item.term.notes,
    }
  }
  // Omit unprovided fields on update so server preserves existing metadata defensively too
  const payload: MergeBatchPayload = {
    mergeAction: 'update',
    id: item.id,
    revision: item.revision,
    source: item.term.source,
    target: item.term.target,
  }
  if (item.provided.category) payload.categoryId = item.term.categoryId
  if (item.provided.partOfSpeech) payload.partOfSpeech = item.term.partOfSpeech
  if (item.provided.examples) payload.examples = item.term.examples ?? []
  if (item.provided.notes) payload.notes = item.term.notes
  return payload
}

/**
 * Partition Customer Glossary merge items into bounded sequential batches:
 * all 'update' items precede 'create' items (with blank-note creates ahead
 * of noted alternatives), obeying <= 500 items and <= 4 MiB per batch.
 */
export function planMergeBatches(
  items: readonly CustomerMergeItem[],
  rowLimit = maxBatchRows,
  byteLimit = maxBatchBytes,
): MergeBatchPayload[][] {
  if (items.length === 0) return []
  const updates = items.filter((i) => i.mergeAction === 'update')
  const creates = items.filter((i) => i.mergeAction === 'create')
  const ordered: CustomerMergeItem[] = [
    ...updates,
    ...creates.filter((c) => !c.term.notes.trim()),
    ...creates.filter((c) => Boolean(c.term.notes.trim())),
  ]
  const batches: MergeBatchPayload[][] = []
  let current: MergeBatchPayload[] = []
  let currentBytes = 2

  for (const item of ordered) {
    const serialized = serializeMergeItem(item)
    const itemBytes = encoder.encode(JSON.stringify(serialized)).length + 1
    if (
      current.length > 0 &&
      (current.length >= rowLimit || currentBytes + itemBytes > byteLimit)
    ) {
      batches.push(current)
      current = []
      currentBytes = 2
    }
    current.push(serialized)
    currentBytes += itemBytes
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export type ReviewedConflictAlternative = {
  id: string
  revision: number
  productId: string | null
  source: string
  target: string
  partOfSpeech: string | null
  notes: string
}

export type ReviewedConflictItem = {
  key: string
  source: string
  target: string
  productId: string | null
  notes: string
  alternatives: ReviewedConflictAlternative[]
  fingerprint: string
}

function conflictItemKey(
  term: Term,
  mergeAction: 'create' | 'update' = 'create',
  id = '',
): string {
  return JSON.stringify([
    mergeAction,
    id,
    term.accountId,
    term.productId ?? null,
    term.sourceLocale,
    term.targetLocale,
    term.partOfSpeech ?? null,
    term.source.normalize('NFC').trim(),
    term.target.normalize('NFC').trim(),
    term.notes.normalize('NFC').trim(),
  ])
}

function summarizeAlternatives(alternatives: readonly Term[]): {
  alternatives: ReviewedConflictAlternative[]
  fingerprint: string
} {
  const mapped: ReviewedConflictAlternative[] = alternatives.map((alt) => ({
    id: alt.id,
    revision: 'revision' in alt && typeof alt.revision === 'number' ? alt.revision : 0,
    productId: alt.productId ?? null,
    source: alt.source.normalize('NFC').trim(),
    target: alt.target.normalize('NFC').trim(),
    partOfSpeech: alt.partOfSpeech ?? null,
    notes: alt.notes.normalize('NFC').trim(),
  }))
  mapped.sort((a, b) =>
    `${a.id}|${a.revision}|${a.productId ?? ''}|${a.source}|${a.target}|${a.partOfSpeech ?? ''}|${a.notes}`.localeCompare(
      `${b.id}|${b.revision}|${b.productId ?? ''}|${b.source}|${b.target}|${b.partOfSpeech ?? ''}|${b.notes}`,
    ),
  )
  return {
    alternatives: mapped,
    fingerprint: JSON.stringify(mapped),
  }
}

export function toConflictMap(conflicts: readonly ReviewedConflictItem[]): Map<string, string> {
  return new Map(conflicts.map((c) => [c.key, c.fingerprint]))
}

export function hasUnapprovedConflicts(
  current: readonly ReviewedConflictItem[],
  approved: ReadonlyMap<string, string>,
): boolean {
  return current.some((c) => approved.get(c.key) !== c.fingerprint)
}

function conflictBucketKey(
  term: Pick<Term, 'accountId' | 'sourceLocale' | 'targetLocale' | 'source'>,
): string {
  return `${term.accountId}\0${term.sourceLocale}\0${term.targetLocale}\0${term.source.normalize('NFC').trim().toLocaleLowerCase(term.sourceLocale)}`
}

function getConflictBucket(index: Map<string, Term[]>, term: Term): Term[] {
  const key = conflictBucketKey(term)
  let bucket = index.get(key)
  if (!bucket) {
    bucket = []
    index.set(key, bucket)
  }
  return bucket
}

function buildConflictIndex(entries: readonly Term[]): Map<string, Term[]> {
  const index = new Map<string, Term[]>()
  for (const entry of entries) {
    if (entry.archivedAt) continue
    getConflictBucket(index, entry).push(entry)
  }
  return index
}

export function computeCreateConflicts(
  terms: readonly Term[],
  snapshot: Snapshot,
): ReviewedConflictItem[] {
  const index = buildConflictIndex(snapshot.entries)
  const conflicts: ReviewedConflictItem[] = []
  for (const term of terms) {
    const bucket = getConflictBucket(index, term)
    const { duplicates, alternatives, needsNote } = assess(bucket, term)
    if (duplicates.length === 0 && !needsNote) {
      if (alternatives.length > 0) {
        const { alternatives: mapped, fingerprint } = summarizeAlternatives(alternatives)
        conflicts.push({
          key: conflictItemKey(term, 'create'),
          source: term.source,
          target: term.target,
          productId: term.productId ?? null,
          notes: term.notes,
          alternatives: mapped,
          fingerprint,
        })
      }
      bucket.push({ ...term, archivedAt: null })
    }
  }
  return conflicts
}

export function computeMergeConflicts(
  items: readonly CustomerMergeItem[],
  snapshot: Snapshot,
): ReviewedConflictItem[] {
  const updatesById = new Map<string, CustomerMergeItem>()
  for (const item of items) {
    if (item.mergeAction === 'update') updatesById.set(item.id, item)
  }
  const index = new Map<string, Term[]>()
  for (const entry of snapshot.entries) {
    const upd = updatesById.get(entry.id)
    const effective = upd ? { ...upd.term, archivedAt: null } : entry
    if (effective.archivedAt) continue
    getConflictBucket(index, effective).push(effective)
  }
  const conflicts: ReviewedConflictItem[] = []
  for (const item of items) {
    const bucket = getConflictBucket(index, item.term)
    const { duplicates, alternatives, needsNote } = assess(bucket, item.term)
    if (duplicates.length === 0 && !needsNote) {
      if (alternatives.length > 0) {
        const { alternatives: mapped, fingerprint } = summarizeAlternatives(alternatives)
        conflicts.push({
          key: conflictItemKey(
            item.term,
            item.mergeAction,
            item.mergeAction === 'update' ? item.id : '',
          ),
          source: item.term.source,
          target: item.term.target,
          productId: item.term.productId ?? null,
          notes: item.term.notes,
          alternatives: mapped,
          fingerprint,
        })
      }
      if (item.mergeAction === 'create') bucket.push({ ...item.term, archivedAt: null })
    }
  }
  return conflicts
}

/**
 * Reconcile candidate create terms against a freshly fetched live snapshot so
 * interrupted or retried multi-batch imports skip already-committed records
 * without creating duplicates and re-validate remaining terms for new conflicts.
 */
export function reconcileRemainingTerms(allTerms: readonly Term[], freshSnapshot: Snapshot) {
  const index = buildConflictIndex(freshSnapshot.entries)

  const alreadySaved: Term[] = []
  const remaining: Term[] = []

  for (const term of allTerms) {
    const bucket = index.get(conflictBucketKey(term)) ?? []
    const { duplicates } = assess(bucket, term)
    if (duplicates.length > 0) alreadySaved.push(term)
    else remaining.push(term)
  }

  const checks = review(
    remaining.map((term) => ({ term, error: '' })),
    freshSnapshot,
    true,
  )
  const conflicts = computeCreateConflicts(remaining, freshSnapshot)
  return {
    alreadySaved,
    remaining,
    checks,
    invalidCount: checks.filter((c) => Boolean(c.error)).length,
    hasConflicts: conflicts.length > 0 || checks.some((c) => Boolean(c.warning)),
    conflicts,
  }
}

/**
 * Reconcile interrupted Customer Glossary merge items against a fresh snapshot:
 * - Already-created terms matching an active entry are skipped (zero duplicates).
 * - Already-updated entries whose fields already match target state are skipped (zero repeated updates).
 * - Unchanged entries retain their original optimistic revision safely.
 * - Any entry whose revision changed concurrently with differing fields, or that moved scope /
 *   is no longer an active customer_glossary record, is flagged as stale/invalid instead of
 *   silently rebasing its revision and overwriting concurrent edits.
 */
export function reconcileRemainingMergeItems(
  allItems: readonly CustomerMergeItem[],
  freshSnapshot: Snapshot,
) {
  const byId = new Map(freshSnapshot.entries.map((e) => [e.id, e]))
  const bySource = buildConflictIndex(freshSnapshot.entries)

  const alreadySaved: CustomerMergeItem[] = []
  const remaining: CustomerMergeItem[] = []
  let invalidCount = 0

  for (const item of allItems) {
    if (item.mergeAction === 'update') {
      const freshEntry = byId.get(item.id)
      if (
        !freshEntry ||
        freshEntry.archivedAt ||
        freshEntry.provenance !== 'customer_glossary' ||
        freshEntry.accountId !== item.term.accountId ||
        freshEntry.productId !== item.term.productId ||
        freshEntry.sourceLocale !== item.term.sourceLocale ||
        freshEntry.targetLocale !== item.term.targetLocale
      ) {
        invalidCount++
        continue
      }
      const diffs = computeTermDiffs(freshEntry, item.term, freshSnapshot)
      if (diffs.length === 0) {
        alreadySaved.push(item)
      } else if (freshEntry.revision !== item.revision) {
        // Never rebase over a concurrent modification to this Customer Glossary entry.
        invalidCount++
      } else {
        remaining.push(item)
      }
    } else {
      const bucket = bySource.get(conflictBucketKey(item.term)) ?? []
      const { duplicates } = assess(bucket, item.term)
      if (duplicates.length > 0) alreadySaved.push(item)
      else remaining.push(item)
    }
  }

  // Check remaining creates/updates against fresh snapshot for new conflicts
  const remainingUpdatesById = new Map<string, CustomerMergeItem>()
  for (const item of remaining) {
    if (item.mergeAction === 'update') remainingUpdatesById.set(item.id, item)
  }
  const simulatedIndex = new Map<string, Term[]>()
  for (const entry of freshSnapshot.entries) {
    const upd = remainingUpdatesById.get(entry.id)
    const effective = upd ? { ...upd.term, archivedAt: null } : entry
    if (effective.archivedAt) continue
    getConflictBucket(simulatedIndex, effective).push(effective)
  }
  const conflicts: ReviewedConflictItem[] = []
  for (const item of remaining) {
    const bucket = getConflictBucket(simulatedIndex, item.term)
    const { duplicates, alternatives, needsNote } = assess(bucket, item.term)
    if (duplicates.length > 0 || needsNote) invalidCount++
    else {
      if (alternatives.length > 0) {
        const { alternatives: mapped, fingerprint } = summarizeAlternatives(alternatives)
        conflicts.push({
          key: conflictItemKey(
            item.term,
            item.mergeAction,
            item.mergeAction === 'update' ? item.id : '',
          ),
          source: item.term.source,
          target: item.term.target,
          productId: item.term.productId ?? null,
          notes: item.term.notes,
          alternatives: mapped,
          fingerprint,
        })
      }
      if (item.mergeAction === 'create') bucket.push({ ...item.term, archivedAt: null })
    }
  }

  return {
    alreadySaved,
    remaining,
    invalidCount,
    hasConflicts: conflicts.length > 0,
    conflicts,
  }
}

export type ImportBatchProgress = {
  status: 'running' | 'cancelled' | 'disposed' | 'failed' | 'completed'
  totalTerms: number
  committedTerms: number
  skippedExisting: number
  remainingTerms: number
  completedBatches: number
  totalBatches: number
  currentBatch: number
  lastError: string
}

export type ChunkedImportDeps = {
  scope: Scope
  startRevision: number
  reviewed: boolean
  terms: readonly Term[]
  skippedExisting?: number
  rowLimit?: number
  byteLimit?: number
  isCancelled: () => boolean
  isDisposed?: () => boolean
  isOnline: () => boolean
  submitBatch: (
    context: Scope & { destination: null; revision: number; reviewed: boolean; batchId?: string },
    items: Term[],
  ) => Promise<void>
  explainError: (err: unknown) => string
  onProgress: (progress: ImportBatchProgress) => void
}

function isDisposedError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'staleSession' in err &&
      (err as { staleSession?: unknown }).staleSession === true,
  )
}

async function runBatchSequence<T>(opts: {
  batches: T[][]
  totalPending: number
  skippedExisting: number
  scope: Scope
  startRevision: number
  reviewed: boolean
  isCancelled: () => boolean
  isDisposed?: () => boolean
  isOnline: () => boolean
  submitBatch: (
    context: Scope & { destination: null; revision: number; reviewed: boolean; batchId?: string },
    items: T[],
  ) => Promise<void>
  explainError: (err: unknown) => string
  onProgress: (progress: ImportBatchProgress) => void
}): Promise<ImportBatchProgress> {
  const { batches, totalPending, skippedExisting } = opts
  const totalTerms = totalPending + skippedExisting
  const batchId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : undefined
  let committedTerms = 0
  let completedBatches = 0
  let revision = opts.startRevision

  const makeProgress = (
    status: ImportBatchProgress['status'],
    currentBatch: number,
    lastError = '',
  ): ImportBatchProgress => ({
    status,
    totalTerms,
    committedTerms,
    skippedExisting,
    remainingTerms: Math.max(0, totalPending - committedTerms),
    completedBatches,
    totalBatches: batches.length,
    currentBatch,
    lastError,
  })

  if (opts.isDisposed?.()) {
    return makeProgress('disposed', 0)
  }

  if (batches.length === 0) {
    const done = makeProgress('completed', 0)
    opts.onProgress(done)
    return done
  }

  for (let i = 0; i < batches.length; i++) {
    if (opts.isDisposed?.()) {
      return makeProgress('disposed', i)
    }
    if (opts.isCancelled()) {
      const stopped = makeProgress('cancelled', i)
      opts.onProgress(stopped)
      return stopped
    }
    if (!opts.isOnline()) {
      const offline = makeProgress(
        'failed',
        i + 1,
        'Connection lost before starting batch ' + (i + 1) + '. Reconnect and resume remaining terms.',
      )
      opts.onProgress(offline)
      return offline
    }

    opts.onProgress(makeProgress('running', i + 1))
    const chunk = batches[i]
    try {
      await opts.submitBatch(
        {
          ...opts.scope,
          destination: null,
          revision,
          reviewed: opts.reviewed,
          ...(batchId ? { batchId } : {}),
        },
        chunk,
      )
      if (opts.isDisposed?.()) {
        return makeProgress('disposed', i + 1)
      }
      committedTerms += chunk.length
      completedBatches = i + 1
      revision += chunk.length
      opts.onProgress(
        makeProgress(completedBatches === batches.length ? 'completed' : 'running', i + 1),
      )
    } catch (err) {
      if (opts.isDisposed?.() || isDisposedError(err)) {
        return makeProgress('disposed', i + 1)
      }
      const failed = makeProgress(
        'failed',
        i + 1,
        `Batch ${i + 1} of ${batches.length} failed: ${opts.explainError(err)}`,
      )
      opts.onProgress(failed)
      return failed
    }
  }

  return makeProgress('completed', batches.length)
}

/**
 * Execute validated create import terms in sequential, revision-chained server batches.
 */
export async function runChunkedImport(deps: ChunkedImportDeps): Promise<ImportBatchProgress> {
  const batches = planImportBatches(deps.terms, deps.rowLimit, deps.byteLimit)
  return runBatchSequence({
    batches,
    totalPending: deps.terms.length,
    skippedExisting: deps.skippedExisting ?? 0,
    scope: deps.scope,
    startRevision: deps.startRevision,
    reviewed: deps.reviewed,
    isCancelled: deps.isCancelled,
    isDisposed: deps.isDisposed,
    isOnline: deps.isOnline,
    submitBatch: deps.submitBatch,
    explainError: deps.explainError,
    onProgress: deps.onProgress,
  })
}

export type ChunkedMergeDeps = {
  scope: Scope
  startRevision: number
  reviewed: boolean
  items: readonly CustomerMergeItem[]
  skippedExisting?: number
  rowLimit?: number
  byteLimit?: number
  isCancelled: () => boolean
  isDisposed?: () => boolean
  isOnline: () => boolean
  submitBatch: (
    context: Scope & { destination: null; revision: number; reviewed: boolean; batchId?: string },
    items: MergeBatchPayload[],
  ) => Promise<void>
  explainError: (err: unknown) => string
  onProgress: (progress: ImportBatchProgress) => void
}

/**
 * Execute validated Customer Glossary merge (update + create) items in sequential,
 * revision-chained server batches with cancellation and safe retry support.
 */
export async function runChunkedMerge(deps: ChunkedMergeDeps): Promise<ImportBatchProgress> {
  const batches = planMergeBatches(deps.items, deps.rowLimit, deps.byteLimit)
  return runBatchSequence({
    batches,
    totalPending: deps.items.length,
    skippedExisting: deps.skippedExisting ?? 0,
    scope: deps.scope,
    startRevision: deps.startRevision,
    reviewed: deps.reviewed,
    isCancelled: deps.isCancelled,
    isDisposed: deps.isDisposed,
    isOnline: deps.isOnline,
    submitBatch: deps.submitBatch,
    explainError: deps.explainError,
    onProgress: deps.onProgress,
  })
}
