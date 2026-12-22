import type { PartOfSpeech, Scope, Term } from './glossary'

export const DEFAULT_CATEGORY_ID = '00000000-0000-4000-8000-000000000001'

export type Named = { id: string; name: string; notes: string; revision: number }
export type Category = Named & { isDefault: boolean }
export type Entry = Term & { revision: number }
export type Snapshot = {
  accounts: Named[]
  products: Named[]
  categories?: Category[]
  entries: Entry[]
  accountId: string | null
  revision: number
  changedAt: string
}
export type Selection = Omit<Scope, 'accountId'> & { accountId: string | null }
export const defaults: Selection = {
  accountId: null,
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}
export type Kind = 'account' | 'product' | 'category' | 'term'
export type Action = 'create' | 'edit' | 'archive' | 'restore'

export type PartOfSpeechMeta = {
  code: PartOfSpeech
  label: string
  abbrev: string
  tbx: 'noun' | 'verb' | 'adjective' | 'adverb' | 'properNoun' | 'other'
}

export const PART_OF_SPEECH_OPTIONS: readonly PartOfSpeechMeta[] = [
  { code: 'noun', label: 'Noun', abbrev: 'n.', tbx: 'noun' },
  { code: 'verb', label: 'Verb', abbrev: 'v.', tbx: 'verb' },
  { code: 'adjective', label: 'Adjective', abbrev: 'adj.', tbx: 'adjective' },
  { code: 'adverb', label: 'Adverb', abbrev: 'adv.', tbx: 'adverb' },
  { code: 'pronoun', label: 'Pronoun', abbrev: 'pron.', tbx: 'other' },
  { code: 'preposition', label: 'Preposition', abbrev: 'prep.', tbx: 'other' },
  { code: 'conjunction', label: 'Conjunction', abbrev: 'conj.', tbx: 'other' },
  { code: 'interjection', label: 'Interjection', abbrev: 'interj.', tbx: 'other' },
  { code: 'phrase', label: 'Phrase', abbrev: 'phr.', tbx: 'other' },
  { code: 'abbreviation', label: 'Abbreviation', abbrev: 'abbr.', tbx: 'other' },
  { code: 'proper_noun', label: 'Proper Noun', abbrev: 'prop. n.', tbx: 'properNoun' },
  { code: 'other', label: 'Other', abbrev: 'other', tbx: 'other' },
] as const

const POS_BY_CODE = new Map<PartOfSpeech, PartOfSpeechMeta>(
  PART_OF_SPEECH_OPTIONS.map((o) => [o.code, o]),
)

export function partOfSpeechMeta(code?: PartOfSpeech | null): PartOfSpeechMeta | null {
  return code ? (POS_BY_CODE.get(code) ?? null) : null
}

export function locale(value: string) {
  try {
    const [code] = Intl.getCanonicalLocales(value.trim())
    return /^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$/.test(code) ? code : null
  } catch {
    return null
  }
}
export function productName(products: Named[], id: string | null) {
  if (!id) return 'General'
  const product = products.find((p) => p.id === id)
  if (!product) throw new Error('Product no longer available.')
  return product.name
}
export function productLabel(products: Named[], id: string | null) {
  if (!id) return 'All'
  const product = products.find((p) => p.id === id)
  if (!product) throw new Error('Product no longer available.')
  return product.name
}
export function categoryName(categories: readonly Category[] | undefined, id?: string | null) {
  if (!id || id === DEFAULT_CATEGORY_ID) return 'General'
  return categories?.find((c) => c.id === id)?.name ?? 'General'
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Resolve a safe non-PII display label for a contributor or actor.
 * Never returns raw UUIDs or private email addresses to general workspace views.
 */
export function contributorLabel(
  displayName?: string | null,
  isCurrentUser = false,
  hasActorId = false,
): string | null {
  const clean = displayName?.trim()
  if (clean && !UUID_LIKE.test(clean) && !clean.includes('@')) return clean
  if (isCurrentUser) return 'You'
  if (hasActorId) return 'Team member'
  return null
}
