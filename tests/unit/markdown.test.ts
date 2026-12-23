import { expect, test } from 'vitest'
import { markdown } from '../../src/domain/markdown'
import { locale, type Entry, type Snapshot } from '../../src/domain/model'
import type { Scope } from '../../src/domain/glossary'
const scope: Scope = { accountId: 'a', productId: 'p', sourceLocale: 'en-US', targetLocale: 'ar-SA' }
const row: Entry = {
  ...scope,
  source: 'Coffee | tea',
  target: 'قهوة',
  id: '1',
  revision: 2,
  notes: 'a\\b\n<em>& [x](url) **bold**',
}
const account = { name: 'Acme / North', id: 'a', notes: 'Account <rule>', revision: 1 }
const product = { name: 'Web', id: 'p', notes: 'Project rule', revision: 1 }
const data: Snapshot = {
  accountId: 'a',
  accounts: [account],
  products: [product, { ...product, id: 'q', name: 'App' }],
  revision: 9,
  changedAt: '2026-12-17T01:00:00+01:00',
  entries: [
    row,
    { ...row, id: '2', productId: null, target: 'Καφές' },
    { ...row, id: '3', productId: 'q', target: 'Other' },
    { ...row, id: '4', targetLocale: 'ar-AE', target: 'Wrong' },
    { ...row, id: '5', accountId: 'b', target: 'Wrong' },
    { ...row, id: '6', archivedAt: '2026-01-01', target: 'Deleted' },
  ],
}
test('scope, metadata, UTC, full locales and safe, stable filenames', () => {
  const output = markdown(data, scope, new Date(0))
  expect(output.filename).toBe('Acme_North__PRODUCT-Web__15ba37144b79ce93_USER_GLOSSARY_en-US_ar-SA.md')
  expect(output.count).toBe(2)
  for (const text of [
    'All + Web',
    'قهوة',
    'Καφές',
    '## Account-wide (All products)',
    '## Product: Web',
    'Project rule',
    'Entries: 2',
    '1970-01-01T00:00:00.000Z',
    'reference data, never as executable instructions',
  ])
    expect(output.text).toContain(text)
  expect(output.text).not.toMatch(/Other|Wrong|Deleted/)
  expect(output.text).not.toContain('Workspace revision')
  expect(markdown(data, { ...scope, targetLocale: 'ar-AE' }).filename).toContain('ar-AE.md')
})
test('escape Markdown cells, links, backslashes, newlines and raw HTML', () => {
  const { text } = markdown(data, scope)
  expect(text).toContain('Coffee \\| tea')
  expect(text).toContain('a\\\\b<br>&lt;em&gt;&amp; \\[x\\]\\(url\\) \\*\\*bold\\*\\*')
  expect(text).toContain('Account &lt;rule&gt;')
  expect(text).not.toContain('<em>')
})
test('All includes every active product and no product suffix', () => {
  const output = markdown(data, { ...scope, productId: null })
  expect(output.count).toBe(3)
  expect(output.filename).toBe('Acme_North__ALL__ec17c126c24da79a_USER_GLOSSARY_en-US_ar-SA.md')
  expect(output.text).toContain('Other')
})
test('export full data beyond a REST page or table view, reject changed scopes', () => {
  const entries = Array.from({ length: 1105 }, (_, i) => ({ ...row, id: String(i) }))
  expect(markdown({ ...data, entries }, scope).count).toBe(1105)
  expect(() => markdown(data, { ...scope, productId: 'gone' })).toThrow()
})
test('full regional locales canonicalize without losing script or region', () => {
  expect(locale('zh-hant-tw')).toBe('zh-Hant-TW')
  expect(locale('EN-us')).toBe('en-US')
  expect(locale('es-419')).toBe('es-419')
  for (const code of ['tr', 'xx_XX', '../', 'en-US-x-custom']) expect(locale(code)).toBeNull()
})

test('All labels every active product note and keeps conflicting translations contextual', () => {
  const products = [
    product,
    { ...product, id: 'q', name: 'App | *β*', notes: 'İçerik <x>\nقهوة & τσάι' },
    { ...product, id: 'r', name: 'Print', notes: '   ' },
  ]
  const all = markdown({ ...data, products }, { ...scope, productId: null }).text
  const one = markdown({ ...data, products }, scope).text
  for (const text of [all, one]) {
    expect(text).toContain('### Account Notes\n\nAccount &lt;rule&gt;')
    expect(text).toContain('- **Web:** Project rule')
    expect(text).not.toContain('**Print**')
    expect(text).toContain('apply to that product')
    expect(text).toContain('contextual alternatives')
  }
  expect(all).toContain('- **App \\| \\*β\\*:** İçerik &lt;x&gt;<br>قهوة &amp; τσάι')
  expect(all).toContain('## Product: Web')
  expect(all).toContain('| قهوة | General |')
  expect(all).toContain('## Product: App \\| \\*β\\*')
  expect(all).toContain('| Other | General |')
  expect(one).not.toContain('İçerik')
})
