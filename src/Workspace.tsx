import { Fragment, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Boxes,
  Building2,
  Check,
  ChevronRight,
  Copy,
  Download,
  Globe2,
  Languages,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import {
  explain,
  exportRead,
  isAuthSessionActive,
  isStaleSessionError,
  read,
  revision,
  write,
  type AuthSessionBinding,
} from './api'
import { AccountCombobox } from './AccountCombobox'
import { Dialog, Editor, SyncNotice, type Edit } from './Editor'
import { LocaleCombobox } from './LocaleCombobox'
import { filterTerms, searchTerms, type Scope, type SearchOptions } from './domain/glossary'
import { UI_LABELS } from './domain/labels'
import {
  pruneRecentAccountIds,
  readRecentAccountIds,
  recordRecentAccountId,
} from './domain/recentAccounts'
import {
  availableLanguagePairs,
  categoryName,
  contributorLabel,
  defaults,
  languagePairKey,
  locale,
  partOfSpeechMeta,
  productLabel,
  RECOMMENDED_LANGUAGE_PAIRS,
  type AvailableLanguagePair,
  type Entry,
  type Kind,
  type MemberProfile,
  type Named,
  type Selection,
  type Snapshot,
} from './domain/model'
import {
  canCreateTermInScope,
  canEditEntry,
  canExportInScope,
  canImportAnythingInScope,
  canManageAccounts,
  canManageCategories,
  canManageLanguagePairs,
  canManageProducts,
  canRestoreInScope,
  canSoftDeleteEntry,
  writableProductScope,
} from './domain/permissions'
import { Management, type Mode } from './Management'
import { ExportDialog } from './ExportDialog'
import { History, Upload, Trash2 } from 'lucide-react'
import { CategoriesDialog } from './CategoriesDialog'
import { IconButton, PosBadge } from './Tooltip'
import { writeClipboardText } from './platform/clipboard'
import { isApplePlatform, isSearchChord } from './platform/shortcuts'
import { readPreference, writePreference } from './platform/storage'

const apple = isApplePlatform

function preferences(key: string): Selection {
  try {
    const prefs = JSON.parse(readPreference(key) ?? 'null')
    const sourceLocale = locale(prefs?.sourceLocale)
    const targetLocale = locale(prefs?.targetLocale)
    const id = (v: unknown) =>
      typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v)
        ? v.toLowerCase()
        : null
    if (sourceLocale && targetLocale && sourceLocale !== targetLocale) {
      const accountId = id(prefs.accountId)
      return { sourceLocale, targetLocale, accountId, productId: accountId ? id(prefs.productId) : null }
    }
  } catch {
    /* Storage is optional. */
  }
  return defaults
}

function Picker({
  disabled,
  canManage,
  kind,
  items,
  id,
  choose,
  edit,
}: {
  disabled: boolean
  canManage: boolean
  kind: 'account' | 'product'
  items: Named[]
  id: string | null
  choose: (id: string | null) => void
  edit: (e: Edit) => void
}) {
  const active = items.find((i) => i.id === id)
  return (
    <div className="picker">
      <div className="selectbox">
        {kind === 'account' ? <Building2 /> : <Boxes />}
        <select
          disabled={disabled}
          aria-label={kind === 'account' ? 'Account' : 'Product'}
          value={id ?? ''}
          onChange={(e) => {
            if (e.target.value === 'add' && canManage) edit({ kind })
            else choose(e.target.value || null)
          }}
        >
          {kind === 'product' ? (
            <option value="">All products</option>
          ) : (
            !id && <option value="">Select an account</option>
          )}
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
          {canManage && <option value="add">＋ Add {kind}…</option>}
        </select>
      </div>
      {canManage && (
        <IconButton
          tooltip={active ? 'Edit ' + kind : 'Add ' + kind}
          ariaLabel={active ? 'Edit ' + kind : 'Add ' + kind}
          align="end"
          disabled={disabled}
          onClick={() => edit({ kind, row: active })}
        >
          {active ? <Pencil aria-hidden="true" /> : <Plus aria-hidden="true" />}
        </IconButton>
      )}
    </div>
  )
}

export function Workspace({
  userId,
  session,
  profile,
  onRefreshProfile,
}: {
  userId: string
  session: AuthSessionBinding
  profile: MemberProfile
  onRefreshProfile?: () => void
}) {
  const prefKey = 'ug:' + userId
  const canAccounts = canManageAccounts(profile)
  const canCats = canManageCategories(profile)
  const [scope, setScope] = useState(() => preferences(prefKey))
  const [recentAccountIds, setRecentAccountIds] = useState<string[]>(() =>
    readRecentAccountIds(userId),
  )
  const [data, setData] = useState<Snapshot>()
  const [exportData, setExportData] = useState<Snapshot | null>(null)
  const [latestRevision, setLatestRevision] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [changed, setChanged] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [dialog, setDialog] = useState<Edit | 'languages' | 'export' | 'categories' | null>(null)
  const [editorSessionId, setEditorSessionId] = useState(0)
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<SearchOptions>({ field: 'source' })
  const [sort, setSort] = useState<{ field: 'source' | 'target'; dir: number }>({
    field: 'source',
    dir: 1,
  })
  const [copied, setCopied] = useState('')
  const [checks, setChecks] = useState<string[]>([])
  const [expanded, setExpanded] = useState<string[]>([])
  const [manage, setManage] = useState<Mode>()
  const [entry, setEntry] = useState<Entry>()
  const [manual, setManual] = useState('')
  const [count, setCount] = useState(100)
  const search = useRef<HTMLInputElement>(null)
  const requests = useRef({ sequence: 0, disconnects: 0 })
  const editorSessionRef = useRef(0)
  const categoriesMutatedRef = useRef(false)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const dialogRef = useRef(dialog)
  dialogRef.current = dialog
  const syncStateRef = useRef({ stale, changed, dataRevision: data?.revision ?? null })
  syncStateRef.current = { stale, changed, dataRevision: data?.revision ?? null }
  const observeRevision = useCallback((rev: number) => {
    setLatestRevision((prev) => (prev === null ? rev : Math.max(prev, rev)))
    const { stale: curStale, changed: curChanged, dataRevision } = syncStateRef.current
    if (curStale && !curChanged && dataRevision !== null) {
      if (rev === dataRevision) {
        setStale(false)
        setError('')
      } else if (rev > dataRevision) {
        setChanged(true)
      }
    }
  }, [])
  const profileRef = useRef(profile)
  const refreshProfileRef = useRef(onRefreshProfile)
  useEffect(() => {
    profileRef.current = profile
    refreshProfileRef.current = onRefreshProfile
  }, [profile, onRefreshProfile])

  const openEditor = useCallback((nextEdit: Edit) => {
    const nextSession = ++editorSessionRef.current
    categoriesMutatedRef.current = false
    setEditorSessionId(nextSession)
    setDialog(nextEdit)
  }, [])

  const load = useCallback(
    async (
      next: Selection,
      exporting = false,
      checks: string[] = [],
      background = false,
      syncProfile = false,
      recordRecent = false,
    ) => {
      if (!navigator.onLine) {
        setDialog(null)
        setManage(undefined)
        setLoading(false)
        return
      }
      const request = ++requests.current.sequence
      editorSessionRef.current++
      const { disconnects } = requests.current
      setLoading(true)
      setError('')
      setDialog(null)
      setManage(undefined)
      if (!exporting && !background) {
        setChecks([])
        setExpanded([])
      }
      if (!background) setCount(100)
      try {
        if (!exporting && (background || syncProfile)) refreshProfileRef.current?.()
        let result = exporting ? await exportRead(next, session) : await read(next, session)
        if (request !== requests.current.sequence || !isAuthSessionActive(session)) return
        let updated: Selection = {
          ...next,
          accountId: result.accountId,
          productId:
            result.accountId === next.accountId && result.products.some((p) => p.id === next.productId)
              ? next.productId
              : null,
        }
        // For scoped Translators landing on an unassigned default language pair, auto-switch
        // to their first explicitly granted/available pair so their terms appear immediately.
        const currentProfile = profileRef.current
        if (!exporting && currentProfile.role === 'translator' && updated.accountId) {
          const grantPairs = currentProfile.grants
            .filter(
              (g) =>
                g.accountId === updated.accountId &&
                g.sourceLocale &&
                g.targetLocale &&
                (updated.productId === null || g.productId === null || g.productId === updated.productId),
            )
            .map((g) => ({
              accountId: g.accountId,
              productId: g.productId,
              sourceLocale: g.sourceLocale!,
              targetLocale: g.targetLocale!,
            }))
          const avail = availableLanguagePairs(
            [...(result.languagePairs ?? []), ...grantPairs],
            updated.accountId,
            updated.productId,
          )
          const curKey = languagePairKey(updated.sourceLocale, updated.targetLocale)
          if (avail.length > 0 && !avail.some((p) => p.key === curKey)) {
            updated = {
              ...updated,
              sourceLocale: avail[0].sourceLocale,
              targetLocale: avail[0].targetLocale,
            }
            result = await read(updated, session)
            if (request !== requests.current.sequence || !isAuthSessionActive(session)) return
          }
        }
        setStale(false)
        setChanged(false)
        setLatestRevision((prev) => (prev === null ? result.revision : Math.max(prev, result.revision)))
        if (background) {
          const visible = new Set(filterTerms(result.entries, updated as Scope).map((t) => t.id))
          setChecks((ids) => ids.filter((id) => visible.has(id)))
          setExpanded((ids) => ids.filter((id) => visible.has(id)))
        }
        if (exporting) {
          // Keep export snapshots strictly independent from workspace snapshots:
          // never advance data.revision without adopting its corresponding full workspace data.
          setExportData(result)
        } else {
          setScope(updated)
          setData(result)
          setExportData(null)
          writePreference(prefKey, JSON.stringify(updated))
          const authorizedIds = new Set(result.accounts.map((a) => a.id.toLowerCase()))
          const nextRecents =
            recordRecent && updated.accountId && updated.accountId === next.accountId
              ? recordRecentAccountId(userId, updated.accountId, authorizedIds)
              : pruneRecentAccountIds(userId, authorizedIds)
          setRecentAccountIds(nextRecents)
        }
        if (exporting && (!navigator.onLine || disconnects !== requests.current.disconnects)) return
        const wanted = new Set(checks)
        if (
          exporting &&
          checks.length &&
          filterTerms(result.entries, updated as Scope).filter((t) => wanted.has(t.id)).length !==
            checks.length
        ) {
          setChecks([])
          setExportData(null)
          setError('Selection changed or includes entries without export permission. Select again before exporting.')
          return
        }
        if (exporting && next.accountId === updated.accountId && next.productId === updated.productId)
          setDialog('export')
        else if (exporting) {
          setExportData(null)
          setError('Scope changed. Check your selection before exporting.')
        }
      } catch (err) {
        if (
          request !== requests.current.sequence ||
          !isAuthSessionActive(session) ||
          isStaleSessionError(err)
        )
          return
        if (exporting) refreshProfileRef.current?.()
        setStale(true)
        setError(explain(err))
      } finally {
        if (request === requests.current.sequence && isAuthSessionActive(session)) setLoading(false)
      }
    },
    [prefKey, session, userId],
  )
  // Coalesce focus and visibility notifications. A newer read or disconnect
  // supersedes a heartbeat. Freeze a draft's original snapshot until dismissal.
  const checking = useRef(false)
  const importActive = useRef(false)
  const handleImportActive = useCallback((active: boolean) => {
    importActive.current = active
  }, [])
  const check = useEffectEvent(async () => {
    if (
      document.hidden ||
      !navigator.onLine ||
      loading ||
      checking.current ||
      importActive.current ||
      !isAuthSessionActive(session)
    )
      return
    const seq = requests.current.sequence
    checking.current = true
    try {
      const latest = await revision(session)
      if (seq !== requests.current.sequence || !isAuthSessionActive(session)) return
      reconcile(latest)
    } catch (err) {
      if (
        seq !== requests.current.sequence ||
        !isAuthSessionActive(session) ||
        isStaleSessionError(err)
      )
        return
      requests.current.sequence++
      setStale(true)
      if (!dialog && !manage && !manual) setError(explain(err))
    } finally {
      checking.current = false
    }
  })
  const reconcile = useEffectEvent((latest: number) => {
    setLatestRevision((prev) => (prev === null ? latest : Math.max(prev, latest)))
    const activeRevision =
      dialog === 'export' && exportData ? exportData.revision : data?.revision
    if (latest === activeRevision && !changed) {
      if (stale) setError('')
      setStale(false)
    } else if (dialog || manage || manual) {
      // Invalidate any older clipboard or download check still in flight.
      requests.current.sequence++
      setChanged(true)
      setStale(true)
    } else {
      void load(scope, false, [], true)
    }
  })
  useEffect(() => {
    const active = requests.current
    const sessionRef = editorSessionRef
    void load(preferences(prefKey))
    let timer: number
    const soon = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void check(), 250)
    }
    const interval = window.setInterval(() => void check(), 15000)
    const connection = () => {
      setOnline(navigator.onLine)
      if (!navigator.onLine) {
        active.disconnects++
        active.sequence++
        setLoading(false)
        setStale(true)
        setDialog((open) => (open === 'export' ? null : open))
        setManual('')
        setCopied('')
      } else soon()
    }
    const shortcut = (e: KeyboardEvent) => {
      if (!isSearchChord(e)) return
      if (search.current) {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('focus', soon)
    document.addEventListener('visibilitychange', soon)
    window.addEventListener('offline', connection)
    window.addEventListener('online', connection)
    window.addEventListener('keydown', shortcut)
    return () => {
      active.sequence++
      sessionRef.current++
      window.clearTimeout(timer)
      window.clearInterval(interval)
      window.removeEventListener('focus', soon)
      document.removeEventListener('visibilitychange', soon)
      window.removeEventListener('offline', connection)
      window.removeEventListener('online', connection)
      window.removeEventListener('keydown', shortcut)
    }
  }, [load, prefKey])

  function change(next: Selection, recordRecent = false) {
    setQuery('')
    void load(next, false, [], false, false, recordRecent)
  }
  function saved(kind: Kind, id: string, archive: boolean) {
    const value = archive ? null : id
    if (kind === 'account')
      change(
        {
          ...scope,
          accountId: value,
          productId: value === scope.accountId ? scope.productId : null,
        },
        !archive && Boolean(value),
      )
    else if (kind === 'product') change({ ...scope, productId: value })
    else void load(scope)
  }
  // Bind delivery to the exact view that started the operation. A close,
  // navigation, disconnect or unmount invalidates pending output.
  async function current() {
    if (disabled || !navigator.onLine || !isAuthSessionActive(session)) return false
    const seq = requests.current.sequence
    const expectedRevision =
      dialog === 'export' && exportData ? exportData.revision : data?.revision
    try {
      const latest = await revision(session)
      if (
        seq !== requests.current.sequence ||
        !navigator.onLine ||
        !isAuthSessionActive(session)
      )
        return false
      setLatestRevision((prev) => (prev === null ? latest : Math.max(prev, latest)))
      if (latest === expectedRevision) return true
      setChanged(true)
    } catch (err) {
      if (
        seq !== requests.current.sequence ||
        !isAuthSessionActive(session) ||
        isStaleSessionError(err)
      )
        return false
    }
    requests.current.sequence++
    setStale(true)
    return false
  }
  async function copy(value: string, id: string) {
    const seq = requests.current.sequence
    if (!(await current())) return
    try {
      await writeClipboardText(value)
      if (seq !== requests.current.sequence) return
      setCopied(id)
      setTimeout(() => setCopied((old) => (old === id ? '' : old)), 1800)
    } catch {
      if (seq === requests.current.sequence && (await current())) setManual(value)
    }
  }
  const selected: Scope = { ...scope, accountId: scope.accountId ?? '' }
  const canProds = canManageProducts(profile, scope.accountId)
  const canPairs = canManageLanguagePairs(profile, scope.accountId, scope.productId)
  const canImportAny = canImportAnythingInScope(
    profile,
    scope.accountId,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data?.products,
  )
  const canExport = canExportInScope(
    profile,
    scope.accountId,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data?.products,
  )
  const canRestoreTerms = canRestoreInScope(
    profile,
    scope.accountId,
    scope.productId,
    scope.sourceLocale,
    scope.targetLocale,
    data?.products,
  )
  const canTrash = canAccounts || canProds || canCats || canRestoreTerms
  const mergedLanguagePairs = useMemo(() => {
    const base = data?.languagePairs ?? []
    if (profile.role !== 'translator') return base
    const fromGrants = profile.grants
      .filter((g) => g.sourceLocale && g.targetLocale)
      .map((g) => ({
        accountId: g.accountId,
        productId: g.productId,
        sourceLocale: g.sourceLocale!,
        targetLocale: g.targetLocale!,
      }))
    return [...base, ...fromGrants]
  }, [data?.languagePairs, profile.role, profile.grants])
  function selectProduct(productId: string | null) {
    const nextPairs = availableLanguagePairs(mergedLanguagePairs, scope.accountId, productId)
    const currentKey = languagePairKey(scope.sourceLocale, scope.targetLocale)
    const keepCurrent = !nextPairs.length || nextPairs.some((p) => p.key === currentKey)
    const targetPair = keepCurrent
      ? { sourceLocale: scope.sourceLocale, targetLocale: scope.targetLocale }
      : { sourceLocale: nextPairs[0].sourceLocale, targetLocale: nextPairs[0].targetLocale }
    change({ ...scope, productId, ...targetPair })
  }
  const productPairs = useMemo(
    () => availableLanguagePairs(mergedLanguagePairs, scope.accountId, scope.productId),
    [mergedLanguagePairs, scope.accountId, scope.productId],
  )
  const currentPairKey = languagePairKey(scope.sourceLocale, scope.targetLocale)
  const hasCurrentPairInList = productPairs.some((p) => p.key === currentPairKey)
  const currentProductLabel = useMemo(() => {
    if (!scope.productId || !data) return UI_LABELS.allProducts
    return data.products.find((p) => p.id === scope.productId)?.name ?? UI_LABELS.allProducts
  }, [data, scope.productId])
  const writeScope = useMemo(
    () => writableProductScope(profile, scope.accountId, scope.sourceLocale, scope.targetLocale),
    [profile, scope.accountId, scope.sourceLocale, scope.targetLocale],
  )
  const canAddTerm =
    Boolean(scope.accountId) &&
    (canCreateTermInScope(
      profile,
      scope.accountId,
      scope.productId,
      scope.sourceLocale,
      scope.targetLocale,
    ) ||
      writeScope.allowAll ||
      (writeScope.allowedProductIds?.size ?? 0) > 0)
  const terms = useMemo(
    () => (data && scope.accountId ? filterTerms(data.entries, scope as Scope) : []),
    [data, scope],
  )
  const rows = useMemo(() => {
    const collator = new Intl.Collator(sort.field === 'source' ? scope.sourceLocale : scope.targetLocale)
    return searchTerms(terms, query, options).sort(
      (a, b) => sort.dir * collator.compare(a[sort.field], b[sort.field]),
    ) as Entry[]
  }, [terms, query, options, sort, scope])
  const selectedIds = useMemo(() => new Set(checks), [checks])
  const expandedIds = useMemo(() => new Set(expanded), [expanded])
  const toggleExpanded = (id: string) =>
    setExpanded((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  const showAccountColumn = useMemo(
    () => new Set(rows.map((r) => r.accountId)).size > 1,
    [rows],
  )
  const colCount = showAccountColumn ? 7 : 6
  const chosen = useMemo(
    () => data?.entries.filter((t) => selectedIds.has(t.id)) ?? [],
    [selectedIds, data],
  )
  const canBulkMove = chosen.length > 0 && chosen.every((t) => canEditEntry(profile, t))
  const canBulkArchive = chosen.length > 0 && chosen.every((t) => canSoftDeleteEntry(profile, t))
  const account = data?.accounts.find((a) => a.id === scope.accountId)
  const close = () => {
    requests.current.sequence++
    editorSessionRef.current++
    const needsSyncAfterClose =
      changed ||
      categoriesMutatedRef.current ||
      Boolean(exportData && data && exportData.revision !== data.revision) ||
      Boolean(latestRevision !== null && data && latestRevision > data.revision)
    categoriesMutatedRef.current = false
    setDialog(null)
    setExportData(null)
    setManage(undefined)
    setCopied('')
    if (needsSyncAfterClose && navigator.onLine) void load(scope, false, [], true)
  }
  const disabled = loading || !online || stale
  let notice = ''
  if (!online) notice = 'Offline. Showing the last available view. Reconnect to sync.'
  else if (changed) {
    if (manual)
      notice = 'Glossary changed. Copying is paused. Close and review the latest text before copying again.'
    else if (dialog === 'export')
      notice = 'Glossary changed. Close and reopen Export for a fresh snapshot.'
    else if (dialog || manage)
      notice = 'Glossary changed. Keep a copy of unsaved work, then close and reopen to review changes.'
    else notice = 'Glossary changed. Refresh before copying again.'
  } else if (stale) notice = 'View may be out of date. Waiting to sync. Refresh to retry.'

  return (
    <main className="wrap">
      <div className="bar title">
        <div>
          <h1>Glossary</h1>
          <small className="sync" aria-live="polite">
            {!online ? 'Offline' : loading ? 'Syncing…' : stale ? 'Out of date' : 'Auto-sync on'}
          </small>
        </div>
        <div className="actions">
          <IconButton
            tooltip={UI_LABELS.refreshGlossary}
            ariaLabel={UI_LABELS.refreshGlossary}
            align="end"
            disabled={loading || !online}
            onClick={() => load(scope, false, [], false, true)}
          >
            <RefreshCw aria-hidden="true" />
          </IconButton>
          {data && canTrash && (
            <IconButton
              tooltip={UI_LABELS.recycleBin}
              ariaLabel={UI_LABELS.recycleBin}
              align="end"
              disabled={disabled}
              onClick={() => setManage('trash')}
            >
              <Trash2 aria-hidden="true" />
            </IconButton>
          )}
          {account && (
            <>
              {canImportAny && (
                <button disabled={disabled} onClick={() => setManage('import')}>
                  <Upload />
                  Import
                </button>
              )}
              {canExport && (
                <button disabled={disabled} onClick={() => load(scope, true, checks)}>
                  <Download />
                  Export
                </button>
              )}
              {canAddTerm && (
                <button
                  className="primary"
                  disabled={disabled}
                  onClick={() => openEditor({ kind: 'term' })}
                >
                  <Plus />
                  Add term
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {!dialog && !manage && !manual && notice && <p role="alert">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {loading && !data ? (
        <p role="status">Loading glossary…</p>
      ) : (
        data && (
          <>
            {!account ? (
              <section className="empty card">
                <BookOpen />
                {canAccounts ? (
                  <>
                    <h2>Create your first account</h2>
                    <p>Group terms by client, then add products as needed.</p>
                    <button
                      disabled={disabled}
                      className="primary"
                      onClick={() => openEditor({ kind: 'account' })}
                    >
                      <Plus />
                      Add account
                    </button>
                  </>
                ) : (
                  <>
                    <h2>No scopes assigned</h2>
                    <p>
                      Ask an administrator to assign an account, product, or language pair to your
                      account.
                    </p>
                  </>
                )}
              </section>
            ) : (
              <>
                <section className="filters">
                  <div>
                    <span className="caption">Account</span>
                    <AccountCombobox
                      disabled={disabled}
                      canManage={canAccounts}
                      accounts={data.accounts}
                      recentIds={recentAccountIds}
                      value={scope.accountId}
                      onChange={(accountId) =>
                        change({ ...scope, accountId, productId: null }, true)
                      }
                      onReselect={(accountId) => {
                        if (!isAuthSessionActive(session)) return
                        const authorizedIds = new Set(data.accounts.map((a) => a.id.toLowerCase()))
                        setRecentAccountIds(recordRecentAccountId(userId, accountId, authorizedIds))
                      }}
                      onCreate={() => openEditor({ kind: 'account' })}
                      onEdit={(acct) => openEditor({ kind: 'account', row: acct })}
                    />
                  </div>
                  <div>
                    <span className="caption">{UI_LABELS.product}</span>
                    <Picker
                      disabled={disabled}
                      canManage={canProds}
                      kind="product"
                      id={scope.productId}
                      items={data.products}
                      edit={openEditor}
                      choose={selectProduct}
                    />
                  </div>
                  <div>
                    <span className="caption">{UI_LABELS.languagePair}</span>
                    <div className="picker">
                      <div className="selectbox">
                        <Languages />
                        <select
                          disabled={disabled}
                          aria-label={UI_LABELS.languagePair}
                          value={currentPairKey}
                          onChange={(e) => {
                            if (e.target.value === 'add' && canPairs) {
                              setDialog('languages')
                              return
                            }
                            const [sourceLocale, targetLocale] = e.target.value.split('->')
                            if (sourceLocale && targetLocale)
                              change({ ...scope, sourceLocale, targetLocale })
                          }}
                        >
                          {!hasCurrentPairInList && (
                            <option value={currentPairKey}>
                              {scope.sourceLocale} → {scope.targetLocale}
                            </option>
                          )}
                          {productPairs.map((p) => (
                            <option key={p.key} value={p.key}>
                              {p.sourceLocale} → {p.targetLocale}
                              {scope.productId && !p.hasProductSpecific && p.hasAccountWide
                                ? ' (All)'
                                : ''}
                            </option>
                          ))}
                          {canPairs && (
                            <option value="add">＋ {UI_LABELS.addLanguagePair}…</option>
                          )}
                        </select>
                      </div>
                      {canPairs && (
                        <IconButton
                          tooltip={UI_LABELS.addLanguagePair}
                          title="Change languages"
                          ariaLabel={UI_LABELS.addLanguagePair}
                          align="end"
                          disabled={disabled}
                          onClick={() => setDialog('languages')}
                        >
                          <Plus aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                  </div>
                </section>
                <section className="card grid">
                  <div className="toolbar">
                    <div className="search">
                      <Search />
                      <input
                        ref={search}
                        aria-label="Search terms"
                        dir="auto"
                        placeholder="Search terms…"
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value)
                          setCount(100)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape' && query) {
                            e.preventDefault()
                            setQuery('')
                            setCount(100)
                          }
                        }}
                      />
                      {query ? (
                        <IconButton
                          tooltip="Clear search"
                          ariaLabel="Clear search"
                          align="end"
                          className="search-clear"
                          onClick={() => {
                            setQuery('')
                            setCount(100)
                            search.current?.focus()
                          }}
                        >
                          <X aria-hidden="true" />
                        </IconButton>
                      ) : (
                        <kbd>{apple ? '⌘' : 'Ctrl'} K</kbd>
                      )}
                    </div>
                    <select
                      aria-label="Search field"
                      value={options.field}
                      onChange={(e) =>
                        setOptions({ field: e.target.value as 'source' | 'target' })
                      }
                    >
                      <option value="source">Source only</option>
                      <option value="target">Target only</option>
                    </select>
                  </div>
                  {!!checks.length && (
                    <div className="bulk">
                      <strong>
                        {checks.length} selected · {rows.filter((t) => selectedIds.has(t.id)).length}{' '}
                        match search
                      </strong>
                      <button onClick={() => setChecks([])}>Clear selection</button>
                      {canBulkMove && (
                        <button disabled={disabled} onClick={() => setManage('move')}>
                          Change product
                        </button>
                      )}
                      {canBulkArchive && (
                        <button disabled={disabled} onClick={() => setManage('archive')}>
                          Archive selected
                        </button>
                      )}
                    </div>
                  )}
                  <div className="scroll">
                    <table aria-label="Glossary terms">
                      <thead>
                        <tr>
                          <th className="tick">
                            <input
                              type="checkbox"
                              aria-label={
                                'Select all ' + rows.length + ' matching terms across all pages'
                              }
                              title={'Select all ' + rows.length + ' matching terms across all pages'}
                              disabled={!rows.length}
                              checked={!!rows.length && rows.every((t) => selectedIds.has(t.id))}
                              onChange={(e) => setChecks(e.target.checked ? rows.map((t) => t.id) : [])}
                            />
                          </th>
                          {(['source', 'target'] as const).map((field) => (
                            <th
                              key={field}
                              aria-sort={
                                sort.field === field
                                  ? sort.dir === 1
                                    ? 'ascending'
                                    : 'descending'
                                  : 'none'
                              }
                            >
                              <button
                                className="plain"
                                onClick={() =>
                                  setSort({ field, dir: sort.field === field ? -sort.dir : 1 })
                                }
                              >
                                {field === 'source' ? 'Source' : 'Target'}
                                {sort.field === field && (sort.dir === 1 ? <ArrowUp /> : <ArrowDown />)}
                              </button>
                            </th>
                          ))}
                          <th>Category</th>
                          <th>Product</th>
                          {showAccountColumn && <th>Account</th>}
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.slice(0, count).map((t) => {
                          const isOpen = expandedIds.has(t.id)
                          const pos = partOfSpeechMeta(t.partOfSpeech)
                          const prodText = productLabel(data.products, t.productId)
                          const catText = categoryName(data.categories, t.categoryId)
                          const creatorName = contributorLabel(
                            t.createdByName,
                            t.createdBy === userId,
                            Boolean(t.createdBy),
                          )
                          const editorName = contributorLabel(
                            t.updatedByName,
                            t.updatedBy === userId,
                            Boolean(t.updatedBy),
                          )
                          return (
                            <Fragment key={t.id}>
                              <tr
                                className={isOpen ? 'term-row expanded' : 'term-row'}
                                onClick={(e) => {
                                  if (
                                    (e.target as HTMLElement).closest(
                                      'button, input, a, select, textarea, [data-no-accordion]',
                                    )
                                  )
                                    return
                                  if (window.getSelection()?.toString()) return
                                  toggleExpanded(t.id)
                                }}
                              >
                                <td className="tick">
                                  <input
                                    aria-label={'Select ' + t.source}
                                    type="checkbox"
                                    checked={selectedIds.has(t.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) =>
                                      setChecks(
                                        e.target.checked
                                          ? [...checks, t.id]
                                          : checks.filter((id) => id !== t.id),
                                      )
                                    }
                                  />
                                </td>
                                <td className="col-source">
                                  <div className="source-cell">
                                    <IconButton
                                      id={'expand-' + t.id}
                                      tooltip={isOpen ? 'Collapse details' : 'Expand details'}
                                      ariaLabel={
                                        (isOpen ? 'Collapse' : 'Expand') +
                                        ' details for ' +
                                        t.source
                                      }
                                      position="top"
                                      align="start"
                                      className="chevron"
                                      aria-expanded={isOpen}
                                      aria-controls={'details-' + t.id}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        toggleExpanded(t.id)
                                      }}
                                    >
                                      <ChevronRight aria-hidden="true" />
                                    </IconButton>
                                    <span dir="auto" lang={t.sourceLocale} className="source-text">
                                      {t.source}
                                    </span>
                                    {pos && <PosBadge abbrev={pos.abbrev} label={pos.label} />}
                                  </div>
                                </td>
                                <td className="col-target">
                                  <div className="target">
                                    <span dir="auto" lang={t.targetLocale} className="target-text">
                                      {t.target}
                                    </span>
                                    <IconButton
                                      tooltip={copied === t.id ? 'Copied' : 'Copy target'}
                                      title="Copy target"
                                      ariaLabel={
                                        'Copy target for ' +
                                        t.source +
                                        ' · ' +
                                        t.target +
                                        ' · ' +
                                        prodText
                                      }
                                      position="top"
                                      align="end"
                                      className={copied === t.id ? 'copied-btn' : undefined}
                                      disabled={disabled}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        void copy(t.target, t.id)
                                      }}
                                    >
                                      {copied === t.id ? (
                                        <Check aria-hidden="true" />
                                      ) : (
                                        <Copy aria-hidden="true" />
                                      )}
                                    </IconButton>
                                  </div>
                                </td>
                                <td className="col-category">
                                  <span className="chip category">
                                    <bdi>{catText}</bdi>
                                  </span>
                                </td>
                                <td className="col-product">
                                  <span className={t.productId ? 'chip' : 'chip general'}>
                                    {!t.productId && <Globe2 aria-hidden="true" />}
                                    <bdi>{prodText}</bdi>
                                  </span>
                                </td>
                                {showAccountColumn && (
                                  <td dir="auto" className="col-account">
                                    {data.accounts.find((a) => a.id === t.accountId)?.name ?? ''}
                                  </td>
                                )}
                                <td className="row-actions">
                                  <IconButton
                                    tooltip="Term history"
                                    ariaLabel={
                                      'Term history for ' +
                                      t.source +
                                      ' · ' +
                                      t.target +
                                      ' · ' +
                                      prodText
                                    }
                                    position="top"
                                    align="end"
                                    disabled={disabled}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setEntry(t)
                                      setManage('history')
                                    }}
                                  >
                                    <History aria-hidden="true" />
                                  </IconButton>
                                  {canEditEntry(profile, t) && (
                                    <IconButton
                                      tooltip="Edit term"
                                      ariaLabel={
                                        'Edit term for ' +
                                        t.source +
                                        ' · ' +
                                        t.target +
                                        ' · ' +
                                        prodText
                                      }
                                      position="top"
                                      align="end"
                                      disabled={disabled}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        openEditor({ kind: 'term', row: t })
                                      }}
                                    >
                                      <Pencil aria-hidden="true" />
                                    </IconButton>
                                  )}
                                </td>
                              </tr>
                              {isOpen && (
                                <tr
                                  id={'details-' + t.id}
                                  className="details-row"
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                      e.stopPropagation()
                                      toggleExpanded(t.id)
                                      document.getElementById('expand-' + t.id)?.focus()
                                    }
                                  }}
                                >
                                  <td colSpan={colCount}>
                                    <div
                                      className="term-details"
                                      role="region"
                                      aria-label={'Details for ' + t.source}
                                    >
                                      <div className="detail-col detail-meta-col">
                                        <section className="detail-section">
                                          <span className="detail-label">
                                            {UI_LABELS.glossaryType}
                                          </span>
                                          <div className="detail-value">
                                            {t.provenance === 'customer_glossary' ? (
                                              <span className="chip customer">
                                                {UI_LABELS.customerGlossary}
                                              </span>
                                            ) : t.provenance === 'user_contribution' ? (
                                              <>
                                                <span className="chip">
                                                  {UI_LABELS.userGlossary}
                                                </span>
                                                {creatorName && (
                                                  <span className="detail-contributor">
                                                    {UI_LABELS.addedBy} {creatorName}
                                                  </span>
                                                )}
                                              </>
                                            ) : (
                                              <span className="detail-muted">
                                                {UI_LABELS.legacyProvenance}
                                              </span>
                                            )}
                                          </div>
                                        </section>

                                        <section className="detail-section">
                                          <span className="detail-label">
                                            {UI_LABELS.partOfSpeech}
                                          </span>
                                          <div className="detail-value">
                                            {pos ? (
                                              `${pos.label} (${pos.abbrev})`
                                            ) : (
                                              <span className="detail-muted">
                                                {UI_LABELS.legacyPartOfSpeech}
                                              </span>
                                            )}
                                          </div>
                                        </section>

                                        <section className="detail-section">
                                          <span className="detail-label">{UI_LABELS.notes}</span>
                                          <div dir="auto" className="detail-notes">
                                            {t.notes || (
                                              <span className="detail-muted">
                                                {UI_LABELS.noNotes}
                                              </span>
                                            )}
                                          </div>
                                        </section>

                                        <section className="detail-section detail-audit">
                                          <span className="detail-label">
                                            {UI_LABELS.activity}
                                          </span>
                                          <div className="detail-audit-rows">
                                            {t.createdAt && (
                                              <span>
                                                Created {new Date(t.createdAt).toLocaleString()}
                                                {creatorName ? ' by ' + creatorName : ''}
                                              </span>
                                            )}
                                            {t.updatedAt &&
                                              (!t.createdAt ||
                                                t.revision > 1 ||
                                                t.updatedAt !== t.createdAt ||
                                                t.createdBy !== t.updatedBy) && (
                                                <span>
                                                  Updated {new Date(t.updatedAt).toLocaleString()}
                                                  {editorName ? ' by ' + editorName : ''}
                                                </span>
                                              )}
                                          </div>
                                        </section>
                                      </div>

                                      <div className="detail-col detail-examples-col">
                                        <span className="detail-label">
                                          {UI_LABELS.exampleSentences}
                                        </span>
                                        {t.examples && t.examples.length > 0 ? (
                                          <ol className="detail-examples-list">
                                            {t.examples.map((ex, idx) => (
                                              <li key={idx} className="detail-example-card">
                                                <div className="detail-example-head">
                                                  <span className="detail-example-index">
                                                    Example {idx + 1}
                                                  </span>
                                                  {ex.mode === 'target_only' && (
                                                    <span className="chip">
                                                      {UI_LABELS.targetOnly}
                                                    </span>
                                                  )}
                                                </div>
                                                {ex.mode === 'bilingual' ? (
                                                  <div className="detail-example-stack">
                                                    <div className="detail-example-line">
                                                      <span className="detail-example-role">
                                                        {UI_LABELS.sourceLabel} · {t.sourceLocale}
                                                      </span>
                                                      <div
                                                        className="detail-example-text"
                                                        dir="auto"
                                                        lang={t.sourceLocale}
                                                      >
                                                        {ex.source}
                                                      </div>
                                                    </div>
                                                    <div className="detail-example-line">
                                                      <span className="detail-example-role">
                                                        {UI_LABELS.targetLabel} · {t.targetLocale}
                                                      </span>
                                                      <div
                                                        className="detail-example-text"
                                                        dir="auto"
                                                        lang={t.targetLocale}
                                                      >
                                                        {ex.target}
                                                      </div>
                                                    </div>
                                                  </div>
                                                ) : (
                                                  <div className="detail-example-stack">
                                                    <div className="detail-example-line">
                                                      <span className="detail-example-role">
                                                        {UI_LABELS.targetLabel} · {t.targetLocale}
                                                      </span>
                                                      <div
                                                        className="detail-example-text"
                                                        dir="auto"
                                                        lang={t.targetLocale}
                                                      >
                                                        {ex.target}
                                                      </div>
                                                    </div>
                                                  </div>
                                                )}
                                              </li>
                                            ))}
                                          </ol>
                                        ) : (
                                          <div className="detail-empty-examples">
                                            {UI_LABELS.noExamples}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  {!rows.length && (
                    <div className="empty">
                      <BookOpen />
                      <h2>{terms.length ? 'No matches' : 'No terms in this scope'}</h2>
                      <p>
                        {terms.length
                          ? 'Try another search or change your filters.'
                          : 'Add a term or choose a different product or language pair.'}
                      </p>
                    </div>
                  )}
                  <div className="bar totals">
                    <span>
                      {Math.min(rows.length, count)} of {rows.length}{' '}
                      {rows.length === 1 ? 'term' : 'terms'}
                      {query.trim() && terms.length !== rows.length
                        ? ` (${terms.length} in scope)`
                        : ''}
                    </span>
                    {rows.length > count && (
                      <button onClick={() => setCount(count + 100)}>Show more</button>
                    )}
                    {data.changedAt && (
                      <small className="field-hint">
                        Synced {new Date(data.changedAt).toLocaleTimeString()}
                      </small>
                    )}
                  </div>
                </section>
              </>
            )}
            <SyncNotice.Provider value={manual ? '' : notice}>
              {dialog && typeof dialog === 'object' && (
                <Editor
                  key={editorSessionId}
                  sessionId={editorSessionId}
                  edit={dialog}
                  session={session}
                  profile={profile}
                  data={data}
                  scope={selected}
                  close={close}
                  saved={saved}
                  online={!disabled}
                  networkOnline={online && !loading}
                  workspaceChanged={stale || changed}
                  syncPending={stale && !changed}
                  latestServerRevision={latestRevision}
                  onRevisionObserved={observeRevision}
                  onCategoriesUpdated={(sessionId, reqScope, categories, archivedCategories) => {
                    // Guard against late async responses from a closed editor or another scope.
                    // Never advance data.revision here: reviewedRevision must remain bound
                    // to the exact terminology snapshot the user reviewed.
                    if (
                      sessionId !== editorSessionRef.current ||
                      !dialogRef.current ||
                      typeof dialogRef.current !== 'object' ||
                      reqScope.sourceLocale !== scopeRef.current.sourceLocale ||
                      reqScope.targetLocale !== scopeRef.current.targetLocale
                    ) {
                      return
                    }
                    categoriesMutatedRef.current = true
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            categories,
                            archivedCategories: archivedCategories ?? prev.archivedCategories,
                          }
                        : prev,
                    )
                  }}
                  onAdoptSnapshot={(sessionId, reqScope, fresh) => {
                    if (
                      !isAuthSessionActive(session) ||
                      sessionId !== editorSessionRef.current ||
                      !dialogRef.current ||
                      typeof dialogRef.current !== 'object' ||
                      reqScope.accountId !== scopeRef.current.accountId ||
                      reqScope.sourceLocale !== scopeRef.current.sourceLocale ||
                      reqScope.targetLocale !== scopeRef.current.targetLocale ||
                      fresh.accountId !== scopeRef.current.accountId
                    ) {
                      return
                    }
                    requests.current.sequence++
                    setData(fresh)
                    const authorizedIds = new Set(fresh.accounts.map((a) => a.id.toLowerCase()))
                    setRecentAccountIds(pruneRecentAccountIds(userId, authorizedIds))
                    setLatestRevision((prev) =>
                      prev === null ? fresh.revision : Math.max(prev, fresh.revision),
                    )
                    if (
                      scopeRef.current.productId &&
                      !fresh.products.some((p) => p.id === scopeRef.current.productId)
                    ) {
                      setScope((prev) => ({ ...prev, productId: null }))
                    }
                    setStale(false)
                    setChanged(false)
                    setError('')
                  }}
                />
              )}
              {dialog === 'languages' && canPairs && (
                <LanguageDialog
                  disabled={disabled}
                  session={session}
                  scope={scope}
                  accountName={account?.name ?? ''}
                  productName={currentProductLabel}
                  pairs={productPairs}
                  change={change}
                  close={close}
                />
              )}
              {dialog === 'categories' && canCats && (
                <CategoriesDialog
                  session={session}
                  categories={data.categories ?? []}
                  online={!disabled}
                  close={close}
                  refresh={() => load(scope)}
                />
              )}
              {dialog === 'export' && (
                <ExportDialog
                  data={exportData ?? data}
                  scope={selected}
                  ids={checks}
                  copied={copied}
                  copy={copy}
                  disabled={disabled}
                  current={current}
                  close={close}
                />
              )}
              {manage && (
                <Management
                  mode={manage}
                  userId={userId}
                  session={session}
                  profile={profile}
                  data={data}
                  scope={selected}
                  entries={manage === 'history' && entry ? [entry] : chosen}
                  online={!disabled}
                  setImportActive={handleImportActive}
                  onOpenCategories={
                    canCats
                      ? () => {
                          setManage(undefined)
                          setDialog('categories')
                        }
                      : undefined
                  }
                  close={close}
                  refresh={() => load(scope)}
                />
              )}
            </SyncNotice.Provider>
          </>
        )
      )}
      {manual && (
        <Dialog
          title="Copy manually"
          close={() => {
            setManual('')
            if (!dialog) close()
          }}
        >
          {notice ? (
            <p role="alert">{notice}</p>
          ) : (
            <p>Clipboard unavailable. Select the text and press {apple ? 'Cmd' : 'Ctrl'}+C.</p>
          )}
          <textarea
            aria-label="Text to copy"
            rows={7}
            readOnly
            disabled={disabled}
            value={disabled ? '' : manual}
            onFocus={(e) => e.target.select()}
          />
        </Dialog>
      )}
    </main>
  )
}

function LanguageDialog({
  disabled,
  session,
  scope,
  accountName,
  productName,
  pairs,
  change,
  close,
}: {
  disabled: boolean
  session: AuthSessionBinding
  scope: Selection
  accountName: string
  productName: string
  pairs: AvailableLanguagePair[]
  change: (s: Selection) => void
  close: () => void
}) {
  const [sourceVal, setSourceVal] = useState(scope.sourceLocale)
  const [targetVal, setTargetVal] = useState(scope.targetLocale)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function applyPair(srcRaw: string, tgtRaw: string) {
    if (disabled || busy || !isAuthSessionActive(session)) return
    const sourceLocale = locale(srcRaw)
    const targetLocale = locale(tgtRaw)
    if (!sourceLocale || !targetLocale || sourceLocale === targetLocale) {
      setError('Use two different full locales, such as en-US and tr-TR.')
      return
    }
    setError('')
    if (scope.accountId && navigator.onLine) {
      setBusy(true)
      try {
        await write(
          'language_pair',
          'create',
          {
            accountId: scope.accountId,
            productId: scope.productId,
            sourceLocale,
            targetLocale,
          },
          session,
        )
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBusy(false)
        if (isStaleSessionError(err)) return
        setError(explain(err))
        return
      }
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setBusy(false)
    }
    if (!mountedRef.current || !isAuthSessionActive(session)) return
    change({ ...scope, sourceLocale, targetLocale })
  }

  return (
    <Dialog wide title={UI_LABELS.languagePair} close={() => !busy && close()}>
      <form
        className="language-dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          void applyPair(sourceVal, targetVal)
        }}
      >
        <div className="summary">
          <strong>{accountName}</strong> › {productName}
        </div>
        {pairs.length > 0 && (
          <div className="pair-group">
            <span className="detail-label">Available pairs for {productName}</span>
            <div className="pair-presets">
              {pairs.map((p) => {
                const isCurrent =
                  p.sourceLocale === scope.sourceLocale && p.targetLocale === scope.targetLocale
                return (
                  <button
                    key={p.key}
                    type="button"
                    className={isCurrent ? 'pair-chip active' : 'pair-chip'}
                    disabled={disabled || busy}
                    onClick={() =>
                      change({
                        ...scope,
                        sourceLocale: p.sourceLocale,
                        targetLocale: p.targetLocale,
                      })
                    }
                  >
                    {p.sourceLocale} → {p.targetLocale}
                    {scope.productId && !p.hasProductSpecific && p.hasAccountWide ? ' (All)' : ''}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <div className="pair-group">
          <span className="detail-label">Quick add standard pair</span>
          <div className="pair-presets">
            {RECOMMENDED_LANGUAGE_PAIRS.map((p) => (
              <button
                key={languagePairKey(p.sourceLocale, p.targetLocale)}
                type="button"
                className="pair-chip"
                disabled={disabled || busy}
                onClick={() => {
                  setSourceVal(p.sourceLocale)
                  setTargetVal(p.targetLocale)
                  setError('')
                }}
              >
                {p.sourceLocale} → {p.targetLocale}
              </button>
            ))}
          </div>
        </div>
        <p>Choose a preset or search by language name, region, or BCP-47 locale code.</p>
        <div className="form-row">
          <LocaleCombobox
            label="Source locale"
            name="Source"
            required
            disabled={disabled || busy}
            value={sourceVal}
            onChange={(val) => {
              setSourceVal(val)
              setError('')
            }}
            extraLocales={pairs.map((p) => p.sourceLocale)}
          />
          <LocaleCombobox
            label="Target locale"
            name="Target"
            required
            disabled={disabled || busy}
            value={targetVal}
            onChange={(val) => {
              setTargetVal(val)
              setError('')
            }}
            extraLocales={pairs.map((p) => p.targetLocale)}
          />
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={disabled || busy}>
            {busy ? 'Saving…' : 'Apply'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
