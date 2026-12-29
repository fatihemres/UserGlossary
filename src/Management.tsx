import { useState, useEffect, useMemo, useRef } from 'react'
import { Dialog } from './Editor'
import { ProvenanceControl } from './ProvenanceControl'
import {
  batch,
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  read,
  records,
  StaleSessionError,
  write,
  type AuthSessionBinding,
} from './api'
import { parseFile } from './formats'
import { headers, maxBatchRows, maxBytes, maxRows, type Grid } from './formats/common'
import { parseDelimited } from './formats/text'
import {
  collectProposedCategories,
  FIELD_INDEX,
  foldCategory,
  mapping,
  PENDING_CATEGORY_PREFIX,
  preview,
  review,
  type ProposedCategory,
} from './domain/preview'
import {
  planCustomerMerge,
  type AmbiguousResolution,
  type CustomerMergeItem,
} from './domain/customerMerge'
import {
  buildRejectedRowsCsv,
  computeCreateConflicts,
  computeMergeConflicts,
  hasUnapprovedConflicts,
  planImportBatches,
  planMergeBatches,
  reconcileRemainingMergeItems,
  reconcileRemainingTerms,
  resolveMergeItemCategories,
  resolveTermCategories,
  revalidateValidEntries,
  runChunkedImport,
  runChunkedMerge,
  toConflictMap,
  type ImportBatchProgress,
  type ReviewedConflictItem,
} from './domain/importBatch'
import { UI_LABELS } from './domain/labels'
import { downloadExportFile } from './platform/files'
import type { Provenance, Scope, Term } from './domain/glossary'
import {
  categoryName,
  contributorLabel,
  partOfSpeechMeta,
  productLabel,
  type Entry,
  type MemberProfile,
  type Snapshot,
} from './domain/model'
import {
  canImportCustomerInScope,
  canImportUserInScope,
  canManageAccounts,
  canManageCategories,
  canManageProducts,
  canMergeCustomerInScope,
  canRestoreInScope,
  isAdmin,
} from './domain/permissions'

export type Mode = 'import' | 'archive' | 'move' | 'trash' | 'history'
type Props = {
  mode: Mode
  userId: string
  session: AuthSessionBinding
  profile: MemberProfile
  scope: Scope
  data: Snapshot
  entries: Entry[]
  online: boolean
  setImportActive?: (active: boolean) => void
  onOpenCategories?: () => void
  close: () => void
  refresh: () => void
}
type RecordRow = Awaited<ReturnType<typeof records>>[number]
const titles = {
  import: 'Import terms',
  archive: 'Archive terms',
  move: 'Change product',
  trash: 'Recycle bin',
  history: 'Term history',
}

const PRIMARY_MAPPING_INDICES = [
  FIELD_INDEX.source,
  FIELD_INDEX.target,
  FIELD_INDEX.product,
  FIELD_INDEX.category,
  FIELD_INDEX.partOfSpeech,
  FIELD_INDEX.provenance,
  FIELD_INDEX.notes,
]
const SECONDARY_MAPPING_INDICES = [
  FIELD_INDEX.ex1Source,
  FIELD_INDEX.ex1Target,
  FIELD_INDEX.ex2Source,
  FIELD_INDEX.ex2Target,
  FIELD_INDEX.ex3Source,
  FIELD_INDEX.ex3Target,
  FIELD_INDEX.ex4Source,
  FIELD_INDEX.ex4Target,
  FIELD_INDEX.account,
  FIELD_INDEX.sourceLocale,
  FIELD_INDEX.targetLocale,
]
const PREVIEW_PAGE_SIZE = 100
const CONFLICT_PAGE_SIZE = 10

function conflictReviewToken(item: ReviewedConflictItem): string {
  return `${item.key}\0${item.fingerprint}`
}

function ConflictReviewPanel({
  conflicts,
  reviewKey,
  headingLabel,
  listLabel,
  checkboxLabel,
  accepted,
  disabled,
  productName,
  onAcceptChange,
}: {
  conflicts: readonly ReviewedConflictItem[]
  reviewKey: string
  headingLabel: string
  listLabel: string
  checkboxLabel: string
  accepted: boolean
  disabled?: boolean
  productName: (id: string | null) => string
  onAcceptChange: (checked: boolean, reviewedConflicts: readonly ReviewedConflictItem[]) => void
}) {
  const [navState, setNavState] = useState<{
    key: string
    page: number
    showAll: boolean
    viewed: ReadonlySet<string>
  }>(() => ({
    key: reviewKey,
    page: 0,
    showAll: false,
    viewed: new Set(conflicts.slice(0, CONFLICT_PAGE_SIZE).map(conflictReviewToken)),
  }))

  const activeState =
    navState.key === reviewKey
      ? navState
      : {
          key: reviewKey,
          page: 0,
          showAll: false,
          viewed: new Set(conflicts.slice(0, CONFLICT_PAGE_SIZE).map(conflictReviewToken)),
        }

  const total = conflicts.length
  const totalPages = Math.max(1, Math.ceil(total / CONFLICT_PAGE_SIZE))
  const page = Math.min(activeState.page, totalPages - 1)
  const start = activeState.showAll ? 0 : page * CONFLICT_PAGE_SIZE
  const end = activeState.showAll ? total : Math.min(total, start + CONFLICT_PAGE_SIZE)
  const visibleConflicts = activeState.showAll ? conflicts : conflicts.slice(start, end)

  const viewedTokens = new Set(activeState.viewed)
  for (const item of visibleConflicts) viewedTokens.add(conflictReviewToken(item))
  const viewedCount = conflicts.reduce(
    (acc, item) => acc + (viewedTokens.has(conflictReviewToken(item)) ? 1 : 0),
    0,
  )
  const allInspected = total > 0 && viewedCount === total

  function goToPage(nextPage: number) {
    const clamped = Math.max(0, Math.min(totalPages - 1, nextPage))
    const nextStart = clamped * CONFLICT_PAGE_SIZE
    const nextSlice = conflicts.slice(nextStart, nextStart + CONFLICT_PAGE_SIZE)
    const nextViewed = new Set(viewedTokens)
    for (const item of nextSlice) nextViewed.add(conflictReviewToken(item))
    setNavState({
      key: reviewKey,
      page: clamped,
      showAll: false,
      viewed: nextViewed,
    })
  }

  function toggleShowAll() {
    const nextShowAll = !activeState.showAll
    const nextViewed = new Set(viewedTokens)
    if (nextShowAll) {
      for (const item of conflicts) nextViewed.add(conflictReviewToken(item))
    }
    setNavState({
      key: reviewKey,
      page,
      showAll: nextShowAll,
      viewed: nextViewed,
    })
  }

  return (
    <section className="conflict-review-panel" aria-label={headingLabel}>
      <div className="conflict-review-head">
        <strong>
          {headingLabel} ({total.toLocaleString()})
        </strong>
        <span className="conflict-review-range">
          {activeState.showAll || totalPages === 1
            ? `Showing all ${total.toLocaleString()} of ${total.toLocaleString()}`
            : `Showing ${(start + 1).toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()} (Page ${page + 1} of ${totalPages})`}
        </span>
      </div>
      <ul className="conflict-list" aria-label={listLabel} tabIndex={0}>
        {visibleConflicts.map((c) => (
          <li key={c.key} className="conflict-item">
            <div className="conflict-incoming">
              <strong dir="auto">
                <bdi>{c.source}</bdi>
              </strong>{' '}
              →{' '}
              <span dir="auto">
                <bdi>{c.target}</bdi>
              </span>{' '}
              <span className="conflict-meta">
                (Scope: {productName(c.productId)} · Note:{' '}
                <bdi>{c.notes.trim() ? c.notes : '(no note)'}</bdi>)
              </span>
            </div>
            <div className="conflict-alternatives">
              <span className="conflict-alt-label">Conflicts with:</span>
              {c.alternatives.map((a, idx) => (
                <div
                  key={a.id ? `${a.id}:${a.revision}` : `${idx}:${a.target}:${a.notes}`}
                  className="conflict-alt-row"
                >
                  <bdi>“{a.target}”</bdi>{' '}
                  <span className="conflict-meta">
                    · Scope: {productName(a.productId)} · Note:{' '}
                    <bdi>{a.notes.trim() ? a.notes : '(no note)'}</bdi>
                  </span>
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {totalPages > 1 && (
        <div className="conflict-pagination" role="group" aria-label="Conflict review pages">
          {!activeState.showAll && (
            <>
              <button
                type="button"
                disabled={disabled || page === 0}
                onClick={() => goToPage(page - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={disabled || page >= totalPages - 1}
                onClick={() => goToPage(page + 1)}
              >
                Next
              </button>
            </>
          )}
          <button type="button" disabled={disabled} onClick={toggleShowAll}>
            {activeState.showAll
              ? 'Show paginated'
              : `Show all (${total.toLocaleString()})`}
          </button>
        </div>
      )}
      {!allInspected && (
        <p className="field-hint" role="status">
          Inspect all {total.toLocaleString()} contextual conflicts before approving (
          {viewedCount.toLocaleString()} of {total.toLocaleString()} viewed). Use Next or Show all
          to review remaining conflicts.
        </p>
      )}
      <label className="checkbox-inline">
        <input
          type="checkbox"
          disabled={disabled || !allInspected}
          checked={accepted && allInspected}
          onChange={(e) => {
            const checked = e.target.checked && allInspected
            onAcceptChange(checked, checked ? conflicts : [])
          }}
        />
        {checkboxLabel}
      </label>
    </section>
  )
}

type PreviewFilter =
  | 'all'
  | 'valid'
  | 'errors'
  | 'warnings'
  | 'added'
  | 'updated'
  | 'unchanged'
  | 'conflicts'

export function Management({
  mode,
  userId,
  session,
  profile,
  scope,
  data,
  entries,
  online,
  setImportActive,
  onOpenCategories,
  close,
  refresh,
}: Props) {
  const canImportUser = canImportUserInScope(
    profile,
    scope.accountId || null,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data.products,
  )
  const canImportCustomer = canImportCustomerInScope(
    profile,
    scope.accountId || null,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data.products,
  )
  const canMergeCustomer = canMergeCustomerInScope(
    profile,
    scope.accountId || null,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data.products,
  )
  const canWriteCustomerGlossary = canImportCustomer || canMergeCustomer
  const canCreateCats = canManageCategories(profile)
  const canTrashCatalog =
    canManageAccounts(profile) ||
    canManageProducts(profile, scope.accountId || null) ||
    canCreateCats
  const canTrashTerms = canRestoreInScope(
    profile,
    scope.accountId || null,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data.products,
  )
  const canPermanentDelete = isAdmin(profile)

  const [grid, setGrid] = useState<Grid>()
  const [map, setMap] = useState<number[]>([])
  const [paste, setPaste] = useState('')
  const [header, setHeader] = useState(false)
  const [glossaryType, setGlossaryType] = useState<Provenance>(() =>
    !canImportUser && canWriteCustomerGlossary ? 'customer_glossary' : 'user_contribution',
  )
  const [customerMode, setCustomerMode] = useState<'merge' | 'add_only'>(() =>
    canMergeCustomer ? 'merge' : 'add_only',
  )
  const [preserveFileProvenance, setPreserveFileProvenance] = useState(true)
  const [approveNewCategories, setApproveNewCategories] = useState(false)
  const [resolutions, setResolutions] = useState<Record<number, AmbiguousResolution>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dest, setDest] = useState('')
  const [history, setHistory] = useState(mode === 'history' ? entries[0]?.id : undefined)
  const [catalog, setCatalog] = useState(!scope.accountId || (!canTrashTerms && canTrashCatalog))
  const [list, setList] = useState<RecordRow[]>()
  const [restore, setRestore] = useState<RecordRow>()
  const [permDelete, setPermDelete] = useState<RecordRow>()
  const [permDeleteConfirmed, setPermDeleteConfirmed] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [excludeInvalid, setExcludeInvalid] = useState(false)
  const [excludedCountAtCommit, setExcludedCountAtCommit] = useState(0)
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all')
  const [previewLimit, setPreviewLimit] = useState(PREVIEW_PAGE_SIZE)
  const [progress, setProgress] = useState<ImportBatchProgress | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [partialSnapshot, setPartialSnapshot] = useState<Snapshot | null>(null)
  const [resumeNote, setResumeNote] = useState('')
  const [resumeNeedsReview, setResumeNeedsReview] = useState(false)
  const [pendingResumeConflicts, setPendingResumeConflicts] = useState<ReviewedConflictItem[]>([])
  const [resumeReviewVersion, setResumeReviewVersion] = useState(0)
  // Keep intentional user Stop completely distinct from terminal mount/session disposal.
  const stopRequested = useRef(false)
  const disposed = useRef(false)
  const approvedConflictsRef = useRef<Map<string, string>>(new Map())
  const pendingImportTerms = useRef<Term[]>([])
  const pendingMergeItems = useRef<CustomerMergeItem[]>([])
  const activeImportKind = useRef<'create' | 'merge_customer'>('create')
  const generation = useRef(0)
  const activeData = partialSnapshot ?? data
  const account = activeData.accounts.find((a) => a.id === scope.accountId)!

  const isOperationActive = (opSession: AuthSessionBinding) =>
    !disposed.current && isAuthSessionActive(opSession)

  const setImportActiveRef = useRef(setImportActive)
  useEffect(() => {
    setImportActiveRef.current = setImportActive
  }, [setImportActive])

  useEffect(() => {
    disposed.current = false
    return () => {
      disposed.current = true
      setImportActiveRef.current?.(false)
    }
  }, [])

  useEffect(() => {
    if (!online || (mode !== 'trash' && !history) || !isAuthSessionActive(session)) return
    let active = true
    setList(undefined)
    records({ ...scope, accountId: scope.accountId || null, entryId: history, catalog }, session)
      .then((rows) => {
        if (active && !disposed.current && isAuthSessionActive(session)) setList(rows)
      })
      .catch((e) => {
        if (
          active &&
          !disposed.current &&
          isAuthSessionActive(session) &&
          !isStaleSessionError(e)
        ) {
          setError(explain(e))
        }
      })
    return () => {
      active = false
    }
  }, [mode, scope, history, catalog, online, session])

  function resetReviewState() {
    setAccepted(false)
    approvedConflictsRef.current = new Map()
    setPendingResumeConflicts([])
    setExcludeInvalid(false)
    setApproveNewCategories(false)
    setResolutions({})
    setError('')
    setPreviewFilter('all')
    setPreviewLimit(PREVIEW_PAGE_SIZE)
  }

  async function parse(file?: File) {
    const opSession = session
    if (!isOperationActive(opSession)) return
    const current = ++generation.current
    setGrid(undefined)
    resetReviewState()
    setExcludedCountAtCommit(0)
    setProgress(null)
    setPartialSnapshot(null)
    setResumeNote('')
    setResumeNeedsReview(false)
    setBusy(true)
    try {
      if (!file && new TextEncoder().encode(paste).length > maxBytes)
        throw new Error('Paste up to 16 MiB.')
      const result = file ? await parseFile(file) : parseDelimited(paste, '\t', header, 'tsv')
      if (generation.current === current && isOperationActive(opSession)) {
        setGrid(result)
        const nextMap = mapping(result, scope)
        setMap(nextMap)
        setPreserveFileProvenance(nextMap[FIELD_INDEX.provenance] >= 0)
      }
    } catch (e) {
      if (generation.current === current && isOperationActive(opSession))
        setError(e instanceof Error ? e.message : 'Could not parse the glossary.')
    } finally {
      if (generation.current === current && isOperationActive(opSession)) setBusy(false)
    }
  }

  function toggleFileHeader(nextHasHeader: boolean) {
    if (!grid?.rawDelimited) return
    try {
      const { text, sep, kind } = grid.rawDelimited
      const next = parseDelimited(text, sep, nextHasHeader, kind)
      setGrid(next)
      const nextMap = mapping(next, scope)
      setMap(nextMap)
      setPreserveFileProvenance(nextMap[FIELD_INDEX.provenance] >= 0)
      resetReviewState()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update heading setting.')
    }
  }

  const isCustomerMerge =
    mode === 'import' &&
    Boolean(grid) &&
    glossaryType === 'customer_glossary' &&
    customerMode === 'merge' &&
    canMergeCustomer

  const hasMappedProvenance = Boolean(grid && (map[FIELD_INDEX.provenance] ?? -1) >= 0)

  const candidates = useMemo(() => {
    if (grid) {
      const isLegacyFixedV1 = Boolean(grid.fixed && (map[FIELD_INDEX.provenance] ?? -1) < 0)
      const effectiveDefaultProv: Provenance | null =
        glossaryType === 'customer_glossary'
          ? 'customer_glossary'
          : isLegacyFixedV1
            ? null
            : 'user_contribution'
      return preview(grid, map, activeData, scope, {
        allowNewCategories: canCreateCats,
        defaultProvenance: effectiveDefaultProv,
        preserveFileProvenance:
          !isCustomerMerge &&
          glossaryType === 'user_contribution' &&
          preserveFileProvenance &&
          canImportCustomer,
      })
    }
    if (restore && !restore.kind) return [{ term: { ...scope, ...restore }, error: '' }]
    if (mode === 'move')
      return entries
        .filter((t) => t.productId !== (dest || null))
        .map((t) => ({ term: { ...t, productId: dest || null }, error: '' }))
    return []
  }, [
    grid,
    map,
    activeData,
    scope,
    glossaryType,
    isCustomerMerge,
    preserveFileProvenance,
    canCreateCats,
    canImportCustomer,
    restore,
    mode,
    entries,
    dest,
  ])

  const checks = useMemo(
    () => (isCustomerMerge ? [] : review(candidates, activeData, mode === 'import')),
    [isCustomerMerge, candidates, activeData, mode],
  )
  const mergePlan = useMemo(
    () => (isCustomerMerge ? planCustomerMerge(candidates, activeData, resolutions) : null),
    [isCustomerMerge, candidates, activeData, resolutions],
  )

  const invalid = useMemo(
    () => (mergePlan ? mergePlan.counts.invalid : checks.filter((c) => c.error).length),
    [mergePlan, checks],
  )
  const validCount = mergePlan ? mergePlan.counts.committable : checks.length - invalid
  const warningCount = useMemo(
    () => (mergePlan ? mergePlan.counts.conflicts : checks.filter((c) => c.warning).length),
    [mergePlan, checks],
  )

  const revalidation = useMemo(
    () => (mode === 'import' && !isCustomerMerge ? revalidateValidEntries(checks, activeData) : null),
    [mode, isCustomerMerge, checks, activeData],
  )
  const excludingInvalid = mode === 'import' && excludeInvalid && invalid > 0 && validCount > 0
  const effectiveInvalid = mergePlan
    ? excludingInvalid
      ? 0
      : mergePlan.counts.invalid
    : excludingInvalid
      ? (revalidation?.remainingInvalid ?? 0)
      : invalid
  const effectiveConflict = mergePlan
    ? mergePlan.hasConflicts
    : excludingInvalid
      ? (revalidation?.hasConflicts ?? false)
      : warningCount > 0
  const unresolvedAmbiguous = mergePlan ? mergePlan.hasUnresolvedAmbiguous : false

  const proposedCategories: ProposedCategory[] = useMemo(() => {
    if (mode !== 'import') return []
    if (mergePlan) return mergePlan.proposedCategories
    if (excludingInvalid && revalidation) return revalidation.proposedCategories
    return collectProposedCategories(
      checks.map((c) => ({
        committable: !c.error,
        categoryId: c.term.categoryId,
        pendingCategory: c.pendingCategory,
      })),
    )
  }, [mode, mergePlan, excludingInvalid, revalidation, checks])

  const mapped = map.filter((i) => i >= 0)
  const badMap =
    grid &&
    (map[FIELD_INDEX.source] < 0 ||
      map[FIELD_INDEX.target] < 0 ||
      new Set(mapped).size !== mapped.length)

  const items = useMemo(() => {
    if (restore?.kind) return [restore]
    if (mode === 'archive') return entries
    if (mergePlan) return mergePlan.commitItems
    if (excludingInvalid && revalidation) return revalidation.validTerms
    return checks.map((c) => c.term)
  }, [restore, mode, entries, mergePlan, excludingInvalid, revalidation, checks])
  const op = restore ? 'restore' : mode === 'import' ? 'create' : mode

  const plannedBatchesCount = useMemo(() => {
    if (mode !== 'import' || effectiveInvalid || unresolvedAmbiguous || badMap || items.length === 0)
      return 0
    if (mergePlan) return planMergeBatches(mergePlan.commitItems).length
    return planImportBatches(items as Term[]).length
  }, [mode, effectiveInvalid, unresolvedAmbiguous, badMap, items, mergePlan])

  const totalPreviewRows = mergePlan ? mergePlan.rows.length : checks.length
  const tooBig =
    mode === 'import'
      ? totalPreviewRows > maxRows
      : items.length > 1000 || new TextEncoder().encode(JSON.stringify(items)).length > 7000000

  const filteredChecks = useMemo(() => {
    const indexed = checks.map((entry, idx) => ({ ...entry, rowNumber: idx + 1 }))
    if (previewFilter === 'valid') return indexed.filter((c) => !c.error)
    if (previewFilter === 'errors') return indexed.filter((c) => Boolean(c.error))
    if (previewFilter === 'warnings') return indexed.filter((c) => Boolean(c.warning))
    return indexed
  }, [checks, previewFilter])

  const filteredMergeRows = useMemo(() => {
    if (!mergePlan) return []
    if (previewFilter === 'added') return mergePlan.rows.filter((r) => r.status === 'added')
    if (previewFilter === 'updated') return mergePlan.rows.filter((r) => r.status === 'updated')
    if (previewFilter === 'unchanged') return mergePlan.rows.filter((r) => r.status === 'unchanged')
    if (previewFilter === 'conflicts')
      return mergePlan.rows.filter((r) => r.status === 'ambiguous' || Boolean(r.warning))
    if (previewFilter === 'errors') return mergePlan.rows.filter((r) => r.status === 'invalid')
    return mergePlan.rows
  }, [mergePlan, previewFilter])

  const warningBreakdown = useMemo(() => {
    if (mode !== 'import' || totalPreviewRows === 0) return null
    const blocking: { label: string; count: number; explanation: string }[] = []
    const errList = mergePlan
      ? mergePlan.rows.filter((r) => r.status === 'invalid').map((r) => r.error)
      : checks.filter((c) => Boolean(c.error)).map((c) => c.error)
    const missingCount = errList.filter(
      (e) =>
        e === 'Source is required' ||
        e === 'Target is required' ||
        e === 'Source and target are required',
    ).length
    const dupCount = errList.filter((e) => /duplicate/i.test(e)).length
    const blankOverlapCount = errList.filter((e) => /Two overlapping translations/i.test(e)).length
    const userProtectedCount = errList.filter((e) => /User Glossary|legacy entry/i.test(e)).length
    const otherErrCount =
      errList.length - missingCount - dupCount - blankOverlapCount - userProtectedCount
    if (missingCount > 0) {
      blocking.push({
        label: 'Missing required fields',
        count: missingCount,
        explanation:
          'Source and Target are mandatory. Fix empty cells in the file or opt in to exclude invalid rows below.',
      })
    }
    if (dupCount > 0) {
      blocking.push({
        label: 'Exact duplicates',
        count: dupCount,
        explanation:
          'An identical active term (same source, target, scope, Part of Speech, and note) already exists in this scope or earlier in the file.',
      })
    }
    if (blankOverlapCount > 0) {
      blocking.push({
        label: 'Blank-note translation conflict',
        count: blankOverlapCount,
        explanation:
          'Two different translations for the same source in overlapping scopes (e.g., All and a product) cannot both have empty notes. Add a context note or target an unrelated product.',
      })
    }
    if (userProtectedCount > 0) {
      blocking.push({
        label: 'Protected User Glossary entries',
        count: userProtectedCount,
        explanation:
          'Customer Glossary imports never silently overwrite User Glossary or legacy entries.',
      })
    }
    if (otherErrCount > 0) {
      blocking.push({
        label: 'Metadata or validation errors',
        count: otherErrCount,
        explanation:
          'Check archived/unknown categories, out-of-scope products, invalid Part of Speech, provenance, or length limits.',
      })
    }
    const ambiguousCount = mergePlan ? mergePlan.counts.ambiguous : 0
    const reviewAlternativesCount = mergePlan
      ? mergePlan.counts.warnings
      : checks.filter((c) => Boolean(c.warning)).length
    if (blocking.length === 0 && ambiguousCount === 0 && reviewAlternativesCount === 0) return null
    return { blocking, ambiguousCount, reviewAlternativesCount }
  }, [mode, totalPreviewRows, mergePlan, checks])

  const hasPartialCommit =
    progress !== null &&
    (progress.status === 'cancelled' || progress.status === 'failed') &&
    (progress.committedTerms > 0 || progress.skippedExisting > 0)

  function downloadRejectedRows() {
    if (!grid) return
    const rejected = mergePlan
      ? mergePlan.rows
          .filter((r) => r.status === 'invalid')
          .map((r) => ({ rawRowIndex: r.rawRowIndex, rowNumber: r.rowNumber, reason: r.error }))
      : (revalidation?.rejected ?? [])
    if (rejected.length === 0) return
    const csv = buildRejectedRowsCsv(grid, rejected)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    downloadExportFile(csv, `rejected_glossary_rows_${stamp}.csv`)
  }

  async function ensureCategories(
    proposed: ProposedCategory[],
    currentSnapshot: Snapshot,
    opSession: AuthSessionBinding,
  ): Promise<{ categoryMap: Map<string, string>; nextRevision: number }> {
    const categoryMap = new Map<string, string>()
    for (const c of currentSnapshot.categories ?? []) {
      categoryMap.set(foldCategory(c.name), c.id)
    }
    let nextRevision = currentSnapshot.revision
    for (const item of proposed) {
      if (!isOperationActive(opSession)) throw new StaleSessionError()
      if (categoryMap.has(item.key)) continue
      try {
        const id = await write('category', 'create', { name: item.name, notes: '' }, opSession)
        if (!isOperationActive(opSession)) throw new StaleSessionError()
        categoryMap.set(item.key, id)
        nextRevision += 1
      } catch (err) {
        if (!isOperationActive(opSession) || isStaleSessionError(err)) {
          throw new StaleSessionError()
        }
        const code = (err as { code?: string })?.code
        if (code === '23505') {
          const fresh = await read(scope, opSession)
          if (!isOperationActive(opSession)) throw new StaleSessionError()
          for (const c of fresh.categories ?? []) {
            categoryMap.set(foldCategory(c.name), c.id)
          }
          // Only advance past a single concurrent creation of this exact category.
          // If additional concurrent workspace changes occurred, fail closed as stale.
          if (
            fresh.accountId === scope.accountId &&
            fresh.revision === nextRevision + 1 &&
            categoryMap.has(item.key)
          ) {
            nextRevision = fresh.revision
            continue
          }
          throw { message: 'Stale revision' }
        }
        throw err
      }
    }
    if (!isOperationActive(opSession)) throw new StaleSessionError()
    return { categoryMap, nextRevision }
  }

  async function executeCreateImport(
    termsToCommit: Term[],
    startRevision: number,
    skippedExisting: number,
    reviewedFlag: boolean,
    opSession: AuthSessionBinding,
  ) {
    if (!isOperationActive(opSession)) return
    activeImportKind.current = 'create'
    setBusy(true)
    setError('')
    setResumeNote('')
    setCancelling(false)
    stopRequested.current = false
    setImportActiveRef.current?.(true)

    try {
      const result = await runChunkedImport({
        scope,
        startRevision,
        reviewed: reviewedFlag,
        terms: termsToCommit,
        skippedExisting,
        isCancelled: () => stopRequested.current,
        isDisposed: () => !isOperationActive(opSession),
        isOnline: () => navigator.onLine,
        submitBatch: (ctx, chunk) => batch('create', ctx, chunk, opSession),
        explainError: explain,
        onProgress: (p) => {
          if (isOperationActive(opSession)) setProgress(p)
        },
      })

      if (!isOperationActive(opSession)) return
      if (result.status === 'disposed') {
        setBusy(false)
        return
      }
      if (result.status === 'completed') {
        refresh()
        return
      }
      setBusy(false)
      if (result.lastError) setError(result.lastError)
    } finally {
      if (isOperationActive(opSession)) {
        setImportActiveRef.current?.(false)
        setCancelling(false)
      }
    }
  }

  async function executeMergeImport(
    mergeItems: CustomerMergeItem[],
    startRevision: number,
    skippedExisting: number,
    reviewedFlag: boolean,
    opSession: AuthSessionBinding,
  ) {
    if (!isOperationActive(opSession)) return
    activeImportKind.current = 'merge_customer'
    setBusy(true)
    setError('')
    setResumeNote('')
    setCancelling(false)
    stopRequested.current = false
    setImportActiveRef.current?.(true)

    try {
      const result = await runChunkedMerge({
        scope,
        startRevision,
        reviewed: reviewedFlag,
        items: mergeItems,
        skippedExisting,
        isCancelled: () => stopRequested.current,
        isDisposed: () => !isOperationActive(opSession),
        isOnline: () => navigator.onLine,
        submitBatch: (ctx, chunk) => batch('merge_customer', ctx, chunk, opSession),
        explainError: explain,
        onProgress: (p) => {
          if (isOperationActive(opSession)) setProgress(p)
        },
      })

      if (!isOperationActive(opSession)) return
      if (result.status === 'disposed') {
        setBusy(false)
        return
      }
      if (result.status === 'completed') {
        refresh()
        return
      }
      setBusy(false)
      if (result.lastError) setError(result.lastError)
    } finally {
      if (isOperationActive(opSession)) {
        setImportActiveRef.current?.(false)
        setCancelling(false)
      }
    }
  }

  async function confirmPermanentDelete() {
    const opSession = session
    if (
      !permDelete ||
      !permDeleteConfirmed ||
      !canPermanentDelete ||
      !online ||
      !navigator.onLine ||
      busy ||
      !isOperationActive(opSession)
    )
      return
    setBusy(true)
    setError('')
    try {
      await write(
        'term',
        'permanent_delete',
        {
          id: permDelete.id,
          revision: permDelete.revision,
          confirmPermanentDelete: true,
        },
        opSession,
      )
      if (!isOperationActive(opSession)) return
      setPermDelete(undefined)
      setPermDeleteConfirmed(false)
      setBusy(false)
      // Reload Recycle Bin list and refresh workspace revision
      const fresh = await records(
        { ...scope, accountId: scope.accountId || null, catalog: false },
        opSession,
      )
      if (!isOperationActive(opSession)) return
      setList(fresh)
    } catch (e) {
      if (!isOperationActive(opSession)) return
      setBusy(false)
      if (isStaleSessionError(e)) return
      setError(explain(e))
    }
  }

  async function submit() {
    const opSession = session
    if (!online || !navigator.onLine || busy || !isOperationActive(opSession)) return
    if (mode === 'import') {
      if (isCustomerMerge) {
        if (!canWriteCustomerGlossary) {
          setError(UI_LABELS.customerPermissionNotice)
          return
        }
        const finalPlan = planCustomerMerge(candidates, activeData, resolutions)
        if (finalPlan.hasUnresolvedAmbiguous) {
          setError('Resolve or skip all ambiguous matches before importing.')
          return
        }
        if (!excludeInvalid && finalPlan.counts.invalid > 0) return
        if (finalPlan.commitItems.length === 0) return
        if (finalPlan.hasConflicts && !accepted) {
          setError('Confirm review of contextual alternatives before importing.')
          return
        }
        if (finalPlan.proposedCategories.length > 0 && !approveNewCategories) {
          setError('Approve creating the proposed new categories before importing.')
          return
        }
        setBusy(true)
        setError('')
        setImportActiveRef.current?.(true)
        try {
          const { categoryMap, nextRevision } = await ensureCategories(
            finalPlan.proposedCategories,
            activeData,
            opSession,
          )
          if (!isOperationActive(opSession)) return
          const resolvedItems = resolveMergeItemCategories(finalPlan.commitItems, categoryMap)
          const actualConflicts = computeMergeConflicts(resolvedItems, activeData)
          if (
            actualConflicts.length > 0 &&
            (!accepted || hasUnapprovedConflicts(actualConflicts, approvedConflictsRef.current))
          ) {
            setImportActiveRef.current?.(false)
            setAccepted(false)
            approvedConflictsRef.current = new Map()
            setError('Confirm review of all contextual alternatives before importing.')
            setBusy(false)
            return
          }
          setPendingResumeConflicts([])
          setResumeNeedsReview(false)
          setExcludedCountAtCommit(excludeInvalid ? finalPlan.counts.invalid : 0)
          pendingMergeItems.current = resolvedItems
          await executeMergeImport(resolvedItems, nextRevision, 0, accepted, opSession)
        } catch (err) {
          if (!isOperationActive(opSession)) return
          setImportActiveRef.current?.(false)
          setBusy(false)
          if (isStaleSessionError(err)) return
          setError(explain(err))
        }
        return
      }

      const finalCheck = revalidateValidEntries(checks, activeData)
      if (!excludeInvalid && finalCheck.rejected.length > 0) return
      if (finalCheck.remainingInvalid > 0 || finalCheck.validTerms.length === 0) {
        setError('Remaining valid entries still contain validation errors. Review before importing.')
        return
      }
      if (finalCheck.hasConflicts && !accepted) {
        setError('Confirm review of contextual alternatives before importing.')
        return
      }
      if (finalCheck.proposedCategories.length > 0 && !approveNewCategories) {
        setError('Approve creating the proposed new categories before importing.')
        return
      }
      setBusy(true)
      setError('')
      setImportActiveRef.current?.(true)
      try {
        const { categoryMap, nextRevision } = await ensureCategories(
          finalCheck.proposedCategories,
          activeData,
          opSession,
        )
        if (!isOperationActive(opSession)) return
        const resolvedTerms = resolveTermCategories(finalCheck.validTerms, categoryMap)
        const actualConflicts = computeCreateConflicts(resolvedTerms, activeData)
        if (
          actualConflicts.length > 0 &&
          (!accepted || hasUnapprovedConflicts(actualConflicts, approvedConflictsRef.current))
        ) {
          setImportActiveRef.current?.(false)
          setAccepted(false)
          approvedConflictsRef.current = new Map()
          setError('Confirm review of all contextual alternatives before importing.')
          setBusy(false)
          return
        }
        setPendingResumeConflicts([])
        setResumeNeedsReview(false)
        setExcludedCountAtCommit(excludeInvalid ? finalCheck.rejected.length : 0)
        pendingImportTerms.current = resolvedTerms
        await executeCreateImport(resolvedTerms, nextRevision, 0, accepted, opSession)
      } catch (err) {
        if (!isOperationActive(opSession)) return
        setImportActiveRef.current?.(false)
        setBusy(false)
        if (isStaleSessionError(err)) return
        setError(explain(err))
      }
      return
    }
    setBusy(true)
    setError('')
    try {
      if (restore?.kind)
        await write(
          restore.kind,
          'restore',
          { id: restore.id, revision: restore.revision },
          opSession,
        )
      else
        await batch(
          op,
          { ...scope, destination: dest || null, revision: activeData.revision, reviewed: accepted },
          items.map((t) => ({ id: (t as Entry).id, revision: (t as Entry).revision })),
          opSession,
        )
      if (!isOperationActive(opSession)) return
      refresh()
    } catch (e) {
      if (!isOperationActive(opSession)) return
      setBusy(false)
      if (isStaleSessionError(e)) return
      setError(explain(e) + ' Refresh before retrying.')
    }
  }

  async function resumeImport() {
    const opSession = session
    if (!navigator.onLine || busy || !isOperationActive(opSession)) return
    const isMergeResume = activeImportKind.current === 'merge_customer'
    if (isMergeResume && !pendingMergeItems.current.length) return
    if (!isMergeResume && !pendingImportTerms.current.length) return
    setBusy(true)
    setError('')
    setResumeNote('')
    try {
      const fresh = await read(scope, opSession)
      if (!isOperationActive(opSession)) return
      if (fresh.accountId !== scope.accountId) {
        setError('Destination account is no longer available. Close and refresh the workspace.')
        setBusy(false)
        return
      }
      setPartialSnapshot(fresh)
      if (isMergeResume) {
        const reconciled = reconcileRemainingMergeItems(pendingMergeItems.current, fresh)
        if (reconciled.invalidCount > 0) {
          setError(
            `Found ${reconciled.invalidCount.toLocaleString()} conflict or stale record(s) after refreshing. Close to inspect the updated glossary.`,
          )
          setBusy(false)
          return
        }
        if (reconciled.remaining.length === 0) {
          setResumeNote(
            `All ${reconciled.alreadySaved.length.toLocaleString()} Customer Glossary changes are already saved. No duplicate terms or repeated updates created.`,
          )
          refresh()
          return
        }
        const mergeNeedsRenewal =
          reconciled.hasConflicts &&
          (!accepted || hasUnapprovedConflicts(reconciled.conflicts, approvedConflictsRef.current))
        if (mergeNeedsRenewal) {
          setAccepted(false)
          approvedConflictsRef.current = new Map()
          setPendingResumeConflicts(reconciled.conflicts)
          setResumeReviewVersion((v) => v + 1)
          setResumeNeedsReview(true)
          setError(
            'New or changed contextual alternatives appeared while paused. Review them above, confirm approval, and click Resume remaining.',
          )
          setBusy(false)
          return
        }
        setPendingResumeConflicts([])
        setResumeNeedsReview(false)
        if (reconciled.alreadySaved.length > 0) {
          setResumeNote(
            `Verified against latest glossary: ${reconciled.alreadySaved.length.toLocaleString()} already-applied change(s) skipped safely; applying ${reconciled.remaining.length.toLocaleString()} remaining.`,
          )
        }
        if (!isOperationActive(opSession)) return
        await executeMergeImport(
          reconciled.remaining,
          fresh.revision,
          reconciled.alreadySaved.length,
          reconciled.hasConflicts && accepted,
          opSession,
        )
        return
      }

      const reconciled = reconcileRemainingTerms(pendingImportTerms.current, fresh)
      if (reconciled.invalidCount > 0) {
        setError(
          `Found ${reconciled.invalidCount.toLocaleString()} validation or conflict error(s) in the ${reconciled.remaining.length.toLocaleString()} remaining term(s) after refreshing. Close to inspect the updated glossary.`,
        )
        setBusy(false)
        return
      }
      if (reconciled.remaining.length === 0) {
        setResumeNote(
          `All ${reconciled.alreadySaved.length.toLocaleString()} valid terms are already saved in the glossary. No duplicates created.`,
        )
        refresh()
        return
      }
      const createNeedsRenewal =
        reconciled.hasConflicts &&
        (!accepted || hasUnapprovedConflicts(reconciled.conflicts, approvedConflictsRef.current))
      if (createNeedsRenewal) {
        setAccepted(false)
        approvedConflictsRef.current = new Map()
        setPendingResumeConflicts(reconciled.conflicts)
        setResumeReviewVersion((v) => v + 1)
        setResumeNeedsReview(true)
        setError(
          'New or changed contextual alternatives appeared in the glossary while paused. Review them above, confirm approval, and click Resume remaining.',
        )
        setBusy(false)
        return
      }
      setPendingResumeConflicts([])
      setResumeNeedsReview(false)
      if (reconciled.alreadySaved.length > 0) {
        setResumeNote(
          `Verified against latest glossary: ${reconciled.alreadySaved.length.toLocaleString()} already-saved term(s) skipped safely; importing ${reconciled.remaining.length.toLocaleString()} remaining.`,
        )
      }
      if (!isOperationActive(opSession)) return
      await executeCreateImport(
        reconciled.remaining,
        fresh.revision,
        reconciled.alreadySaved.length,
        reconciled.hasConflicts && accepted,
        opSession,
      )
    } catch (e) {
      if (!isOperationActive(opSession)) return
      setBusy(false)
      if (isStaleSessionError(e)) return
      setError(`Could not reconcile with latest glossary: ${explain(e)}`)
    }
  }

  const name = (id: string | null) => productLabel(activeData.products, id)
  const displayCat = (catId?: string, pendingName?: string | null) => {
    if (catId && catId.startsWith(PENDING_CATEGORY_PREFIX) && pendingName)
      return `${pendingName} (new)`
    return categoryName(activeData.categories, catId)
  }
  const autoMap = useMemo(() => (grid ? mapping(grid, scope) : []), [grid, scope])
  const hasSecondaryMapped = SECONDARY_MAPPING_INDICES.some((i) => (map[i] ?? -1) >= 0)
  const isImporting = mode === 'import' && progress?.status === 'running'
  const isPausedPartial =
    mode === 'import' && (progress?.status === 'cancelled' || progress?.status === 'failed')

  const initialConflicts = useMemo<ReviewedConflictItem[]>(() => {
    if (mode !== 'import' || !effectiveConflict || isImporting || isPausedPartial) return []
    if (mergePlan) return computeMergeConflicts(mergePlan.commitItems, activeData)
    const terms = revalidation?.validTerms ?? []
    return computeCreateConflicts(terms, activeData)
  }, [mode, effectiveConflict, isImporting, isPausedPartial, mergePlan, revalidation, activeData])

  const initialConflictReviewKey = useMemo(
    () =>
      initialConflicts.length === 0
        ? ''
        : `initial:${initialConflicts.map(conflictReviewToken).join('\n')}`,
    [initialConflicts],
  )
  const prevInitialConflictKeyRef = useRef(initialConflictReviewKey)
  useEffect(() => {
    if (isImporting || isPausedPartial) return
    if (prevInitialConflictKeyRef.current !== initialConflictReviewKey) {
      prevInitialConflictKeyRef.current = initialConflictReviewKey
      setAccepted(false)
      approvedConflictsRef.current = new Map()
    }
  }, [initialConflictReviewKey, isImporting, isPausedPartial])

  const resumeConflictReviewKey = useMemo(
    () =>
      `resume:${resumeReviewVersion}:${pendingResumeConflicts.map(conflictReviewToken).join('\n')}`,
    [resumeReviewVersion, pendingResumeConflicts],
  )

  function handleClose() {
    if (busy) return
    if (hasPartialCommit || isPausedPartial || Boolean(partialSnapshot)) refresh()
    else close()
  }

  function renderMappingField(i: number) {
    const h = headers[i]
    const locked =
      grid!.fixed ||
      busy ||
      isPausedPartial ||
      ((i === FIELD_INDEX.product || i >= FIELD_INDEX.account) &&
        autoMap[i] >= 0 &&
        grid!.columns[0] !== 'Column 1')
    const defaultLabel =
      i < 2
        ? 'Required'
        : i === FIELD_INDEX.product
          ? name(scope.productId)
          : i === FIELD_INDEX.category
            ? 'General'
            : i === FIELD_INDEX.partOfSpeech
              ? 'Unclassified'
              : i === FIELD_INDEX.provenance
                ? glossaryType === 'customer_glossary'
                  ? UI_LABELS.customerGlossary
                  : 'Default'
                : i >= FIELD_INDEX.account
                  ? 'Current selection'
                  : 'Empty'
    return (
      <label key={h}>
        {h}
        <select
          disabled={locked}
          value={map[i] ?? -1}
          onChange={(e) => {
            const nextMap = map.map((v, j) => (i === j ? Number(e.target.value) : v))
            setMap(nextMap)
            if (i === FIELD_INDEX.provenance) {
              setPreserveFileProvenance(nextMap[FIELD_INDEX.provenance] >= 0)
            }
            resetReviewState()
          }}
        >
          <option value={-1}>{defaultLabel}</option>
          {grid!.columns.map((v, j) => (
            <option key={j} value={j}>
              {j + 1}. {v}
            </option>
          ))}
        </select>
      </label>
    )
  }

  const savedTotal = progress ? progress.committedTerms + progress.skippedExisting : 0
  const pct =
    progress && progress.totalTerms > 0
      ? Math.min(100, Math.round((savedTotal / progress.totalTerms) * 100))
      : 0
  const skippedPreviewCount =
    (mergePlan ? mergePlan.counts.skipped : 0) + (excludingInvalid ? invalid : 0)
  const needsCategoryApproval = proposedCategories.length > 0 && !approveNewCategories

  return (
    <Dialog title={history ? 'Term history' : titles[mode]} close={handleClose}>
      <div className="management">
        {catalog ? (
          <p>
            Archived accounts, categories, and archived products for the current account. Restore
            the account first, then choose it to see its products.
          </p>
        ) : (
          <div className="summary">
            <strong>{account.name}</strong> ›{' '}
            {scope.productId ? 'All + ' + name(scope.productId) : UI_LABELS.allProducts} ›{' '}
            {scope.sourceLocale} → {scope.targetLocale}
          </div>
        )}
        {restore?.kind && (
          <p>
            Restore {restore.kind} <strong>{restore.source}</strong>?
          </p>
        )}
        {permDelete && canPermanentDelete && (
          <section className="perm-delete-confirm" aria-label="Permanent deletion confirmation">
            <aside className="warning">
              <strong>Permanently delete archived term?</strong>
              <p>
                <strong dir="auto">{permDelete.source}</strong> →{' '}
                <strong dir="auto">{permDelete.target}</strong> (
                {permDelete.scope === 'General' ? 'All' : permDelete.scope})
              </p>
              <p>
                This action is Admin-only and cannot be undone. The active and archived glossary
                record will be permanently removed, while an independent permanent-deletion audit
                record is preserved in {UI_LABELS.terminologyAuditTab}.
              </p>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={permDeleteConfirmed}
                  onChange={(e) => setPermDeleteConfirmed(e.target.checked)}
                />
                I understand this entry will be permanently removed while preserving its audit
                record.
              </label>
            </aside>
            <footer>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPermDelete(undefined)
                  setPermDeleteConfirmed(false)
                  setError('')
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="destructive"
                disabled={busy || !online || !permDeleteConfirmed}
                onClick={() => void confirmPermanentDelete()}
              >
                {busy ? 'Deleting…' : 'Confirm permanent deletion'}
              </button>
            </footer>
          </section>
        )}
        {mode === 'trash' && !history && !restore && !permDelete && (
          <div className="actions trash-actions">
            {account && canTrashTerms && canTrashCatalog && (
              <button
                type="button"
                disabled={!online}
                onClick={() => {
                  setCatalog(!catalog)
                  setList(undefined)
                  setError('')
                }}
              >
                {catalog ? 'Archived terms' : 'Archived accounts, products and categories'}
              </button>
            )}
            {canCreateCats && onOpenCategories && (
              <button type="button" disabled={!online} onClick={onOpenCategories}>
                {UI_LABELS.manageCategories}
              </button>
            )}
          </div>
        )}
        {mode === 'import' && (
          <>
            <div
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                if (busy || isPausedPartial) return
                if (e.dataTransfer.files.length === 1) void parse(e.dataTransfer.files[0])
                else {
                  setGrid(undefined)
                  setError('Drop a single glossary file.')
                }
              }}
            >
              <label>
                Drop one glossary here or choose a file
                <input
                  type="file"
                  disabled={busy || isPausedPartial}
                  accept=".md,.csv,.tsv,.txt,.json,.xlsx,.xls,.xml,.tbx"
                  onChange={(e) => {
                    if (e.target.files?.[0]) void parse(e.target.files[0])
                    e.target.value = ''
                  }}
                />
              </label>
              <small>
                MD, XLSX, XLS, CSV, TSV, TXT, JSON, XML or TBX · up to 16 MiB · up to{' '}
                {maxRows.toLocaleString()} rows (auto-batched in chunks of up to {maxBatchRows})
              </small>
            </div>
            {!isImporting && !isPausedPartial && (
              <>
                <div className="import-provenance">
                  <ProvenanceControl
                    value={glossaryType}
                    onChange={(next) => {
                      if (!next) return
                      setGlossaryType(next)
                      resetReviewState()
                    }}
                    disabled={busy}
                    canWriteUserGlossary={canImportUser}
                    canWriteCustomerGlossary={canWriteCustomerGlossary}
                    hint={
                      glossaryType === 'customer_glossary'
                        ? customerMode === 'merge' && canMergeCustomer
                          ? 'Updates unambiguous Customer Glossary matches, adds new terms, leaves unchanged and absent terms untouched, and never overwrites User Glossary entries.'
                          : 'Adds new Customer Glossary terms only without updating existing entries.'
                        : hasMappedProvenance && preserveFileProvenance && canImportCustomer
                          ? 'Native V2 file provenance is preserved per row.'
                          : 'Imports new terms into User Glossary without modifying existing entries.'
                    }
                  />
                  {glossaryType === 'customer_glossary' && canWriteCustomerGlossary && (
                    <div
                      className="customer-mode-row"
                      role="radiogroup"
                      aria-label="Customer import mode"
                    >
                      {canMergeCustomer && (
                        <label className="checkbox-inline">
                          <input
                            type="radio"
                            name="customer-import-mode"
                            disabled={busy}
                            checked={customerMode === 'merge'}
                            onChange={() => {
                              setCustomerMode('merge')
                              resetReviewState()
                            }}
                          />
                          {UI_LABELS.customerMergeMode}
                        </label>
                      )}
                      {canImportCustomer && (
                        <label className="checkbox-inline">
                          <input
                            type="radio"
                            name="customer-import-mode"
                            disabled={busy}
                            checked={customerMode === 'add_only'}
                            onChange={() => {
                              setCustomerMode('add_only')
                              resetReviewState()
                            }}
                          />
                          {UI_LABELS.customerAddOnlyMode}
                        </label>
                      )}
                    </div>
                  )}
                  {glossaryType === 'user_contribution' && hasMappedProvenance && canImportCustomer && (
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={preserveFileProvenance}
                        onChange={(e) => {
                          setPreserveFileProvenance(e.target.checked)
                          resetReviewState()
                        }}
                      />
                      {UI_LABELS.preserveFileProvenance}
                    </label>
                  )}
                </div>
                <label>
                  Paste spreadsheet rows
                  <textarea
                    rows={2}
                    disabled={busy}
                    value={paste}
                    placeholder="Source, target, optional product and notes (tab-separated)"
                    onChange={(e) => {
                      setPaste(e.target.value)
                      setGrid(undefined)
                    }}
                  />
                </label>
                <div className="bar">
                  <label>
                    <input
                      type="checkbox"
                      checked={header}
                      onChange={(e) => {
                        setHeader(e.target.checked)
                        setGrid(undefined)
                      }}
                    />{' '}
                    First row has headings
                  </label>
                  <button disabled={busy || !paste} onClick={() => parse()}>
                    Preview paste
                  </button>
                </div>
              </>
            )}
            {grid && !isImporting && !isPausedPartial && (
              <>
                {grid.note && <p className="field-hint">{grid.note}</p>}
                {grid.rawDelimited && !paste && (
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={grid.rawDelimited.hasHeader}
                      onChange={(e) => toggleFileHeader(e.target.checked)}
                    />
                    Uploaded file: first row has headings
                  </label>
                )}
                <h3>Column mapping</h3>
                <div className="mapping">{PRIMARY_MAPPING_INDICES.map(renderMappingField)}</div>
                <details className="mapping-extra" open={hasSecondaryMapped || undefined}>
                  <summary>Examples &amp; metadata columns (Examples 1–4, Account, Locales)</summary>
                  <div className="mapping">{SECONDARY_MAPPING_INDICES.map(renderMappingField)}</div>
                </details>
                <p>
                  Blank or unmapped product uses {name(scope.productId)}. Use All or General for an
                  account-wide term. Missing Category defaults to General; new non-archived
                  categories are proposed for approval below. Unmapped Part of Speech stays
                  Unclassified. Extra unmapped columns are ignored.
                </p>
                {badMap && <p role="alert">Map source and target. Use each column once.</p>}
              </>
            )}
          </>
        )}
        {mode === 'move' && (
          <label>
            Destination product
            <select
              disabled={busy}
              value={dest}
              onChange={(e) => {
                setDest(e.target.value)
                setAccepted(false)
              }}
            >
              <option value="">All</option>
              {activeData.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {(history || (mode === 'trash' && !restore && !permDelete)) && (
          <>
            {history && mode === 'trash' && (
              <button disabled={!online} onClick={() => setHistory(undefined)}>
                Back to recycle bin
              </button>
            )}
            {!list && !error && <p>Loading…</p>}
            {list?.length === 0 && <p>No records in this scope.</p>}
            {list?.map((r) => (
              <article key={r.id ?? r.revision}>
                <strong>
                  <bdi>{r.source}</bdi>
                  {r.kind ? (
                    ' · ' + r.kind
                  ) : (
                    <>
                      {' '}
                      → <bdi>{r.target}</bdi> · {r.scope === 'General' ? 'All' : r.scope}
                    </>
                  )}
                </strong>
                <div dir="auto">{r.notes}</div>
                <small>
                  {r.operation ?? 'Archived'} · r{r.revision} · {new Date(r.at).toLocaleString()}
                  {r.actor &&
                    ' · ' +
                      (contributorLabel(r.actorName, r.actor === userId, Boolean(r.actor)) ??
                        'Team member')}
                </small>
                {!history && (
                  <footer>
                    {!r.kind && (
                      <button disabled={!online} onClick={() => setHistory(r.id)}>
                        History
                      </button>
                    )}
                    {r.inactive ? (
                      <span>
                        {r.inactiveCategory && !r.inactiveProduct
                          ? 'Restore the category first.'
                          : r.inactiveProduct && r.inactiveCategory
                            ? 'Restore the product and category first.'
                            : 'Restore the product first.'}
                      </span>
                    ) : (
                      <button
                        disabled={!online}
                        onClick={() => {
                          setRestore(r)
                          setAccepted(false)
                        }}
                      >
                        Restore
                      </button>
                    )}
                    {!r.kind && canPermanentDelete && (
                      <button
                        type="button"
                        className="danger plain"
                        disabled={!online}
                        onClick={() => {
                          setPermDelete(r)
                          setPermDeleteConfirmed(false)
                          setError('')
                        }}
                      >
                        {UI_LABELS.permanentDelete}
                      </button>
                    )}
                  </footer>
                )}
              </article>
            ))}
          </>
        )}
        {mode === 'archive' && (
          <p>
            Archive {items.length} selected terms? They will leave active views and exports. You can
            restore them from the recycle bin.
          </p>
        )}
        {mode === 'move' && !items.length && <p>All selected terms already have this product.</p>}

        {/* Live chunked import progress & partial-import report */}
        {progress && (
          <section className="import-progress" aria-live="polite">
            <div className="bar">
              <strong>
                {progress.status === 'running'
                  ? `Importing batch ${progress.currentBatch} of ${progress.totalBatches}`
                  : progress.status === 'cancelled'
                    ? 'Import stopped'
                    : progress.status === 'failed'
                      ? 'Import interrupted'
                      : 'Import complete'}
              </strong>
              <span>{pct}%</span>
            </div>
            <progress max={Math.max(1, progress.totalTerms)} value={savedTotal} />
            <div className="progress-stats">
              <span>
                Saved: <strong>{savedTotal.toLocaleString()}</strong> of{' '}
                {progress.totalTerms.toLocaleString()}
              </span>
              {excludedCountAtCommit > 0 && (
                <span>Excluded invalid: {excludedCountAtCommit.toLocaleString()}</span>
              )}
              {progress.skippedExisting > 0 && (
                <span>Already saved (skipped): {progress.skippedExisting.toLocaleString()}</span>
              )}
              <span>Remaining: {progress.remainingTerms.toLocaleString()}</span>
              <span>
                Batches completed: {progress.completedBatches} of {progress.totalBatches}
              </span>
            </div>
            {cancelling && <p role="status">Stopping safely after the current batch finishes…</p>}
            {progress.status === 'cancelled' && (
              <p className="field-hint">
                Stopped cleanly after batch {progress.completedBatches} of {progress.totalBatches}.{' '}
                {savedTotal.toLocaleString()} change(s) were saved;{' '}
                {progress.remainingTerms.toLocaleString()} remain unimported. You can safely resume
                remaining items without creating duplicates.
              </p>
            )}
            {resumeNeedsReview && pendingResumeConflicts.length > 0 && (
              <div className="resume-conflicts">
                <ConflictReviewPanel
                  conflicts={pendingResumeConflicts}
                  reviewKey={resumeConflictReviewKey}
                  headingLabel="Updated contextual conflicts"
                  listLabel="Updated contextual conflicts"
                  checkboxLabel="I reviewed the updated contextual alternatives."
                  accepted={accepted}
                  disabled={busy}
                  productName={name}
                  onAcceptChange={(checked, reviewedConflicts) => {
                    setAccepted(checked)
                    approvedConflictsRef.current = checked
                      ? toConflictMap(reviewedConflicts)
                      : new Map()
                  }}
                />
              </div>
            )}
          </section>
        )}

        {resumeNote && <p role="status">{resumeNote}</p>}

        {totalPreviewRows > 0 && !isImporting && !isPausedPartial && (
          <>
            <div className="bar preview-head">
              <h3>
                Preview · {totalPreviewRows} rows · {invalid} errors
                {warningCount > 0
                  ? ` · ${warningCount} ${mergePlan ? 'conflicts' : 'warnings'}`
                  : ''}
              </h3>
              {mergePlan ? (
                <div className="preview-filters" role="group" aria-label="Filter preview rows">
                  <button
                    type="button"
                    className={previewFilter === 'all' ? 'active' : undefined}
                    onClick={() => {
                      setPreviewFilter('all')
                      setPreviewLimit(PREVIEW_PAGE_SIZE)
                    }}
                  >
                    All ({mergePlan.rows.length})
                  </button>
                  {mergePlan.counts.added > 0 && (
                    <button
                      type="button"
                      className={previewFilter === 'added' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('added')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      Added ({mergePlan.counts.added})
                    </button>
                  )}
                  {mergePlan.counts.updated > 0 && (
                    <button
                      type="button"
                      className={previewFilter === 'updated' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('updated')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      Updated ({mergePlan.counts.updated})
                    </button>
                  )}
                  {mergePlan.counts.unchanged > 0 && (
                    <button
                      type="button"
                      className={previewFilter === 'unchanged' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('unchanged')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      Unchanged ({mergePlan.counts.unchanged})
                    </button>
                  )}
                  {mergePlan.counts.conflicts > 0 && (
                    <button
                      type="button"
                      className={previewFilter === 'conflicts' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('conflicts')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      Conflicts ({mergePlan.counts.conflicts})
                    </button>
                  )}
                  {mergePlan.counts.invalid > 0 && (
                    <button
                      type="button"
                      className={previewFilter === 'errors' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('errors')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      Invalid ({mergePlan.counts.invalid})
                    </button>
                  )}
                </div>
              ) : (
                (invalid > 0 || warningCount > 0) && (
                  <div className="preview-filters" role="group" aria-label="Filter preview rows">
                    <button
                      type="button"
                      className={previewFilter === 'all' ? 'active' : undefined}
                      onClick={() => {
                        setPreviewFilter('all')
                        setPreviewLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      All ({checks.length})
                    </button>
                    {invalid > 0 && (
                      <>
                        <button
                          type="button"
                          className={previewFilter === 'valid' ? 'active' : undefined}
                          onClick={() => {
                            setPreviewFilter('valid')
                            setPreviewLimit(PREVIEW_PAGE_SIZE)
                          }}
                        >
                          Valid ({validCount})
                        </button>
                        <button
                          type="button"
                          className={previewFilter === 'errors' ? 'active' : undefined}
                          onClick={() => {
                            setPreviewFilter('errors')
                            setPreviewLimit(PREVIEW_PAGE_SIZE)
                          }}
                        >
                          Errors ({invalid})
                        </button>
                      </>
                    )}
                    {warningCount > 0 && (
                      <button
                        type="button"
                        className={previewFilter === 'warnings' ? 'active' : undefined}
                        onClick={() => {
                          setPreviewFilter('warnings')
                          setPreviewLimit(PREVIEW_PAGE_SIZE)
                        }}
                      >
                        Warnings ({warningCount})
                      </button>
                    )}
                  </div>
                )
              )}
            </div>

            {mode === 'import' && (
              <div className="import-counts" aria-live="polite">
                {mergePlan ? (
                  <>
                    <span>
                      {UI_LABELS.importCounts.added}:{' '}
                      <strong>{mergePlan.counts.added.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.updated}:{' '}
                      <strong>{mergePlan.counts.updated.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.unchanged}:{' '}
                      <strong>{mergePlan.counts.unchanged.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.conflicts}:{' '}
                      <strong>{mergePlan.counts.conflicts.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.invalid}:{' '}
                      <strong>{mergePlan.counts.invalid.toLocaleString()}</strong>
                    </span>
                    {skippedPreviewCount > 0 && (
                      <span>
                        {UI_LABELS.importCounts.skipped}:{' '}
                        <strong>{skippedPreviewCount.toLocaleString()}</strong>
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span>
                      {UI_LABELS.importCounts.valid}: <strong>{validCount.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.invalid}: <strong>{invalid.toLocaleString()}</strong>
                    </span>
                    <span>
                      {UI_LABELS.importCounts.skipped}:{' '}
                      <strong>{skippedPreviewCount.toLocaleString()}</strong>
                    </span>
                  </>
                )}
              </div>
            )}

            {mode === 'import' &&
              mergePlan &&
              mergePlan.counts.committable === 0 &&
              mergePlan.counts.unchanged > 0 &&
              mergePlan.counts.invalid === 0 &&
              mergePlan.counts.ambiguous === 0 && (
                <p role="status">
                  All {mergePlan.counts.unchanged.toLocaleString()} entries already match the
                  current Customer Glossary. No changes to import.
                </p>
              )}

            {warningBreakdown && (
              <section
                className="validation-guide"
                aria-label="Import validation summary"
              >
                {warningBreakdown.blocking.length > 0 && (
                  <div className="validation-group blocking">
                    <strong>Blocking errors — must be fixed or excluded before import</strong>
                    <ul>
                      {warningBreakdown.blocking.map((b) => (
                        <li key={b.label}>
                          <strong>
                            {b.label} ({b.count}):
                          </strong>{' '}
                          {b.explanation}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {warningBreakdown.ambiguousCount > 0 && (
                  <div className="validation-group blocking">
                    <strong>
                      Ambiguous matches ({warningBreakdown.ambiguousCount}) — choose a resolution
                      per row
                    </strong>
                    <p>
                      Multiple Customer Glossary entries match (or Part of Speech / notes differ).
                      Entries are never matched blindly by source alone; choose whether to update a
                      specific entry, add an alternative, or skip.
                    </p>
                  </div>
                )}
                {warningBreakdown.reviewAlternativesCount > 0 && (
                  <div className="validation-group advisory">
                    <strong>
                      Review warnings ({warningBreakdown.reviewAlternativesCount}) — non-blocking
                      contextual alternatives
                    </strong>
                    <p>
                      Another active translation already exists for the same source in this or an
                      overlapping scope (All or product), differentiated by context notes. Review
                      them below and confirm the checkbox to keep both translations.
                    </p>
                  </div>
                )}
              </section>
            )}

            {mode === 'import' && proposedCategories.length > 0 && (
              <section
                className="new-categories-panel"
                aria-label={UI_LABELS.proposedCategoriesHeading}
              >
                <strong>
                  {UI_LABELS.proposedCategoriesHeading} ({proposedCategories.length})
                </strong>
                <div className="category-chips">
                  {proposedCategories.map((c) => (
                    <span key={c.key} className="chip category">
                      <bdi>{c.name}</bdi> ({c.count})
                    </span>
                  ))}
                </div>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    checked={approveNewCategories}
                    onChange={(e) => setApproveNewCategories(e.target.checked)}
                  />
                  {UI_LABELS.approveNewCategories(proposedCategories.length)}
                </label>
                <small className="field-hint">
                  Categories are created only for valid imported entries. Normalized equivalents
                  reuse existing active categories; archived categories are never silently
                  reactivated.
                </small>
              </section>
            )}

            {mode === 'import' && invalid > 0 && grid && (
              <section className="rejected-panel" aria-label="Invalid rows handling">
                <div className="bar">
                  <strong>
                    {invalid.toLocaleString()} invalid {invalid === 1 ? 'row' : 'rows'} detected
                  </strong>
                  <button type="button" onClick={downloadRejectedRows}>
                    Download rejected rows (.csv)
                  </button>
                </div>
                {validCount > 0 ? (
                  <>
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        checked={excludeInvalid}
                        onChange={(e) => {
                          setExcludeInvalid(e.target.checked)
                          setAccepted(false)
                          setError('')
                        }}
                      />
                      Exclude {invalid.toLocaleString()} invalid {invalid === 1 ? 'row' : 'rows'}{' '}
                      and import {validCount.toLocaleString()} valid{' '}
                      {validCount === 1 ? 'entry' : 'entries'}
                    </label>
                    <small className="field-hint">
                      {excludingInvalid
                        ? mergePlan
                          ? `Validated ${mergePlan.counts.committable.toLocaleString()} committable entries (${mergePlan.counts.added} added, ${mergePlan.counts.updated} updated; ${invalid.toLocaleString()} invalid rows will be skipped).`
                          : `Revalidated ${revalidation?.validTerms.length.toLocaleString() ?? 0} remaining valid entries against the live glossary (${revalidation?.remainingInvalid ?? 0} errors; ${invalid.toLocaleString()} invalid rows will be skipped).`
                        : 'Invalid rows are never silently skipped. Fix the file, download rejected rows, or explicitly exclude invalid rows above.'}
                    </small>
                  </>
                ) : (
                  <small className="field-hint">
                    No valid entries remain to import. Download rejected rows to inspect and fix the
                    errors.
                  </small>
                )}
              </section>
            )}

            {mode === 'import' && plannedBatchesCount > 1 && (
              <p className="field-hint">
                Large import: all {items.length.toLocaleString()} valid entries have been validated.
                They will be committed sequentially in {plannedBatchesCount} bounded batches (up to{' '}
                {maxBatchRows} terms per batch).
              </p>
            )}

            <div className="preview">
              <div>
                <strong>Row · Source</strong>
                <strong>Target</strong>
                <strong>Product · Category</strong>
                <strong>Notes</strong>
              </div>
              {mergePlan
                ? filteredMergeRows.slice(0, previewLimit).map((r) => {
                    const pos = partOfSpeechMeta(r.term.partOfSpeech)
                    const cat = displayCat(r.term.categoryId, r.pendingCategory?.name)
                    const exCount = r.term.examples?.length ?? 0
                    const hasResolution = Object.hasOwn(resolutions, r.rawRowIndex)
                    return (
                      <div
                        key={r.rowNumber}
                        className={
                          (r.status === 'invalid' && excludingInvalid) ||
                          r.status === 'unchanged' ||
                          r.status === 'skipped'
                            ? 'row-excluded'
                            : undefined
                        }
                      >
                        <span>
                          {r.rowNumber}. <bdi>{r.term.source}</bdi>
                          {pos && <small className="preview-pos"> ({pos.abbrev})</small>}{' '}
                          <span className={`status-badge status-${r.status}`}>
                            {r.status === 'added'
                              ? 'Added'
                              : r.status === 'updated'
                                ? 'Updated'
                                : r.status === 'unchanged'
                                  ? 'Unchanged'
                                  : r.status === 'ambiguous'
                                    ? 'Ambiguous'
                                    : r.status === 'skipped'
                                      ? 'Skipped'
                                      : 'Invalid'}
                          </span>
                        </span>
                        <bdi>{r.term.target}</bdi>
                        <span>
                          {name(r.term.productId)} · {cat}
                          {exCount > 0 && (
                            <small className="preview-pos">
                              {' '}
                              · {exCount} {exCount === 1 ? 'ex' : 'exs'}
                            </small>
                          )}
                        </span>
                        <bdi>{r.term.notes}</bdi>

                        {r.status === 'updated' && r.changes.length > 0 && (
                          <div className="diff-list">
                            {r.changes.map((d) => (
                              <span key={d.field} className="diff-item">
                                <strong>{d.field}:</strong>{' '}
                                <del dir="auto">{d.before}</del> → <ins dir="auto">{d.after}</ins>
                              </span>
                            ))}
                          </div>
                        )}

                        {r.status === 'ambiguous' && r.ambiguousCandidates && (
                          <div className="ambiguous-box">
                            <span className="warning">{r.ambiguousReason}</span>
                            <label>
                              Resolve row {r.rowNumber}
                              <select
                                aria-label={`Resolve ambiguous match for row ${r.rowNumber}`}
                                value=""
                                onChange={(e) => {
                                  const val = e.target.value
                                  if (!val) return
                                  if (val === 'skip') {
                                    setResolutions((prev) => ({
                                      ...prev,
                                      [r.rawRowIndex]: { action: 'skip' },
                                    }))
                                  } else if (val === 'add') {
                                    setResolutions((prev) => ({
                                      ...prev,
                                      [r.rawRowIndex]: { action: 'add' },
                                    }))
                                  } else if (val.startsWith('update:')) {
                                    setResolutions((prev) => ({
                                      ...prev,
                                      [r.rawRowIndex]: {
                                        action: 'update',
                                        entryId: val.slice('update:'.length),
                                      },
                                    }))
                                  }
                                  setAccepted(false)
                                }}
                              >
                                <option value="">Choose resolution…</option>
                                {r.ambiguousCandidates.map((cand) => {
                                  const cPos = partOfSpeechMeta(cand.partOfSpeech)
                                  return (
                                    <option key={cand.id} value={'update:' + cand.id}>
                                      Update: {cand.target}
                                      {cPos ? ` (${cPos.label})` : ' (Unclassified)'}
                                      {cand.notes ? ` — ${cand.notes}` : ' — (no note)'}
                                    </option>
                                  )
                                })}
                                <option value="add">Add as new contextual alternative</option>
                                <option value="skip">Skip (do not change)</option>
                              </select>
                            </label>
                          </div>
                        )}

                        {hasResolution && r.status !== 'ambiguous' && (
                          <div className="ambiguous-resolved">
                            <small className="field-hint">
                              Manual resolution applied ({resolutions[r.rawRowIndex].action}).
                            </small>
                            <button
                              type="button"
                              className="plain"
                              onClick={() => {
                                setResolutions((prev) => {
                                  const next = { ...prev }
                                  delete next[r.rawRowIndex]
                                  return next
                                })
                                setAccepted(false)
                              }}
                            >
                              Reset
                            </button>
                          </div>
                        )}

                        {r.error && (
                          <strong role="alert">
                            {excludingInvalid ? `Excluded: ${r.error}` : r.error}
                          </strong>
                        )}
                        {r.warning && <span className="warning">{r.warning}</span>}
                      </div>
                    )
                  })
                : filteredChecks
                    .slice(0, previewLimit)
                    .map(({ term, error: rowErr, warning, rowNumber, pendingCategory }) => {
                      const pos = partOfSpeechMeta(term.partOfSpeech)
                      const cat = displayCat(term.categoryId, pendingCategory?.name)
                      const exCount = term.examples?.length ?? 0
                      return (
                        <div
                          key={rowNumber}
                          className={rowErr && excludingInvalid ? 'row-excluded' : undefined}
                        >
                          <span>
                            {rowNumber}. <bdi>{term.source}</bdi>
                            {pos && <small className="preview-pos"> ({pos.abbrev})</small>}
                          </span>
                          <bdi>{term.target}</bdi>
                          <span>
                            {name(term.productId)} · {cat}
                            {exCount > 0 && (
                              <small className="preview-pos">
                                {' '}
                                · {exCount} {exCount === 1 ? 'ex' : 'exs'}
                              </small>
                            )}
                          </span>
                          <bdi>{term.notes}</bdi>
                          {rowErr && (
                            <strong role="alert">
                              {excludingInvalid ? `Excluded: ${rowErr}` : rowErr}
                            </strong>
                          )}
                          {warning && <span className="warning">{warning}</span>}
                        </div>
                      )
                    })}
            </div>

            {(mergePlan ? filteredMergeRows.length : filteredChecks.length) > previewLimit && (
              <div className="bar preview-more">
                <small className="field-hint">
                  Showing {previewLimit.toLocaleString()} of{' '}
                  {(mergePlan ? filteredMergeRows.length : filteredChecks.length).toLocaleString()}{' '}
                  rows (all {totalPreviewRows.toLocaleString()} validated)
                </small>
                <button
                  type="button"
                  onClick={() => setPreviewLimit((n) => n + PREVIEW_PAGE_SIZE)}
                >
                  Show more
                </button>
              </div>
            )}

            {unresolvedAmbiguous && (
              <p role="alert">
                Resolve or skip every ambiguous match above before importing. Entries are never
                matched blindly by source alone.
              </p>
            )}

            {effectiveConflict &&
              (mode === 'import' && initialConflicts.length > 0 ? (
                <ConflictReviewPanel
                  conflicts={initialConflicts}
                  reviewKey={initialConflictReviewKey}
                  headingLabel="Contextual alternatives to review"
                  listLabel="Contextual conflicts to review"
                  checkboxLabel="I reviewed the contextual alternatives."
                  accepted={accepted}
                  disabled={busy}
                  productName={name}
                  onAcceptChange={(checked, reviewedConflicts) => {
                    setAccepted(checked)
                    approvedConflictsRef.current = checked
                      ? toConflictMap(reviewedConflicts)
                      : new Map()
                  }}
                />
              ) : (
                <label>
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                  />{' '}
                  I reviewed the contextual alternatives.
                </label>
              ))}
          </>
        )}
        {tooBig && (
          <p role="alert">
            {mode === 'import'
              ? `Use up to ${maxRows.toLocaleString()} terms per import file.`
              : 'Use up to 1,000 terms and 7 MB per change.'}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {busy && !isImporting && <p role="status">Working…</p>}

        {isImporting ? (
          <footer>
            <button
              type="button"
              className="danger plain"
              disabled={cancelling}
              onClick={() => {
                stopRequested.current = true
                setCancelling(true)
              }}
            >
              {cancelling ? 'Stopping…' : 'Stop after current batch'}
            </button>
          </footer>
        ) : isPausedPartial ? (
          <footer>
            <button type="button" disabled={busy} onClick={handleClose}>
              Done (refresh workspace)
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !navigator.onLine}
              onClick={() => void resumeImport()}
            >
              Resume remaining ({progress.remainingTerms.toLocaleString()})
            </button>
          </footer>
        ) : totalPreviewRows > 0 || (mode !== 'import' && !!items.length) ? (
          <footer>
            <button type="button" disabled={busy} onClick={handleClose}>
              Cancel
            </button>
            <button
              type="button"
              className={mode === 'archive' ? 'destructive' : 'primary'}
              disabled={
                !!badMap ||
                !!effectiveInvalid ||
                unresolvedAmbiguous ||
                needsCategoryApproval ||
                items.length === 0 ||
                tooBig ||
                busy ||
                !online ||
                (effectiveConflict && !accepted)
              }
              onClick={submit}
            >
              {mode === 'import' && excludingInvalid
                ? `Import valid entries (${items.length})`
                : `Confirm ${mode === 'import' ? 'import' : op} (${items.length})`}
            </button>
          </footer>
        ) : null}
      </div>
    </Dialog>
  )
}
