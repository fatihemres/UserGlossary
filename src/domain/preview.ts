import {
  assess,
  validExamples,
  validField,
  type Provenance,
  type Scope,
  type Term,
  type TermExample,
} from './glossary'
import { DEFAULT_CATEGORY_ID, productLabel, type Snapshot } from './model'
import {
  headers,
  parsePartOfSpeech,
  parseProvenance,
  type Grid,
} from '../formats/common'

export const PENDING_CATEGORY_PREFIX = 'pending-cat:'

export const FIELD_INDEX = {
  source: 0,
  target: 1,
  product: 2,
  category: 3,
  partOfSpeech: 4,
  provenance: 5,
  ex1Source: 6,
  ex1Target: 7,
  ex2Source: 8,
  ex2Target: 9,
  ex3Source: 10,
  ex3Target: 11,
  ex4Source: 12,
  ex4Target: 13,
  notes: 14,
  account: 15,
  sourceLocale: 16,
  targetLocale: 17,
} as const

const HEADER_ALIASES: Record<number, readonly string[]> = {
  [FIELD_INDEX.source]: ['source', 'source term', 'term', 'src'],
  [FIELD_INDEX.target]: ['target', 'target term', 'translation', 'tgt'],
  [FIELD_INDEX.product]: ['product', 'scope', 'project', 'project subset'],
  [FIELD_INDEX.category]: ['category', 'domain', 'subject', 'subject field'],
  [FIELD_INDEX.partOfSpeech]: ['part of speech', 'pos', 'grammar', 'grammatical category'],
  [FIELD_INDEX.provenance]: ['provenance', 'origin', 'source type', 'glossary type'],
  [FIELD_INDEX.ex1Source]: ['example 1 source', 'example 1 src', 'context source'],
  [FIELD_INDEX.ex1Target]: ['example 1 target', 'example 1 tgt', 'example', 'example 1', 'context'],
  [FIELD_INDEX.ex2Source]: ['example 2 source', 'example 2 src'],
  [FIELD_INDEX.ex2Target]: ['example 2 target', 'example 2 tgt', 'example 2'],
  [FIELD_INDEX.ex3Source]: ['example 3 source', 'example 3 src'],
  [FIELD_INDEX.ex3Target]: ['example 3 target', 'example 3 tgt', 'example 3'],
  [FIELD_INDEX.ex4Source]: ['example 4 source', 'example 4 src'],
  [FIELD_INDEX.ex4Target]: ['example 4 target', 'example 4 tgt', 'example 4'],
  [FIELD_INDEX.notes]: [
    'notes',
    'note',
    'comment',
    'comments',
    'description',
    'definition',
    'remark',
    'remarks',
  ],
  [FIELD_INDEX.account]: ['account', 'client', 'customer'],
  [FIELD_INDEX.sourceLocale]: ['source locale', 'source language', 'source lang'],
  [FIELD_INDEX.targetLocale]: ['target locale', 'target language', 'target lang'],
}

export function mapping(grid: Grid, scope?: Pick<Scope, 'sourceLocale' | 'targetLocale'>) {
  const normalizedCols = grid.columns.map((c) => c.trim().replace(/\s+/g, ' ').toLowerCase())
  const used = new Set<number>()
  const result = headers.map((h, i) => {
    const exact = normalizedCols.findIndex((c, idx) => !used.has(idx) && c === h.toLowerCase())
    if (exact >= 0) {
      used.add(exact)
      return exact
    }
    const aliases = HEADER_ALIASES[i] ?? []
    const aliasPos = normalizedCols.findIndex((c, idx) => !used.has(idx) && aliases.includes(c))
    if (aliasPos >= 0) {
      used.add(aliasPos)
      return aliasPos
    }
    if (scope && (i === FIELD_INDEX.source || i === FIELD_INDEX.target)) {
      const targetLoc = (i === FIELD_INDEX.source ? scope.sourceLocale : scope.targetLocale).toLowerCase()
      const langOnly = targetLoc.split('-')[0]
      const locPos = normalizedCols.findIndex(
        (c, idx) =>
          !used.has(idx) &&
          (c === targetLoc || c.replace(/_/g, '-') === targetLoc || c === langOnly),
      )
      if (locPos >= 0) {
        used.add(locPos)
        return locPos
      }
    }
    return -1
  })

  if (grid.columns[0] === 'Column 1') {
    if (result[FIELD_INDEX.source] < 0 && grid.columns.length >= 1) result[FIELD_INDEX.source] = 0
    if (result[FIELD_INDEX.target] < 0 && grid.columns.length >= 2) result[FIELD_INDEX.target] = 1
    if (grid.columns.length === 3) {
      result[FIELD_INDEX.notes] = 2
    } else if (grid.columns.length >= 4) {
      result[FIELD_INDEX.product] = 2
      result[FIELD_INDEX.notes] = 3
    }
  }
  return result
}

export function canonicalCategoryName(name: string) {
  return name.trim().normalize('NFC')
}

export function foldCategory(name: string) {
  return canonicalCategoryName(name).toLowerCase()
}

export type ImportFieldPresence = {
  category: boolean
  partOfSpeech: boolean
  provenance: boolean
  examples: boolean
  notes: boolean
}

export type PendingCategory = {
  key: string
  name: string
}

export type PreviewOptions = {
  allowNewCategories?: boolean
  defaultProvenance?: Provenance | null
  preserveFileProvenance?: boolean
}

export type Candidate = {
  term: Term
  error: string
  provided?: ImportFieldPresence
  pendingCategory?: PendingCategory | null
}

export function preview(
  grid: Grid,
  map: number[],
  data: Snapshot,
  scope: Scope,
  options?: PreviewOptions,
): Candidate[] {
  const account = data.accounts.find((a) => a.id === scope.accountId)!
  const activeCategories =
    data.categories && data.categories.length > 0
      ? data.categories
      : [{ id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 }]
  const categoryByFold = new Map(activeCategories.map((c) => [foldCategory(c.name), c.id]))
  const archivedByFold = new Map(
    (data.archivedCategories ?? []).map((c) => [foldCategory(c.name), c.name]),
  )

  const resolvedMap =
    map.length === 7
      ? [
          map[0],
          map[1],
          map[2],
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          -1,
          map[3],
          map[4],
          map[5],
          map[6],
        ]
      : Array.from({ length: headers.length }, (_, i) => map[i] ?? -1)

  const preserveFileProv = options?.preserveFileProvenance ?? true
  const hasDefaultProv = options !== undefined && Object.hasOwn(options, 'defaultProvenance')

  return grid.rows.map((r, i) => {
    const get = (idx: number) => (resolvedMap[idx] >= 0 ? (r[resolvedMap[idx]] ?? '') : '')
    const mappedValues = resolvedMap.filter((k) => k >= 0).map((k) => r[k] ?? '')

    const source = get(FIELD_INDEX.source)
    const target = get(FIELD_INDEX.target)
    const prodLabel = get(FIELD_INDEX.product)
    const catLabel = get(FIELD_INDEX.category)
    const posRaw = get(FIELD_INDEX.partOfSpeech)
    const provRaw = get(FIELD_INDEX.provenance)
    const notes = get(FIELD_INDEX.notes)
    const accountName = get(FIELD_INDEX.account)
    const srcLocale = get(FIELD_INDEX.sourceLocale)
    const dstLocale = get(FIELD_INDEX.targetLocale)

    const prodTrimmed = prodLabel.trim()
    const productId = !prodTrimmed
      ? scope.productId
      : prodTrimmed === 'All' || prodTrimmed === 'General'
        ? null
        : data.products.find((p) => p.name === prodTrimmed)?.id

    const catCanonical = canonicalCategoryName(catLabel)
    const catKey = foldCategory(catCanonical)
    let categoryId: string | undefined = DEFAULT_CATEGORY_ID
    let pendingCategory: PendingCategory | null = null
    let categoryError = ''
    if (catCanonical) {
      const existingActiveId = categoryByFold.get(catKey)
      if (existingActiveId) {
        categoryId = existingActiveId
      } else if (archivedByFold.has(catKey)) {
        categoryId = undefined
        categoryError = `Category "${archivedByFold.get(catKey)}" is archived. Restore it in Recycle bin first.`
      } else if (!validField(catCanonical, 100)) {
        categoryId = undefined
        categoryError = `Invalid category name (max 100 supported characters): "${catCanonical.slice(0, 40)}"`
      } else if (options?.allowNewCategories) {
        pendingCategory = { key: catKey, name: catCanonical }
        categoryId = PENDING_CATEGORY_PREFIX + catKey
      } else {
        categoryId = undefined
        categoryError = `Unknown or archived category: "${catCanonical}". Create or restore it in Categories first.`
      }
    }

    const parsedPos = parsePartOfSpeech(posRaw)
    const parsedProv = parseProvenance(provRaw)

    let resolvedProv: Provenance | null
    if (preserveFileProv && resolvedMap[FIELD_INDEX.provenance] >= 0) {
      if (parsedProv !== undefined && parsedProv !== null) resolvedProv = parsedProv
      else if (hasDefaultProv && !grid.fixed) resolvedProv = options?.defaultProvenance ?? null
      else resolvedProv = null
    } else if (hasDefaultProv) {
      resolvedProv = options?.defaultProvenance ?? null
    } else {
      resolvedProv = parsedProv ?? null
    }

    const examples: TermExample[] = []
    let exampleError = ''
    for (let k = 0; k < 4; k++) {
      const exSrc = get(FIELD_INDEX.ex1Source + k * 2)
      const exTgt = get(FIELD_INDEX.ex1Target + k * 2)
      if (!exSrc.trim() && !exTgt.trim()) continue
      if (exSrc.trim() && !exTgt.trim()) {
        exampleError = `Example ${k + 1} has source text without a target sentence.`
        break
      }
      if (!validField(exTgt, 4000) || (exSrc.trim() && !validField(exSrc, 4000))) {
        exampleError = `Example ${k + 1} exceeds 4,000 characters or contains unsupported characters.`
        break
      }
      examples.push(
        exSrc.trim()
          ? { mode: 'bilingual', source: exSrc, target: exTgt }
          : { mode: 'target_only', target: exTgt },
      )
    }

    const provided: ImportFieldPresence = {
      category: resolvedMap[FIELD_INDEX.category] >= 0 && catCanonical.length > 0,
      partOfSpeech: resolvedMap[FIELD_INDEX.partOfSpeech] >= 0 && posRaw.trim().length > 0,
      provenance: resolvedMap[FIELD_INDEX.provenance] >= 0 && provRaw.trim().length > 0,
      examples: examples.length > 0,
      notes: resolvedMap[FIELD_INDEX.notes] >= 0 && notes.trim().length > 0,
    }

    const term: Term = {
      ...scope,
      id: 'new-' + i,
      source,
      target,
      productId: productId ?? null,
      categoryId: categoryId ?? DEFAULT_CATEGORY_ID,
      partOfSpeech: parsedPos ?? null,
      provenance: resolvedProv,
      examples,
      notes,
    }

    const hasSource = source.trim().length > 0
    const hasTarget = target.trim().length > 0
    let error = ''
    if (!hasSource && !hasTarget) error = 'Source and target are required'
    else if (!hasSource) error = 'Source is required'
    else if (!hasTarget) error = 'Target is required'
    else if (mappedValues.some((v) => !validField(v)))
      error = 'Unsupported character or field over 16,000 characters'
    else if (
      (resolvedMap[FIELD_INDEX.account] >= 0 && accountName !== account.name) ||
      (resolvedMap[FIELD_INDEX.sourceLocale] >= 0 && srcLocale !== scope.sourceLocale) ||
      (resolvedMap[FIELD_INDEX.targetLocale] >= 0 && dstLocale !== scope.targetLocale)
    )
      error = 'Account or locale mismatch'
    else if (
      productId === undefined ||
      (scope.productId && productId && productId !== scope.productId)
    )
      error = 'Unknown or out-of-scope product: ' + prodLabel
    else if (grid.fixed && !prodTrimmed) error = 'Missing product'
    else if (categoryError) error = categoryError
    else if (parsedPos === undefined) error = `Unknown Part of Speech: "${posRaw.trim()}"`
    else if (parsedProv === undefined)
      error = `Invalid Provenance: "${provRaw.trim()}". Use "Customer Glossary" or "User Glossary".`
    else if (exampleError) error = exampleError
    else if (!validExamples(examples)) error = 'Invalid example sentences'

    return { term, error, provided, pendingCategory: error ? null : pendingCategory }
  })
}

export function review(candidates: Candidate[], data: Snapshot, creating = true) {
  const index = new Map<string, Term[]>()
  function bucket(t: Term) {
    const key = t.source.trim().normalize().toLocaleLowerCase(t.sourceLocale)
    if (!index.has(key)) index.set(key, [])
    return index.get(key)!
  }
  const replacing = new Set(creating ? [] : candidates.map(({ term }) => term.id))
  for (const t of data.entries) if (!replacing.has(t.id)) bucket(t).push(t)
  const order = candidates.map((_, i) => i)
  const hasNotes = (i: number) => Number(!!candidates[i].term.notes.trim())
  if (creating) order.sort((a, b) => hasNotes(a) - hasNotes(b))
  const results: (Candidate & { warning: string })[] = []
  for (const i of order) results[i] = validate(candidates[i])
  return results

  function validate(candidate: Candidate) {
    const { term } = candidate
    let { error } = candidate
    if (error) return { ...candidate, warning: '' }
    const rows = bucket(term)
    const { duplicates, alternatives: others, needsNote } = assess(rows, term)
    if (duplicates.length) error = 'Duplicate in this scope'
    else if (needsNote)
      error =
        'Two overlapping translations need context. Add a note to one or choose a different product.'
    const warning = others.length
      ? 'Contextual alternative (Review required): ' +
        others.length +
        ' overlapping translation(s) already exist for this source, including ' +
        productLabel(data.products, others[0].productId) +
        ' · ' +
        others[0].target +
        (others[0].notes ? ' · Note: ' + others[0].notes : ' · (no note)') +
        '. Confirm review below to keep both.'
      : ''
    if (!error) rows.push({ ...term, archivedAt: null })
    return { ...candidate, error, warning }
  }
}

export type ProposedCategory = {
  key: string
  name: string
  count: number
}

/**
 * Collect unique normalized proposed new categories strictly from valid,
 * committable rows (excluding invalid, skipped, ambiguous, or unchanged rows).
 */
export function collectProposedCategories(
  rows: readonly {
    committable: boolean
    categoryId?: string
    pendingCategory?: PendingCategory | null
  }[],
): ProposedCategory[] {
  const byKey = new Map<string, ProposedCategory>()
  for (const row of rows) {
    if (!row.committable || !row.pendingCategory) continue
    if (row.categoryId !== PENDING_CATEGORY_PREFIX + row.pendingCategory.key) continue
    const existing = byKey.get(row.pendingCategory.key)
    if (existing) existing.count++
    else byKey.set(row.pendingCategory.key, { ...row.pendingCategory, count: 1 })
  }
  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Replace pending category placeholders with real persisted category UUIDs
 * once approved new categories have been created or matched on the server.
 */
export function resolveCategoryId(
  categoryId: string | undefined,
  createdByFold: ReadonlyMap<string, string>,
): string {
  if (!categoryId) return DEFAULT_CATEGORY_ID
  if (!categoryId.startsWith(PENDING_CATEGORY_PREFIX)) return categoryId
  const key = categoryId.slice(PENDING_CATEGORY_PREFIX.length)
  return createdByFold.get(key) ?? DEFAULT_CATEGORY_ID
}
