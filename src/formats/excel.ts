import * as X from 'xlsx'
import { checkedZip, exactString } from './ooxml'
import { FormatError, grid, headers, requireValid, type ExportData } from './common'

export function workbook({ rows, metadata }: ExportData, type: 'xls' | 'xlsx') {
  const book = X.utils.book_new()
  const limit = type === 'xls' ? 3500 : 32767
  for (const [name, values] of [
    ['Glossary', [headers, ...rows]],
    ['Metadata', Object.entries(metadata)],
  ] as const) {
    requireValid(
      values.length <= (type === 'xls' ? 65536 : 1048576) &&
        values.every((r) => r.every((c) => c.length <= limit)),
      'Workbook limit exceeded. Use JSON for long cells or large glossaries.',
    )
    // Escape the leading underscore of literal OOXML character codes.
    const cells = values.map((r) =>
      r.map((v) => (type === 'xlsx' ? v.replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_') : v)),
    )
    const sheet = X.utils.aoa_to_sheet(cells)
    sheet['!cols'] = [30, 44, 24, 50, 24, 18, 18].map((wch) => ({ wch }))
    X.utils.book_append_sheet(book, sheet, name)
  }
  const bytes = new Uint8Array(
    X.write(book, { bookType: type, type: 'array', bookSST: true, compression: true }),
  )
  // Reject any silent loss, especially in legacy BIFF8.
  const check = X.read(bytes, { cellHTML: false, cellText: false })
  for (const name of book.SheetNames) {
    const before = name === 'Glossary' ? [headers, ...rows] : Object.entries(metadata)
    const sheet = check.Sheets[name]
    requireValid(
      before.every((row, r) =>
        row.every((value, c) => {
          const cell = sheet?.[X.utils.encode_cell({ r, c })]
          return cell && (type === 'xlsx' ? exactString(cell) : cell.v) === value
        }),
      ),
      'Workbook cannot preserve this text. Use JSON.',
    )
  }
  return bytes
}

export function parseWorkbook(bytes: Uint8Array, legacy: boolean) {
  try {
    return readValues(bytes, legacy)
  } catch (error) {
    if (error instanceof FormatError) throw error
    throw new FormatError('Damaged or unsupported workbook. Save a new values-only copy and retry.')
  }
}

function readValues(bytes: Uint8Array, legacy: boolean) {
  requireValid(
    (legacy ? [208, 207, 17, 224, 161, 177, 26, 225] : [80, 75, 3, 4]).every((v, i) => bytes[i] === v),
    'File signature does not match workbook type.',
  )
  const book = X.read(legacy ? bytes : checkedZip(bytes), {
    cellFormula: true,
    bookVBA: true,
    cellHTML: false,
    cellText: true,
    sheetRows: 1002,
  })
  requireValid(
    !book.vbaraw &&
      book.SheetNames.length >= 1 &&
      book.SheetNames.length <= 2 &&
      (book.SheetNames.length === 1 || book.SheetNames[1] === 'Metadata'),
    'Use one data sheet and optional Metadata. Remove macros.',
  )
  for (const sheet of Object.values(book.Sheets)) {
    requireValid(
      sheet['!ref'] && !sheet['!fullref'] && !sheet['!type'] && !sheet['!merges'],
      'Remove merged cells or reduce workbook size.',
    )
    const range = X.utils.decode_range(sheet['!ref'])
    requireValid(range.e.r <= 1000 && range.e.c < 32, 'Use at most 1,000 rows and 32 columns.')
    for (const [key, c] of Object.entries(sheet)) {
      if (!legacy && c.t === 's' && c.r) c.w = c.v = exactString(c)
      if (!key.startsWith('!'))
        requireValid(
          !c.f && !c.F && !c.l && c.t !== 'e',
          'Remove formulas, links and error cells. Paste values only.',
        )
    }
  }
  const matrix = X.utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], {
    header: 1,
    raw: false,
    defval: '',
    blankrows: false,
  })
  const columns = matrix.shift()
  requireValid(columns)
  return grid(matrix, columns, JSON.stringify(columns) === JSON.stringify(headers))
}
