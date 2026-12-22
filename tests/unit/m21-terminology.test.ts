import { describe, expect, it } from 'vitest'
import {
  assess,
  checkConflict,
  PART_OF_SPEECH_CODES,
  validExamples,
  validPartOfSpeech,
  validProvenance,
  type Term,
} from '../../src/domain/glossary'
import {
  categoryName,
  DEFAULT_CATEGORY_ID,
  PART_OF_SPEECH_OPTIONS,
  partOfSpeechMeta,
} from '../../src/domain/model'

const base: Term = {
  id: 't1',
  accountId: 'a1',
  productId: null,
  categoryId: DEFAULT_CATEGORY_ID,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
  source: 'Save',
  target: 'Kaydet',
  partOfSpeech: 'verb',
  provenance: 'user_contribution',
  examples: [],
  notes: '',
}

describe('M2.1 structured terminology domain model & homographs', () => {
  it('exposes all 12 structured Part of Speech options with abbreviations and TBX mappings', () => {
    expect(PART_OF_SPEECH_CODES).toHaveLength(12)
    expect(PART_OF_SPEECH_OPTIONS.map((o) => o.code)).toEqual([...PART_OF_SPEECH_CODES])
    expect(partOfSpeechMeta('noun')).toEqual({
      code: 'noun',
      label: 'Noun',
      abbrev: 'n.',
      tbx: 'noun',
    })
    expect(partOfSpeechMeta('proper_noun')?.tbx).toBe('properNoun')
    expect(partOfSpeechMeta(null)).toBeNull()
    expect(validPartOfSpeech('verb')).toBe(true)
    expect(validPartOfSpeech('invalid')).toBe(false)
    expect(validProvenance('customer_glossary')).toBe(true)
    expect(validProvenance('user_contribution')).toBe(true)
    expect(validProvenance('other')).toBe(false)
  })

  it('validates 0..4 bilingual and target-only examples with 4,000 Unicode code-point limits', () => {
    expect(validExamples([])).toBe(true)
    expect(
      validExamples([
        { mode: 'bilingual', source: 'Click Save.\r\nNow.', target: 'Kaydet’e tıklayın.\nŞimdi.' },
        { mode: 'target_only', target: 'اضغط على حفظ لإتمام العملية.' },
        { mode: 'target_only', target: 'Πατήστε Αποθήκευση.' },
        { mode: 'bilingual', source: '😀'.repeat(4000), target: 'a'.repeat(4000) },
      ]),
    ).toBe(true)

    // 5 examples rejected
    expect(
      validExamples(Array.from({ length: 5 }, (_, i) => ({ mode: 'target_only', target: 'ex ' + i }))),
    ).toBe(false)
    // Over 4,000 Unicode code points rejected
    expect(validExamples([{ mode: 'target_only', target: '😀'.repeat(4001) }])).toBe(false)
    // Empty/incomplete examples rejected
    expect(validExamples([{ mode: 'bilingual', source: 'Hello', target: '   ' }])).toBe(false)
    expect(validExamples([{ mode: 'bilingual', source: '   ', target: 'Merhaba' }])).toBe(false)
    expect(validExamples([{ mode: 'target_only', target: '' }])).toBe(false)
    // Extra properties rejected
    expect(
      validExamples([{ mode: 'target_only', source: 'Unexpected', target: 'Valid' }]),
    ).toBe(false)
    // Disallowed control chars & U+FFFF rejected
    expect(validExamples([{ mode: 'target_only', target: 'bad\u0007char' }])).toBe(false)
    expect(validExamples([{ mode: 'target_only', target: 'bad\uFFFFchar' }])).toBe(false)
  })

  it('allows legitimate homographs with distinct Parts of Speech while preserving same-POS duplicate & conflict guards', () => {
    // Different non-null POS with different targets & blank notes -> zero conflict, zero duplicate
    const nounVariant: Term = { ...base, id: 't2', partOfSpeech: 'noun', target: 'Kayıt' }
    expect(assess([base], nounVariant)).toEqual({
      duplicates: [],
      alternatives: [],
      needsNote: false,
    })

    // Different non-null POS with identical target & blank notes -> distinct grammatical entry, allowed
    const nounSameTarget: Term = { ...base, id: 't3', partOfSpeech: 'noun', target: 'Kaydet' }
    expect(checkConflict([base], nounSameTarget)).toEqual({ duplicates: [], conflicts: [] })

    // Same POS, exact same target & notes -> duplicate blocked
    const dupVerb: Term = { ...base, id: 't4', partOfSpeech: 'verb', target: 'Kaydet' }
    expect(checkConflict([base], dupVerb).duplicates).toHaveLength(1)

    // Same POS, different target & blank notes -> conflict + needsNote blocked
    const conflictingVerb: Term = { ...base, id: 't5', partOfSpeech: 'verb', target: 'Sakla' }
    const samePosCheck = assess([base], conflictingVerb)
    expect(samePosCheck.duplicates).toHaveLength(0)
    expect(samePosCheck.alternatives).toHaveLength(1)
    expect(samePosCheck.needsNote).toBe(true)

    // Legacy unclassified (null POS) overlaps with classified entries for safety
    const legacyEntry: Term = { ...base, id: 't6', partOfSpeech: null, target: 'Kaydet' }
    const legacyOverlap = assess([legacyEntry], nounVariant)
    expect(legacyOverlap.alternatives).toHaveLength(1)
    expect(legacyOverlap.needsNote).toBe(true)

    // Two legacy null POS entries preserve exact V1 duplicate rules
    const legacyDup: Term = { ...legacyEntry, id: 't7' }
    expect(checkConflict([legacyEntry], legacyDup).duplicates).toHaveLength(1)
  })

  it('resolves category names safely with General fallback', () => {
    const cats = [
      { id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 },
      { id: 'c2', name: 'Legal', notes: '', isDefault: false, revision: 1 },
    ]
    expect(categoryName(cats, null)).toBe('General')
    expect(categoryName(cats, DEFAULT_CATEGORY_ID)).toBe('General')
    expect(categoryName(cats, 'c2')).toBe('Legal')
    expect(categoryName(cats, 'missing')).toBe('General')
  })
})
