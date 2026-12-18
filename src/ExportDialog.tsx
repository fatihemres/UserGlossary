import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { Dialog } from './Editor'
import { formats, type Format } from './formats/common'
import { revision } from './api'
import { prepare } from './formats'
import type { Snapshot } from './domain/model'
import type { Scope } from './domain/glossary'

type Props = {
  data: Snapshot
  scope: Scope
  ids: string[]
  copied: string
  copy: (text: string, id: string) => void
  close: () => void
}
export function ExportDialog({ data, scope, ids, copied, copy, close }: Props) {
  const [format, setFormat] = useState<Format>('md')
  const [only, setOnly] = useState(ids.length > 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(true)
  useEffect(
    () => () => {
      active.current = false
    },
    [],
  )
  const { accountId, productId, sourceLocale, targetLocale } = scope
  const file = useMemo(
    () => prepare(data, { accountId, productId, sourceLocale, targetLocale }, only ? ids : []),
    [data, accountId, productId, sourceLocale, targetLocale, only, ids],
  )
  async function current() {
    try {
      if (navigator.onLine && (await revision()) === data.revision)
        return active.current && navigator.onLine
      setError('Glossary changed. Close and reopen Export for a fresh snapshot.')
    } catch {
      setError('Unable to verify the glossary. Reconnect and reopen Export.')
    }
    return false
  }
  async function download() {
    if (!navigator.onLine || busy) return
    setBusy(true)
    setError('')
    try {
      const content = await file.encode(format)
      if (!(await current())) return
      const url = URL.createObjectURL(
        new Blob([typeof content === 'string' ? content : new Uint8Array(content)], {
          type: 'application/octet-stream',
        }),
      )
      const a = document.createElement('a')
      a.href = url
      a.download = file.name(format)
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title="Export glossary" close={close}>
      <div className="summary">
        <strong>
          {data.accounts.find((a) => a.id === accountId)?.name} · {file.count}{' '}
          {file.count === 1 ? 'term' : 'terms'}
        </strong>
        <div>{file.description}</div>
        <div>
          {sourceLocale} → {targetLocale}
        </div>
      </div>
      {!!ids.length && (
        <label>
          Entries
          <select
            disabled={busy}
            value={only ? 'selected' : 'all'}
            onChange={(e) => setOnly(e.target.value === 'selected')}
          >
            <option value="selected">Selected entries ({ids.length})</option>
            <option value="all">Complete scope</option>
          </select>
        </label>
      )}
      <p>
        {only
          ? 'Only checked entries. SELECTED and a selection tag identify this partial export.'
          : 'Includes all active terms in this scope, regardless of search or visible rows.'}
      </p>
      <label>
        Format
        <select
          disabled={busy}
          value={format}
          onChange={(e) => {
            setFormat(e.target.value as Format)
            setError('')
          }}
        >
          {formats.map((f) => (
            <option key={f} value={f}>
              {f === 'md' ? 'Markdown' : f.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      {format === 'pdf' && <p>Image-based pages. Text cannot be selected or searched.</p>}
      {format === 'xls' && (
        <p>Legacy Excel supports up to 65,535 entries and 3,500 characters per cell here.</p>
      )}
      {['csv', 'tsv', 'txt'].includes(format) && (
        <p>Formula-like values and leading apostrophes receive a protective apostrophe.</p>
      )}
      <code>{file.name(format)}</code>
      {error && <p role="alert">{error}</p>}
      <footer>
        {format === 'md' && (
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              if (await current()) copy(file.text, 'markdown')
              setBusy(false)
            }}
          >
            {copied === 'markdown' ? (
              <>
                <Check />
                Copied
              </>
            ) : (
              <>
                <Copy />
                Copy as Markdown
              </>
            )}
          </button>
        )}
        <button disabled={busy} className="primary" onClick={download}>
          <Download />
          {busy ? 'Preparing…' : 'Download .' + format}
        </button>
      </footer>
    </Dialog>
  )
}
