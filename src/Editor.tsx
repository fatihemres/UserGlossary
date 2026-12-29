import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { Archive, Plus, RefreshCw, SlidersHorizontal, Trash2, X } from 'lucide-react'
import {
  assess,
  validExamples,
  validField,
  type PartOfSpeech,
  type Provenance,
  type Scope,
  type TermExample,
} from './domain/glossary'
import {
  DEFAULT_CATEGORY_ID,
  PART_OF_SPEECH_OPTIONS,
  productLabel,
  type Category,
  type Entry,
  type Kind,
  type MemberProfile,
  type Named,
  type Snapshot,
} from './domain/model'
import {
  canCreateCustomerInScope,
  canCreateUserInScope,
  canManageAccounts,
  canManageCategories,
  canManageProducts,
  canPromoteEntryToCustomer,
  canSoftDeleteEntry,
  writableProductScope,
} from './domain/permissions'
import {
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  read,
  write,
  type AuthSessionBinding,
} from './api'
import { CategoriesDialog } from './CategoriesDialog'
import { ProvenanceControl } from './ProvenanceControl'
import { IconButton, suppressNextDialogCancel, consumeDialogCancelSuppression } from './Tooltip'
import { UI_LABELS } from './domain/labels'

export const SyncNotice = createContext('')
export const DialogSuspended = createContext(false)

export function Dialog({
  title,
  close,
  wide = false,
  children,
}: {
  title: string
  close: () => void
  wide?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const notice = useContext(SyncNotice)
  const suspended = useContext(DialogSuspended)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (suspended) {
      if (dialog.open) dialog.close()
      return
    }
    if (!dialog.open) {
      dialog.showModal()
      const firstControl = dialog.querySelector<HTMLElement>(
        'form input:not([disabled]):not([type="hidden"]), form select:not([disabled]), form textarea:not([disabled])',
      )
      if (firstControl) firstControl.focus({ preventScroll: true })
      else dialog.focus({ preventScroll: true })
    }
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [suspended])
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={wide ? 'wide' : undefined}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault()
        if (consumeDialogCancelSuppression()) return
        close()
      }}
    >
      <div className="bar dialog-head">
        <h2 id={heading}>{title}</h2>
        <IconButton tooltip="Close" ariaLabel="Close" align="end" onClick={close}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      {notice && <p role="alert">{notice}</p>}
      {children}
    </dialog>
  )
}

type ExampleDraft = {
  key: number
  mode: 'bilingual' | 'target_only'
  source: string
  target: string
}

function toExampleDrafts(examples?: TermExample[]): ExampleDraft[] {
  return (examples ?? []).slice(0, 4).map((ex, i) =>
    ex.mode === 'bilingual'
      ? { key: i + 1, mode: 'bilingual', source: ex.source, target: ex.target }
      : { key: i + 1, mode: 'target_only', source: '', target: ex.target },
  )
}

function serializeExamples(drafts: ExampleDraft[]): TermExample[] {
  return drafts.map((ex) =>
    ex.mode === 'bilingual'
      ? { mode: 'bilingual', source: ex.source, target: ex.target }
      : { mode: 'target_only', target: ex.target },
  )
}

function sameContentExceptCategory(a: Entry, b: Entry): boolean {
  return (
    a.accountId === b.accountId &&
    a.productId === b.productId &&
    a.sourceLocale === b.sourceLocale &&
    a.targetLocale === b.targetLocale &&
    a.source === b.source &&
    a.target === b.target &&
    (a.partOfSpeech ?? null) === (b.partOfSpeech ?? null) &&
    (a.provenance ?? null) === (b.provenance ?? null) &&
    a.notes === b.notes &&
    JSON.stringify(a.examples ?? []) === JSON.stringify(b.examples ?? [])
  )
}

function snapshotTerminologySignature(snap: Snapshot | null | undefined): string {
  if (!snap) return ''
  const entries = [...snap.entries]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => [
      e.id,
      e.revision,
      e.productId ?? '',
      e.categoryId ?? '',
      e.source,
      e.target,
      e.partOfSpeech ?? '',
      e.provenance ?? '',
      e.notes,
      e.examples ?? [],
    ])
  const products = [...snap.products]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => [p.id, p.revision, p.name])
  return JSON.stringify({ accountId: snap.accountId, entries, products })
}

type RequestScope = {
  accountId: string
  sourceLocale: string
  targetLocale: string
}

export type Edit = { kind: 'term'; row?: Entry } | { kind: 'account' | 'product'; row?: Named }
type Props = {
  sessionId?: number
  session: AuthSessionBinding
  edit: Edit
  profile: MemberProfile
  data: Snapshot
  scope: Scope
  close: () => void
  online: boolean
  networkOnline?: boolean
  workspaceChanged?: boolean
  syncPending?: boolean
  latestServerRevision?: number | null
  saved: (kind: Kind, id: string, archive: boolean) => void
  onRevisionObserved?: (revision: number) => void
  onCategoriesUpdated?: (
    sessionId: number,
    reqScope: RequestScope,
    categories: Category[],
    archivedCategories: { id: string; name: string }[] | undefined,
  ) => void
  onAdoptSnapshot?: (sessionId: number, reqScope: RequestScope, snapshot: Snapshot) => void
}

export function Editor({
  sessionId = 0,
  session,
  edit,
  profile,
  data,
  scope,
  close,
  saved,
  online,
  networkOnline = online,
  workspaceChanged = false,
  syncPending = false,
  latestServerRevision = null,
  onRevisionObserved,
  onCategoriesUpdated,
  onAdoptSnapshot,
}: Props) {
  const { kind, row } = edit
  const isTerm = kind === 'term'
  const editTermRow = edit.kind === 'term' ? edit.row : undefined
  const editPermForRow = editTermRow
    ? editTermRow.provenance === 'customer_glossary'
      ? 'editCustomerEntry'
      : editTermRow.createdBy === profile.userId && editTermRow.provenance === 'user_contribution'
        ? 'editOwnEntry'
        : 'editOtherEntry'
    : undefined

  const initialWriteScope = writableProductScope(
    profile,
    scope.accountId,
    scope.sourceLocale,
    scope.targetLocale,
    editPermForRow,
  )
  const initialProductId = editTermRow
    ? editTermRow.productId
    : initialWriteScope.allowAll
      ? null
      : scope.productId && initialWriteScope.allowedProductIds?.has(scope.productId)
        ? scope.productId
        : (data.products.find((p) => initialWriteScope.allowedProductIds?.has(p.id))?.id ?? null)

  const initialCanUser = canCreateUserInScope(
    profile,
    scope.accountId,
    initialProductId,
    scope.sourceLocale,
    scope.targetLocale,
  )
  const initialCanCust = canCreateCustomerInScope(
    profile,
    scope.accountId,
    initialProductId,
    scope.sourceLocale,
    scope.targetLocale,
  )

  const [name, setName] = useState(edit.kind !== 'term' ? (edit.row?.name ?? '') : '')
  const [term, setTerm] = useState(() =>
    editTermRow
      ? {
          ...editTermRow,
          categoryId: editTermRow.categoryId ?? DEFAULT_CATEGORY_ID,
          partOfSpeech: editTermRow.partOfSpeech ?? null,
        }
      : {
          ...scope,
          id: '',
          productId: initialProductId,
          categoryId: DEFAULT_CATEGORY_ID,
          source: '',
          target: '',
          partOfSpeech: null as PartOfSpeech | null,
          notes: '',
        },
  )
  const [provenance, setProvenance] = useState<Provenance | null>(() =>
    editTermRow
      ? (editTermRow.provenance ?? null)
      : !initialCanUser && initialCanCust
        ? 'customer_glossary'
        : 'user_contribution',
  )
  const [examples, setExamples] = useState<ExampleDraft[]>(() =>
    toExampleDrafts(editTermRow?.examples),
  )
  const nextExampleKey = useRef((editTermRow?.examples?.length ?? 0) + 1)
  const [notes, setNotes] = useState(row?.notes ?? '')
  const [editBaseRow, setEditBaseRow] = useState<Entry | undefined>(editTermRow)
  const [adoptedSnapshot, setAdoptedSnapshot] = useState<Snapshot | null>(null)
  const [remoteData, setRemoteData] = useState<Snapshot | null>(null)
  const [loadingAccountSeq, setLoadingAccountSeq] = useState<number | null>(null)
  const loadingAccount = loadingAccountSeq !== null
  const [loadError, setLoadError] = useState('')
  const mountedRef = useRef(true)
  const snapshotReqRef = useRef(0)
  const categoryReqRef = useRef(0)
  const [reviewed, setReviewed] = useState(false)
  const [archive, setArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canCreateCategory = canManageCategories(profile)
  const categorySelectId = useId()
  const inlineCatInputRef = useRef<HTMLInputElement>(null)
  const [localCategories, setLocalCategories] = useState<Category[] | null>(null)
  const [archivedCategoryChoice, setArchivedCategoryChoice] = useState<{
    id: string
    name: string
  } | null>(null)
  const [snapshotStaleReason, setSnapshotStaleReason] = useState<
    null | 'concurrent' | 'category'
  >(null)
  const [recoveringSeq, setRecoveringSeq] = useState<number | null>(null)
  const recoveringSnapshot = recoveringSeq !== null
  const [recoveryNotice, setRecoveryNotice] = useState('')
  const [editRowConflict, setEditRowConflict] = useState<
    null | { kind: 'archived' } | { kind: 'modified'; latest: Entry }
  >(null)
  const [inlineCatOpen, setInlineCatOpen] = useState(false)
  const [inlineCatName, setInlineCatName] = useState('')
  const [inlineCatNotes, setInlineCatNotes] = useState('')
  const [inlineCatBusy, setInlineCatBusy] = useState(false)
  const [inlineCatError, setInlineCatError] = useState('')
  const [inlineCatNotice, setInlineCatNotice] = useState('')
  const [manageCatsOpen, setManageCatsOpen] = useState(false)
  const categoryIdRef = useRef(term.categoryId)
  categoryIdRef.current = term.categoryId
  const accountIdRef = useRef(term.accountId || scope.accountId)
  accountIdRef.current = term.accountId || scope.accountId

  useEffect(() => {
    mountedRef.current = true
    const snapReq = snapshotReqRef
    const catReq = categoryReqRef
    return () => {
      mountedRef.current = false
      snapReq.current++
      catReq.current++
    }
  }, [])

  useEffect(() => {
    if (inlineCatOpen) inlineCatInputRef.current?.focus()
  }, [inlineCatOpen])

  async function refreshCategoriesInPlace(selectId?: string) {
    const targetAccountId = accountIdRef.current || scope.accountId
    const reqScope: RequestScope = {
      accountId: targetAccountId,
      sourceLocale: scope.sourceLocale,
      targetLocale: scope.targetLocale,
    }
    const catSeq = ++categoryReqRef.current
    const snapSeq = snapshotReqRef.current
    const baselineSnapshot =
      !isTerm || !!row || targetAccountId === scope.accountId
        ? (adoptedSnapshot ?? data)
        : remoteData
    const baselineRevision = baselineSnapshot?.revision ?? data.revision

    const fresh = await read(
      {
        accountId: targetAccountId,
        productId: null,
        sourceLocale: scope.sourceLocale,
        targetLocale: scope.targetLocale,
      },
      session,
    )
    // Discard late or out-of-order responses if editor closed, session changed, switched accounts, or adopted a newer snapshot.
    if (
      !mountedRef.current ||
      !isAuthSessionActive(session) ||
      catSeq !== categoryReqRef.current ||
      snapSeq !== snapshotReqRef.current ||
      accountIdRef.current !== targetAccountId
    ) {
      return null
    }

    const nextCats = fresh.categories ?? []
    // Update category options ONLY — NEVER advance the reviewed snapshot's revision or entries.
    setLocalCategories(nextCats)
    onCategoriesUpdated?.(sessionId, reqScope, nextCats, fresh.archivedCategories)

    const currentCatId = categoryIdRef.current
    if (selectId && nextCats.some((c) => c.id === selectId)) {
      categoryIdRef.current = selectId
      setTerm((prev) => ({ ...prev, categoryId: selectId }))
      setArchivedCategoryChoice(null)
    } else if (!nextCats.some((c) => c.id === currentCatId)) {
      // Never silently replace an archived category choice with General; require explicit selection.
      const prevName =
        activeCategories.find((c) => c.id === currentCatId)?.name ??
        fresh.archivedCategories?.find((c) => c.id === currentCatId)?.name ??
        'Previous category'
      setArchivedCategoryChoice({ id: currentCatId, name: prevName })
    } else {
      setArchivedCategoryChoice(null)
    }

    // Detect concurrent terminology/product changes or revision drift affecting reviewed alternatives.
    const currentSig = snapshotTerminologySignature(baselineSnapshot)
    const freshSig = snapshotTerminologySignature(fresh)
    if (currentSig !== freshSig) {
      setReviewed(false)
      setSnapshotStaleReason('concurrent')
      setRecoveryNotice('')
    } else if (alternatives.length > 0 && fresh.revision !== baselineRevision) {
      setReviewed(false)
      setSnapshotStaleReason('category')
      setRecoveryNotice('')
    }
    return nextCats
  }

  async function recoverLatestSnapshot() {
    if (recoveringSnapshot || !networkOnline || !navigator.onLine) return
    const targetAccountId = isTerm ? accountIdRef.current || scope.accountId : scope.accountId
    const reqScope: RequestScope = {
      accountId: targetAccountId,
      sourceLocale: scope.sourceLocale,
      targetLocale: scope.targetLocale,
    }
    const snapSeq = ++snapshotReqRef.current
    const catSeq = ++categoryReqRef.current
    setLoadingAccountSeq(null)
    setRecoveringSeq(snapSeq)
    setError('')
    setLoadError('')
    setRecoveryNotice('')
    try {
      const fresh = await read(
        {
          accountId: targetAccountId,
          productId: null,
          sourceLocale: scope.sourceLocale,
          targetLocale: scope.targetLocale,
        },
        session,
      )
      if (
        !mountedRef.current ||
        !isAuthSessionActive(session) ||
        snapSeq !== snapshotReqRef.current ||
        catSeq !== categoryReqRef.current ||
        (isTerm && accountIdRef.current !== targetAccountId)
      ) {
        return
      }
      onRevisionObserved?.(fresh.revision)

      if (isTerm && targetAccountId && fresh.accountId !== targetAccountId) {
        setLoadError('This account is no longer available. Close and refresh before trying again.')
        return
      }
      const nextCats = fresh.categories ?? []
      setLocalCategories(nextCats)
      const targetIsCurrent = !isTerm || !!row || targetAccountId === scope.accountId
      if (targetIsCurrent) {
        setAdoptedSnapshot(fresh)
        onAdoptSnapshot?.(sessionId, reqScope, fresh)
      } else {
        setRemoteData(fresh)
        onCategoriesUpdated?.(sessionId, reqScope, nextCats, fresh.archivedCategories)
      }
      // Always invalidate prior contextual-alternative approvals after adopting a newer snapshot.
      setReviewed(false)
      setSnapshotStaleReason(null)

      if (isTerm) {
        const currentCatId = categoryIdRef.current
        const draftCategoryWasArchived = !nextCats.some((c) => c.id === currentCatId)
        if (draftCategoryWasArchived) {
          const prevName =
            archivedCategoryChoice?.name ??
            activeCategories.find((c) => c.id === currentCatId)?.name ??
            fresh.archivedCategories?.find((c) => c.id === currentCatId)?.name ??
            'Previous category'
          setArchivedCategoryChoice({ id: currentCatId, name: prevName })
        } else {
          setArchivedCategoryChoice(null)
        }

        if (editBaseRow) {
          const latestRow = fresh.entries.find((e) => e.id === editBaseRow.id)
          if (!latestRow) {
            setEditRowConflict({ kind: 'archived' })
          } else if (latestRow.revision !== editBaseRow.revision) {
            // Determine archival reassignment strictly from the original persisted category
            // (never the draft-selected category): accept advancing editBaseRow ONLY when the
            // original non-default persisted category was archived, the server reassigned the row
            // to General, and all 7 content fields remain identical to editBaseRow.
            const persistedCatId = editBaseRow.categoryId ?? DEFAULT_CATEGORY_ID
            const persistedCategoryWasArchived =
              persistedCatId !== DEFAULT_CATEGORY_ID &&
              !nextCats.some((c) => c.id === persistedCatId)
            const isArchivedCategoryReassignmentOnly =
              persistedCategoryWasArchived &&
              (latestRow.categoryId ?? DEFAULT_CATEGORY_ID) === DEFAULT_CATEGORY_ID &&
              sameContentExceptCategory(editBaseRow, latestRow)
            if (isArchivedCategoryReassignmentOnly) {
              setEditBaseRow(latestRow)
              setEditRowConflict(null)
              setRecoveryNotice(
                draftCategoryWasArchived
                  ? 'Loaded latest glossary state. Choose an active category to save your draft.'
                  : 'Loaded latest glossary state. Your draft has been preserved.',
              )
            } else {
              setEditRowConflict({ kind: 'modified', latest: latestRow })
            }
          } else {
            setEditRowConflict(null)
            setRecoveryNotice('Loaded latest glossary state. Your draft has been preserved.')
          }
        } else {
          setRecoveryNotice(
            'Loaded latest glossary state. Review any alternatives below before saving.',
          )
        }
      } else {
        setRecoveryNotice('Loaded latest glossary state. Your draft has been preserved.')
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        !isAuthSessionActive(session) ||
        isStaleSessionError(err) ||
        snapSeq !== snapshotReqRef.current
      )
        return
      setError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) {
        setRecoveringSeq((cur) => (cur === snapSeq ? null : cur))
      }
    }
  }

  async function createInlineCategory() {
    if (
      inlineCatBusy ||
      !canCreateCategory ||
      !networkOnline ||
      !navigator.onLine ||
      !isAuthSessionActive(session)
    )
      return
    const trimmedName = inlineCatName.trim()
    const trimmedNotes = inlineCatNotes.trim()
    if (!trimmedName || !validField(trimmedName, 100) || !validField(trimmedNotes)) {
      setInlineCatError('Enter a valid category name (up to 100 characters).')
      return
    }
    const startAccount = accountIdRef.current
    setInlineCatBusy(true)
    setInlineCatError('')
    setInlineCatNotice('')
    try {
      const createdId = await write(
        'category',
        'create',
        {
          name: trimmedName,
          notes: trimmedNotes,
        },
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      const nextCats = await refreshCategoriesInPlace(createdId)
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      // If user switched accounts while category creation was in flight, keep the newly
      // created category available without clobbering the destination account snapshot.
      const created = nextCats?.find((c) => c.id === createdId)
      if (nextCats === null && accountIdRef.current !== startAccount) {
        const optimistic: Category = {
          id: createdId,
          name: trimmedName,
          notes: trimmedNotes,
          isDefault: false,
          revision: 1,
        }
        setLocalCategories((prev) =>
          (prev ?? activeCategories).some((c) => c.id === createdId)
            ? (prev ?? activeCategories)
            : [...(prev ?? activeCategories), optimistic],
        )
        categoryIdRef.current = createdId
        setTerm((prev) => ({ ...prev, categoryId: createdId }))
        setArchivedCategoryChoice(null)
      } else if (nextCats && !created) {
        const optimistic: Category = {
          id: createdId,
          name: trimmedName,
          notes: trimmedNotes,
          isDefault: false,
          revision: 1,
        }
        setLocalCategories((prev) => [...(prev ?? activeCategories), optimistic])
        categoryIdRef.current = createdId
        setTerm((prev) => ({ ...prev, categoryId: createdId }))
        setArchivedCategoryChoice(null)
      }
      setInlineCatOpen(false)
      setInlineCatName('')
      setInlineCatNotes('')
      setInlineCatNotice(`Category "${created?.name ?? trimmedName}" created and selected.`)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
      setInlineCatError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) setInlineCatBusy(false)
    }
  }

  async function switchAccount(nextAccountId: string) {
    const snapSeq = ++snapshotReqRef.current
    categoryReqRef.current++
    accountIdRef.current = nextAccountId
    // Cancel any in-flight recovery immediately so switching accounts never leaves
    // recoveringSnapshot stuck true.
    setRecoveringSeq(null)
    const nextWrite = writableProductScope(
      profile,
      nextAccountId,
      scope.sourceLocale,
      scope.targetLocale,
    )
    setTerm((prev) => ({
      ...prev,
      accountId: nextAccountId,
      productId: nextWrite.allowAll
        ? null
        : (Array.from(nextWrite.allowedProductIds ?? [])[0] ?? null),
    }))
    setRemoteData(null)
    setReviewed(false)
    setSnapshotStaleReason(null)
    setRecoveryNotice('')
    setError('')
    setLoadError('')
    if (nextAccountId === scope.accountId) {
      setLoadingAccountSeq(null)
      return
    }
    if (!networkOnline || !navigator.onLine) {
      setLoadingAccountSeq(null)
      setLoadError('Offline. Reconnect to switch accounts.')
      return
    }
    setLoadingAccountSeq(snapSeq)
    try {
      const next = await read(
        {
          accountId: nextAccountId,
          productId: null,
          sourceLocale: scope.sourceLocale,
          targetLocale: scope.targetLocale,
        },
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session) || snapSeq !== snapshotReqRef.current)
        return
      onRevisionObserved?.(next.revision)
      if (next.accountId !== nextAccountId) {
        setLoadError('This account is no longer available. Close and refresh before trying again.')
        return
      }
      setRemoteData(next)
      if (next.categories?.length) {
        setLocalCategories(next.categories)
        if (!next.categories.some((c) => c.id === categoryIdRef.current)) {
          const prevName =
            archivedCategoryChoice?.name ??
            activeCategories.find((c) => c.id === categoryIdRef.current)?.name ??
            next.archivedCategories?.find((c) => c.id === categoryIdRef.current)?.name ??
            'Previous category'
          setArchivedCategoryChoice({ id: categoryIdRef.current, name: prevName })
        } else {
          setArchivedCategoryChoice(null)
        }
      }
      if (!nextWrite.allowAll) {
        const firstAllowed =
          next.products.find((p) => nextWrite.allowedProductIds?.has(p.id))?.id ?? null
        setTerm((prev) =>
          prev.accountId === nextAccountId ? { ...prev, productId: firstAllowed } : prev,
        )
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        !isAuthSessionActive(session) ||
        isStaleSessionError(err) ||
        snapSeq !== snapshotReqRef.current
      )
        return
      setLoadError(explain(err))
    } finally {
      if (mountedRef.current) {
        setLoadingAccountSeq((cur) => (cur === snapSeq ? null : cur))
      }
    }
  }

  function addExample() {
    if (examples.length >= 4) return
    const key = nextExampleKey.current++
    setExamples((prev) => [...prev, { key, mode: 'bilingual', source: '', target: '' }])
  }

  function updateExample(key: number, patch: Partial<ExampleDraft>) {
    setExamples((prev) => prev.map((ex) => (ex.key === key ? { ...ex, ...patch } : ex)))
  }

  function removeExample(key: number) {
    setExamples((prev) => prev.filter((ex) => ex.key !== key))
  }

  const usingCurrent = !isTerm || !!row || term.accountId === scope.accountId
  const activeData = usingCurrent ? (adoptedSnapshot ?? data) : remoteData
  const destinationReady =
    usingCurrent || (!loadingAccount && !loadError && activeData?.accountId === term.accountId)
  const activeProducts = destinationReady && activeData ? activeData.products : []
  const destWriteScope = writableProductScope(
    profile,
    term.accountId,
    scope.sourceLocale,
    scope.targetLocale,
    editPermForRow,
  )
  const selectableAccounts = data.accounts.filter((a) => {
    const ws = writableProductScope(
      profile,
      a.id,
      scope.sourceLocale,
      scope.targetLocale,
      editPermForRow,
    )
    return ws.allowAll || (ws.allowedProductIds?.size ?? 0) > 0
  })
  const selectableProducts = destWriteScope.allowAll
    ? activeProducts
    : activeProducts.filter((p) => destWriteScope.allowedProductIds?.has(p.id))
  const unauthorizedProduct =
    isTerm &&
    !destWriteScope.allowAll &&
    (!term.productId || !destWriteScope.allowedProductIds?.has(term.productId))

  const canWriteUserInDest = editTermRow
    ? true
    : canCreateUserInScope(
        profile,
        term.accountId,
        term.productId,
        scope.sourceLocale,
        scope.targetLocale,
      )
  const canWriteCustInDest = editTermRow
    ? editTermRow.provenance === 'customer_glossary' ||
      canPromoteEntryToCustomer(
        profile,
        term.accountId,
        term.productId,
        scope.sourceLocale,
        scope.targetLocale,
      )
    : canCreateCustomerInScope(
        profile,
        term.accountId,
        term.productId,
        scope.sourceLocale,
        scope.targetLocale,
      )
  const canArchiveCurrent = editTermRow
    ? canSoftDeleteEntry(profile, editTermRow)
    : kind === 'account'
      ? canManageAccounts(profile)
      : kind === 'product'
        ? canManageProducts(profile, scope.accountId)
        : false

  // Keep selected provenance valid when destination Account/Product changes inside Add Term
  useEffect(() => {
    if (!isTerm || editTermRow) return
    if (provenance === 'customer_glossary' && !canWriteCustInDest && canWriteUserInDest) {
      setProvenance('user_contribution')
    } else if (provenance === 'user_contribution' && !canWriteUserInDest && canWriteCustInDest) {
      setProvenance('customer_glossary')
    }
  }, [isTerm, editTermRow, provenance, canWriteCustInDest, canWriteUserInDest])
  const activeEntries = destinationReady && activeData ? activeData.entries : []
  const activeCategories =
    localCategories && localCategories.length > 0
      ? localCategories
      : activeData?.categories && activeData.categories.length > 0
        ? activeData.categories
        : data.categories && data.categories.length > 0
          ? data.categories
          : [{ id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 }]
  const activeRevision = activeData?.revision ?? data.revision
  const currentAccountName =
    data.accounts.find((a) => a.id === term.accountId)?.name ??
    data.accounts.find((a) => a.id === scope.accountId)?.name ??
    ''

  const resolvedProvenance: Provenance | null = provenance

  const serializedExamples = serializeExamples(examples)
  const hiddenSourceExamples = examples.filter(
    (ex) => ex.mode === 'target_only' && ex.source.trim().length > 0,
  )
  const incompleteExample = examples.some((ex) =>
    ex.mode === 'bilingual' ? !ex.source.trim() || !ex.target.trim() : !ex.target.trim(),
  )
  const badExampleText = examples.some(
    (ex) =>
      !validField(ex.target, 4000) ||
      (ex.mode === 'bilingual' && !validField(ex.source, 4000)),
  )
  const examplesInvalid =
    hiddenSourceExamples.length > 0 ||
    incompleteExample ||
    badExampleText ||
    !validExamples(serializedExamples)

  const candidate = {
    ...term,
    notes,
    provenance: resolvedProvenance,
    examples: serializedExamples,
  }
  const { duplicates, alternatives, needsNote } = isTerm
    ? assess(activeEntries, candidate)
    : { duplicates: [], alternatives: [], needsNote: false }
  const badText =
    !validField(notes) ||
    (isTerm ? !validField(term.source) || !validField(term.target) : !validField(name, 100))
  const missingPos = isTerm && !term.partOfSpeech
  const categoryBlocked =
    isTerm && (inlineCatOpen || inlineCatBusy || Boolean(archivedCategoryChoice))
  const remoteRevisionDrifted =
    !usingCurrent &&
    latestServerRevision !== null &&
    activeData !== null &&
    latestServerRevision > activeData.revision
  const destinationStale = usingCurrent
    ? workspaceChanged || !online
    : remoteRevisionDrifted || syncPending
  const staleBlocked =
    Boolean(snapshotStaleReason) || Boolean(editRowConflict) || destinationStale
  const invalid =
    !destinationReady ||
    badText ||
    staleBlocked ||
    (alternatives.length > 0 && !reviewed) ||
    (isTerm
      ? !term.source.trim() ||
        !term.target.trim() ||
        !term.categoryId ||
        categoryBlocked ||
        missingPos ||
        unauthorizedProduct ||
        (resolvedProvenance === 'customer_glossary' && !canWriteCustInDest) ||
        (resolvedProvenance === 'user_contribution' && !canWriteUserInDest) ||
        examplesInvalid ||
        duplicates.length > 0 ||
        needsNote
      : !name.trim())

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (
      busy ||
      recoveringSnapshot ||
      !destinationReady ||
      !networkOnline ||
      !navigator.onLine ||
      !isAuthSessionActive(session) ||
      (archive ? !online : invalid)
    )
      return
    setBusy(true)
    setError('')
    const effectiveRowRevision = editBaseRow?.revision ?? row?.revision
    const identity = row ? { id: row.id, revision: effectiveRowRevision } : {}
    const item = isTerm
      ? {
          ...candidate,
          id: row?.id,
          revision: row ? effectiveRowRevision : undefined,
          reviewedRevision: alternatives.length ? activeRevision : null,
        }
      : { ...identity, accountId: scope.accountId || null, name, notes }
    try {
      const id = await write(
        kind,
        archive ? 'archive' : row ? 'edit' : 'create',
        archive ? identity : item,
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      saved(kind, id, archive)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setBusy(false)
      if (isStaleSessionError(err)) return
      const msg = explain(err)
      setError(msg)
      if (/changed|review|stale|conflict/i.test(msg)) {
        setReviewed(false)
        setSnapshotStaleReason('concurrent')
      }
    }
  }

  const showRecoveryBar =
    !archive &&
    networkOnline &&
    (Boolean(snapshotStaleReason) || destinationStale) &&
    editRowConflict?.kind !== 'archived'

  return (
    <Dialog
      wide={isTerm && !archive}
      title={(archive ? 'Archive ' : row ? 'Edit ' : 'Add ') + kind}
      close={() => {
        if (!busy) close()
      }}
    >
      <form onSubmit={submit}>
        {archive ? (
          <p>
            Archive <strong dir="auto">{isTerm ? term.source : name}</strong>? It will disappear
            from active views and new exports. You can restore it from the recycle bin.
          </p>
        ) : (
          <>
            {isTerm ? (
              <>
                {/* Row 1: Account and Product, side by side */}
                <div className="form-row">
                  {row ? (
                    <label>
                      Account
                      <input
                        type="text"
                        readOnly
                        aria-readonly="true"
                        value={currentAccountName}
                      />
                    </label>
                  ) : (
                    <label>
                      Account
                      <select
                        required
                        disabled={busy || !networkOnline}
                        value={term.accountId}
                        onChange={(e) => void switchAccount(e.target.value)}
                      >
                        {selectableAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Product
                    <select
                      disabled={busy || !destinationReady}
                      value={term.productId ?? ''}
                      onChange={(e) => {
                        setTerm({ ...term, productId: e.target.value || null })
                        setReviewed(false)
                      }}
                    >
                      {destWriteScope.allowAll && <option value="">All</option>}
                      {selectableProducts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {loadingAccount && <p role="status">Loading account products…</p>}

                {/* Row 2: Source and Target, side by side */}
                <div className="form-row">
                  <label>
                    Source · {scope.sourceLocale}
                    <textarea
                      required
                      rows={2}
                      dir="auto"
                      lang={scope.sourceLocale}
                      value={term.source}
                      onChange={(e) => {
                        setTerm({ ...term, source: e.target.value })
                        setReviewed(false)
                      }}
                    />
                  </label>
                  <label>
                    Target · {scope.targetLocale}
                    <textarea
                      required
                      rows={2}
                      dir="auto"
                      lang={scope.targetLocale}
                      value={term.target}
                      onChange={(e) => {
                        setTerm({ ...term, target: e.target.value })
                        setReviewed(false)
                      }}
                    />
                  </label>
                </div>

                {/* Row 3: Category and Part of Speech, side by side */}
                <div className="form-row">
                  <div className="field-with-action">
                    <div className="field-label-bar">
                      <label htmlFor={categorySelectId}>Category</label>
                      {canCreateCategory && (
                        <IconButton
                          tooltip={UI_LABELS.manageCategories}
                          ariaLabel={UI_LABELS.manageCategories}
                          position="top"
                          align="end"
                          className="field-inline-action"
                          disabled={busy || inlineCatBusy || !networkOnline}
                          onClick={() => setManageCatsOpen(true)}
                        >
                          <SlidersHorizontal aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                    <select
                      id={categorySelectId}
                      required
                      disabled={busy || inlineCatBusy || recoveringSnapshot}
                      value={
                        inlineCatOpen
                          ? '__new__'
                          : archivedCategoryChoice
                            ? '__archived__'
                            : term.categoryId
                      }
                      onChange={(e) => {
                        if (e.target.value === '__archived__') return
                        if (e.target.value === '__new__' && canCreateCategory) {
                          setInlineCatOpen(true)
                          setInlineCatName('')
                          setInlineCatNotes('')
                          setInlineCatError('')
                          setInlineCatNotice('')
                          return
                        }
                        setInlineCatOpen(false)
                        setInlineCatError('')
                        setInlineCatNotice('')
                        setArchivedCategoryChoice(null)
                        categoryIdRef.current = e.target.value
                        setTerm({ ...term, categoryId: e.target.value })
                      }}
                    >
                      {archivedCategoryChoice && (
                        <option value="__archived__">
                          {archivedCategoryChoice.name} (archived — choose another)
                        </option>
                      )}
                      {activeCategories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                      {canCreateCategory && (
                        <option value="__new__">＋ {UI_LABELS.addCategoryInline}</option>
                      )}
                    </select>
                  </div>
                  <label>
                    Part of Speech
                    <select
                      required
                      disabled={busy}
                      value={term.partOfSpeech ?? ''}
                      onChange={(e) => {
                        setTerm({
                          ...term,
                          partOfSpeech: (e.target.value || null) as PartOfSpeech | null,
                        })
                        setReviewed(false)
                      }}
                    >
                      <option value="" disabled>
                        Select part of speech…
                      </option>
                      {PART_OF_SPEECH_OPTIONS.map((o) => (
                        <option key={o.code} value={o.code}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {inlineCatOpen && canCreateCategory && (
                  <section className="inline-category-box" aria-label="New category">
                    <div className="bar inline-category-head">
                      <strong>New category</strong>
                      <small className="field-hint">Shared across all accounts and products</small>
                    </div>
                    <div className="form-row">
                      <label>
                        Category name
                        <input
                          ref={inlineCatInputRef}
                          dir="auto"
                          disabled={inlineCatBusy}
                          value={inlineCatName}
                          placeholder="e.g. Legal, UI & Navigation"
                          onChange={(e) => {
                            setInlineCatName(e.target.value)
                            setInlineCatError('')
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void createInlineCategory()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              e.stopPropagation()
                              suppressNextDialogCancel()
                              setInlineCatOpen(false)
                            }
                          }}
                        />
                      </label>
                      <label>
                        Category notes (optional)
                        <input
                          dir="auto"
                          disabled={inlineCatBusy}
                          value={inlineCatNotes}
                          placeholder="Optional category description"
                          onChange={(e) => {
                            setInlineCatNotes(e.target.value)
                            setInlineCatError('')
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void createInlineCategory()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              e.stopPropagation()
                              suppressNextDialogCancel()
                              setInlineCatOpen(false)
                            }
                          }}
                        />
                      </label>
                    </div>
                    <small className="field-hint">
                      Create this category or cancel before saving the term.
                    </small>
                    {inlineCatError && <p role="alert">{inlineCatError}</p>}
                    <div className="actions inline-category-actions">
                      <button
                        type="button"
                        disabled={inlineCatBusy}
                        onClick={() => {
                          setInlineCatOpen(false)
                          setInlineCatError('')
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          inlineCatBusy ||
                          !networkOnline ||
                          !inlineCatName.trim() ||
                          !validField(inlineCatName, 100) ||
                          !validField(inlineCatNotes)
                        }
                        onClick={() => void createInlineCategory()}
                      >
                        <Plus aria-hidden="true" />
                        {inlineCatBusy ? 'Creating…' : 'Create category'}
                      </button>
                    </div>
                  </section>
                )}
                {archivedCategoryChoice && (
                  <p role="alert">
                    Selected category &ldquo;{archivedCategoryChoice.name}&rdquo; was archived.
                    Choose an active category before saving.
                  </p>
                )}
                {inlineCatNotice && (
                  <p role="status" className="inline-status">
                    {inlineCatNotice}
                  </p>
                )}
                {editTermRow && editTermRow.partOfSpeech === null && !term.partOfSpeech && (
                  <small className="field-hint">
                    Legacy V1 entry has no Part of Speech. Select one to save changes.
                  </small>
                )}

                {/* Row 4: Glossary type / provenance segmented control */}
                <div className="provenance-row">
                  <ProvenanceControl
                    value={provenance}
                    onChange={setProvenance}
                    disabled={busy}
                    canWriteUserGlossary={canWriteUserInDest}
                    canWriteCustomerGlossary={canWriteCustInDest}
                    showLegacyReset={Boolean(editTermRow && editTermRow.provenance === null)}
                    hint={
                      provenance === null
                        ? `${UI_LABELS.legacyProvenance}. Leave unselected to preserve legacy status, or choose ${UI_LABELS.userGlossary} or ${UI_LABELS.customerGlossary}.`
                        : provenance === 'customer_glossary'
                          ? `Classified as ${UI_LABELS.customerGlossary}.`
                          : `Classified as ${UI_LABELS.userGlossary}.`
                    }
                  />
                </div>

                {/* Row 5: Example sentences (maximum four examples) */}
                <section className="examples-section" aria-label="Example sentences">
                  <div className="bar examples-head">
                    <div>
                      <strong>Example sentences</strong>{' '}
                      <small className="field-hint">({examples.length}/4 · optional)</small>
                    </div>
                    <button
                      type="button"
                      disabled={busy || examples.length >= 4}
                      onClick={addExample}
                    >
                      <Plus aria-hidden="true" />
                      Add example
                    </button>
                  </div>
                  {examples.map((ex, idx) => (
                    <div key={ex.key} className="example-card">
                      <div className="bar example-card-head">
                        <strong>Example {idx + 1}</strong>
                        <div className="actions">
                          <select
                            aria-label={'Example ' + (idx + 1) + ' mode'}
                            disabled={busy}
                            value={ex.mode}
                            onChange={(e) =>
                              updateExample(ex.key, {
                                mode: e.target.value as 'bilingual' | 'target_only',
                              })
                            }
                          >
                            <option value="bilingual">Source &amp; Target</option>
                            <option value="target_only">Target only</option>
                          </select>
                          <IconButton
                            tooltip={'Remove example ' + (idx + 1)}
                            ariaLabel={'Remove example ' + (idx + 1)}
                            position="top"
                            align="end"
                            disabled={busy}
                            onClick={() => removeExample(ex.key)}
                          >
                            <Trash2 aria-hidden="true" />
                          </IconButton>
                        </div>
                      </div>
                      {ex.mode === 'bilingual' ? (
                        <div className="form-row">
                          <label>
                            Example {idx + 1} source · {scope.sourceLocale}
                            <textarea
                              rows={2}
                              dir="auto"
                              lang={scope.sourceLocale}
                              disabled={busy}
                              value={ex.source}
                              onChange={(e) => updateExample(ex.key, { source: e.target.value })}
                            />
                          </label>
                          <label>
                            Example {idx + 1} target · {scope.targetLocale}
                            <textarea
                              rows={2}
                              dir="auto"
                              lang={scope.targetLocale}
                              disabled={busy}
                              value={ex.target}
                              onChange={(e) => updateExample(ex.key, { target: e.target.value })}
                            />
                          </label>
                        </div>
                      ) : (
                        <>
                          {ex.source.trim() && (
                            <aside className="warning example-mode-warning" role="alert">
                              <div>
                                Source text entered for Example {idx + 1} cannot be saved in
                                Target-only mode.
                              </div>
                              <div className="actions">
                                <button
                                  type="button"
                                  onClick={() => updateExample(ex.key, { mode: 'bilingual' })}
                                >
                                  Keep as Source &amp; Target
                                </button>
                                <button
                                  type="button"
                                  className="danger plain"
                                  onClick={() => updateExample(ex.key, { source: '' })}
                                >
                                  Discard source text
                                </button>
                              </div>
                            </aside>
                          )}
                          <label>
                            Example {idx + 1} target · {scope.targetLocale}
                            <textarea
                              rows={2}
                              dir="auto"
                              lang={scope.targetLocale}
                              disabled={busy}
                              value={ex.target}
                              onChange={(e) => updateExample(ex.key, { target: e.target.value })}
                            />
                          </label>
                        </>
                      )}
                    </div>
                  ))}
                  {incompleteExample && (
                    <p role="alert">Complete or remove empty example fields before saving.</p>
                  )}
                  {badExampleText && (
                    <p role="alert">
                      Each example field allows up to 4,000 characters without unsupported
                      characters.
                    </p>
                  )}
                </section>
              </>
            ) : (
              <label>
                Name
                <input dir="auto" required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}

            {/* Row 6: Notes */}
            <label>
              Notes
              <textarea
                dir="auto"
                rows={isTerm ? 2 : 3}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value)
                  if (isTerm) setReviewed(false)
                }}
                placeholder={
                  isTerm ? 'Context or usage guidance' : 'Optional guidance for exports'
                }
              />
            </label>
            {badText && (
              <p role="alert">
                Remove unsupported characters or shorten the text. Names allow 100 characters and
                other fields 16,000.
              </p>
            )}
            {duplicates.length > 0 && <p role="alert">This term already exists in this product.</p>}
            {alternatives.length > 0 && (
              <aside className="warning">
                <strong>Review existing translations</strong>
                {alternatives.map((t) => (
                  <div key={t.id}>
                    <bdi>{t.target}</bdi> · {productLabel(activeProducts, t.productId)}{' '}
                    {t.notes && '— ' + t.notes}
                  </div>
                ))}
                {needsNote ? (
                  'Add a note to explain the alternative.'
                ) : (
                  <label>
                    <input
                      type="checkbox"
                      checked={reviewed}
                      onChange={(e) => setReviewed(e.target.checked)}
                    />
                    I reviewed the contextual alternatives.
                  </label>
                )}
              </aside>
            )}
          </>
        )}
        {showRecoveryBar && (
          <div className="recovery-bar">
            <span>
              {snapshotStaleReason === 'concurrent'
                ? 'Glossary entries changed while this form was open. Refresh to review the latest entries without losing your draft.'
                : snapshotStaleReason === 'category'
                  ? 'Workspace revision changed after updating categories. Refresh to review alternatives against the latest revision.'
                  : 'Refresh to load the latest glossary state without losing your draft.'}
            </span>
            <button
              type="button"
              disabled={busy || recoveringSnapshot}
              onClick={() => void recoverLatestSnapshot()}
            >
              <RefreshCw aria-hidden="true" />
              {recoveringSnapshot ? 'Refreshing…' : 'Refresh & review latest'}
            </button>
          </div>
        )}
        {recoveryNotice && (
          <p role="status" className="inline-status">
            {recoveryNotice}
          </p>
        )}
        {editRowConflict?.kind === 'archived' && (
          <p role="alert">
            This term was archived while you were editing. Keep a copy of your draft, then close to
            inspect the recycle bin.
          </p>
        )}
        {editRowConflict?.kind === 'modified' && (
          <p role="alert">
            Another member edited this term (latest target: &ldquo;{editRowConflict.latest.target}
            &rdquo;). Keep a copy of your draft, then close and reopen to review their changes.
          </p>
        )}
        {(loadError || error) && <p role="alert">{loadError || error}</p>}
        <footer>
          {row && !archive && canArchiveCurrent && (
            <button
              type="button"
              className="danger plain"
              disabled={busy || !online}
              onClick={() => {
                setError('')
                setArchive(true)
              }}
            >
              <Archive /> Archive
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (archive) {
                setArchive(false)
                setError('')
              } else close()
            }}
          >
            Cancel
          </button>
          <button
            className={archive ? 'destructive' : 'primary'}
            disabled={
              busy ||
              recoveringSnapshot ||
              inlineCatBusy ||
              !networkOnline ||
              !navigator.onLine ||
              (archive ? !online : invalid)
            }
          >
            {busy ? 'Saving…' : archive ? 'Confirm archive' : row ? 'Save changes' : 'Add ' + kind}
          </button>
        </footer>
      </form>
      {manageCatsOpen && canCreateCategory && (
        <CategoriesDialog
          session={session}
          categories={activeCategories}
          online={networkOnline}
          close={() => setManageCatsOpen(false)}
          refresh={() => {
            setManageCatsOpen(false)
            void refreshCategoriesInPlace()
          }}
        />
      )}
    </Dialog>
  )
}
