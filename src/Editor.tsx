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
import { Archive, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react'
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
import { explain, read, write } from './api'
import { CategoriesDialog } from './CategoriesDialog'
import { ProvenanceControl } from './ProvenanceControl'
import { IconButton } from './Tooltip'
import { UI_LABELS } from './domain/labels'

export const SyncNotice = createContext('')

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
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) {
      dialog.showModal()
      dialog.focus({ preventScroll: true })
    }
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={wide ? 'wide' : undefined}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault()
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

export type Edit = { kind: 'term'; row?: Entry } | { kind: 'account' | 'product'; row?: Named }
type Props = {
  edit: Edit
  profile: MemberProfile
  data: Snapshot
  scope: Scope
  close: () => void
  online: boolean
  saved: (kind: Kind, id: string, archive: boolean) => void
  onCategoriesUpdated?: (
    categories: Category[],
    archivedCategories: { id: string; name: string }[] | undefined,
    revision: number,
  ) => void
}

export function Editor({
  edit,
  profile,
  data,
  scope,
  close,
  saved,
  online,
  onCategoriesUpdated,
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
  const [remoteData, setRemoteData] = useState<Snapshot | null>(null)
  const [loadingAccount, setLoadingAccount] = useState(false)
  const [loadError, setLoadError] = useState('')
  const accountRequest = useRef(0)
  const [reviewed, setReviewed] = useState(false)
  const [archive, setArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canCreateCategory = canManageCategories(profile)
  const categorySelectId = useId()
  const inlineCatInputRef = useRef<HTMLInputElement>(null)
  const [localCategories, setLocalCategories] = useState<Category[] | null>(null)
  const [localRevision, setLocalRevision] = useState<number | null>(null)
  const [inlineCatOpen, setInlineCatOpen] = useState(false)
  const [inlineCatName, setInlineCatName] = useState('')
  const [inlineCatNotes, setInlineCatNotes] = useState('')
  const [inlineCatBusy, setInlineCatBusy] = useState(false)
  const [inlineCatError, setInlineCatError] = useState('')
  const [inlineCatNotice, setInlineCatNotice] = useState('')
  const [manageCatsOpen, setManageCatsOpen] = useState(false)

  useEffect(() => {
    if (inlineCatOpen) inlineCatInputRef.current?.focus()
  }, [inlineCatOpen])

  async function refreshCategoriesInPlace(selectId?: string) {
    const fresh = await read({
      accountId: term.accountId || scope.accountId,
      productId: null,
      sourceLocale: scope.sourceLocale,
      targetLocale: scope.targetLocale,
    })
    const nextCats = fresh.categories ?? []
    setLocalCategories(nextCats)
    setLocalRevision(fresh.revision)
    if (term.accountId !== scope.accountId && fresh.accountId === term.accountId) {
      setRemoteData(fresh)
    }
    onCategoriesUpdated?.(nextCats, fresh.archivedCategories, fresh.revision)
    if (selectId && nextCats.some((c) => c.id === selectId)) {
      setTerm((prev) => ({ ...prev, categoryId: selectId }))
    } else {
      setTerm((prev) =>
        nextCats.some((c) => c.id === prev.categoryId)
          ? prev
          : { ...prev, categoryId: DEFAULT_CATEGORY_ID },
      )
    }
    return nextCats
  }

  async function createInlineCategory() {
    if (inlineCatBusy || !canCreateCategory || !online || !navigator.onLine) return
    const trimmedName = inlineCatName.trim()
    const trimmedNotes = inlineCatNotes.trim()
    if (!trimmedName || !validField(trimmedName, 100) || !validField(trimmedNotes)) {
      setInlineCatError('Enter a valid category name (up to 100 characters).')
      return
    }
    setInlineCatBusy(true)
    setInlineCatError('')
    setInlineCatNotice('')
    try {
      const createdId = await write('category', 'create', {
        name: trimmedName,
        notes: trimmedNotes,
      })
      const nextCats = await refreshCategoriesInPlace(createdId)
      const created = nextCats.find((c) => c.id === createdId)
      if (!created) {
        const optimistic: Category = {
          id: createdId,
          name: trimmedName,
          notes: trimmedNotes,
          isDefault: false,
          revision: 1,
        }
        setLocalCategories((prev) => [...(prev ?? activeCategories), optimistic])
        setTerm((prev) => ({ ...prev, categoryId: createdId }))
      }
      setInlineCatOpen(false)
      setInlineCatName('')
      setInlineCatNotes('')
      setInlineCatNotice(`Category "${created?.name ?? trimmedName}" created and selected.`)
    } catch (err) {
      setInlineCatError(explain(err))
    } finally {
      setInlineCatBusy(false)
    }
  }

  useEffect(() => {
    const req = accountRequest
    return () => {
      req.current++
    }
  }, [])

  async function switchAccount(nextAccountId: string) {
    const seq = ++accountRequest.current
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
    setError('')
    setLoadError('')
    if (nextAccountId === scope.accountId) {
      setLoadingAccount(false)
      return
    }
    if (!online || !navigator.onLine) {
      setLoadingAccount(false)
      setLoadError('Offline. Reconnect to switch accounts.')
      return
    }
    setLoadingAccount(true)
    try {
      const next = await read({
        accountId: nextAccountId,
        productId: null,
        sourceLocale: scope.sourceLocale,
        targetLocale: scope.targetLocale,
      })
      if (seq !== accountRequest.current) return
      if (next.accountId !== nextAccountId) {
        setLoadError('This account is no longer available. Close and refresh before trying again.')
        return
      }
      setRemoteData(next)
      if (!nextWrite.allowAll) {
        const firstAllowed =
          next.products.find((p) => nextWrite.allowedProductIds?.has(p.id))?.id ?? null
        setTerm((prev) =>
          prev.accountId === nextAccountId ? { ...prev, productId: firstAllowed } : prev,
        )
      }
    } catch (err) {
      if (seq !== accountRequest.current) return
      setLoadError(explain(err))
    } finally {
      if (seq === accountRequest.current) setLoadingAccount(false)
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
  const activeData = usingCurrent ? data : remoteData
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
  const activeRevision = localRevision ?? activeData?.revision ?? data.revision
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
  const invalid =
    !destinationReady ||
    badText ||
    (alternatives.length > 0 && !reviewed) ||
    (isTerm
      ? !term.source.trim() ||
        !term.target.trim() ||
        !term.categoryId ||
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
    if (busy || !destinationReady || !online || !navigator.onLine || (!archive && invalid)) return
    setBusy(true)
    setError('')
    const identity = row ? { id: row.id, revision: row.revision } : {}
    const item = isTerm
      ? {
          ...candidate,
          id: row?.id,
          reviewedRevision: alternatives.length ? activeRevision : null,
        }
      : { ...identity, accountId: scope.accountId || null, name, notes }
    try {
      const id = await write(
        kind,
        archive ? 'archive' : row ? 'edit' : 'create',
        archive ? identity : item,
      )
      saved(kind, id, archive)
    } catch (err) {
      setError(explain(err))
      setBusy(false)
    }
  }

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
                        disabled={busy || !online}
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
                          disabled={busy || inlineCatBusy || !online}
                          onClick={() => setManageCatsOpen(true)}
                        >
                          <SlidersHorizontal aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                    <select
                      id={categorySelectId}
                      required
                      disabled={busy || inlineCatBusy}
                      value={term.categoryId}
                      onChange={(e) => {
                        if (e.target.value === '__new__' && canCreateCategory) {
                          setInlineCatOpen(true)
                          setInlineCatName('')
                          setInlineCatNotes('')
                          setInlineCatError('')
                          setInlineCatNotice('')
                          return
                        }
                        setInlineCatNotice('')
                        setTerm({ ...term, categoryId: e.target.value })
                      }}
                    >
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
                              setInlineCatOpen(false)
                            }
                          }}
                        />
                      </label>
                    </div>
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
                          !online ||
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
            disabled={busy || inlineCatBusy || !online || !navigator.onLine || (!archive && invalid)}
          >
            {busy ? 'Saving…' : archive ? 'Confirm archive' : row ? 'Save changes' : 'Add ' + kind}
          </button>
        </footer>
      </form>
      {manageCatsOpen && canCreateCategory && (
        <CategoriesDialog
          categories={activeCategories}
          online={online}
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
