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
import { Archive, X } from 'lucide-react'
import { assess, validField, type Scope } from './domain/glossary'
import { productName, type Entry, type Kind, type Named, type Snapshot } from './domain/model'
import { explain, write } from './api'

export const SyncNotice = createContext('')

export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const notice = useContext(SyncNotice)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="bar">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="icon" title="Close" onClick={close}>
          <X />
        </button>
      </div>
      {notice && <p role="alert">{notice}</p>}
      {children}
    </dialog>
  )
}

export type Edit = { kind: 'term'; row?: Entry } | { kind: 'account' | 'product'; row?: Named }
type Props = {
  edit: Edit
  data: Snapshot
  scope: Scope
  close: () => void
  online: boolean
  saved: (kind: Kind, id: string, archive: boolean) => void
}

export function Editor({ edit, data, scope, close, saved, online }: Props) {
  const { kind, row } = edit
  const [name, setName] = useState(edit.kind !== 'term' ? (edit.row?.name ?? '') : '')
  const [term, setTerm] = useState(
    edit.kind === 'term' && edit.row
      ? edit.row
      : { ...scope, id: '', source: '', target: '', notes: '' },
  )
  const [notes, setNotes] = useState(row?.notes ?? '')
  const [archive, setArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const candidate = { ...term, notes }
  const { duplicates, alternatives, needsNote } =
    kind === 'term'
      ? assess(data.entries, candidate)
      : { duplicates: [], alternatives: [], needsNote: false }
  const badText =
    !validField(notes) ||
    (kind === 'term' ? !validField(term.source) || !validField(term.target) : !validField(name, 100))
  const [reviewed, setReviewed] = useState(false)
  const invalid =
    badText ||
    (alternatives.length > 0 && !reviewed) ||
    (kind === 'term'
      ? !term.source.trim() || !term.target.trim() || duplicates.length > 0 || needsNote
      : !name.trim())
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !online || !navigator.onLine || (!archive && invalid)) return
    setBusy(true)
    setError('')
    const identity = row ? { id: row.id, revision: row.revision } : {}
    const item =
      kind === 'term'
        ? { ...candidate, id: row?.id, reviewedRevision: alternatives.length ? data.revision : null }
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
      title={(archive ? 'Archive ' : row ? 'Edit ' : 'Add ') + kind}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        onSubmit={submit}
        onChange={(e) => {
          if (!(e.target instanceof HTMLInputElement && e.target.type === 'checkbox')) setReviewed(false)
        }}
      >
        {archive ? (
          <p>
            Archive <strong dir="auto">{kind === 'term' ? term.source : name}</strong>? It will disappear
            from active views and new exports. You can restore it from the recycle bin.
          </p>
        ) : (
          <>
            {kind === 'term' ? (
              <>
                <label>
                  Source · {scope.sourceLocale}
                  <textarea
                    required
                    rows={2}
                    dir="auto"
                    value={term.source}
                    onChange={(e) => setTerm({ ...term, source: e.target.value })}
                  />
                </label>
                <label>
                  Target · {scope.targetLocale}
                  <textarea
                    required
                    rows={2}
                    dir="auto"
                    value={term.target}
                    onChange={(e) => setTerm({ ...term, target: e.target.value })}
                  />
                </label>
                <label>
                  Scope
                  <select
                    value={term.productId ?? ''}
                    onChange={(e) => setTerm({ ...term, productId: e.target.value || null })}
                  >
                    <option value="">General (all products)</option>
                    {data.products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <label>
                Name
                <input dir="auto" required value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            <label>
              Notes
              <textarea
                dir="auto"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={
                  kind === 'term' ? 'Context or usage guidance' : 'Optional guidance for exports'
                }
              />
            </label>
            {badText && (
              <p role="alert">
                Remove unsupported characters or shorten the text. Names allow 100 characters and other
                fields 16,000.
              </p>
            )}
            {duplicates.length > 0 && <p role="alert">This term already exists in this scope.</p>}
            {alternatives.length > 0 && (
              <aside className="warning">
                <strong>Review existing translations</strong>
                {alternatives.map((t) => (
                  <div key={t.id}>
                    <bdi>{t.target}</bdi> · {productName(data.products, t.productId)}{' '}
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
        {error && <p role="alert">{error}</p>}
        <footer>
          {row && !archive && (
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
            disabled={busy || !online || !navigator.onLine || (!archive && invalid)}
          >
            {busy ? 'Saving…' : archive ? 'Confirm archive' : row ? 'Save changes' : 'Add ' + kind}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
