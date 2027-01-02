import * as X from 'xlsx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { exactString, inspectCheckedZip, type SheetVisibility } from './ooxml'
import {
  FormatError,
  grid,
  headers,
  maxColumns,
  maxRows,
  requireValid,
  v1Headers,
  type ExportData,
} from './common'

const COLUMN_LIMITS: [number, number][] = [
  [18, 36], // Source
  [18, 38], // Target
  [12, 24], // Product
  [14, 24], // Category
  [14, 18], // Part of Speech
  [18, 22], // Provenance
  [20, 40], // Ex 1 Src
  [20, 40], // Ex 1 Tgt
  [16, 36], // Ex 2 Src
  [16, 36], // Ex 2 Tgt
  [16, 36], // Ex 3 Src
  [16, 36], // Ex 3 Tgt
  [16, 36], // Ex 4 Src
  [16, 36], // Ex 4 Tgt
  [22, 48], // Notes
  [16, 28], // Account
  [13, 16], // Source locale
  [13, 16], // Target locale
]

function computeColumnWidths(values: string[][]) {
  return headers.map((h, c) => {
    const [minW, maxW] = COLUMN_LIMITS[c] ?? [14, 36]
    let longest = h.length + 3
    for (const row of values) {
      const text = row[c] ?? ''
      for (const line of text.split(/\r\n?|\n/)) {
        if (line.length + 2 > longest) longest = line.length + 2
      }
    }
    return { wch: Math.max(minW, Math.min(maxW, longest)) }
  })
}

// Enhance exported .xlsx with frozen header row, text wrapping and crisp header fill
// using pure standard OOXML without macros, formulas or external links.
function enhanceXlsxPresentation(bytes: Uint8Array): Uint8Array {
  const files = unzipSync(bytes)
  const sheetXml = files['xl/worksheets/sheet1.xml']
  const stylesXml = files['xl/styles.xml']
  if (!sheetXml || !stylesXml) return bytes

  let sheet = strFromU8(sheetXml)
  const frozenView =
    '<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
  if (/<sheetViews>[\s\S]*?<\/sheetViews>/.test(sheet)) {
    sheet = sheet.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, frozenView)
  } else {
    sheet = sheet.replace(/<sheetData>/, frozenView + '<sheetData>')
  }

  // Apply style 1 (wrapped top-aligned body) to data cells and style 2 (bold tinted wrapped header) to row 1.
  sheet = sheet.replace(/<row\b[^>]*\br="(\d+)"[^>]*>[\s\S]*?<\/row>/g, (rowXml, rowNum) => {
    const styleIdx = rowNum === '1' ? '2' : '1'
    return rowXml.replace(/<c\b([^>]*?)(\/?)>/g, (_m, attrs: string, selfClose: string) =>
      /\bs="/.test(attrs)
        ? `<c${attrs.replace(/\bs="\d+"/, `s="${styleIdx}"`)}${selfClose}>`
        : `<c${attrs} s="${styleIdx}"${selfClose}>`,
    )
  })

  const styledXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF0E4F43"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEDF6F3"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><bottom style="thin"><color rgb="FFC8D9D3"/></bottom></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '</cellXfs>' +
    '</styleSheet>'

  files['xl/worksheets/sheet1.xml'] = strToU8(sheet)
  files['xl/styles.xml'] = strToU8(styledXml)
  return zipSync(files, { level: 6 })
}

export function workbook({ rows, metadata }: ExportData, type: 'xls' | 'xlsx') {
  const book = X.utils.book_new()
  const limit = type === 'xls' ? 3500 : 32767
  const glossaryValues = [[...headers], ...rows]
  const metaValues = Object.entries(metadata)

  for (const [name, values] of [
    ['Glossary', glossaryValues],
    ['Metadata', metaValues],
  ] as const) {
    requireValid(
      values.length <= (type === 'xls' ? 65536 : 1048576) &&
        values.every((r) => r.every((c) => c.length <= limit)),
      type === 'xls'
        ? 'Legacy .xls cell or row limit exceeded (3,500 chars/cell, 65,535 rows). Use XLSX or JSON.'
        : 'Workbook limit exceeded. Use JSON for long cells or large glossaries.',
    )
    // Escape the leading underscore of literal OOXML character codes.
    const cells = values.map((r) =>
      r.map((v) => (type === 'xlsx' ? v.replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_') : v)),
    )
    const sheet = X.utils.aoa_to_sheet(cells)
    if (name === 'Glossary') {
      sheet['!cols'] = computeColumnWidths(rows)
      sheet['!autofilter'] = {
        ref: X.utils.encode_range({
          s: { r: 0, c: 0 },
          e: { r: Math.max(0, rows.length), c: headers.length - 1 },
        }),
      }
    } else {
      sheet['!cols'] = [{ wch: 24 }, { wch: 80 }]
    }
    X.utils.book_append_sheet(book, sheet, name)
  }

  let bytes: Uint8Array = new Uint8Array(
    X.write(book, { bookType: type, type: 'array', bookSST: true, compression: true }),
  )
  if (type === 'xlsx') bytes = enhanceXlsxPresentation(bytes)

  // Reject any silent loss, especially in legacy BIFF8.
  const check = X.read(bytes, { cellHTML: false, cellText: false })
  for (const name of book.SheetNames) {
    const before = name === 'Glossary' ? glossaryValues : metaValues
    const sheet = check.Sheets[name]
    requireValid(
      before.every((row, r) =>
        row.every((value, c) => {
          const cell = sheet?.[X.utils.encode_cell({ r, c })]
          return cell && (type === 'xlsx' ? exactString(cell) : cell.v) === value
        }),
      ),
      'Workbook cannot preserve this text without truncation. Use JSON.',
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

function cellTextValue(cell: X.CellObject | undefined, legacy: boolean): string {
  if (!cell) return ''
  if (!legacy && cell.t === 's' && cell.r) return String(exactString(cell) ?? '')
  if (cell.t === 's') return String(cell.v ?? '')
  if (typeof cell.w === 'string') return cell.w
  if (cell.v === undefined || cell.v === null) return ''
  return String(cell.v)
}

function readValues(bytes: Uint8Array, legacy: boolean) {
  requireValid(
    (legacy ? [208, 207, 17, 224, 161, 177, 26, 225] : [80, 75, 3, 4]).every(
      (v, i) => bytes[i] === v,
    ),
    legacy
      ? 'File signature does not match legacy Excel (.xls). Check the file extension or save as .xlsx.'
      : 'File signature does not match Excel (.xlsx). Check the file extension or save as .xlsx.',
  )

  const inspected = legacy ? null : inspectCheckedZip(bytes)
  const book = X.read(legacy ? bytes : inspected!.zip, {
    cellFormula: true,
    bookVBA: true,
    cellHTML: false,
    cellText: true,
    sheetRows: maxRows + 5,
  })
  requireValid(
    !book.vbaraw,
    'Workbook contains VBA macros. Save a macro-free .xlsx copy and retry.',
  )
  requireValid(book.SheetNames.length >= 1, 'Workbook does not contain any worksheets.')

  // Guard every worksheet (including hidden ones) against formulas or formula errors.
  for (const sheetName of book.SheetNames) {
    const s = book.Sheets[sheetName]
    if (!s) continue
    for (const [key, rawCell] of Object.entries(s)) {
      if (key.startsWith('!')) continue
      const c = rawCell as X.CellObject
      requireValid(
        !c.f && !c.F,
        `Formula found in sheet "${sheetName}" at cell ${key}. Copy and paste values only in Excel, then retry.`,
      )
      requireValid(
        c.t !== 'e',
        `Formula error (${c.w || '#ERROR'}) found in sheet "${sheetName}" at cell ${key}. Replace error cells with plain text and retry.`,
      )
    }
  }

  // Resolve sheet visibility fail-closed across both OOXML xl/workbook.xml and SheetJS metadata.
  const wbSheets = book.Workbook?.Sheets ?? []
  const resolvedSheets = book.SheetNames.map((sheetName, idx) => {
    const sheet = book.Sheets[sheetName]
    const wbMeta =
      wbSheets[idx]?.name === sheetName
        ? wbSheets[idx]
        : wbSheets.find((entry) => entry?.name === sheetName) ?? wbSheets[idx]
    const sheetJsHidden = Number(wbMeta?.Hidden ?? 0)
    const xmlMeta = inspected
      ? inspected.sheets[idx]?.name === sheetName
        ? inspected.sheets[idx]
        : inspected.sheets.find((entry) => entry.name === sheetName) ??
          (inspected.sheets.length === book.SheetNames.length ? inspected.sheets[idx] : undefined)
      : undefined
    const xmlHidden = inspected ? !xmlMeta || xmlMeta.state !== 'visible' : false
    const visibility: SheetVisibility =
      sheetJsHidden === 2 || xmlMeta?.state === 'veryHidden'
        ? 'veryHidden'
        : sheetJsHidden !== 0 || xmlHidden
          ? 'hidden'
          : 'visible'
    return {
      name: sheetName,
      sheet,
      visibility,
      isDataSheet: Boolean(sheet && !sheet['!type']),
    }
  })

  const hiddenCount = resolvedSheets.filter((s) => s.visibility !== 'visible').length
  const visibleDataSheets = resolvedSheets.filter((s) => s.visibility === 'visible' && s.isDataSheet)
  requireValid(
    visibleDataSheets.length >= 1,
    hiddenCount > 0
      ? 'Workbook contains only hidden worksheets. Unhide the intended glossary worksheet in Excel and retry.'
      : 'Workbook does not contain any visible data worksheets.',
  )

  // Prefer a visible worksheet named "Glossary" (case-insensitive), otherwise the first visible
  // non-Metadata data sheet. Never silently import hidden or veryHidden worksheets.
  const selected =
    visibleDataSheets.find((s) => s.name.trim().toLowerCase() === 'glossary') ??
    visibleDataSheets.find((s) => s.name.trim().toLowerCase() !== 'metadata') ??
    visibleDataSheets[0]
  const targetSheetName = selected.name
  const sheet = selected.sheet!
  requireValid(sheet && !sheet['!type'], `Worksheet "${targetSheetName}" is not a standard data sheet.`)

  if (sheet['!merges'] && sheet['!merges'].length > 0) {
    const firstMerge = X.utils.encode_range(sheet['!merges'][0])
    requireValid(
      false,
      `Sheet "${targetSheetName}" contains merged cells (for example ${firstMerge}). Unmerge cells in the glossary sheet and retry.`,
    )
  }

  // Inspect actual cells rather than trusting bloated Excel <dimension> ranges (e.g. A1:XFD1048576).
  const rowMap = new Map<number, Map<number, string>>()
  let maxPopulatedCol = -1
  let minPopulatedCol = Number.MAX_SAFE_INTEGER

  for (const [key, rawCell] of Object.entries(sheet)) {
    if (key.startsWith('!')) continue
    const c = rawCell as X.CellObject
    requireValid(
      !c.f && !c.F,
      `Formula found in sheet "${targetSheetName}" at cell ${key}. Copy and paste values only in Excel, then retry.`,
    )
    requireValid(
      c.t !== 'e',
      `Formula error (${c.w || '#ERROR'}) found in sheet "${targetSheetName}" at cell ${key}. Replace error cells with plain text and retry.`,
    )
    // Strip benign cell hyperlinks after OOXML inspection; keep only visible plain text.
    if (c.l) delete c.l

    const val = cellTextValue(c, legacy)
    if (val === '') continue
    const addr = X.utils.decode_cell(key)
    let cols = rowMap.get(addr.r)
    if (!cols) {
      cols = new Map<number, string>()
      rowMap.set(addr.r, cols)
    }
    cols.set(addr.c, val)
    if (addr.c > maxPopulatedCol) maxPopulatedCol = addr.c
    if (addr.c < minPopulatedCol) minPopulatedCol = addr.c
  }

  const sortedRowNums = [...rowMap.keys()].sort((a, b) => a - b)
  requireValid(
    sortedRowNums.length >= 2,
    `Sheet "${targetSheetName}" needs a heading row and at least 1 glossary entry.`,
  )
  requireValid(
    sortedRowNums.length <= maxRows + 1,
    `Sheet "${targetSheetName}" contains more than ${maxRows.toLocaleString()} data rows. Split the workbook into files of up to ${maxRows.toLocaleString()} rows.`,
  )

  const colStart = minPopulatedCol
  const colCount = maxPopulatedCol - colStart + 1
  requireValid(
    colCount >= 2 && colCount <= maxColumns,
    `Sheet "${targetSheetName}" has ${colCount} populated columns. Use between 2 and ${maxColumns} columns.`,
  )

  const headerRow = rowMap.get(sortedRowNums[0])!
  const columns = Array.from({ length: colCount }, (_, i) => {
    const raw = headerRow.get(colStart + i) ?? ''
    return raw.trim() ? raw : `Column ${i + 1}`
  })

  const matrix = sortedRowNums.slice(1).map((r) => {
    const cols = rowMap.get(r)!
    return Array.from({ length: colCount }, (_, i) => cols.get(colStart + i) ?? '')
  })

  const exactV2 = JSON.stringify(columns) === JSON.stringify(headers)
  const exactV1 = JSON.stringify(columns) === JSON.stringify(v1Headers)
  const isStandardExportPair =
    hiddenCount === 0 &&
    book.SheetNames.length === 2 &&
    targetSheetName.trim().toLowerCase() === 'glossary' &&
    book.SheetNames[1] === 'Metadata'
  const hiddenLabel = `${hiddenCount} hidden ${hiddenCount === 1 ? 'sheet' : 'sheets'} skipped`
  const extraSheetsNote =
    hiddenCount > 0
      ? visibleDataSheets.length > 1
        ? `Imported worksheet "${targetSheetName}" (${visibleDataSheets.length} visible sheets in workbook; ${hiddenLabel}).`
        : `Imported worksheet "${targetSheetName}" (${hiddenLabel}).`
      : book.SheetNames.length > 1 && !isStandardExportPair
        ? `Imported worksheet "${targetSheetName}" (${book.SheetNames.length} sheets in workbook).`
        : undefined

  return grid(matrix, columns, exactV2 || exactV1, { note: extraSheetsNote })
}
