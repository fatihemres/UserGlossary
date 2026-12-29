import { assess, type PartOfSpeech, type Term, type TermExample } from './glossary'
import {
  categoryName,
  DEFAULT_CATEGORY_ID,
  partOfSpeechMeta,
  productLabel,
  type Entry,
  type Snapshot,
} from './model'
import {
  collectProposedCategories,
  PENDING_CATEGORY_PREFIX,
  type Candidate,
  type ImportFieldPresence,
  type PendingCategory,
  type ProposedCategory,
} from './preview'

const nfc = (s: string) => s.normalize('NFC').trim()
const fold = (s: string, locale: string) => nfc(s).toLocaleLowerCase(locale)

export type FieldDiff = {
  field: string
  before: string
  after: string
}

export type AmbiguousResolution =
  | { action: 'skip' }
  | { action: 'update'; entryId: string }
  | { action: 'add' }

export type MergeRowStatus =
  | 'added'
  | 'updated'
  | 'unchanged'
  | 'ambiguous'
  | 'invalid'
  | 'skipped'

export type MergeRowAnalysis = {
  rawRowIndex: number
  rowNumber: number
  status: MergeRowStatus
  term: Term
  originalTerm: Term
  provided: ImportFieldPresence
  pendingCategory: PendingCategory | null
  matchedEntry?: Entry
  ambiguousCandidates?: Entry[]
  ambiguousReason?: string
  changes: FieldDiff[]
  error: string
  warning: string
}

export type CustomerMergeItem =
  | {
      mergeAction: 'create'
      term: Term
    }
  | {
      mergeAction: 'update'
      id: string
      revision: number
      term: Term
      provided: ImportFieldPresence
    }

export type CustomerMergePlan = {
  rows: MergeRowAnalysis[]
  counts: {
    added: number
    updated: number
    unchanged: number
    ambiguous: number
    warnings: number
    conflicts: number
    invalid: number
    skipped: number
    committable: number
  }
  proposedCategories: ProposedCategory[]
  commitItems: CustomerMergeItem[]
  hasConflicts: boolean
  hasUnresolvedAmbiguous: boolean
}

const DEFAULT_PROVIDED: ImportFieldPresence = {
  category: false,
  partOfSpeech: false,
  provenance: false,
  examples: false,
  notes: false,
}

export function examplesEqual(a?: readonly TermExample[], b?: readonly TermExample[]): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const l = left[i]
    const r = right[i]
    if (l.mode !== r.mode || l.target !== r.target) return false
    if (l.mode === 'bilingual' && r.mode === 'bilingual' && l.source !== r.source) return false
  }
  return true
}

function summarizeExamples(examples?: readonly TermExample[]): string {
  const list = examples ?? []
  if (list.length === 0) return '(none)'
  return list
    .map((ex, i) =>
      ex.mode === 'bilingual'
        ? `${i + 1}. ${ex.source} → ${ex.target}`
        : `${i + 1}. [Target only] ${ex.target}`,
    )
    .join(' | ')
}

function formatPos(pos?: PartOfSpeech | null): string {
  return partOfSpeechMeta(pos)?.label ?? 'Unclassified'
}

function formatCategory(
  categoryId: string | undefined,
  snapshot: Snapshot,
  pendingCategory?: PendingCategory | null,
): string {
  if (categoryId && pendingCategory && categoryId === PENDING_CATEGORY_PREFIX + pendingCategory.key) {
    return `${pendingCategory.name} (new)`
  }
  return categoryName(snapshot.categories, categoryId)
}

function buildMergedTerm(
  existing: Entry,
  incoming: Term,
  provided: ImportFieldPresence,
): Term {
  return {
    ...existing,
    source: incoming.source,
    target: incoming.target,
    productId: existing.productId,
    categoryId: provided.category
      ? (incoming.categoryId ?? DEFAULT_CATEGORY_ID)
      : (existing.categoryId ?? DEFAULT_CATEGORY_ID),
    partOfSpeech: provided.partOfSpeech
      ? (incoming.partOfSpeech ?? null)
      : (existing.partOfSpeech ?? null),
    provenance: 'customer_glossary',
    examples: provided.examples ? (incoming.examples ?? []) : (existing.examples ?? []),
    notes: provided.notes ? incoming.notes : existing.notes,
  }
}

export function computeTermDiffs(
  existing: Entry,
  merged: Term,
  snapshot: Snapshot,
  pendingCategory?: PendingCategory | null,
): FieldDiff[] {
  const diffs: FieldDiff[] = []
  if (existing.source !== merged.source) {
    diffs.push({ field: 'Source', before: existing.source, after: merged.source })
  }
  if (existing.target !== merged.target) {
    diffs.push({ field: 'Target', before: existing.target, after: merged.target })
  }
  const existingCat = existing.categoryId ?? DEFAULT_CATEGORY_ID
  const mergedCat = merged.categoryId ?? DEFAULT_CATEGORY_ID
  if (existingCat !== mergedCat) {
    diffs.push({
      field: 'Category',
      before: formatCategory(existingCat, snapshot),
      after: formatCategory(mergedCat, snapshot, pendingCategory),
    })
  }
  const existingPos = existing.partOfSpeech ?? null
  const mergedPos = merged.partOfSpeech ?? null
  if (existingPos !== mergedPos) {
    diffs.push({
      field: 'Part of Speech',
      before: formatPos(existingPos),
      after: formatPos(mergedPos),
    })
  }
  if (!examplesEqual(existing.examples, merged.examples)) {
    diffs.push({
      field: 'Examples',
      before: summarizeExamples(existing.examples),
      after: summarizeExamples(merged.examples),
    })
  }
  if (existing.notes !== merged.notes) {
    diffs.push({
      field: 'Notes',
      before: existing.notes || '(empty)',
      after: merged.notes || '(empty)',
    })
  }
  return diffs
}

function sameMergedValues(a: Term, b: Term): boolean {
  return (
    a.source === b.source &&
    a.target === b.target &&
    (a.categoryId ?? DEFAULT_CATEGORY_ID) === (b.categoryId ?? DEFAULT_CATEGORY_ID) &&
    (a.partOfSpeech ?? null) === (b.partOfSpeech ?? null) &&
    a.notes === b.notes &&
    examplesEqual(a.examples, b.examples)
  )
}

/**
 * Plan a Customer Glossary update/merge import against the current live snapshot.
 *
 * Matching rules:
 * - Strict isolation by account, exact product scope (All vs specific product),
 *   language pair, normalized/folded source, Part of Speech, and contextual notes.
 * - Never matches or overwrites User Glossary or legacy (null provenance) entries.
 * - Never blindly matches by source alone when POS or contextual identity is ambiguous.
 * - Preserves existing metadata fields absent/blank in the imported file.
 * - Leaves unchanged entries untouched and never deletes/archives absent entries.
 * - Collects proposed new categories strictly from valid committable rows.
 */
export function planCustomerMerge(
  candidates: readonly Candidate[],
  snapshot: Snapshot,
  resolutions: Readonly<Record<number, AmbiguousResolution>> = {},
): CustomerMergePlan {
  // Index active entries by exact (account, product, sourceLocale, targetLocale, folded source)
  const exactScopeIndex = new Map<string, Entry[]>()
  const scopeKey = (
    accountId: string,
    productId: string | null,
    sourceLocale: string,
    targetLocale: string,
    source: string,
  ) =>
    `${accountId}|${productId ?? 'ALL'}|${sourceLocale}|${targetLocale}|${fold(source, sourceLocale)}`

  for (const e of snapshot.entries) {
    if (e.archivedAt) continue
    const key = scopeKey(e.accountId, e.productId, e.sourceLocale, e.targetLocale, e.source)
    let bucket = exactScopeIndex.get(key)
    if (!bucket) {
      bucket = []
      exactScopeIndex.set(key, bucket)
    }
    bucket.push(e)
  }

  const claimedByEntryId = new Map<string, { rowNumber: number; merged: Term }>()
  const rows: MergeRowAnalysis[] = []

  // Pass 1: Match each row individually against existing Customer Glossary entries
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    const provided = c.provided ?? DEFAULT_PROVIDED
    const pendingCategory = c.pendingCategory ?? null
    const incoming: Term = { ...c.term, provenance: 'customer_glossary' }
    const base: MergeRowAnalysis = {
      rawRowIndex: i,
      rowNumber: i + 1,
      status: 'added',
      term: incoming,
      originalTerm: incoming,
      provided,
      pendingCategory,
      changes: [],
      error: c.error,
      warning: '',
    }

    if (c.error) {
      rows.push({ ...base, status: 'invalid', pendingCategory: null })
      continue
    }

    const sameScope =
      exactScopeIndex.get(
        scopeKey(
          incoming.accountId,
          incoming.productId,
          incoming.sourceLocale,
          incoming.targetLocale,
          incoming.source,
        ),
      ) ?? []
    const customerMatches = sameScope.filter((e) => e.provenance === 'customer_glossary')
    const nonCustomerMatches = sameScope.filter((e) => e.provenance !== 'customer_glossary')

    const applyUpdateMatch = (existing: Entry): MergeRowAnalysis => {
      const merged = buildMergedTerm(existing, incoming, provided)
      const prevClaim = claimedByEntryId.get(existing.id)
      if (prevClaim) {
        return {
          ...base,
          status: 'invalid',
          matchedEntry: existing,
          term: merged,
          pendingCategory: null,
          error: sameMergedValues(prevClaim.merged, merged)
            ? `Duplicate row in file (already matched at row ${prevClaim.rowNumber}).`
            : `Conflicting update in file for the same Customer Glossary entry (first matched at row ${prevClaim.rowNumber}).`,
        }
      }
      claimedByEntryId.set(existing.id, { rowNumber: i + 1, merged })
      const changes = computeTermDiffs(existing, merged, snapshot, pendingCategory)
      if (changes.length === 0) {
        return {
          ...base,
          status: 'unchanged',
          matchedEntry: existing,
          term: merged,
          pendingCategory: null,
          changes: [],
        }
      }
      return {
        ...base,
        status: 'updated',
        matchedEntry: existing,
        term: merged,
        pendingCategory: provided.category ? pendingCategory : null,
        changes,
      }
    }

    // Check explicit operator resolution for ambiguous matches
    const res = resolutions[i]
    if (res?.action === 'skip') {
      rows.push({ ...base, status: 'skipped', pendingCategory: null })
      continue
    }
    if (res?.action === 'update') {
      const chosen = customerMatches.find((e) => e.id === res.entryId)
      if (chosen) {
        rows.push(applyUpdateMatch(chosen))
        continue
      }
    }
    if (res?.action === 'add') {
      rows.push({ ...base, status: 'added' })
      continue
    }

    // Protect existing User Glossary or legacy entries from silent overwrite
    const exactNonCustomerDup = nonCustomerMatches.find(
      (e) =>
        (e.partOfSpeech ?? null) === (incoming.partOfSpeech ?? null) &&
        nfc(e.source) === nfc(incoming.source) &&
        nfc(e.target) === nfc(incoming.target) &&
        nfc(e.notes) === nfc(incoming.notes),
    )
    if (exactNonCustomerDup && customerMatches.length === 0) {
      rows.push({
        ...base,
        status: 'invalid',
        pendingCategory: null,
        error:
          'Matches an existing User Glossary or legacy entry. Customer imports never overwrite user entries.',
      })
      continue
    }

    if (customerMatches.length === 0) {
      rows.push({ ...base, status: 'added' })
      continue
    }

    // Narrow Customer Glossary matches by Part of Speech
    let posPool: Entry[]
    if (provided.partOfSpeech) {
      const exactPos = customerMatches.filter((e) => e.partOfSpeech === incoming.partOfSpeech)
      const nullPos = customerMatches.filter((e) => e.partOfSpeech === null)
      if (exactPos.length > 0) {
        posPool = exactPos
      } else if (nullPos.length > 0) {
        rows.push({
          ...base,
          status: 'ambiguous',
          pendingCategory: null,
          ambiguousCandidates: nullPos,
          ambiguousReason:
            'Existing Customer Glossary entry has Unclassified Part of Speech. Choose whether to update it, add a new entry, or skip.',
        })
        continue
      } else {
        // Distinct explicit Part of Speech homograph -> add as new entry!
        rows.push({ ...base, status: 'added' })
        continue
      }
    } else {
      const distinctPos = new Set(customerMatches.map((e) => e.partOfSpeech ?? '__null__'))
      if (distinctPos.size > 1) {
        rows.push({
          ...base,
          status: 'ambiguous',
          pendingCategory: null,
          ambiguousCandidates: customerMatches,
          ambiguousReason: `Multiple Customer Glossary entries match "${incoming.source}" with different Parts of Speech. Choose the target entry to update, add an alternative, or skip.`,
        })
        continue
      }
      posPool = customerMatches
    }

    // Narrow Customer Glossary matches by contextual identity (notes)
    if (posPool.length === 1) {
      const single = posPool[0]
      const singleHasNote = Boolean(single.notes.trim())
      if (
        !singleHasNote ||
        !provided.notes ||
        nfc(single.notes) === nfc(incoming.notes) ||
        nfc(single.target) === nfc(incoming.target)
      ) {
        rows.push(applyUpdateMatch(single))
      } else {
        rows.push({
          ...base,
          status: 'ambiguous',
          pendingCategory: null,
          ambiguousCandidates: [single],
          ambiguousReason:
            'Existing Customer Glossary entry has a different translation and contextual note. Choose whether to update it, add a new contextual alternative, or skip.',
        })
      }
    } else {
      // Multiple contextual alternatives exist for the same source + POS
      const exactNoteMatches = provided.notes
        ? posPool.filter((e) => nfc(e.notes) === nfc(incoming.notes))
        : []
      if (exactNoteMatches.length === 1) {
        rows.push(applyUpdateMatch(exactNoteMatches[0]))
      } else if (!provided.notes) {
        // Only auto-match unchanged blank-note base if target also matches verbatim
        const exactUnchangedBase = posPool.filter(
          (e) =>
            !e.notes.trim() &&
            nfc(e.target) === nfc(incoming.target) &&
            computeTermDiffs(e, buildMergedTerm(e, incoming, provided), snapshot, pendingCategory)
              .length === 0,
        )
        if (exactUnchangedBase.length === 1) {
          rows.push(applyUpdateMatch(exactUnchangedBase[0]))
        } else {
          rows.push({
            ...base,
            status: 'ambiguous',
            pendingCategory: null,
            ambiguousCandidates: posPool,
            ambiguousReason: `Multiple contextual Customer Glossary entries exist for "${incoming.source}". Choose which entry to update, add a new alternative, or skip.`,
          })
        }
      } else {
        rows.push({
          ...base,
          status: 'ambiguous',
          pendingCategory: null,
          ambiguousCandidates: posPool,
          ambiguousReason: `Multiple contextual Customer Glossary entries exist for "${incoming.source}" and none matches the imported note. Choose which entry to update, add a new alternative, or skip.`,
        })
      }
    }
  }

  // Pass 2: Validate final merged destination state (updates + additions) for
  // cross-entry duplicates, blank-note overlaps, and contextual alternatives (including User Glossary overlaps).
  const updatedById = new Map<string, MergeRowAnalysis>()
  for (const r of rows) {
    if (r.status === 'updated' && r.matchedEntry) updatedById.set(r.matchedEntry.id, r)
  }

  const simulatedIndex = new Map<string, Term[]>()
  const conflictBucket = (term: Term) => {
    const key = `${term.accountId}\0${term.sourceLocale}\0${term.targetLocale}\0${fold(term.source, term.sourceLocale)}`
    let bucket = simulatedIndex.get(key)
    if (!bucket) {
      bucket = []
      simulatedIndex.set(key, bucket)
    }
    return bucket
  }
  for (const e of snapshot.entries) {
    if (e.archivedAt) continue
    const upd = updatedById.get(e.id)
    const effective = upd ? { ...upd.term, archivedAt: null } : e
    conflictBucket(effective).push(effective)
  }

  // Validate updated rows against simulated final state (excluding self)
  for (const r of rows) {
    if (r.status !== 'updated' || !r.matchedEntry) continue
    const bucket = conflictBucket(r.term)
    const { duplicates, alternatives, needsNote } = assess(bucket, r.term)
    if (duplicates.length > 0) {
      r.status = 'invalid'
      r.pendingCategory = null
      r.error = 'Update would duplicate another active entry in this scope.'
    } else if (needsNote) {
      r.status = 'invalid'
      r.pendingCategory = null
      r.error =
        'Two overlapping translations need context. Add a note to one or choose a different product.'
    } else if (alternatives.length > 0) {
      const other = alternatives[0]
      const ownerTag = other.provenance === 'user_contribution' ? ' [User Glossary]' : ''
      r.warning = `Contextual alternative (Review required): ${alternatives.length} overlapping translation(s) already exist, including ${productLabel(snapshot.products, other.productId)}${ownerTag} · ${other.target}${other.notes ? ' · Note: ' + other.notes : ' · (no note)'}. Confirm review below to keep both.`
    }
  }

  // Validate added rows (blank-note bases before noted alternatives, matching server batch order)
  const addOrder = rows
    .filter((r) => r.status === 'added')
    .sort((a, b) => Number(Boolean(a.term.notes.trim())) - Number(Boolean(b.term.notes.trim())))

  for (const r of addOrder) {
    const bucket = conflictBucket(r.term)
    const { duplicates, alternatives, needsNote } = assess(bucket, r.term)
    if (duplicates.length > 0) {
      const userDup = duplicates.some((d) => d.provenance === 'user_contribution')
      r.status = 'invalid'
      r.pendingCategory = null
      r.error = userDup
        ? 'Matches an existing User Glossary entry (never overwritten by customer import).'
        : 'Duplicate in this scope'
    } else if (needsNote) {
      r.status = 'invalid'
      r.pendingCategory = null
      r.error =
        'Two overlapping translations need context. Add a note to one or choose a different product.'
    } else {
      if (alternatives.length > 0) {
        const other = alternatives[0]
        const ownerTag = other.provenance === 'user_contribution' ? ' [User Glossary]' : ''
        r.warning = `Contextual alternative (Review required): ${alternatives.length} overlapping translation(s) already exist, including ${productLabel(snapshot.products, other.productId)}${ownerTag} · ${other.target}${other.notes ? ' · Note: ' + other.notes : ' · (no note)'}. Confirm review below to keep both.`
      }
      bucket.push({ ...r.term, archivedAt: null })
    }
  }

  // Pass 3: Collect proposed new categories strictly from valid committable rows
  const proposedCategories = collectProposedCategories(
    rows.map((r) => ({
      committable: r.status === 'added' || r.status === 'updated',
      categoryId: r.term.categoryId,
      pendingCategory: r.pendingCategory,
    })),
  )

  const commitItems: CustomerMergeItem[] = []
  let added = 0
  let updated = 0
  let unchanged = 0
  let ambiguous = 0
  let warnings = 0
  let invalid = 0
  let skipped = 0

  for (const r of rows) {
    if (r.status === 'added') {
      added++
      if (r.warning) warnings++
      commitItems.push({ mergeAction: 'create', term: r.term })
    } else if (r.status === 'updated' && r.matchedEntry) {
      updated++
      if (r.warning) warnings++
      commitItems.push({
        mergeAction: 'update',
        id: r.matchedEntry.id,
        revision: r.matchedEntry.revision,
        term: r.term,
        provided: r.provided,
      })
    } else if (r.status === 'unchanged') {
      unchanged++
    } else if (r.status === 'ambiguous') {
      ambiguous++
    } else if (r.status === 'invalid') {
      invalid++
    } else if (r.status === 'skipped') {
      skipped++
    }
  }

  return {
    rows,
    counts: {
      added,
      updated,
      unchanged,
      ambiguous,
      warnings,
      conflicts: ambiguous + warnings,
      invalid,
      skipped,
      committable: commitItems.length,
    },
    proposedCategories,
    commitItems,
    hasConflicts: warnings > 0,
    hasUnresolvedAmbiguous: ambiguous > 0,
  }
}
