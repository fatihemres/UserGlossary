import { checkConflict, type Scope, type Term } from './glossary'
import { productName, type Snapshot } from './model'
import { headers, type Grid } from '../formats/common'

export function mapping(grid: Grid) {
  return headers.map((h, i) => {
    const pos = grid.columns.findIndex((c) => c.trim().toLowerCase() === h.toLowerCase())
    return pos < 0 && grid.columns[0] === 'Column 1' && i < Math.min(4, grid.columns.length) ? i : pos
  })
}
export function preview(grid: Grid, map: number[], data: Snapshot, scope: Scope) {
  const account = data.accounts.find((a) => a.id === scope.accountId)!
  return grid.rows.map((r, i) => {
    const [source, target, label, notes, name, src, dst] = map.map((k) => r[k] ?? '')
    const productId = !label.trim()
      ? scope.productId
      : label === 'General'
        ? null
        : data.products.find((p) => p.name === label)?.id
    const term = { ...scope, id: 'new-' + i, source, target, productId: productId ?? null, notes }
    let error = ''
    if (!source.trim() || !target.trim()) error = 'Source and target required'
    else if (
      r.some((v) => v.length > 16000 || /\p{Cc}/u.test(v.replace(/[\n\r\t]/g, '')) || /\p{Cs}/u.test(v))
    )
      error = 'Invalid control character or field over 16,000 characters'
    else if (
      (map[4] >= 0 && name !== account.name) ||
      (map[5] >= 0 && src !== scope.sourceLocale) ||
      (map[6] >= 0 && dst !== scope.targetLocale)
    )
      error = 'Account or locale mismatch'
    else if (productId === undefined || (scope.productId && productId && productId !== scope.productId))
      error = 'Unknown or out-of-scope product: ' + label
    else if (grid.fixed && !label.trim()) error = 'Missing scope'
    return { term, error }
  })
}
export type Candidate = { term: Term; error: string }
export function review(candidates: Candidate[], data: Snapshot, creating = true) {
  const index = new Map<string, Term[]>()
  function bucket(t: Term) {
    const key = t.source.trim().normalize().toLocaleLowerCase(t.sourceLocale)
    if (!index.has(key)) index.set(key, [])
    return index.get(key)!
  }
  for (const t of data.entries) bucket(t).push(t)
  // Match batch creation order without moving the user's preview rows.
  const order = candidates.map((_, i) => i)
  const hasNotes = (i: number) => Number(!!candidates[i].term.notes.trim())
  if (creating) order.sort((a, b) => hasNotes(a) - hasNotes(b))
  const results: (Candidate & { warning: string })[] = []
  for (const i of order) results[i] = validate(candidates[i])
  return results

  function validate({ term, error }: Candidate) {
    if (error) return { term, error, warning: '' }
    const rows = bucket(term)
    const { duplicates, conflicts } = checkConflict(rows, term)
    const others = conflicts.filter(
      (c) =>
        c.target.trim().normalize() !== term.target.trim().normalize() ||
        c.notes.trim().normalize() !== term.notes.trim().normalize(),
    )
    if (duplicates.length) error = 'Duplicate in this scope'
    else if (others.length && !term.notes.trim()) error = 'Add a note for this alternative'
    const warning = others.length
      ? 'Review ' +
        others.length +
        ' alternative(s), including ' +
        productName(data.products, others[0].productId) +
        ' · ' +
        others[0].target +
        ' · ' +
        others[0].notes
      : ''
    if (!error) rows.push(term)
    return { term, error, warning }
  }
}
