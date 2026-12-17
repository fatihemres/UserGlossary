import { expect, test } from 'vitest'
import { exportFilename } from '../../src/domain/exportFilename'

const name = (account: string, product: string | null = null) =>
  exportFilename(account, product, 'en-US', 'tr-TR', 'md')

test('separates account-wide and product exports, including ambiguous name boundaries', () => {
  expect(name('Uber Eats')).toBe('Uber_Eats__ALL__01b8d6134b415d4f_USER_GLOSSARY_en-US_tr-TR.md')
  expect(name('Uber', 'Eats')).toBe('Uber__PRODUCT-Eats__47d40298f30758ba_USER_GLOSSARY_en-US_tr-TR.md')
  expect(name('A B', 'C')).not.toBe(name('A', 'B C'))
})

test('raw name differences survive sanitization, case folding, NFC and truncation in both positions', () => {
  const long = '語'.repeat(90)
  for (const [a, b] of [['A/B', 'A:B'], ['Case', 'CASE'], ['Café', 'Cafe\u0301'], [long+'1', long+'2']]) {
    const portable = (s: string) => s.normalize().toLowerCase()
    expect(portable(name(a))).not.toBe(portable(name(b)))
    expect(portable(name('Test', a))).not.toBe(portable(name('Test', b)))
  }
})

test('bounded portable names retain full locales and share a stable stem across adapters', () => {
  const file = (ext: string) =>
    exportFilename('a:b/'.repeat(100), '語'.repeat(100), 'zh-Hant-TW', 'es-419', ext)
  expect(file('md')).toBe(file('md'))
  expect(file('md')).toBe(file('xlsx').replace(/xlsx$/, 'md'))
  expect(file('md')).toMatch(/_USER_GLOSSARY_zh-Hant-TW_es-419\.md$/)
  expect(file('md')).not.toMatch(/[<>:"/\\|?*]/)
  expect(new TextEncoder().encode(file('xlsx')).length).toBeLessThan(256)
})
