import { test, expect } from 'vitest'
import { formats, grid, headers, v1Headers } from '../../src/formats/common'
import { parseFile, prepare } from '../../src/formats'
import { delimited, parseDelimited, parseJSON, parseMarkdown } from '../../src/formats/text'
import { mapping, preview, review } from '../../src/domain/preview'
import { exportFilename } from '../../src/domain/exportFilename'

const scope = { accountId: 'a', productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' }
const base = { ...scope, id: '2', revision: 1, source: 'Call', target: 'Arama', notes: '' }
const variant = { ...base, id: '1', target: 'Çağrı', notes: 'Technical context' }
const mobile = { ...variant, id: '3', productId: 'p', target: 'Ara', notes: 'Button' }
const empty = {
  accounts: [{ id: 'a', name: 'Pilot', revision: 1, notes: '' }],
  products: [{ id: 'p', name: 'Mobile', revision: 1, notes: '' }],
  accountId: 'a',
  revision: 4,
  changedAt: '2026-12-17',
  entries: [],
}
const populated = { ...empty, entries: [variant, base, mobile] }
function check(input: ReturnType<typeof grid>) {
  return review(preview(input, mapping(input), empty, scope), empty)
}
for (const reverse of [false, true])
  test('preview preserves input order and reviews overlap, reversed=' + reverse, () => {
    const rows = [base, variant, mobile]
    if (reverse) rows.reverse()
    const checks = review(
      rows.map((term) => ({ term, error: '' })),
      empty,
    )
    expect(checks.map((c) => c.term)).toEqual(rows)
    expect(checks.every((c) => !c.error)).toBe(true)
    expect(checks.map((c) => !!c.warning)).toEqual(rows.map((t) => !!t.notes))
  })
test('existing noted alternatives require review and duplicates remain blocked', () => {
  const existing = { ...empty, entries: [{ ...variant, id: 'stored' }] }
  const checks = review(
    [base, variant].map((term) => ({ term, error: '' })),
    existing,
  )
  expect(checks[0].error).toBe('')
  expect(checks[0].warning).toContain('Review')
  expect(checks[1].error).toContain('Duplicate')
  expect(
    review(
      [base, { ...variant, notes: '  ' }].map((term) => ({ term, error: '' })),
      empty,
    )[1].error,
  ).toContain('note')
})
test('Markdown and JSON with alternative first can re-enter an empty scope with original row references', async () => {
  const file = prepare(populated, scope, [])
  for (const input of [
    parseMarkdown(String(await file.encode('md'))),
    parseJSON(String(await file.encode('json'))),
  ]) {
    const result = check(input)
    expect(result.map((c) => c.term.id)).toEqual(['new-0', 'new-1', 'new-2'])
    expect(result.map((c) => c.term.target)).toEqual(['Çağrı', 'Arama', 'Ara'])
    expect(result.every((c) => !c.error)).toBe(true)
  }
})
const literal = [
  "'=literal",
  "'@handle",
  "''",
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
  "'=1\nΩ",
  "'Pilot",
  'en-US',
  'tr-TR',
]
for (const ext of ['csv', 'tsv', 'txt'])
  test(ext + ' requires explicit encoding before removing an apostrophe', async () => {
    const sep = ext === 'csv' ? ',' : '\t'
    const parse = (text: string) => parseFile(new File([text], 'test.' + ext))
    const raw = [headers, literal].map((r) => r.map((v) => '"' + v + '"').join(sep)).join('\r\n')
    expect((await parse(raw)).rows).toEqual([literal])
    const risky = [
      '=1+1',
      '@handle',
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
      "'=literal",
      'Pilot',
      'en-US',
      'tr-TR',
    ]
    const marked = delimited([literal, risky], sep)
    expect(marked).toContain('"\'=1+1"')
    expect(marked).toContain('"\'\'=literal"')
    expect((await parse(marked)).rows).toEqual([literal, risky])
    await expect(parse(marked.replace('apostrophe-v2', 'unknown'))).rejects.toThrow('encoding')
  })
test('clipboard keeps literal apostrophes with and without matching headers', () => {
  const values = ["'=literal", "'@handle", 'General', "''", 'Pilot', 'en-US', 'tr-TR']
  for (const header of [true, false]) {
    const text = (header ? [v1Headers, values] : [values]).map((r) => r.join('\t')).join('\n')
    expect(parseDelimited(text, '\t', header).rows[0]).toEqual(values)
  }
})
test('all eleven adapters share order-independent selection tags, stable complete names and counts', async () => {
  const all = prepare(populated, scope, [])
  const subset = prepare(populated, scope, ['2', '1'])
  const reordered = prepare(populated, scope, ['1', '2'])
  const different = prepare(populated, scope, ['1', '3'])
  expect(formats).toHaveLength(11)
  for (const ext of formats) {
    expect(all.name(ext)).toBe(exportFilename('Pilot', null, 'en-US', 'tr-TR', ext))
    expect(all.name(ext)).not.toContain('SELECTED')
    expect(subset.name(ext)).toMatch(/__SELECTED-[0-9a-f]{16}_USER_GLOSSARY_en-US_tr-TR\./)
    expect(subset.name(ext)).toBe(reordered.name(ext))
    expect(subset.name(ext)).not.toBe(different.name(ext))
    expect(subset.name(ext)).toBe(subset.filename.slice(0, -2) + ext)
  }
  expect(subset.text).toContain('Selection: Selected entries\n- Entries: 2')
  expect(JSON.parse(String(await subset.encode('json'))).metadata).toMatchObject({
    selection: 'Selected entries',
    entries: '2',
  })
  const long = exportFilename(
    '語'.repeat(100),
    'A'.repeat(100),
    'abc-Latn-419',
    'def-Arab-001',
    'xlsx',
    ['1'],
  )
  expect(new TextEncoder().encode(long).length).toBeLessThan(256)
})

test('common export rows follow locale order and stable ID ties, ignoring blank guidance', async () => {
  const data = { ...populated, entries: [
    { ...mobile, source: 'Zulu' }, base, variant, { ...base, id: '4', source: 'Alpha' },
  ], accounts: [{ ...empty.accounts[0], notes: '  ' }], products: [{ ...empty.products[0], notes: '\t' }] }
  const file = prepare(data, scope, [])
  const json = JSON.parse(String(await file.encode('json')))
  expect(json.entries.map((r: { target: string }) => r.target)).toEqual(['Arama', 'Çağrı', 'Arama', 'Ara'])
  expect(json.metadata).not.toHaveProperty('accountNotes')
  expect(json.metadata).not.toHaveProperty('Product notes for Mobile')
  expect(file.text).not.toMatch(/Account notes|Product notes/)
  const expectedRows = parseJSON(JSON.stringify(json)).rows
  expect(parseMarkdown(file.text).rows.map((r) => [r[0], r[1], r[2], r[14]])).toEqual(
    expectedRows.map((r) => [r[0], r[1], r[2], r[14]]),
  )
  for (const ext of ['csv', 'tsv', 'txt'] as const)
    expect(
      parseDelimited(String(await file.encode(ext)).slice(1), ext === 'csv' ? ',' : '\t').rows,
    ).toEqual(expectedRows)
})
