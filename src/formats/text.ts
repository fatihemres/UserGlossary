import { grid, headers, requireValid, xmlEscape, type ExportData } from './common'

const dangerous = /^(?:[\s\uFEFF]*[=+@\-＝＋＠－]|[\t\r\n]|')/
const markedColumns = [...headers, 'User Glossary encoding']
const escapeMarker = 'apostrophe-v1'

export function delimited(rows: string[][], sep: string) {
  // Prefix risky text and literal leading apostrophes reversibly.
  return [markedColumns, ...rows.map((row) => [...row, escapeMarker])]
    .map((row) =>
      row.map((s) => '"' + (dangerous.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"').join(sep),
    )
    .join('\r\n')
}
export function parseDelimited(text: string, sep: string, hasHeader = true) {
  const matrix: string[][] = []
  let row: string[] = [],
    value = '',
    quoted = false,
    closed = false
  for (let i = 0; i <= text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          value += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else value += c
    } else if (!c || c === sep || c === '\n' || c === '\r') {
      row.push(value)
      requireValid(
        row.length <= 32 && matrix.length <= 1001,
        'Limit exceeded. Use up to 32 columns and 1,000 rows.',
      )
      if (c !== sep) {
        if (row.length > 1 || value) matrix.push(row)
        if (c === '\r' && text[i + 1] === '\n') i++
        row = []
      }
      value = ''
      closed = false
    } else if (c === '"') {
      requireValid(!value && !closed, 'Unexpected quote.')
      quoted = true
    } else {
      requireValid(!closed, 'Unexpected text after quote.')
      value += c
    }
  }
  requireValid(!quoted && matrix.length, 'Empty input or unclosed quote.')
  const columns = hasHeader ? matrix.shift()! : matrix[0].map((_, i) => 'Column ' + (i + 1))
  if (JSON.stringify(columns) === JSON.stringify(markedColumns)) {
    for (const r of matrix) {
      requireValid(
        r.length === markedColumns.length && r.pop() === escapeMarker,
        'Missing or unsupported User Glossary encoding marker.',
      )
      for (const [i, v] of r.entries())
        if (v.startsWith("'") && dangerous.test(v.slice(1))) r[i] = v.slice(1)
    }
    return grid(matrix)
  }
  // A matching data layout alone never authorizes decoding.
  return grid(matrix, columns, JSON.stringify(columns) === JSON.stringify(headers))
}
function decode(s: string) {
  return s
    .replace(/\\([\\|`*_{}[\]()#!~$])/g, '$1')
    .replaceAll('<br>', '\n')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
}
export function parseMarkdown(text: string) {
  const lines = text.trimEnd().split(/\r?\n/)
  const start = lines.indexOf('| Source | Target | Scope | Notes |')
  requireValid(
    start > 0 && lines[0] === '# User Glossary' && lines[start + 1] === '| --- | --- | --- | --- |',
    'Expected a User Glossary Markdown table.',
  )
  const meta = ['Account', 'Source locale', 'Target locale'].map((key) => {
    const prefix = '- ' + key + ': '
    const line = lines.find((l) => l.startsWith(prefix))
    requireValid(line)
    return decode(line.slice(prefix.length))
  })
  return grid(
    lines.slice(start + 2).map((line) => {
      requireValid(line.startsWith('| ') && line.endsWith(' |'))
      return [...line.slice(2, -2).split(' | ').map(decode), ...meta]
    }),
  )
}
export function parseJSON(text: string) {
  const value = JSON.parse(text)
  requireValid(
    value?.format === 'User Glossary 1' && Array.isArray(value.rows) && value.rows.every(Array.isArray),
  )
  return grid(value.rows)
}
export function html({ metadata, rows }: ExportData) {
  const e = xmlEscape
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>User Glossary</title><style>body{font:16px system-ui;margin:4%}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere}th{background:#edf6f3}</style><h1>User Glossary</h1>' +
    Object.entries(metadata)
      .map(([k, v]) => '<p><b>' + e(k) + '</b> <bdi>' + e(v) + '</bdi></p>')
      .join('') +
    '<table><thead><tr>' +
    headers
      .slice(0, 4)
      .map((h) => '<th>' + h + '</th>')
      .join('') +
    '</tr></thead><tbody>' +
    rows
      .map(
        (r) =>
          '<tr>' +
          r
            .slice(0, 4)
            .map((v) => '<td dir="auto">' + e(v) + '</td>')
            .join('') +
          '</tr>',
      )
      .join('') +
    '</tbody></table></html>'
  )
}
