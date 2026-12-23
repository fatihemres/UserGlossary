import { documentData, formats, maxBytes, requireValid, type Format, type Grid } from './common'
import { parseDelimited, parseJSON, parseMarkdown, serializeJSON, html, delimited } from './text'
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
        return serializeJSON(doc)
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

export function decodeTextBytes(bytes: Uint8Array): string {
  // Support UTF-8 (with or without BOM) and UTF-16LE/BE with BOM (common for Excel "Unicode Text" & Xbench).
  const encoding =
    bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Use UTF-8 (or BOM-marked UTF-16) text encoding.')
  }
}

export async function parseFile(file: File): Promise<Grid> {
  const ext = file.name.split('.').pop()?.toLowerCase() as Format
  requireValid(
    formats.includes(ext) && ext !== 'pdf' && ext !== 'html',
    'Unsupported import format. PDF and HTML are export only.',
  )
  requireValid(file.size > 0 && file.size <= maxBytes, 'Choose a nonempty file up to 16 MiB.')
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
        reject(new Error('Workbook parsing timed out after 30 seconds.'))
      }, 30000)
      worker.onerror = () => {
        stop()
        reject(new Error('Invalid or unreadable workbook.'))
      }
      worker.onmessage = ({ data }) => {
        stop()
        if (data.error) reject(new Error(data.error))
        else resolve(data.grid)
      }
      worker.postMessage({ bytes, legacy: ext === 'xls' }, [bytes.buffer])
    })
  }
  const text = decodeTextBytes(bytes)
  requireValid(!text.includes('\0'), 'Binary content is not allowed in text imports.')
  switch (ext) {
    case 'md':
      return parseMarkdown(text)
    case 'xml':
    case 'tbx':
      return parseXML(text, ext === 'tbx')
    case 'json':
      return parseJSON(text)
    case 'csv':
      return parseDelimited(text, ',', 'auto', 'csv')
    case 'tsv':
      return parseDelimited(text, '\t', 'auto', 'tsv')
    default:
      return parseDelimited(text, '\t', 'auto', 'txt')
  }
}
