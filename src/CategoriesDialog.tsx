import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Archive, Pencil, Plus } from 'lucide-react'
import { Dialog } from './Editor'
import { IconButton } from './Tooltip'
import {
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  write,
  type AuthSessionBinding,
} from './api'
import { validField } from './domain/glossary'
import type { Category } from './domain/model'

type View =
  | { mode: 'list' }
  | { mode: 'create' }
  | { mode: 'edit'; row: Category }
  | { mode: 'archive'; row: Category }

type Props = {
  session: AuthSessionBinding
  categories: Category[]
  online: boolean
  close: () => void
  refresh: () => void
}

export function CategoriesDialog({ session, categories, online, close, refresh }: Props) {
  const [view, setView] = useState<View>({ mode: 'list' })
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [needsReassign, setNeedsReassign] = useState(false)
  const [confirmReassign, setConfirmReassign] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  function resetList() {
    setView({ mode: 'list' })
    setName('')
    setNotes('')
    setNeedsReassign(false)
    setConfirmReassign(false)
    setError('')
  }

  const badText =
    view.mode === 'create' || view.mode === 'edit'
      ? !validField(name, 100) || !validField(notes)
      : false
  const invalid =
    view.mode === 'create' || view.mode === 'edit'
      ? badText || !name.trim()
      : view.mode === 'archive'
        ? needsReassign && !confirmReassign
        : false

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (
      busy ||
      !online ||
      !navigator.onLine ||
      invalid ||
      view.mode === 'list' ||
      !isAuthSessionActive(session)
    )
      return
    setBusy(true)
    setError('')
    try {
      if (view.mode === 'create') {
        await write('category', 'create', { name, notes }, session)
      } else if (view.mode === 'edit') {
        await write(
          'category',
          'edit',
          {
            id: view.row.id,
            revision: view.row.revision,
            name,
            notes,
          },
          session,
        )
      } else if (view.mode === 'archive') {
        await write(
          'category',
          'archive',
          {
            id: view.row.id,
            revision: view.row.revision,
            reassignToGeneral: confirmReassign,
          },
          session,
        )
      }
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      refresh()
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setBusy(false)
      if (isStaleSessionError(err)) return
      const msg = (err as { message?: unknown })?.message
      if (view.mode === 'archive' && msg === 'Active dependents' && !needsReassign) {
        setNeedsReassign(true)
        setConfirmReassign(false)
        setError('')
      } else {
        setError(explain(err))
      }
    }
  }

  return (
    <Dialog
      title={
        view.mode === 'create'
          ? 'Add category'
          : view.mode === 'edit'
            ? 'Edit category'
            : view.mode === 'archive'
              ? 'Archive category'
              : 'Categories'
      }
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="management">
        {view.mode === 'list' ? (
          <>
            <p>
              Categories are shared across all accounts and products. The default{' '}
              <strong>General</strong> category stays permanently available.
            </p>
            <div className="bar">
              <span>
                {categories.length} active {categories.length === 1 ? 'category' : 'categories'}
              </span>
              <button
                type="button"
                className="primary"
                disabled={!online}
                onClick={() => {
                  setName('')
                  setNotes('')
                  setError('')
                  setView({ mode: 'create' })
                }}
              >
                <Plus />
                Add category
              </button>
            </div>
            <div className="category-list">
              {categories.map((c) => (
                <article key={c.id}>
                  <div className="bar">
                    <div>
                      <strong dir="auto">{c.name}</strong>{' '}
                      {c.isDefault && <span className="chip general">Default</span>}
                      {c.notes && <div dir="auto">{c.notes}</div>}
                    </div>
                    {!c.isDefault && (
                      <div className="actions">
                        <IconButton
                          tooltip="Edit category"
                          ariaLabel={'Edit category ' + c.name}
                          position="top"
                          align="end"
                          disabled={!online}
                          onClick={() => {
                            setName(c.name)
                            setNotes(c.notes)
                            setError('')
                            setView({ mode: 'edit', row: c })
                          }}
                        >
                          <Pencil aria-hidden="true" />
                        </IconButton>
                        <IconButton
                          tooltip="Archive category"
                          ariaLabel={'Archive category ' + c.name}
                          position="top"
                          align="end"
                          disabled={!online}
                          onClick={() => {
                            setNeedsReassign(false)
                            setConfirmReassign(false)
                            setError('')
                            setView({ mode: 'archive', row: c })
                          }}
                        >
                          <Archive aria-hidden="true" />
                        </IconButton>
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
            <footer>
              <button type="button" onClick={close}>
                Close
              </button>
            </footer>
          </>
        ) : (
          <form onSubmit={submit}>
            {view.mode === 'archive' ? (
              <>
                <p>
                  Archive category <strong dir="auto">{view.row.name}</strong>? You can restore it
                  later from the recycle bin.
                </p>
                {needsReassign && (
                  <aside className="warning">
                    <strong>Active terms use this category</strong>
                    <div>
                      Archiving requires reassigning all active terms in{' '}
                      <bdi>{view.row.name}</bdi> to <strong>General</strong> in a single audited
                      change.
                    </div>
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmReassign}
                        onChange={(e) => setConfirmReassign(e.target.checked)}
                      />{' '}
                      Reassign active terms in this category to General and archive
                    </label>
                  </aside>
                )}
              </>
            ) : (
              <>
                <label>
                  Name
                  <input
                    dir="auto"
                    required
                    disabled={busy}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  Notes
                  <textarea
                    dir="auto"
                    rows={3}
                    disabled={busy}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional category description"
                  />
                </label>
                {badText && (
                  <p role="alert">
                    Remove unsupported characters or shorten the text. Names allow 100 characters
                    and notes 16,000.
                  </p>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <footer>
              <button type="button" disabled={busy} onClick={resetList}>
                Back
              </button>
              <button
                className={view.mode === 'archive' ? 'destructive' : 'primary'}
                disabled={busy || !online || !navigator.onLine || invalid}
              >
                {busy
                  ? 'Saving…'
                  : view.mode === 'create'
                    ? 'Add category'
                    : view.mode === 'edit'
                      ? 'Save changes'
                      : needsReassign
                        ? 'Reassign & archive'
                        : 'Confirm archive'}
              </button>
            </footer>
          </form>
        )}
      </div>
    </Dialog>
  )
}
