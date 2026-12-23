import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { Dialog } from './Editor'
import { formats, type Format } from './formats/common'
import { prepare } from './formats'
import { downloadExportFile } from './platform/files'
import type { Snapshot } from './domain/model'
import type { Scope } from './domain/glossary'

type Props = {
  data: Snapshot
  scope: Scope
  ids: string[]
  copied: string
  copy: (text: string, id: string) => Promise<void>
  current: () => Promise<boolean>
  disabled: boolean
  close: () => void
}
export function ExportDialog({ data, scope, ids, copied, copy, current, disabled, close }: Props) {
  const [format, setFormat] = useState<Format>('md')
  const [only, setOnly] = useState(ids.length > 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = !disabled
    return () => {
      active.current = false
    }
  }, [disabled])
  const { accountId, productId, sourceLocale, targetLocale } = scope
  const file = useMemo(
    () => prepare(data, { accountId, productId, sourceLocale, targetLocale }, only ? ids : []),
    [data, accountId, productId, sourceLocale, targetLocale, only, ids],
  )
  async function download() {
    if (!navigator.onLine || busy || disabled) return
    setBusy(true)
    setError('')
    try {
      const content = await file.encode(format)
      if (!active.current || !(await current()) || !active.current) return
      downloadExportFile(content, file.name(format))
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
              {f === 'md' ? 'Markdown (AI & translator ready)' : f.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      {format === 'tbx' && (
        <p>
          TBX-Basic 1.2.1 DCA is partially lossy: grammatical types beyond Noun, Verb, Adjective,
          Adverb and Proper Noun export as &ldquo;other&rdquo;, provenance is omitted, and mixed
          example ordering flattens. Use JSON, XML or XLSX for lossless V2 round trips.
        </p>
      )}
      {format === 'pdf' && (
        <p>Export-only image pages (max 250 pages). Text cannot be selected or searched. Use HTML for selectable text.</p>
      )}
      {format === 'xls' && (
        <p>Legacy Excel supports up to 65,535 entries and 3,500 characters per cell. Prefer XLSX for formatting, wrapping and long fields.</p>
      )}
      {['csv', 'tsv', 'txt'].includes(format) && (
        <p>Formula-like values and leading apostrophes receive a reversible protective apostrophe (apostrophe-v2).</p>
      )}
      <code>{file.name(format)}</code>
      {!disabled && error && <p role="alert">{error}</p>}
      <footer>
        {format === 'md' && (
          <button
            disabled={busy || disabled}
            onClick={async () => {
              setBusy(true)
              await copy(file.text, 'markdown')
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
        <button disabled={busy || disabled} className="primary" onClick={download}>
          <Download />
          {busy ? 'Preparing…' : 'Download .' + format}
        </button>
      </footer>
    </Dialog>
  )
}
