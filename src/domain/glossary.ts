/** Pure domain starter; server must independently enforce write invariants. */
export type Term = {
  id: string; accountId: string; productId: string | null;
  sourceLocale: string; targetLocale: string; source: string; target: string;
  notes: string; archivedAt?: string | null;
};
export type Scope = { accountId: string; productId: string | null; sourceLocale: string; targetLocale: string };
export type SearchOptions = { field?: 'source' | 'target' | 'both'; exact?: boolean; caseSensitive?: boolean };
const nfc = (s: string) => s.normalize('NFC').trim();
const fold = (s: string, locale: string) => nfc(s).toLocaleLowerCase(locale);
const active = (t: Term) => !t.archivedAt;
const pair = (t: Term, s: Scope) => t.accountId === s.accountId && t.sourceLocale === s.sourceLocale && t.targetLocale === s.targetLocale;
/** null is the All view; null productId on a term is General scope. */
export function filterTerms(terms: readonly Term[], scope: Scope): Term[] {
  return terms.filter(t => active(t) && pair(t,scope) && (scope.productId === null || t.productId === null || t.productId === scope.productId));
}
export function searchTerms(terms: readonly Term[], query: string, options: SearchOptions = {}): Term[] {
  if (!nfc(query)) return [...terms];
  const {field = 'both', exact = false, caseSensitive = false} = options;
  return terms.filter(t => {
    const match = (value: string, locale: string) => {
      const a = caseSensitive ? nfc(value) : fold(value,locale);
      const b = caseSensitive ? nfc(query) : fold(query,locale);
      return exact ? a === b : a.includes(b);
    };
    return (field !== 'target' && match(t.source,t.sourceLocale)) || (field !== 'source' && match(t.target,t.targetLocale));
  });
}
/** Exact duplicate = same scope, pair and canonical source/target/notes. Conflicts include shared scope overlap. */
export function checkConflict(terms: readonly Term[], candidate: Term): {duplicates: Term[]; conflicts: Term[]} {
  const duplicates: Term[] = [], conflicts: Term[] = [];
  for (const t of terms) {
    if (!active(t) || t.id === candidate.id || !pair(t,candidate)) continue;
    if (t.productId !== candidate.productId && t.productId !== null && candidate.productId !== null) continue;
    if (t.productId === candidate.productId && nfc(t.source) === nfc(candidate.source) && nfc(t.target) === nfc(candidate.target) && nfc(t.notes) === nfc(candidate.notes)) {
      duplicates.push(t);
    } else if (fold(t.source,t.sourceLocale) === fold(candidate.source,candidate.sourceLocale)) {
      conflicts.push(t);
    }
  }
  return {duplicates,conflicts};
}

export function validField(value: string, limit = 16000) {
  return value.length <= 2 * limit && (value.length <= limit || Array.from(value).length <= limit) &&
    !/[\p{Cs}\uFFFE\uFFFF]|\p{Cc}/u.test(value.replace(/[\t\n\r]/g, ''))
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
