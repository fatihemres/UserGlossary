import {
  exampleCells,
  FormatError,
  grid,
  headers,
  maxColumns,
  maxRows,
  provenanceLabel,
  requireValid,
  v1Headers,
  xmlEscape,
  type ExportData,
  type Grid,
} from './common'
import { partOfSpeechMeta } from '../domain/model'
import type { TermExample } from '../domain/glossary'

const dangerous = /^(?:[\s\uFEFF]*[=+@\-＝＋＠－]|[\t\r\n]|')/
const markedColumnsV1 = [...v1Headers, 'User Glossary encoding']
const markedColumnsV2 = [...headers, 'User Glossary encoding']
const escapeMarkerV1 = 'apostrophe-v1'
const escapeMarkerV2 = 'apostrophe-v2'

export function delimited(rows: string[][], sep: string) {
  // Prefix risky text and literal leading apostrophes reversibly across all 18 V2 fields.
  return [markedColumnsV2, ...rows.map((row) => [...row, escapeMarkerV2])]
    .map((row) =>
      row.map((s) => '"' + (dangerous.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"').join(sep),
    )
    .join('\r\n')
}

function parseStrictRfc4180(text: string, sep: string) {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  const matrix: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  let closed = false
  let line = 1
  let hadMultilineQuote = false
  let hadEscapedQuote = false
  let hadAnyQuote = false

  for (let i = 0; i <= clean.length; i++) {
    const c = clean[i]
    if (quoted) {
      if (c === '"') {
        if (clean[i + 1] === '"') {
          value += '"'
          hadEscapedQuote = true
          i++
        } else {
          quoted = false
          closed = true
        }
      } else {
        if (c === '\n' || c === '\r') {
          hadMultilineQuote = true
          if (c === '\r' && clean[i + 1] === '\n') {
            value += '\r\n'
            line++
            i++
            continue
          }
          line++
        }
        if (c !== undefined) value += c
      }
    } else if (c === undefined || c === sep || c === '\n' || c === '\r') {
      row.push(value)
      requireValid(
        row.length <= maxColumns && matrix.length <= maxRows + 1,
        `Limit exceeded near line ${line}. Use up to ${maxColumns} columns and ${maxRows.toLocaleString()} rows.`,
      )
      if (c !== sep) {
        if (row.length > 1 || value) matrix.push(row)
        if (c === '\r' && clean[i + 1] === '\n') i++
        if (c === '\n' || c === '\r') line++
        row = []
      }
      value = ''
      closed = false
    } else if (c === '"') {
      requireValid(
        !value && !closed,
        `Line ${line}: unexpected quotation mark inside an unquoted field. In CSV, wrap quoted fields in double quotes (and double internal quotes as ""); for raw CAT/Xbench glossaries use tab-separated .txt.`,
      )
      quoted = true
      hadAnyQuote = true
    } else {
      requireValid(
        !closed,
        `Line ${line}: unexpected text after closing quote. Check CSV quoting on this line.`,
      )
      value += c
    }
  }
  requireValid(!quoted, `Line ${line}: unclosed quotation mark.`)
  requireValid(matrix.length > 0, 'File contains no glossary rows.')
  return { matrix, hadMultilineQuote, hadEscapedQuote, hadAnyQuote }
}

const KNOWN_HEADER_TOKEN =
  /^(?:source|target|term|translation|source\s*term|target\s*term|src|tgt|product|scope|category|domain|subject|subject\s*field|pos|part\s*of\s*speech|grammar|grammatical\s*category|provenance|origin|notes?|comments?|description|context|example(?:\s*\d+)?(?:\s*(?:source|target))?|account|client|customer|source\s*locale|target\s*locale|source\s*lang(?:uage)?|target\s*lang(?:uage)?|id|status|definition|english|turkish|arabic|greek|german|french|spanish|italian|japanese|korean|chinese|portuguese|[a-z]{2,3}(?:-[a-z]{2,4})?)$/i

function looksLikeHeaderRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean)
  if (nonEmpty.length < 2) return false
  let matches = 0
  for (const cell of nonEmpty) {
    if (KNOWN_HEADER_TOKEN.test(cell)) matches++
  }
  return matches >= 2
}

// Literal tab-delimited parser for real-world Xbench, MemoQ, Trados & CAT-tool .txt/.tsv files.
// Preserves every literal quotation mark verbatim and pads optional trailing blank columns.
function parseLiteralTabText(text: string): string[][] {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  const rawLines = clean.split(/\r\n|\r|\n/)
  const rows: string[][] = []
  let maxCols = 0
  let anyTab = false

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (!line.trim()) continue
    if (line.includes('\t')) anyTab = true
    const fields = line.split('\t')
    requireValid(
      fields.length <= maxColumns,
      `Line ${i + 1}: found ${fields.length} tab-separated columns (maximum is ${maxColumns}).`,
    )
    rows.push(fields)
    if (fields.length > maxCols) maxCols = fields.length
    requireValid(
      rows.length <= maxRows + 1,
      `File exceeds ${maxRows.toLocaleString()} rows. Split the glossary into files of up to ${maxRows.toLocaleString()} rows.`,
    )
  }

  requireValid(rows.length > 0, 'File contains no glossary rows.')
  requireValid(
    anyTab && maxCols >= 2,
    'No tab delimiter found. Tab-separated .txt/.tsv files require at least two tab-separated columns per row (use .csv for comma-separated files).',
  )

  // Pad ragged trailing columns cleanly without modifying or discarding any existing text.
  return rows.map((r) => (r.length < maxCols ? [...r, ...Array<string>(maxCols - r.length).fill('')] : r))
}

function finalizeDelimitedMatrix(
  matrix: string[][],
  hasHeader: boolean,
  rawMeta?: Grid['rawDelimited'],
): Grid {
  const rows = matrix.map((r) => [...r])
  const columns = hasHeader ? rows.shift()! : rows[0].map((_, i) => 'Column ' + (i + 1))

  // Check exact User Glossary encoding markers (v2 or v1).
  if (JSON.stringify(columns) === JSON.stringify(markedColumnsV2)) {
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]
      requireValid(
        r.length === markedColumnsV2.length && r.pop() === escapeMarkerV2,
        `Row ${idx + 1}: missing or unsupported User Glossary encoding marker (expected ${escapeMarkerV2}).`,
      )
      for (const [i, v] of r.entries())
        if (v.startsWith("'") && dangerous.test(v.slice(1))) r[i] = v.slice(1)
    }
    return grid(rows, headers, true)
  }
  if (JSON.stringify(columns) === JSON.stringify(markedColumnsV1)) {
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]
      requireValid(
        r.length === markedColumnsV1.length && r.pop() === escapeMarkerV1,
        `Row ${idx + 1}: missing or unsupported User Glossary encoding marker (expected ${escapeMarkerV1}).`,
      )
      for (const [i, v] of r.entries())
        if (v.startsWith("'") && dangerous.test(v.slice(1))) r[i] = v.slice(1)
    }
    return grid(rows, v1Headers, true)
  }

  // Pad short trailing rows for external unfixed tables so optional blank columns don't reject valid files.
  const fixedV2 = hasHeader && JSON.stringify(columns) === JSON.stringify(headers)
  const fixedV1 = hasHeader && JSON.stringify(columns) === JSON.stringify(v1Headers)
  if (!fixedV2 && !fixedV1 && rawMeta && rawMeta.kind !== 'csv') {
    const width = Math.max(columns.length, ...rows.map((r) => r.length))
    while (columns.length < width) columns.push('Column ' + (columns.length + 1))
    for (const r of rows) while (r.length < width) r.push('')
  }

  // A matching data layout alone never authorizes decoding apostrophes.
  const normalizedCols = columns.map((c, i) => (c.trim() ? c : `Column ${i + 1}`))
  return grid(rows, normalizedCols, fixedV2 || fixedV1, {
    rawDelimited: fixedV2 || fixedV1 ? undefined : rawMeta,
  })
}

export function parseDelimited(
  text: string,
  sep: string,
  hasHeader: boolean | 'auto' = true,
  kind: 'csv' | 'tsv' | 'txt' = sep === ',' ? 'csv' : 'tsv',
): Grid {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  requireValid(clean.trim().length > 0, 'File contains no glossary rows.')

  // CSV always enforces strict RFC-4180 quoting and consistent column counts.
  if (sep === ',') {
    const { matrix } = parseStrictRfc4180(clean, ',')
    const useHeader = hasHeader === 'auto' ? looksLikeHeaderRow(matrix[0]) : hasHeader
    return finalizeDelimitedMatrix(matrix, useHeader, {
      text: clean,
      sep,
      hasHeader: useHeader,
      kind: 'csv',
    })
  }

  // For tab-separated text (.txt, .tsv, pasted rows):
  // 1. Try strict RFC-4180 first to preserve User Glossary exports & quoted multiline TSV cells.
  // 2. If strict RFC-4180 fails with a quoting error OR if the file is unquoted raw CAT/Xbench text
  //    (where quotes like `15" display` or `"Save"` are literal terminology characters), fall back
  //    to literal tab-delimited line parsing so quotes are preserved 100% verbatim.
  const firstLine = clean.split(/\r\n|\r|\n/, 1)[0] ?? ''
  const looksAllQuotedHeader =
    firstLine.includes('\t') &&
    firstLine
      .split('\t')
      .every((part) => part.length >= 2 && part.startsWith('"') && part.endsWith('"'))

  let strictParsed: ReturnType<typeof parseStrictRfc4180> | null = null
  try {
    strictParsed = parseStrictRfc4180(clean, sep)
  } catch (err) {
    if (err instanceof FormatError && /Limit exceeded|no glossary rows/i.test(err.message)) {
      throw err
    }
    // Quoting syntax error (e.g. Xbench/CAT raw tab file with literal `"`): fall back to literal tab mode.
  }

  if (strictParsed) {
    requireValid(
      strictParsed.matrix.some((r) => r.length >= 2),
      'No tab delimiter found. Tab-separated .txt/.tsv files require at least two tab-separated columns per row (use .csv for comma-separated files).',
    )
    const firstRow = strictParsed.matrix[0]
    const isUgMarked =
      JSON.stringify(firstRow) === JSON.stringify(markedColumnsV2) ||
      JSON.stringify(firstRow) === JSON.stringify(markedColumnsV1) ||
      JSON.stringify(firstRow) === JSON.stringify(headers) ||
      JSON.stringify(firstRow) === JSON.stringify(v1Headers)
    const isGenuineRfcTsv =
      isUgMarked ||
      looksAllQuotedHeader ||
      strictParsed.hadMultilineQuote ||
      strictParsed.hadEscapedQuote

    if (isGenuineRfcTsv || !strictParsed.hadAnyQuote) {
      const useHeader =
        isUgMarked ? true : hasHeader === 'auto' ? looksLikeHeaderRow(firstRow) : hasHeader
      return finalizeDelimitedMatrix(strictParsed.matrix, useHeader, {
        text: clean,
        sep,
        hasHeader: useHeader,
        kind,
      })
    }
    // Quotes appeared in a non-RFC-quoted external tab file (e.g. a cell literally `"Kaydet"`).
    // Preserve quotes verbatim using literal tab parsing rather than silently stripping them.
  }

  const literalMatrix = parseLiteralTabText(clean)
  const useHeader = hasHeader === 'auto' ? looksLikeHeaderRow(literalMatrix[0]) : hasHeader
  return finalizeDelimitedMatrix(literalMatrix, useHeader, {
    text: clean,
    sep,
    hasHeader: useHeader,
    kind,
  })
}

function decodeMarkdown(s: string) {
  return s
    .replace(/\\([\\|`*_{}[\]()#!~$])/g, '$1')
    .replaceAll('<br>', '\n')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
}

function parseMarkdownExamples(raw: string): TermExample[] {
  if (!raw.trim()) return []
  const items = raw.split(/<br>(?=\d+\.\s)/)
  const out: TermExample[] = []
  for (const item of items) {
    const stripped = item.replace(/^\d+\.\s*/, '')
    if (stripped.startsWith('(Target only) ')) {
      out.push({ mode: 'target_only', target: decodeMarkdown(stripped.slice('(Target only) '.length)) })
    } else {
      const splitIdx = stripped.indexOf(' → ')
      requireValid(
        splitIdx >= 0,
        'Malformed example sentence in Markdown table. Expected "1. Source → Target" or "1. (Target only) Target".',
      )
      out.push({
        mode: 'bilingual',
        source: decodeMarkdown(stripped.slice(0, splitIdx)),
        target: decodeMarkdown(stripped.slice(splitIdx + 3)),
      })
    }
  }
  requireValid(out.length <= 4, 'Markdown entry has more than 4 example sentences.')
  return out
}

export function parseMarkdown(text: string): Grid {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  const lines = clean.trimEnd().split(/\r?\n/)
  requireValid(lines[0] === '# User Glossary', 'Expected a User Glossary Markdown document starting with "# User Glossary".')

  const meta = ['Account', 'Source locale', 'Target locale'].map((key) => {
    const prefix = '- ' + key + ': '
    const line = lines.find((l) => l.startsWith(prefix))
    requireValid(line, `Missing required Markdown metadata line "- ${key}: ...".`)
    return decodeMarkdown(line.slice(prefix.length))
  })

  // Legacy V1 4-column Markdown table support
  const v1Start = lines.indexOf('| Source | Target | Scope | Notes |')
  if (v1Start > 0) {
    requireValid(
      lines[v1Start + 1] === '| --- | --- | --- | --- |',
      'Invalid V1 User Glossary Markdown table separator.',
    )
    const rows = lines
      .slice(v1Start + 2)
      .filter((l) => l.trim().length > 0)
      .map((line, i) => {
        requireValid(
          line.startsWith('| ') && line.endsWith(' |'),
          `Markdown row ${i + 1}: expected pipe-delimited table row.`,
        )
        const cells = line.slice(2, -2).split(' | ').map(decodeMarkdown)
        requireValid(cells.length === 4, `Markdown row ${i + 1}: expected 4 columns, found ${cells.length}.`)
        return [...cells, ...meta]
      })
    return grid(rows, v1Headers, true)
  }

  // V2 scope-grouped 7-column Markdown tables
  const v2Header = '| Source | Part of Speech | Target | Category | Provenance | Examples | Notes |'
  const v2Sep = '| --- | --- | --- | --- | --- | --- | --- |'
  const rows: string[][] = []
  let currentProduct: string | null = null
  let inTable = false

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (line === '## Account-wide (All products)') {
      currentProduct = 'All'
      inTable = false
      continue
    }
    if (line.startsWith('## Product: ')) {
      currentProduct = decodeMarkdown(line.slice('## Product: '.length))
      inTable = false
      continue
    }
    if (line.startsWith('## ')) {
      currentProduct = null
      inTable = false
      continue
    }
    if (line === v2Header) {
      requireValid(
        currentProduct !== null && lines[i + 1] === v2Sep,
        'Invalid V2 User Glossary Markdown table heading or scope section.',
      )
      inTable = true
      i++
      continue
    }
    if (inTable) {
      if (!line.trim()) {
        inTable = false
        continue
      }
      requireValid(
        line.startsWith('| ') && line.endsWith(' |'),
        `Markdown line ${i + 1}: expected pipe-delimited table row.`,
      )
      const rawCells = line.slice(2, -2).split(' | ')
      requireValid(
        rawCells.length === 7,
        `Markdown line ${i + 1}: expected 7 columns, found ${rawCells.length}.`,
      )
      const [srcRaw, posRaw, tgtRaw, catRaw, provRaw, exRaw, notesRaw] = rawCells
      const examples = parseMarkdownExamples(exRaw)
      rows.push([
        decodeMarkdown(srcRaw),
        decodeMarkdown(tgtRaw),
        currentProduct!,
        decodeMarkdown(catRaw),
        decodeMarkdown(posRaw),
        decodeMarkdown(provRaw),
        ...exampleCells(examples),
        decodeMarkdown(notesRaw),
        ...meta,
      ])
    }
  }

  requireValid(rows.length > 0, 'Expected a User Glossary Markdown table with at least 1 term.')
  return grid(rows, headers, true)
}

export function serializeJSON({ metadata, entries }: ExportData) {
  return JSON.stringify(
    {
      format: 'User Glossary 2',
      metadata,
      entries: entries.map((e) => ({
        source: e.source,
        target: e.target,
        product: e.product,
        category: e.category,
        partOfSpeech: e.partOfSpeech,
        provenance: e.provenance,
        examples: e.examples,
        notes: e.notes,
        account: e.account,
        sourceLocale: e.sourceLocale,
        targetLocale: e.targetLocale,
      })),
    },
    null,
    2,
  )
}

export function parseJSON(text: string): Grid {
  let value: unknown
  try {
    value = JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text)
  } catch {
    throw new FormatError('Invalid JSON syntax. Check the file for truncation or formatting errors.')
  }
  const doc = value as { format?: unknown; rows?: unknown; entries?: unknown }

  // Legacy V1 JSON
  if (doc?.format === 'User Glossary 1') {
    requireValid(
      Array.isArray(doc.rows) && doc.rows.every((r) => Array.isArray(r)),
      'User Glossary 1 JSON must contain a rows array.',
    )
    return grid(doc.rows as string[][], v1Headers, true)
  }

  // V2 structured JSON
  requireValid(
    doc?.format === 'User Glossary 2' && Array.isArray(doc.entries),
    'Expected a User Glossary JSON export ("User Glossary 2" or "User Glossary 1").',
  )
  const rows: string[][] = (doc.entries as unknown[]).map((raw, idx) => {
    requireValid(
      raw && typeof raw === 'object' && !Array.isArray(raw),
      `JSON entry ${idx + 1}: expected an object.`,
    )
    const e = raw as Record<string, unknown>
    for (const key of ['source', 'target', 'product', 'category', 'notes', 'account', 'sourceLocale', 'targetLocale']) {
      requireValid(typeof e[key] === 'string', `JSON entry ${idx + 1}: "${key}" must be text.`)
    }
    requireValid(
      e.partOfSpeech === null || e.partOfSpeech === undefined || typeof e.partOfSpeech === 'string',
      `JSON entry ${idx + 1}: "partOfSpeech" must be text or null.`,
    )
    requireValid(
      e.provenance === null || e.provenance === undefined || typeof e.provenance === 'string',
      `JSON entry ${idx + 1}: "provenance" must be text or null.`,
    )
    const rawEx = e.examples ?? []
    requireValid(
      Array.isArray(rawEx) && rawEx.length <= 4,
      `JSON entry ${idx + 1}: "examples" must be an array of up to 4 items.`,
    )
    const parsedEx: TermExample[] = rawEx.map((item, j) => {
      requireValid(
        item && typeof item === 'object' && !Array.isArray(item),
        `JSON entry ${idx + 1}, example ${j + 1}: expected an object.`,
      )
      const ex = item as Record<string, unknown>
      if (ex.mode === 'bilingual') {
        requireValid(
          typeof ex.source === 'string' && typeof ex.target === 'string',
          `JSON entry ${idx + 1}, example ${j + 1}: bilingual example requires source and target strings.`,
        )
        return { mode: 'bilingual', source: ex.source, target: ex.target }
      }
      requireValid(
        ex.mode === 'target_only' && typeof ex.target === 'string',
        `JSON entry ${idx + 1}, example ${j + 1}: invalid example mode or target.`,
      )
      return { mode: 'target_only', target: ex.target }
    })

    const posCode = typeof e.partOfSpeech === 'string' ? e.partOfSpeech : ''
    const posLabel = posCode
      ? (partOfSpeechMeta(posCode as never)?.label ?? posCode)
      : ''
    const provRaw = typeof e.provenance === 'string' ? e.provenance : ''
    const provText =
      provRaw === 'customer_glossary' || provRaw === 'user_contribution'
        ? provenanceLabel(provRaw)
        : provRaw

    return [
      e.source as string,
      e.target as string,
      e.product as string,
      e.category as string,
      posLabel,
      provText,
      ...exampleCells(parsedEx),
      e.notes as string,
      e.account as string,
      e.sourceLocale as string,
      e.targetLocale as string,
    ]
  })
  return grid(rows, headers, true)
}

export function html({ metadata, entries }: ExportData) {
  const e = xmlEscape
  const metaLabels: Record<string, string> = {
    account: 'Account',
    product: 'Product filter',
    scope: 'Scope',
    selection: 'Selection',
    sourceLocale: 'Source locale',
    targetLocale: 'Target locale',
    exportedAt: 'Exported (UTC)',
    entries: 'Entries',
    accountNotes: 'Account notes',
  }
  const metaPairs = Object.entries(metadata).filter(([k, v]) => k !== 'usage' && Boolean(v))

  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<title>User Glossary — ' +
    e(metadata.account) +
    '</title>' +
    '<style>' +
    ':root{color-scheme:light dark;--bg:#f8fafc;--card:#fff;--ink:#102133;--muted:#52657a;--line:#d8e2e8;--accent:#086959;--tint:#edf6f3;--chip:#eef2ff;--chip-ink:#324590}' +
    '@media(prefers-color-scheme:dark){:root{--bg:#0e1722;--card:#152232;--ink:#e9f0f5;--muted:#9fb2c5;--line:#26394e;--accent:#43c2ab;--tint:#14322e;--chip:#202d47;--chip-ink:#bfd1ff}}' +
    '*{box-sizing:border-box}body{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink);margin:0;padding:24px 4%}' +
    'main{max-width:1200px;margin:0 auto}h1{margin:0 0 12px;color:var(--accent);font-size:26px}' +
    '.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px 18px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:14px}' +
    '.meta dt{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:600}.meta dd{margin:2px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.usage{font-size:13px;color:var(--muted);background:var(--tint);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:0 0 18px}' +
    '.table-wrap{overflow:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}' +
    'table{border-collapse:collapse;width:100%;min-width:760px}th,td{text-align:left;vertical-align:top;padding:10px 12px;border-bottom:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}' +
    'th{background:var(--tint);color:var(--accent);font-size:12.5px;font-weight:650;position:sticky;top:0}' +
    '.pos,.chip{display:inline-block;font-size:12px;font-weight:600;padding:2px 7px;border-radius:999px;background:var(--chip);color:var(--chip-ink)}' +
    '.pos{margin-inline-start:6px;background:var(--bg);color:var(--muted);border:1px solid var(--line)}' +
    '.chip.all,.chip.cust{background:var(--tint);color:var(--accent)}' +
    '.ex{margin:0;padding-inline-start:18px;font-size:13.5px}.ex li{margin:4px 0}.tag{font-size:11px;font-weight:600;color:var(--muted);margin-inline-end:6px}' +
    '.muted{color:var(--muted);font-size:13px}' +
    '</style></head><body><main><h1>User Glossary</h1>' +
    '<dl class="meta">' +
    metaPairs
      .map(
        ([k, v]) =>
          '<div><dt>' + e(metaLabels[k] ?? k) + '</dt><dd dir="auto">' + e(v) + '</dd></div>',
      )
      .join('') +
    '</dl>' +
    '<p class="usage">' +
    e(metadata.usage) +
    '</p>' +
    '<div class="table-wrap"><table><thead><tr>' +
    '<th>Source</th><th>Target</th><th>Category</th><th>Product</th><th>Provenance</th><th>Examples</th><th>Notes</th>' +
    '</tr></thead><tbody>' +
    entries
      .map((item) => {
        const posHtml = item.partOfSpeechLabel
          ? ' <span class="pos" title="' +
            e(item.partOfSpeechLabel) +
            '">' +
            e(item.partOfSpeechAbbrev || item.partOfSpeechLabel) +
            '</span>'
          : ''
        const provHtml =
          item.provenance === 'customer_glossary'
            ? '<span class="chip cust">Customer glossary</span>'
            : item.provenance === 'user_contribution'
              ? '<span class="chip">User contribution</span>'
              : '<span class="muted">Not recorded</span>'
        const exHtml = item.examples.length
          ? '<ol class="ex">' +
            item.examples
              .map((ex) =>
                ex.mode === 'bilingual'
                  ? '<li><span dir="auto" lang="' +
                    e(item.sourceLocale) +
                    '">' +
                    e(ex.source) +
                    '</span> → <span dir="auto" lang="' +
                    e(item.targetLocale) +
                    '">' +
                    e(ex.target) +
                    '</span></li>'
                  : '<li><span class="tag">[Target only]</span><span dir="auto" lang="' +
                    e(item.targetLocale) +
                    '">' +
                    e(ex.target) +
                    '</span></li>',
              )
              .join('') +
            '</ol>'
          : '<span class="muted">—</span>'
        const prodClass = item.product === 'All' ? 'chip all' : 'chip'
        return (
          '<tr>' +
          '<td><strong dir="auto" lang="' +
          e(item.sourceLocale) +
          '">' +
          e(item.source) +
          '</strong>' +
          posHtml +
          '</td>' +
          '<td dir="auto" lang="' +
          e(item.targetLocale) +
          '">' +
          e(item.target) +
          '</td>' +
          '<td><bdi>' +
          e(item.category) +
          '</bdi></td>' +
          '<td><span class="' +
          prodClass +
          '"><bdi>' +
          e(item.product) +
          '</bdi></span></td>' +
          '<td>' +
          provHtml +
          '</td>' +
          '<td>' +
          exHtml +
          '</td>' +
          '<td dir="auto">' +
          (item.notes ? e(item.notes) : '<span class="muted">—</span>') +
          '</td>' +
          '</tr>'
        )
      })
      .join('') +
    '</tbody></table></div></main></body></html>'
  )
}
