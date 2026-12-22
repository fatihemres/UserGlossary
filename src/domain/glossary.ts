/** Pure domain starter; server must independently enforce write invariants. */
export const PART_OF_SPEECH_CODES = [
  'noun',
  'verb',
  'adjective',
  'adverb',
  'pronoun',
  'preposition',
  'conjunction',
  'interjection',
  'phrase',
  'abbreviation',
  'proper_noun',
  'other',
] as const
export type PartOfSpeech = (typeof PART_OF_SPEECH_CODES)[number]

export type Provenance = 'customer_glossary' | 'user_contribution'

export type TermExample =
  | { mode: 'bilingual'; source: string; target: string }
  | { mode: 'target_only'; target: string }

export type Term = {
  id: string
  accountId: string
  productId: string | null
  categoryId?: string
  sourceLocale: string
  targetLocale: string
  source: string
  target: string
  partOfSpeech?: PartOfSpeech | null
  provenance?: Provenance | null
  examples?: TermExample[]
  notes: string
  archivedAt?: string | null
  createdAt?: string
  createdBy?: string | null
  createdByName?: string | null
  updatedAt?: string
  updatedBy?: string | null
  updatedByName?: string | null
}
export type Scope = {
  accountId: string
  productId: string | null
  sourceLocale: string
  targetLocale: string
}
export type SearchOptions = {
  field?: 'source' | 'target' | 'both'
  exact?: boolean
  caseSensitive?: boolean
}
const nfc = (s: string) => s.normalize('NFC').trim()
const fold = (s: string, locale: string) => nfc(s).toLocaleLowerCase(locale)
const active = (t: Term) => !t.archivedAt
const pair = (t: Term, s: Scope) =>
  t.accountId === s.accountId && t.sourceLocale === s.sourceLocale && t.targetLocale === s.targetLocale
const normPos = (pos?: PartOfSpeech | null): PartOfSpeech | null => pos ?? null

export function validPartOfSpeech(value: unknown): value is PartOfSpeech {
  return typeof value === 'string' && (PART_OF_SPEECH_CODES as readonly string[]).includes(value)
}

export function validProvenance(value: unknown): value is Provenance {
  return value === 'customer_glossary' || value === 'user_contribution'
}

export function validExamples(examples: unknown): examples is TermExample[] {
  if (!Array.isArray(examples) || examples.length > 4) return false
  for (const item of examples) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const rec = item as Record<string, unknown>
    const keys = Object.keys(rec)
    if (rec.mode === 'bilingual') {
      if (
        keys.length !== 3 ||
        typeof rec.source !== 'string' ||
        typeof rec.target !== 'string' ||
        !nfc(rec.source) ||
        !nfc(rec.target) ||
        !validField(rec.source, 4000) ||
        !validField(rec.target, 4000)
      )
        return false
    } else if (rec.mode === 'target_only') {
      if (
        keys.length !== 2 ||
        typeof rec.target !== 'string' ||
        !nfc(rec.target) ||
        !validField(rec.target, 4000)
      )
        return false
    } else {
      return false
    }
  }
  return true
}

/** null is the All view; null productId on a term is All (account-wide) scope. */
export function filterTerms(terms: readonly Term[], scope: Scope): Term[] {
  return terms.filter(
    (t) =>
      active(t) &&
      pair(t, scope) &&
      (scope.productId === null || t.productId === null || t.productId === scope.productId),
  )
}
export function searchTerms(terms: readonly Term[], query: string, options: SearchOptions = {}): Term[] {
  if (!nfc(query)) return [...terms]
  const { field = 'both', exact = false, caseSensitive = false } = options
  return terms.filter((t) => {
    const match = (value: string, locale: string) => {
      const a = caseSensitive ? nfc(value) : fold(value, locale)
      const b = caseSensitive ? nfc(query) : fold(query, locale)
      return exact ? a === b : a.includes(b)
    }
    return (
      (field !== 'target' && match(t.source, t.sourceLocale)) ||
      (field !== 'source' && match(t.target, t.targetLocale))
    )
  })
}
/**
 * Exact duplicate = same scope, pair, partOfSpeech (null-safe) and canonical source/target/notes.
 * Homographs with distinct non-null partOfSpeech coexist without false duplicate or blank-note conflicts.
 * Legacy unclassified (null) entries still trigger overlap checks for safety.
 */
export function checkConflict(
  terms: readonly Term[],
  candidate: Term,
): { duplicates: Term[]; conflicts: Term[] } {
  const duplicates: Term[] = [],
    conflicts: Term[] = []
  const cPos = normPos(candidate.partOfSpeech)
  for (const t of terms) {
    if (!active(t) || t.id === candidate.id || !pair(t, candidate)) continue
    if (t.productId !== candidate.productId && t.productId !== null && candidate.productId !== null)
      continue
    const tPos = normPos(t.partOfSpeech)
    const samePos = tPos === cPos
    const posOverlap = samePos || tPos === null || cPos === null
    if (
      samePos &&
      t.productId === candidate.productId &&
      nfc(t.source) === nfc(candidate.source) &&
      nfc(t.target) === nfc(candidate.target) &&
      nfc(t.notes) === nfc(candidate.notes)
    ) {
      duplicates.push(t)
    } else if (posOverlap && fold(t.source, t.sourceLocale) === fold(candidate.source, candidate.sourceLocale)) {
      conflicts.push(t)
    }
  }
  return { duplicates, conflicts }
}

export function validField(value: string, limit = 16000) {
  return (
    value.length <= 2 * limit &&
    (value.length <= limit || Array.from(value).length <= limit) &&
    !/[\p{Cs}\uFFFE\uFFFF]|\p{Cc}/u.test(value.replace(/[\t\n\r]/g, ''))
  )
}

export function assess(terms: readonly Term[], term: Term) {
  const { duplicates, conflicts } = checkConflict(terms, term)
  const alternatives = conflicts.filter(
    (t) => nfc(t.target) !== nfc(term.target) || nfc(t.notes) !== nfc(term.notes),
  )
  const needsNote = !term.notes.trim() && alternatives.some((t) => !t.notes.trim())
  return { duplicates, alternatives, needsNote }
}

export function exportTerms(terms: readonly Term[], scope: Scope) {
  const order = new Intl.Collator(scope.sourceLocale)
  return filterTerms(terms, scope).sort(
    (a, b) => order.compare(a.source, b.source) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}
