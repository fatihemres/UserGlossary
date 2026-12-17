import { documentData, formats, maxBytes, requireValid, type Format, type Grid } from './common'
import { parseDelimited, parseJSON, parseMarkdown, html, delimited } from './text'
import { parseXML, xml } from './xml'
import { markdown } from '../domain/markdown'
import type { Scope } from '../domain/glossary'
import type { Snapshot } from '../domain/model'

export function prepare(data: Snapshot, scope: Scope, ids: string[]) {
  if (ids.length) {
    const selected = new Set(ids)
    const entries = data.entries.filter((e) => selected.has(e.id))
    data = { ...data, entries }
  }
  const now = new Date()
  const file = markdown(data, scope, now)
  requireValid(!ids.length || file.count === ids.length, 'Selection changed. Refresh and select again.')
  if (ids.length)
    file.text = file.text.replace('\n- Entries:', '\n- Selection: Selected entries\n- Entries:')
  const doc = documentData(data, scope, !!ids.length, now)
  async function encode(ext: Format) {
    switch (ext) {
      case 'md':
        return file.text
      case 'html':
        return html(doc)
      case 'json':
        return JSON.stringify(
          { format: 'User Glossary 1', metadata: doc.metadata, rows: doc.rows },
          null,
          2,
        )
      case 'xml':
      case 'tbx':
        return xml(doc, ext === 'tbx')
      case 'xls':
      case 'xlsx':
        return (await import('./excel')).workbook(doc, ext)
      case 'pdf':
        return (await import('./pdf')).pdf(doc)
      default:
        return '\uFEFF' + delimited(doc.rows, ext === 'csv' ? ',' : '\t')
    }
  }
  return { ...file, filename: doc.filename('md'), name: doc.filename, encode }
}

export async function parseFile(file: File): Promise<Grid> {
  const ext = file.name.split('.').pop()?.toLowerCase() as Format
  requireValid(
    formats.includes(ext) && ext !== 'pdf' && ext !== 'html',
    'Unsupported import format. PDF and HTML are export only.',
  )
  requireValid(file.size > 0 && file.size <= maxBytes, 'Choose a nonempty file up to 4 MiB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (ext === 'xls' || ext === 'xlsx') {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./workbook.worker.ts', import.meta.url), { type: 'module' })
      const stop = () => {
        clearTimeout(timer)
        worker.terminate()
      }
      const timer = setTimeout(() => {
        stop()
        reject(new Error('Workbook timed out.'))
      }, 10000)
      worker.onerror = () => {
        stop()
        reject(new Error('Invalid workbook.'))
      }
      worker.onmessage = ({ data }) => {
        stop()
        if (data.error) reject(new Error(data.error))
        else resolve(data.grid)
      }
      worker.postMessage({ bytes, legacy: ext === 'xls' }, [bytes.buffer])
    })
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Use UTF-8 text encoding.')
  }
  requireValid(!text.includes('\0'), 'Binary content is not allowed.')
  switch (ext) {
    case 'md':
      return parseMarkdown(text)
    case 'xml':
    case 'tbx':
      return parseXML(text, ext === 'tbx')
    case 'json':
      return parseJSON(text)
    default:
      return parseDelimited(text, ext === 'csv' ? ',' : '\t')
  }
}
