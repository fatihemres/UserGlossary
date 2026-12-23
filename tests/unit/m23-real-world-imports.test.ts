import { describe, expect, it } from 'vitest'
import * as X from 'xlsx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parseWorkbook } from '../../src/formats/excel'
import { parseDelimited } from '../../src/formats/text'
import { decodeTextBytes, parseFile } from '../../src/formats'
import { FIELD_INDEX, mapping, preview } from '../../src/domain/preview'
import { DEFAULT_CATEGORY_ID, type Snapshot } from '../../src/domain/model'
import type { Scope } from '../../src/domain/glossary'

const scope: Scope = {
  accountId: '00000000-0000-4000-8000-0000000000aa',
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}
const uiCatId = '00000000-0000-4000-8000-0000000000c1'
const studioId = '00000000-0000-4000-8000-0000000000p1'
const snapshot: Snapshot = {
  accountId: scope.accountId,
  accounts: [{ id: scope.accountId, name: 'Acme Localization', notes: '', revision: 1 }],
  products: [{ id: studioId, name: 'Studio', notes: '', revision: 1 }],
  categories: [
    { id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 },
    { id: uiCatId, name: 'UI & Navigation', notes: '', isDefault: false, revision: 1 },
  ],
  entries: [],
  revision: 3,
  changedAt: '2026-12-22T12:00:00Z',
}

/**
 * Build a realistic external Excel workbook matching real-world files saved by
 * Microsoft Excel / Google Sheets / LibreOffice / CAT tools:
 * - Extra non-glossary sheet ("Instructions")
 * - Extra unmapped columns ("Term ID", "Reviewer Status")
 * - AutoFilter (_xlnm._FilterDatabase) & Print Area (_xlnm.Print_Area) definedNames
 * - Dropdown Data Validation (<dataValidation><formula1>...) & conditional formatting (<cfRule>)
 * - Theme XML, printerSettings1.bin, docProps/thumbnail.jpeg, xl/media/logo (1).png, vmlDrawing1.vml
 * - Bloated Excel <dimension ref="A1:XFD1048576"/> with blank cells
 * - Benign auto-linkified https:// and mailto: cells in Notes
 * - ZIP archive comment, multiline Unicode (TR/EL/AR RTL)
 */
function buildRealWorldExcelFixture(): Uint8Array {
  const book = X.utils.book_new()
  const rows = [
    ['Term ID', 'en-US', 'tr-TR', 'POS', 'Domain', 'Comment', 'Reviewer Status'],
    [
      'T-001',
      'Save',
      'Kaydet',
      'v.',
      'UI & Navigation',
      'See https://docs.example.test/style-guide\nMultiline Türkçe · Αθήνα · مرحبا',
      'Approved',
    ],
    ['T-002', '15" display', '15" ekran', 'Noun', '', 'Contact terminology@example.test', 'Approved'],
    ['T-003', 'Blank note term', 'Boş notlu terim', '', 'General', '', 'Pending'],
  ]
  const ws = X.utils.aoa_to_sheet(rows)
  ws['!autofilter'] = { ref: 'A1:G4' }
  ws.F2.l = { Target: 'https://docs.example.test/style-guide' }
  ws.F3.l = { Target: 'mailto:terminology@example.test' }
  X.utils.book_append_sheet(book, ws, 'Terms')

  const instructions = X.utils.aoa_to_sheet([
    ['Instructions'],
    ['Client glossary prepared in Microsoft Excel.'],
  ])
  instructions['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }]
  X.utils.book_append_sheet(book, instructions, 'Instructions')

  const baseBytes = new Uint8Array(
    X.write(book, { bookType: 'xlsx', type: 'array', bookSST: true, compression: true }),
  )
  const files = unzipSync(baseBytes)

  // Inject realistic Microsoft Excel XML features & harmless non-data presentation parts
  let sheet1 = strFromU8(files['xl/worksheets/sheet1.xml'])
  sheet1 = sheet1
    .replace(/<dimension ref="[^"]+"\/>/, '<dimension ref="A1:XFD1048576"/>')
    .replace(
      '</worksheet>',
      '<dataValidations count="1"><dataValidation type="list" sqref="D2:D100"><formula1>"Noun,Verb,Adjective"</formula1></dataValidation></dataValidations>' +
        '<conditionalFormatting sqref="G2:G100"><cfRule type="cellIs" operator="equal" priority="1"><formula>"Approved"</formula></cfRule></conditionalFormatting>' +
        '<pageSetup orientation="landscape" r:id="rIdPrinter"/>' +
        '</worksheet>',
    )
  files['xl/worksheets/sheet1.xml'] = strToU8(sheet1)

  let workbookXml = strFromU8(files['xl/workbook.xml'])
  workbookXml = workbookXml.replace(
    '</definedNames>',
    '<definedName name="_xlnm.Print_Area" localSheetId="0">Terms!$A$1:$G$4</definedName></definedNames>',
  )
  files['xl/workbook.xml'] = strToU8(workbookXml)

  let ctXml = strFromU8(files['[Content_Types].xml'])
  ctXml = ctXml.replace(
    '</Types>',
    '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>' +
      '<Override PartName="/xl/printerSettings/printerSettings1.bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/>' +
      '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
      '</Types>',
  )
  files['[Content_Types].xml'] = strToU8(ctXml)

  files['xl/theme/theme1.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:clrScheme name="Office"/></a:themeElements></a:theme>',
  )
  files['xl/printerSettings/printerSettings1.bin'] = new Uint8Array([0x01, 0x02, 0x03, 0x04])
  files['docProps/thumbnail.jpeg'] = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
  files['xl/media/logo (1).png'] = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  files['xl/drawings/vmlDrawing1.vml'] = strToU8('<xml><o:shapelayout/></xml>')

  const zipped = zipSync(files, { level: 6 })
  // Append a valid ZIP archive comment (common in third-party spreadsheet generators)
  const comment = strToU8('Exported by Desktop Excel')
  const withComment = new Uint8Array(zipped.length + comment.length)
  withComment.set(zipped, 0)
  withComment.set(comment, zipped.length)
  new DataView(withComment.buffer).setUint16(zipped.length - 2, comment.length, true)
  return withComment
}

describe('M2.3 Real-world external Excel (.xlsx) import compatibility & security', () => {
  it('imports realistic Excel workbook with formatting, AutoFilter, data validation, hyperlinks, themes, printerSettings, thumbnail, extra sheets & extra columns', () => {
    const xlsxBytes = buildRealWorldExcelFixture()
    const parsed = parseWorkbook(xlsxBytes, false)

    expect(parsed.fixed).toBe(false)
    expect(parsed.note).toContain('Imported worksheet "Terms"')
    expect(parsed.columns).toEqual([
      'Term ID',
      'en-US',
      'tr-TR',
      'POS',
      'Domain',
      'Comment',
      'Reviewer Status',
    ])
    expect(parsed.rows).toHaveLength(3)
    expect(parsed.rows[0][1]).toBe('Save')
    expect(parsed.rows[0][5]).toBe(
      'See https://docs.example.test/style-guide\nMultiline Türkçe · Αθήνα · مرحبا',
    )
    expect(parsed.rows[1][1]).toBe('15" display')
    expect(parsed.rows[2][3]).toBe('')

    // Auto-maps locale headings + external aliases (POS, Domain, Comment) and ignores extra unmapped columns
    const map = mapping(parsed, scope)
    expect(map[FIELD_INDEX.source]).toBe(1)
    expect(map[FIELD_INDEX.target]).toBe(2)
    expect(map[FIELD_INDEX.partOfSpeech]).toBe(3)
    expect(map[FIELD_INDEX.category]).toBe(4)
    expect(map[FIELD_INDEX.notes]).toBe(5)

    const items = preview(parsed, map, snapshot, scope)
    expect(items.every((c) => c.error === '')).toBe(true)
    expect(items[0].term).toMatchObject({
      source: 'Save',
      target: 'Kaydet',
      partOfSpeech: 'verb',
      categoryId: uiCatId,
      provenance: null,
    })
    expect(items[1].term).toMatchObject({
      source: '15" display',
      target: '15" ekran',
      partOfSpeech: 'noun',
      categoryId: DEFAULT_CATEGORY_ID,
    })
    expect(items[2].term.partOfSpeech).toBeNull()
  })

  it('continues to fail closed with actionable errors on actual formulas, XLM macros, dangerous links, embedded objects, merged data cells and error cells', () => {
    const cleanBytes = buildRealWorldExcelFixture()
    const cleanFiles = unzipSync(cleanBytes)

    // 1. Real cell formula
    const withFormula = zipSync({
      ...cleanFiles,
      'xl/worksheets/sheet1.xml': strToU8(
        strFromU8(cleanFiles['xl/worksheets/sheet1.xml']).replace(
          '<row r="2">',
          '<row r="2"><c r="H2"><f>SUM(A1:A2)</f><v>42</v></c>',
        ),
      ),
    })
    expect(() => parseWorkbook(withFormula, false)).toThrow(/formula.*H2/i)

    // 2. XLM macro definedName
    const withXlmMacro = zipSync({
      ...cleanFiles,
      'xl/workbook.xml': strToU8(
        strFromU8(cleanFiles['xl/workbook.xml']).replace(
          '</definedNames>',
          '<definedName name="Auto_Open" function="1">=EXEC("calc.exe")</definedName></definedNames>',
        ),
      ),
    })
    expect(() => parseWorkbook(withXlmMacro, false)).toThrow(/macro/i)

    // 3. Dangerous formula inside dataValidation
    const withBadValidation = zipSync({
      ...cleanFiles,
      'xl/worksheets/sheet1.xml': strToU8(
        strFromU8(cleanFiles['xl/worksheets/sheet1.xml']).replace(
          '"Noun,Verb,Adjective"',
          '=WEBSERVICE("https://evil.test")',
        ),
      ),
    })
    expect(() => parseWorkbook(withBadValidation, false)).toThrow(/external or unsafe formula/i)

    // 4. Dangerous file:// hyperlink in worksheet rels
    const withFileLink = zipSync({
      ...cleanFiles,
      'xl/worksheets/_rels/sheet1.xml.rels': strToU8(
        strFromU8(cleanFiles['xl/worksheets/_rels/sheet1.xml.rels']).replace(
          'https://docs.example.test/style-guide',
          'file:///etc/passwd',
        ),
      ),
    })
    expect(() => parseWorkbook(withFileLink, false)).toThrow(/external link/i)

    // 5. External drawing relationship (tracking pixel / remote image)
    const withExternalDrawing = zipSync({
      ...cleanFiles,
      'xl/drawings/_rels/drawing1.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.test/track.png" TargetMode="External"/></Relationships>',
      ),
    })
    expect(() => parseWorkbook(withExternalDrawing, false)).toThrow(/external link/i)

    // 6. VBA macro binary
    const withVba = zipSync({
      ...cleanFiles,
      'xl/vbaProject.bin': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
    })
    expect(() => parseWorkbook(withVba, false)).toThrow(/macros or VBA/i)

    // 7. Embedded object & unknown binary
    const withEmbedded = zipSync({
      ...cleanFiles,
      'xl/embeddings/oleObject1.bin': new Uint8Array([1, 2, 3]),
    })
    expect(() => parseWorkbook(withEmbedded, false)).toThrow(/embedded objects/i)

    const withUnknownBin = zipSync({
      ...cleanFiles,
      'xl/payload.bin': new Uint8Array([9, 9, 9]),
    })
    expect(() => parseWorkbook(withUnknownBin, false)).toThrow(/unsafe or unsupported file/i)

    // 8. Merged cells on imported sheet report exact range
    const mergedBook = X.utils.book_new()
    const mergedSheet = X.utils.aoa_to_sheet([
      ['Source', 'Target'],
      ['Save', 'Kaydet'],
    ])
    mergedSheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }]
    X.utils.book_append_sheet(mergedBook, mergedSheet, 'Glossary')
    const mergedBytes = new Uint8Array(X.write(mergedBook, { bookType: 'xlsx', type: 'array' }))
    expect(() => parseWorkbook(mergedBytes, false)).toThrow(/merged cells.*A1:B1/i)

    // 9. Error cell (#REF!) reports exact cell address
    const errBook = X.utils.book_new()
    const errSheet = X.utils.aoa_to_sheet([
      ['Source', 'Target'],
      ['Save', 'Kaydet'],
    ])
    errSheet.B2 = { t: 'e', v: 0x17, w: '#REF!' }
    X.utils.book_append_sheet(errBook, errSheet, 'Glossary')
    const errBytes = new Uint8Array(X.write(errBook, { bookType: 'xlsx', type: 'array' }))
    expect(() => parseWorkbook(errBytes, false)).toThrow(/#REF!.*B2/)
  })
})

describe('M2.3 Real-world CAT tool & Xbench TXT/TSV/CSV import compatibility', () => {
  it('imports headerless Xbench .txt with literal quotation marks, UTF-8 BOM, CRLF/CR/LF, ragged columns and Unicode/RTL verbatim', async () => {
    const xbenchContent =
      '\uFEFF' +
      '15" display\t15" ekran\tMonitor size label\r\n' +
      'Click "Save"\t"Kaydet" düğmesine tıklayın\r\n' +
      '"Quoted term"\t"Alıntı terim"\tKeep literal quotes\r' +
      '\r\n' +
      'İstanbul Αθήνα\tمرحبا بالعالم\n'

    const parsed = await parseFile(new File([xbenchContent], 'xbench_client.txt', { type: 'text/plain' }))
    expect(parsed.fixed).toBe(false)
    expect(parsed.columns).toEqual(['Column 1', 'Column 2', 'Column 3'])
    expect(parsed.rawDelimited?.hasHeader).toBe(false)
    expect(parsed.rows).toEqual([
      ['15" display', '15" ekran', 'Monitor size label'],
      ['Click "Save"', '"Kaydet" düğmesine tıklayın', ''],
      ['"Quoted term"', '"Alıntı terim"', 'Keep literal quotes'],
      ['İstanbul Αθήνα', 'مرحبا بالعالم', ''],
    ])

    const map = mapping(parsed, scope)
    expect(map[FIELD_INDEX.source]).toBe(0)
    expect(map[FIELD_INDEX.target]).toBe(1)
    expect(map[FIELD_INDEX.notes]).toBe(2)

    const items = preview(parsed, map, snapshot, scope)
    expect(items.every((c) => c.error === '')).toBe(true)
    expect(items[0].term.source).toBe('15" display')
    expect(items[1].term.target).toBe('"Kaydet" düğmesine tıklayın')
    expect(items[2].term.source).toBe('"Quoted term"')
    expect(items[2].term.target).toBe('"Alıntı terim"')
  })

  it('imports headered CAT tool UTF-16LE Unicode Text (.txt) with extra columns and literal quotes', async () => {
    const raw =
      'ID\ten-US\ttr-TR\tPOS\tCategory\tComment\tExtraMeta\r\n' +
      '1\tPress "Enter"\t"Enter" tuşuna basın\tphr.\tUI & Navigation\tDo not omit "Enter" quotes\tignored\r\n'
    const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(raw, 'utf16le')])
    expect(decodeTextBytes(new Uint8Array(utf16le))).toContain('Press "Enter"')

    const parsed = await parseFile(new File([utf16le], 'excel_unicode.txt', { type: 'text/plain' }))
    expect(parsed.rawDelimited?.hasHeader).toBe(true)
    expect(parsed.columns).toEqual(['ID', 'en-US', 'tr-TR', 'POS', 'Category', 'Comment', 'ExtraMeta'])
    expect(parsed.rows).toEqual([
      ['1', 'Press "Enter"', '"Enter" tuşuna basın', 'phr.', 'UI & Navigation', 'Do not omit "Enter" quotes', 'ignored'],
    ])

    const map = mapping(parsed, scope)
    const [item] = preview(parsed, map, snapshot, scope)
    expect(item.error).toBe('')
    expect(item.term).toMatchObject({
      source: 'Press "Enter"',
      target: '"Enter" tuşuna basın',
      partOfSpeech: 'phrase',
      categoryId: uiCatId,
      notes: 'Do not omit "Enter" quotes',
    })
  })

  it('keeps strict validation with actionable line-numbered errors for malformed CSV and single-column TXT', () => {
    expect(() => parseDelimited('Source,Target\n15" display,15" ekran', ',')).toThrow(/Line 2: unexpected quotation mark/i)
    expect(() => parseDelimited('Source,Target\n"Save"extra,Kaydet', ',')).toThrow(/Line 2: unexpected text after closing quote/i)
    expect(() => parseDelimited('Source,Target\n"unclosed,Kaydet', ',')).toThrow(/Line 2: unclosed quotation mark/i)
    expect(() => parseDelimited('Source,Target\na,b,c', ',')).toThrow(/Row 1: expected 2 text fields.*found 3/i)
    expect(() => parseDelimited('Only one column line 1\nOnly one column line 2', '\t', 'auto', 'txt')).toThrow(
      /No tab delimiter found/i,
    )
  })
})
