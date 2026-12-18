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

test('all stems fit Windows and decomposed filename budgets including selection tags', () => {
  for (const input of ['a', '한', 'ệ', '𐐀', 'CON.*?:|/\\', 'NUL']) {
    const file = (ext: string) => exportFilename(input.repeat(100), input.repeat(100),
      'zh-Hant-TW', 'es-419', ext, ['2', '1'])
    const value = file('xlsx')
    expect(value.length).toBeLessThanOrEqual(160)
    expect(file('md')).toBe(value.slice(0, -4) + 'md')
    expect(value).toMatch(/__PRODUCT-.+__[0-9a-f]{16}__SELECTED-[0-9a-f]{16}_USER_GLOSSARY_zh-Hant-TW_es-419.xlsx$/)
    expect(value).not.toMatch(/[<>:"/\\|?*]|^(CON|NUL|PRN|AUX|LPT\d|COM\d)\./i)
    for (const form of ['NFC', 'NFD'] as const)
      expect(new TextEncoder().encode(value.normalize(form)).length).toBeLessThanOrEqual(200)
  }
})
