import { expect, test } from 'vitest'
import { zipSync, unzipSync, strToU8 } from 'fflate'
import { documentData, grid } from '../../src/formats/common'
import { parseWorkbook, workbook } from '../../src/formats/excel'
import { xml } from '../../src/formats/xml'
import { validField, assess } from '../../src/domain/glossary'
import { FIELD_INDEX, mapping, preview, review } from '../../src/domain/preview'
import { DEFAULT_CATEGORY_ID } from '../../src/domain/model'
import { forged, oversizedWorkbook, unsafeWorkbooks } from '../workbook-fixtures'

const scope = { accountId: 'a', productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' }
const base = { ...scope, id: 'base', revision: 1, source: 'Call', target: 'Arama', notes: '' }
const alt = { ...base, id: 'alt', target: 'Çağrı', notes: 'Context' }
const account = { id: 'a', revision: 1, name: 'Test', notes: '' }
const data = {
  accountId: 'a',
  entries: [base, alt],
  accounts: [account],
  products: ['p', 'q'].map((id) => ({ ...account, id, name: id })),
  revision: 2,
  changedAt: '2026-12-17',
}
const tricky =
  'Türkçe Ω مرحبا 😀\r\nA\rB\n_x000D_ _x000A_ _x005F_ TargetMode="External" spreadsheetml.sheet.macroEnabled <f> &'
const doc = documentData(
  { ...data, entries: [{ ...base, source: tricky, notes: tricky }] },
  scope,
  false,
  new Date(),
)
const bytes = workbook(doc, 'xlsx')

test('round trip preserves exact controls, literal escapes and XML-like cell text', () => {
  expect(parseWorkbook(bytes, false).rows).toEqual(doc.rows)
})
test('real formula, escaped UTF-16 relationship, macro type, DTD and object structures fail closed', () => {
  for (const [kind, file] of Object.entries(unsafeWorkbooks(bytes)))
    expect(() => parseWorkbook(file, false), kind).toThrow(/formulas|active|unsafe/)
})

test('actual workbook expansion cannot exceed the declared member size', () => {
  const understated = forged(bytes)
  expect(() => parseWorkbook(understated, false)).toThrow(/exceeds declared/)
})

test('declared workbook expansion is bounded across members at 48 MiB', () => {
  const huge = oversizedWorkbook(bytes)
  expect(() => parseWorkbook(huge, false)).toThrow(/48 MiB/)
})

test('workbook archives reject more than 200 members', () => {
  const many = zipSync({
    ...unzipSync(bytes),
    ...Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i + '.xml', strToU8('<x/>')])),
  })
  expect(() => parseWorkbook(many, false)).toThrow(/48 MiB expanded or 200 archive members/)
})

test('workbook archives reject truncation, duplicate names and unsafe paths', () => {
  const files = unzipSync(bytes)
  const extra = (name: string) => zipSync({ ...files, [name]: strToU8('x') })
  for (const file of [
    bytes.slice(0, -2),
    extra('../bad.xml'),
    extra('XL/WORKBOOK.XML'),
    extra('/absolute.xml'),
    extra('xl\\bad.xml'),
  ])
    expect(() => parseWorkbook(file, false)).toThrow()
})

test('workbook archives reject CRC mismatches and unsupported compression methods', () => {
  const changed = Buffer.from(bytes)
  const central = changed.readUInt32LE(changed.length - 6)
  changed[14] ^= 1
  changed[central + 16] ^= 1
  expect(() => parseWorkbook(changed, false)).toThrow()
  const method = Buffer.from(bytes)
  method[8] = method[central + 10] = 99
  expect(() => parseWorkbook(method, false)).toThrow()
})
test('only mapped values are validated and stored using Unicode code points', () => {
  const good = '😀'.repeat(15990) + 'I\u0307Ωع\t\r\nabc'
  expect([...good]).toHaveLength(16000)
  expect(validField(good)).toBe(true)
  for (const bad of [good + 'x', '\u0001', '\u009F', '\uD800', '\uFFFF', '\uFFFE']) {
    const input = grid([['Source', good, bad, 'unrelated']], ['Source', 'Target', 'Other', 'ID'], false)
    const map = mapping(input)
    const [ok] = preview(input, map, data, scope)
    expect(ok.error).toEqual('')
    expect(ok.term).toEqual({
      ...scope,
      id: 'new-0',
      source: 'Source',
      target: good,
      categoryId: DEFAULT_CATEGORY_ID,
      partOfSpeech: null,
      provenance: null,
      examples: [],
      notes: '',
    })
    map[FIELD_INDEX.notes] = 2
    expect(preview(input, map, data, scope)[0].error).toMatch(/Unsupported/)
  }
})
test('XML and TBX reject illegal metadata keys, guidance and terminology', () => {
  for (const value of ['\ufffe', '\uffff', '\u0085', '\udfff'])
    for (const tbx of [true, false]) {
      for (const metadata of [
        { ...doc.metadata, accountNotes: value },
        { ...doc.metadata, [value]: 'guidance' },
      ])
        expect(() => xml({ ...doc, metadata }, tbx)).toThrow(/Correct/)
      expect(() => xml({ ...doc, rows: [[value, ...doc.rows[0].slice(1)]] }, tbx)).toThrow(/Correct/)
    }
})
test('edit, restore and final move previews enforce only overlapping blank conflicts', () => {
  expect(assess(data.entries, { ...alt, notes: ' ' }).needsNote).toBe(true)
  expect(assess([alt], base).needsNote).toBe(false)
  for (const productId of [null, 'q'])
    for (const reverse of [true, false]) {
      const entries = data.entries.map((t) => ({ ...t, productId }))
      const items = entries.map((term) => ({ term: { ...term, productId: 'p' }, error: '' }))
      const checks = review(reverse ? items.reverse() : items, { ...data, entries }, false)
      expect(checks.every((c) => !c.error)).toBe(true)
      expect(checks.filter((c) => c.warning)).toHaveLength(1)
      expect(checks.find((c) => c.warning)?.warning).toContain('including p')
    }
  const [restore] = review([{ term: base, error: '' }], { ...data, entries: [alt] }, false)
  expect(restore.error).toBe('')
  expect(restore.warning).toContain('Review')
})

test('corrupt compressed workbook returns recoverable guidance without parser details', () => {
  const bad = zipSync({ 'xl/workbook.xml': strToU8('text'.repeat(200)) })
  const view = new DataView(bad.buffer)
  const start = 30 + view.getUint16(26, true) + view.getUint16(28, true)
  bad[start] = 7
  expect(() => parseWorkbook(bad, false)).toThrow(/Damaged or unsupported workbook/)
})
