import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Boxes,
  Building2,
  Check,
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
import { explain, read } from './api'
import { Dialog, Editor, type Edit } from './Editor'
import { filterTerms, searchTerms, type Scope, type SearchOptions } from './domain/glossary'
import {
  defaults,
  locale,
  productName,
  type Entry,
  type Kind,
  type Named,
  type Selection,
  type Snapshot,
} from './domain/model'
import { Management, type Mode } from './Management'
import { ExportDialog } from './ExportDialog'
import { History, Upload, Trash2 } from 'lucide-react'

const locales = [
  'en-US',
  'en-GB',
  'tr-TR',
  'ar-SA',
  'ar-AE',
  'el-GR',
  'de-DE',
  'es-ES',
  'fr-FR',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'pt-BR',
  'zh-CN',
  'zh-TW',
]
const languages = new Intl.DisplayNames(['en'], { type: 'language' })
const apple = /Mac|iPhone|iPad/.test(navigator.platform)

function preferences(key: string): Selection {
  try {
    const prefs = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (prefs && locale(prefs.sourceLocale) && locale(prefs.targetLocale)) return prefs
  } catch {
    /* Storage is optional. */
  }
  return defaults
}

function Picker({
  kind,
  items,
  id,
  choose,
  edit,
}: {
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
          aria-label={kind === 'account' ? 'Account' : 'Product'}
          value={id ?? ''}
          onChange={(e) => {
            if (e.target.value === 'add') edit({ kind })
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
          <option value="add">＋ Add {kind}…</option>
        </select>
      </div>
      <button
        className="icon"
        title={active ? 'Edit ' + kind : 'Add ' + kind}
        onClick={() => edit({ kind, row: active })}
      >
        {active ? <Pencil /> : <Plus />}
      </button>
    </div>
  )
}

export function Workspace({ userId }: { userId: string }) {
  const prefKey = 'ug:' + userId
  const [scope, setScope] = useState(() => preferences(prefKey))
  const [data, setData] = useState<Snapshot>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [dialog, setDialog] = useState<Edit | 'languages' | 'export' | null>(null)
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<SearchOptions>({ field: 'both' })
  const [sort, setSort] = useState<{ field: 'source' | 'target'; dir: number }>({
    field: 'source',
    dir: 1,
  })
  const [copied, setCopied] = useState('')
  const [checks, setChecks] = useState<string[]>([])
  const [manage, setManage] = useState<Mode>()
  const [entry, setEntry] = useState<Entry>()
  const [manual, setManual] = useState('')
  const [count, setCount] = useState(100)
  const search = useRef<HTMLInputElement>(null)
  const requests = useRef({ sequence: 0, disconnects: 0 })

  const load = useCallback(
    async (next: Selection, exporting = false, checks: string[] = []) => {
      const request = ++requests.current.sequence
      const { disconnects } = requests.current
      setLoading(true)
      setError('')
      setDialog(null)
      setManage(undefined)
      if (!exporting) setChecks([])
      setCount(100)
      try {
        const result = await read(next)
        if (request !== requests.current.sequence) return
        const updated = {
          ...next,
          accountId: result.accountId,
          productId:
            result.accountId === next.accountId && result.products.some((p) => p.id === next.productId)
              ? next.productId
              : null,
        }
        setScope(updated)
        setData(result)
        try {
          localStorage.setItem(prefKey, JSON.stringify(updated))
        } catch {
          /* Storage is optional. */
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
          setError('Selection changed. Select again before exporting.')
          return
        }
        if (exporting && next.accountId === updated.accountId && next.productId === updated.productId)
          setDialog('export')
        else if (exporting) setError('Scope changed. Check your selection before exporting.')
      } catch (err) {
        if (request !== requests.current.sequence) return
        setData(undefined)
        setError(explain(err))
      } finally {
        if (request === requests.current.sequence) setLoading(false)
      }
    },
    [prefKey],
  )
  useEffect(() => {
    const active = requests.current
    void load(preferences(prefKey))
    const connection = () => {
      setOnline(navigator.onLine)
      if (!navigator.onLine) {
        active.disconnects++
        setDialog((open) => (open === 'export' ? null : open))
        setManual('')
        setCopied('')
      }
    }
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog')) {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('offline', connection)
    window.addEventListener('online', connection)
    window.addEventListener('keydown', shortcut)
    return () => {
      active.sequence++
      window.removeEventListener('offline', connection)
      window.removeEventListener('online', connection)
      window.removeEventListener('keydown', shortcut)
    }
  }, [load, prefKey])

  function change(next: Selection) {
    setQuery('')
    void load(next)
  }
  function saved(kind: Kind, id: string, archive: boolean) {
    const value = archive ? null : id
    if (kind === 'account')
      change({
        ...scope,
        accountId: value,
        productId: value === scope.accountId ? scope.productId : null,
      })
    else if (kind === 'product') change({ ...scope, productId: value })
    else void load(scope)
  }
  async function copy(value: string, id: string) {
    const { disconnects } = requests.current
    if (id === 'markdown' && !navigator.onLine) return
    try {
      await navigator.clipboard.writeText(value)
      setCopied(id)
      setTimeout(() => setCopied((old) => (old === id ? '' : old)), 1800)
    } catch {
      if (id !== 'markdown' || disconnects === requests.current.disconnects) setManual(value)
    }
  }
  const selected: Scope = { ...scope, accountId: scope.accountId ?? '' }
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
  const chosen = useMemo(
    () => data?.entries.filter((t) => selectedIds.has(t.id)) ?? [],
    [selectedIds, data],
  )
  const account = data?.accounts.find((a) => a.id === scope.accountId)
  const close = () => {
    setDialog(null)
    setCopied('')
  }
  const disabled = loading || !online

  return (
    <main className="wrap">
      <div className="bar title">
        <h1>Glossary</h1>
        <div className="actions">
          <button
            title="Refresh glossary"
            className="icon"
            disabled={disabled}
            onClick={() => load(scope)}
          >
            <RefreshCw />
          </button>
          {data && (
            <button
              className="icon"
              disabled={disabled}
              title="Recycle bin"
              onClick={() => setManage('trash')}
            >
              <Trash2 />
            </button>
          )}
          {account && (
            <>
              <button disabled={disabled} onClick={() => setManage('import')}>
                <Upload />
                Import
              </button>
              <button disabled={disabled} onClick={() => load(scope, true, checks)}>
                <Download />
                Export
              </button>
              <button
                className="primary"
                disabled={disabled}
                onClick={() => setDialog({ kind: 'term' })}
              >
                <Plus />
                Add term
              </button>
            </>
          )}
        </div>
      </div>
      {!online && <p role="alert">Offline. Reconnect and refresh to edit or export.</p>}
      {error && <p role="alert">{error}</p>}
      {loading ? (
        <p role="status">Loading glossary…</p>
      ) : (
        data && (
          <>
            {!account ? (
              <section className="empty card">
                <BookOpen />
                <h2>Create your first account</h2>
                <p>Group terms by client, then add products as needed.</p>
                <button
                  disabled={disabled}
                  className="primary"
                  onClick={() => setDialog({ kind: 'account' })}
                >
                  <Plus />
                  Add account
                </button>
              </section>
            ) : (
              <>
                <section className="filters">
                  <div>
                    <span className="caption">Account</span>
                    <Picker
                      kind="account"
                      id={scope.accountId}
                      items={data.accounts}
                      edit={setDialog}
                      choose={(accountId) => change({ ...scope, accountId, productId: null })}
                    />
                  </div>
                  <div>
                    <span className="caption">Product</span>
                    <Picker
                      kind="product"
                      id={scope.productId}
                      items={data.products}
                      edit={setDialog}
                      choose={(productId) => change({ ...scope, productId })}
                    />
                  </div>
                  <div>
                    <span className="caption">Language pair</span>
                    <button
                      className="pair"
                      title="Change languages"
                      onClick={() => setDialog('languages')}
                    >
                      <Languages />
                      {scope.sourceLocale}
                      <ArrowRight />
                      {scope.targetLocale}
                      <Pencil />
                    </button>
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
                      />
                      {query ? (
                        <button className="icon" title="Clear search" onClick={() => setQuery('')}>
                          <X />
                        </button>
                      ) : (
                        <kbd>{apple ? '⌘' : 'Ctrl'} K</kbd>
                      )}
                    </div>
                    <select
                      aria-label="Search field"
                      value={options.field}
                      onChange={(e) =>
                        setOptions({ ...options, field: e.target.value as SearchOptions['field'] })
                      }
                    >
                      <option value="both">Source &amp; target</option>
                      <option value="source">Source only</option>
                      <option value="target">Target only</option>
                    </select>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!options.exact}
                        onChange={(e) => setOptions({ ...options, exact: e.target.checked })}
                      />
                      Exact match
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!options.caseSensitive}
                        onChange={(e) => setOptions({ ...options, caseSensitive: e.target.checked })}
                      />
                      Match case
                    </label>
                  </div>
                  {!!checks.length && (
                    <div className="bulk">
                      <strong>
                        {checks.length} selected · {rows.filter((t) => selectedIds.has(t.id)).length}{' '}
                        match search
                      </strong>
                      <button onClick={() => setChecks([])}>Clear selection</button>
                      <button disabled={disabled} onClick={() => setManage('move')}>
                        Change scope
                      </button>
                      <button disabled={disabled} onClick={() => setManage('archive')}>
                        Archive selected
                      </button>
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
                          <th>Scope</th>
                          <th>Notes</th>
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.slice(0, count).map((t) => (
                          <tr key={t.id}>
                            <td className="tick">
                              <input
                                aria-label={'Select ' + t.source}
                                type="checkbox"
                                checked={selectedIds.has(t.id)}
                                onChange={(e) =>
                                  setChecks(
                                    e.target.checked
                                      ? [...checks, t.id]
                                      : checks.filter((id) => id !== t.id),
                                  )
                                }
                              />
                            </td>
                            <td dir="auto" lang={t.sourceLocale}>
                              {t.source}
                            </td>
                            <td>
                              <div className="target">
                                <span dir="auto" lang={t.targetLocale}>
                                  {t.target}
                                </span>
                                <button
                                  title="Copy target"
                                  className="icon"
                                  onClick={() => copy(t.target, t.id)}
                                >
                                  {copied === t.id ? <Check /> : <Copy />}
                                </button>
                              </div>
                            </td>
                            <td>
                              <span className={t.productId ? 'chip' : 'chip general'}>
                                {!t.productId && <Globe2 />}
                                <bdi>{productName(data.products, t.productId)}</bdi>
                              </span>
                            </td>
                            <td dir="auto">{t.notes || '—'}</td>
                            <td>
                              <button
                                title="Term history"
                                className="icon"
                                onClick={() => {
                                  setEntry(t)
                                  setManage('history')
                                }}
                              >
                                <History />
                              </button>
                              <button
                                title="Edit term"
                                className="icon"
                                onClick={() => setDialog({ kind: 'term', row: t })}
                              >
                                <Pencil />
                              </button>
                            </td>
                          </tr>
                        ))}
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
                    </span>
                    {rows.length > count && (
                      <button onClick={() => setCount(count + 100)}>Show more</button>
                    )}
                    <span>Revision {data.revision}</span>
                  </div>
                </section>
              </>
            )}
            {dialog && typeof dialog === 'object' && (
              <Editor
                edit={dialog}
                data={data}
                scope={selected}
                close={close}
                saved={saved}
                online={online}
                denied={() => load(scope)}
              />
            )}
            {dialog === 'languages' && <LanguageDialog scope={scope} change={change} close={close} />}
            {dialog === 'export' && (
              <ExportDialog
                data={data}
                scope={selected}
                ids={checks}
                copied={copied}
                copy={copy}
                close={close}
              />
            )}
            {manage && (
              <Management
                mode={manage}
                data={data}
                scope={selected}
                entries={manage === 'history' && entry ? [entry] : chosen}
                online={online}
                close={() => setManage(undefined)}
                refresh={() => load(scope)}
              />
            )}
          </>
        )
      )}
      {manual && (
        <Dialog title="Copy manually" close={() => setManual('')}>
          <p>Clipboard unavailable. Select the text and press {apple ? 'Cmd' : 'Ctrl'}+C.</p>
          <textarea
            aria-label="Text to copy"
            rows={7}
            readOnly
            value={manual}
            onFocus={(e) => e.target.select()}
          />
        </Dialog>
      )}
    </main>
  )
}

function LanguageDialog({
  scope,
  change,
  close,
}: {
  scope: Selection
  change: (s: Selection) => void
  close: () => void
}) {
  const [error, setError] = useState('')
  return (
    <Dialog title="Language pair" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const sourceLocale = locale(String(form.get('Source')))
          const targetLocale = locale(String(form.get('Target')))
          if (!sourceLocale || !targetLocale || sourceLocale === targetLocale)
            setError('Use two different full locales, such as en-US and tr-TR.')
          else change({ ...scope, sourceLocale, targetLocale })
        }}
      >
        <p>Choose or type full locale codes, including the region.</p>
        <datalist id="locales">
          {locales.map((l) => (
            <option value={l} key={l}>
              {languages.of(l)}
            </option>
          ))}
        </datalist>
        {(['Source', 'Target'] as const).map((field) => (
          <label key={field}>
            {field} locale
            <input
              name={field}
              list="locales"
              required
              defaultValue={field === 'Source' ? scope.sourceLocale : scope.targetLocale}
            />
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary">Apply</button>
        </footer>
      </form>
    </Dialog>
  )
}
