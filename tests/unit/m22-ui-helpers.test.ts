import { describe, expect, it } from 'vitest'
import {
  contributorLabel,
  partOfSpeechMeta,
  productLabel,
  productName,
  PART_OF_SPEECH_OPTIONS,
} from '../../src/domain/model'

describe('M2.2 UI helper semantics and privacy safeguards', () => {
  const products = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'Studio', notes: '', revision: 1 },
  ]

  it('uses All for UI product labels while keeping General for V1 format adapters', () => {
    expect(productLabel(products, null)).toBe('All')
    expect(productLabel(products, products[0].id)).toBe('Studio')
    expect(() => productLabel(products, '22222222-2222-4222-8222-222222222222')).toThrow(
      'Product no longer available.',
    )
    expect(productName(products, null)).toBe('General')
  })

  it('never leaks raw UUIDs or email addresses in contributor labels', () => {
    expect(contributorLabel('Ayşe Demir', false, true)).toBe('Ayşe Demir')
    expect(contributorLabel('  Bora G.  ', true, true)).toBe('Bora G.')
    expect(
      contributorLabel('00000000-0000-4000-8000-000000000011', true, true),
    ).toBe('You')
    expect(
      contributorLabel('00000000-0000-4000-8000-000000000022', false, true),
    ).toBe('Team member')
    expect(contributorLabel('translator@example.com', true, true)).toBe('You')
    expect(contributorLabel('translator@example.com', false, true)).toBe('Team member')
    expect(contributorLabel(undefined, true, true)).toBe('You')
    expect(contributorLabel(undefined, false, true)).toBe('Team member')
    expect(contributorLabel(null, false, false)).toBeNull()
    expect(contributorLabel('', false, false)).toBeNull()
  })

  it('exposes compact abbreviations and full labels for all 12 POS options', () => {
    expect(PART_OF_SPEECH_OPTIONS).toHaveLength(12)
    expect(partOfSpeechMeta('noun')).toMatchObject({ label: 'Noun', abbrev: 'n.' })
    expect(partOfSpeechMeta('verb')).toMatchObject({ label: 'Verb', abbrev: 'v.' })
    expect(partOfSpeechMeta('adjective')).toMatchObject({ label: 'Adjective', abbrev: 'adj.' })
    expect(partOfSpeechMeta('adverb')).toMatchObject({ label: 'Adverb', abbrev: 'adv.' })
    expect(partOfSpeechMeta('proper_noun')).toMatchObject({
      label: 'Proper Noun',
      abbrev: 'prop. n.',
    })
    expect(partOfSpeechMeta(null)).toBeNull()
    expect(partOfSpeechMeta(undefined)).toBeNull()
  })
})
