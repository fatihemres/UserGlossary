import { useState, useEffect, useMemo, useRef } from 'react'
import { Dialog } from './Editor'
import { batch, records, explain, write } from './api'
import { parseFile } from './formats'
import { headers, maxBytes, type Grid } from './formats/common'
import { parseDelimited } from './formats/text'
import { mapping, preview, review } from './domain/preview'
import type { Scope } from './domain/glossary'
import { contributorLabel, productLabel, type Entry, type Snapshot } from './domain/model'

export type Mode = 'import' | 'archive' | 'move' | 'trash' | 'history'
type Props = {
  mode: Mode
  userId: string
  scope: Scope
  data: Snapshot
  entries: Entry[]
  online: boolean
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

export function Management({ mode, userId, scope, data, entries, online, close, refresh }: Props) {
  const [grid, setGrid] = useState<Grid>()
  const [map, setMap] = useState<number[]>([])
  const [paste, setPaste] = useState('')
  const [header, setHeader] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dest, setDest] = useState('')
  const [history, setHistory] = useState(mode === 'history' ? entries[0]?.id : undefined)
  const [catalog, setCatalog] = useState(!scope.accountId)
  const [list, setList] = useState<RecordRow[]>()
  const [restore, setRestore] = useState<RecordRow>()
  const [accepted, setAccepted] = useState(false)
  const generation = useRef(0)
  const account = data.accounts.find((a) => a.id === scope.accountId)!
  useEffect(() => {
    if (!online || (mode !== 'trash' && !history)) return
    let active = true
    setList(undefined)
    records({ ...scope, accountId: scope.accountId || null, entryId: history, catalog })
      .then((rows) => {
        if (active) setList(rows)
      })
      .catch((e) => {
        if (active) setError(explain(e))
      })
    return () => {
      active = false
    }
  }, [mode, scope, history, catalog, online])
  async function parse(file?: File) {
    const current = ++generation.current
    setGrid(undefined)
    setAccepted(false)
    setError('')
    setBusy(true)
    try {
      if (!file && new TextEncoder().encode(paste).length > maxBytes)
        throw new Error('Paste up to 4 MiB.')
      const result = file ? await parseFile(file) : parseDelimited(paste, '\t', header)
      if (generation.current === current) {
        setGrid(result)
        setMap(mapping(result))
      }
    } catch (e) {
      if (generation.current === current)
        setError(e instanceof Error ? e.message : 'Could not parse the glossary.')
    } finally {
      if (generation.current === current) setBusy(false)
    }
  }
  const candidates = useMemo(() => {
    if (grid) return preview(grid, map, data, scope)
    if (restore && !restore.kind) return [{ term: { ...scope, ...restore }, error: '' }]
    if (mode === 'move')
      return entries
        .filter((t) => t.productId !== (dest || null))
        .map((t) => ({ term: { ...t, productId: dest || null }, error: '' }))
    return []
  }, [grid, map, data, scope, restore, mode, entries, dest])
  const checks = useMemo(() => review(candidates, data, mode === 'import'), [candidates, data, mode])
  const invalid = checks.filter((c) => c.error).length
  const conflict = checks.some((c) => c.warning)
  const mapped = map.filter((i) => i >= 0)
  const badMap = grid && (map[0] < 0 || map[1] < 0 || new Set(mapped).size !== mapped.length)
  const items = restore?.kind ? [restore] : mode === 'archive' ? entries : checks.map((c) => c.term)
  const op = restore ? 'restore' : mode === 'import' ? 'create' : mode
  const tooBig = items.length > 1000 || new TextEncoder().encode(JSON.stringify(items)).length > 7000000
  async function submit() {
    if (!online || !navigator.onLine || busy) return
    setBusy(true)
    setError('')
    try {
      if (restore?.kind)
        await write(restore.kind, 'restore', { id: restore.id, revision: restore.revision })
      else
        await batch(
          op,
          { ...scope, destination: dest || null, revision: data.revision, reviewed: accepted },
          op === 'create' ? items : items.map((t) => ({ id: t.id, revision: (t as Entry).revision })),
        )
      refresh()
    } catch (e) {
      setError(explain(e) + ' Refresh before retrying.')
      setBusy(false)
    }
  }
  const name = (id: string | null) => productLabel(data.products, id)
  return (
    <Dialog
      title={history ? 'Term history' : titles[mode]}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="management">
        {catalog ? (
          <p>
            Archived accounts, categories, and archived products for the current account. Restore
            the account first, then choose it to see its products.
          </p>
        ) : (
          <div className="summary">
            <strong>{account.name}</strong> ·{' '}
            {scope.productId ? 'All + ' + name(scope.productId) : 'All products'} ·{' '}
            {scope.sourceLocale} → {scope.targetLocale}
          </div>
        )}
        {restore?.kind && (
          <p>
            Restore {restore.kind} <strong>{restore.source}</strong>?
          </p>
        )}
        {mode === 'trash' && account && !history && !restore && (
          <button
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
        {mode === 'import' && (
          <>
            <div
              className="drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                if (busy) return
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
                  disabled={busy}
                  accept=".md,.csv,.tsv,.txt,.json,.xlsx,.xls,.xml,.tbx"
                  onChange={(e) => {
                    if (e.target.files?.[0]) void parse(e.target.files[0])
                    e.target.value = ''
                  }}
                />
              </label>
              <small>MD, XLSX, XLS, CSV, TSV, TXT, JSON, XML or TBX · 4 MiB · 1,000 rows</small>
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
            {grid && (
              <>
                <h3>Column mapping</h3>
                <div className="mapping">
                  {headers.map((h, i) => (
                    <label key={h}>
                      {h}
                      <select
                        disabled={
                          grid.fixed ||
                          busy ||
                          ((i === 2 || i >= 4) &&
                            mapping(grid)[i] >= 0 &&
                            grid.columns[0] !== 'Column 1')
                        }
                        value={map[i]}
                        onChange={(e) => {
                          setMap(map.map((v, j) => (i === j ? Number(e.target.value) : v)))
                          setAccepted(false)
                        }}
                      >
                        <option value={-1}>
                          {i < 2
                            ? 'Required'
                            : i === 2
                              ? name(scope.productId)
                              : i === 3
                                ? 'Empty'
                                : 'Current selection'}
                        </option>
                        {grid.columns.map((v, j) => (
                          <option key={j} value={j}>
                            {j + 1}. {v}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <p>
                  Blank or unmapped product uses {name(scope.productId)}. Use General for a shared
                  term. Only mapped fields will be imported. Existing terms stay unchanged.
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
              {data.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {(history || (mode === 'trash' && !restore)) && (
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
                      (contributorLabel(r.actor, r.actor === userId, Boolean(r.actor)) ??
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
        {checks.length > 0 && (
          <>
            <h3>
              Preview · {items.length} rows · {invalid} errors
            </h3>
            <div className="preview">
              <div>
                <strong>Row · Source</strong>
                <strong>Target</strong>
                <strong>Product</strong>
                <strong>Notes</strong>
              </div>
              {checks.map(({ term, error, warning }, i) => (
                <div key={i}>
                  <span>
                    {i + 1}. <bdi>{term.source}</bdi>
                  </span>
                  <bdi>{term.target}</bdi>
                  <span>{name(term.productId)}</span>
                  <bdi>{term.notes}</bdi>
                  {error && <strong role="alert">{error}</strong>}
                  {warning && <span className="warning">{warning}</span>}
                </div>
              ))}
            </div>
            {conflict && (
              <label>
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />{' '}
                I reviewed the contextual alternatives.
              </label>
            )}
          </>
        )}
        {tooBig && <p role="alert">Use up to 1,000 terms and 7 MB per change.</p>}
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Working…</p>}
        {!!items.length && (
          <footer>
            <button disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              className={mode === 'archive' ? 'destructive' : 'primary'}
              disabled={!!badMap || !!invalid || tooBig || busy || !online || (conflict && !accepted)}
              onClick={submit}
            >
              Confirm {mode === 'import' ? 'import' : op} ({items.length})
            </button>
          </footer>
        )}
      </div>
    </Dialog>
  )
}
