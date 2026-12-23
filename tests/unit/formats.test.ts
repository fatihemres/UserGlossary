import { test, expect } from 'vitest'
import { prepare } from '../../src/formats'
import { parseMarkdown, parseDelimited, parseJSON } from '../../src/formats/text'
import { parseWorkbook } from '../../src/formats/excel'
import { preview, mapping, review } from '../../src/domain/preview'
import { grid } from '../../src/formats/common'
import * as X from 'xlsx'
const scope = { accountId: 'a', productId: null, sourceLocale: 'tr-TR', targetLocale: 'ar-SA' }
const account = { id: 'a', name: 'Çay | Α', revision: 1, notes: 'شرح' }
const row = {
  ...scope,
  source: '=1+1',
  target: 'قهوة',
  notes: '\' "test" & <script>\nΤσάι\tç | ☕',
  revision: 1,
  id: '1',
}
const data = {
  accountId: 'a',
  accounts: [account],
  products: [{ ...account, id: 'p', name: 'App' }],
  entries: [row, { ...row, id: '2', productId: 'p', source: '@evil', target: 'مرحبا' }],
  revision: 7,
  changedAt: '2026-12-17',
}
const doc = prepare(data, scope, [])
const expected = [
  row.source,
  row.target,
  'All',
  'General',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  row.notes,
  account.name,
  'tr-TR',
  'ar-SA',
]
for (const ext of ['csv', 'tsv', 'txt', 'json', 'md'] as const)
  test('text round trip ' + ext, async () => {
    const text = String(await doc.encode(ext)).replace(/^\uFEFF/, '')
    const result =
      ext === 'md'
        ? parseMarkdown(text)
        : ext === 'json'
          ? parseJSON(text)
          : parseDelimited(text, ext === 'csv' ? ',' : '\t')
    expect(result.rows.find((r) => r[0] === row.source)).toEqual(expected)
    expect(result.rows.find((r) => r[0] === '@evil')?.[2]).toBe('App')
    if (['csv', 'tsv', 'txt'].includes(ext)) {
      expect(text).toContain('"\'=1+1"')
      expect(text).toContain('"\'@evil"')
    }
  })
for (const ext of ['xls', 'xlsx'] as const)
  test('real ' + ext + ' workbook stores text, metadata and Unicode', async () => {
    const buf = (await doc.encode(ext)) as Uint8Array
    expect(buf[0]).toBe(ext === 'xls' ? 208 : 80)
    const book = X.read(buf)
    expect(book.SheetNames).toEqual(['Glossary', 'Metadata'])
    for (const address of ['A2', 'A3']) expect(book.Sheets.Glossary[address].f).toBeUndefined()
    expect(parseWorkbook(buf, ext === 'xls').rows.find(r => r[0] === row.source)).toEqual(expected)
    const long = 'Ω'.repeat(400)
    const output = await prepare({ ...data, entries: [{ ...row, notes: long }] }, scope, []).encode(ext)
    expect(parseWorkbook(output as Uint8Array, ext === 'xls').rows[0][14]).toBe(long)
  })
test('reject malformed records, formulas, spoofed spreadsheets and excessive rows', () => {
  for (const raw of ['A,B\n"open,x', 'A,B\na,b,c', 'a,b\n"x"q,z', 'a,b\n' + 'x,y\n'.repeat(25001)])
    expect(() => parseDelimited(raw, ',')).toThrow()
  expect(() => parseJSON('{"format":"User Glossary 1","rows":[[{},1]]}')).toThrow()
  expect(() => parseMarkdown('Ordinary document')).toThrow()
  expect(() => parseWorkbook(new Uint8Array(20), false)).toThrow()
  const book = X.utils.book_new()
  const sheet = X.utils.aoa_to_sheet([
    ['A', 'B'],
    ['test', 5],
  ])
  sheet.B2.f = '2+3'
  X.utils.book_append_sheet(book, sheet, 'Terms')
  expect(() =>
    parseWorkbook(new Uint8Array(X.write(book, { type: 'array', bookType: 'xlsx' })), false),
  ).toThrow()
})
test('selected subset and complete exports beyond 100 rows, safe HTML, scoped XML and TBX', async () => {
  const large = { ...data, entries: Array.from({ length: 101 }, (_, i) => ({ ...row, id: String(i) })) }
  expect(prepare(large, scope, []).count).toBe(101)
  expect(prepare(large, scope, ['100']).count).toBe(1)
  expect(() => prepare(data, { ...scope, productId: 'p' }, ['gone'])).toThrow()
  for (const ext of ['html', 'xml', 'tbx'] as const) {
    const text = String(await doc.encode(ext))
    expect(text).not.toContain('<script>')
    expect(text).toContain('&lt;script&gt;')
    expect(text).toContain('قهوة')
    expect(text).toContain('ar-SA')
  }
})
test('mapping and review flag duplicate, alternative, foreign scope/account and locale', () => {
  const input = grid([
    expected,
    ['=1+1', 'بديل', ...expected.slice(2)],
    ['x', 'y', 'Unknown', ...expected.slice(3)],
    [...expected.slice(0, 15), 'other', 'tr-TR', 'ar-SA'],
    [...expected.slice(0, 17), 'ar-AE'],
  ])
  const checks = review(preview(input, mapping(input), data, scope), data)
  expect(checks.map((c) => !!c.error)).toEqual([true, false, true, true, true])
  expect(checks[1].warning).toContain('قهوة')
  const paste = parseDelimited('one\ttwo\none\ttwo', '\t', false)
  expect(review(preview(paste, [1, 0, -1, -1, -1, -1, -1], data, scope), data)[1].error).toContain(
    'Duplicate',
  )
})

test('reject empty TBX and workbook truncation, keep spreadsheet controls reversible', async () => {
  await expect(prepare({ ...data, entries: [] }, scope, []).encode('tbx')).rejects.toThrow(
    'at least one',
  )
  await expect(
    prepare({ ...data, entries: [{ ...row, notes: 'x'.repeat(3501) }] }, scope, []).encode('xls'),
  ).rejects.toThrow('limit')
  const terms = [
    '=1',
    ' +1',
    '-12',
    '@text',
    "'=original",
    '\tvalue',
    '\rformula',
    '＝text',
    '"one",two',
  ]
  const output = await prepare(
    { ...data, entries: terms.map((source, i) => ({ ...row, id: String(i), source })) },
    scope,
    [],
  ).encode('csv')
  expect(parseDelimited(String(output).slice(1), ',').rows.map((r) => r[0])).toEqual([...terms].sort(new Intl.Collator(scope.sourceLocale).compare))
})
