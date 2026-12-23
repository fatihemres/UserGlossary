import type { PartOfSpeech, Scope, Term } from './glossary'

export const DEFAULT_CATEGORY_ID = '00000000-0000-4000-8000-000000000001'

export type MemberRole = 'admin' | 'project_manager' | 'translator'

export type ScopePermissionKey =
  | 'viewGlossary'
  | 'createUserEntry'
  | 'editOwnEntry'
  | 'editOtherEntry'
  | 'createCustomerEntry'
  | 'editCustomerEntry'
  | 'softDeleteOwnEntry'
  | 'softDeleteOtherEntry'
  | 'importUserGlossary'
  | 'importCustomerGlossary'
  | 'mergeCustomerGlossary'
  | 'exportGlossary'
  | 'restoreArchivedEntry'
  | 'manageProducts'
  | 'manageLanguagePairs'

export type GlobalCatalogPermissionKey =
  | 'manageAccounts'
  | 'manageProducts'
  | 'manageCategories'
  | 'manageLanguagePairs'

export type PermissionKey = ScopePermissionKey | GlobalCatalogPermissionKey
export type PermissionMap = Partial<Record<PermissionKey, boolean>>
export type ScopePermissionMap = Partial<Record<ScopePermissionKey, boolean>>

export type MemberGrant = {
  id?: string
  accountId: string
  productId: string | null
  sourceLocale: string | null
  targetLocale: string | null
  permissions?: ScopePermissionMap
}
export type MemberProfile = {
  userId: string
  displayName: string
  role: MemberRole
  mustChangePassword: boolean
  permissionOverrides?: PermissionMap
  grants: MemberGrant[]
}
export type AdminUserRecord = {
  userId: string
  email: string
  displayName: string
  role: MemberRole
  active: boolean
  mustChangePassword: boolean
  suspendedAt: string | null
  createdAt: string
  updatedAt: string
  lastSignInAt: string | null
  permissionOverrides?: PermissionMap
  grants: MemberGrant[]
}
export type AdminAuditRecord = {
  id: string
  action: string
  actorId?: string
  actorName: string
  actorRole?: MemberRole | null
  targetUserId?: string | null
  targetName: string | null
  details: Record<string, unknown>
  createdAt: string
}
export type TerminologyAuditAction =
  | 'create'
  | 'edit'
  | 'archive'
  | 'restore'
  | 'permanent_delete'
export type TerminologyOperationSource =
  | 'single'
  | 'import'
  | 'merge_customer'
  | 'bulk_move'
  | 'bulk_archive'
  | 'bulk_restore'
  | 'category_reassign'
export type TerminologyAuditRecord = {
  kind?: 'entry'
  id: string
  entryId: string
  action: TerminologyAuditAction
  operationSource?: TerminologyOperationSource
  batchId?: string | null
  createdAt: string
  actorId: string
  actorName: string
  actorRole: MemberRole | null
  accountId: string
  accountName: string
  productId: string | null
  productName: string
  sourceLocale: string
  targetLocale: string
  source: string
  target: string
  beforeSnapshot: Record<string, unknown> | null
  afterSnapshot: Record<string, unknown> | null
  currentState: 'active' | 'archived' | 'deleted'
  currentRevision: number | null
}
export type TerminologyAuditBatchSummary = {
  kind: 'batch'
  id: string
  batchId: string
  operationSource: TerminologyOperationSource
  entryCount: number
  actionCounts: Partial<Record<TerminologyAuditAction, number>>
  createdAt: string
  actorId: string
  actorName: string
  actorRole: MemberRole | null
  accountId: string
  accountName: string
  productName: string
  sourceLocale: string
  targetLocale: string
  sampleSources: string[]
}
export type TerminologyAuditPageItem =
  | (TerminologyAuditRecord & { kind: 'entry' })
  | TerminologyAuditBatchSummary
export type PaginatedResult<T> = {
  items: T[]
  totalCount: number
  page: number
  pageSize: number
  hasMore: boolean
}

export type Named = { id: string; name: string; notes: string; revision: number }
export type Category = Named & { isDefault: boolean }
export type ArchivedCategory = { id: string; name: string }
export type LanguagePair = {
  accountId: string
  productId: string | null
  sourceLocale: string
  targetLocale: string
}
export type Entry = Term & { revision: number }
export type Snapshot = {
  accounts: Named[]
  products: Named[]
  categories?: Category[]
  archivedCategories?: ArchivedCategory[]
  languagePairs?: LanguagePair[]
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
export type Kind = 'account' | 'product' | 'category' | 'language_pair' | 'term'
export type Action = 'create' | 'edit' | 'archive' | 'restore' | 'permanent_delete'

export const RECOMMENDED_LANGUAGE_PAIRS: readonly {
  sourceLocale: string
  targetLocale: string
}[] = [
  { sourceLocale: 'en-US', targetLocale: 'tr-TR' },
  { sourceLocale: 'en-US', targetLocale: 'ar-SA' },
  { sourceLocale: 'en-US', targetLocale: 'el-GR' },
  { sourceLocale: 'en-US', targetLocale: 'de-DE' },
] as const

export type AvailableLanguagePair = {
  key: string
  sourceLocale: string
  targetLocale: string
  hasProductSpecific: boolean
  hasAccountWide: boolean
}

export function languagePairKey(sourceLocale: string, targetLocale: string) {
  return `${sourceLocale}->${targetLocale}`
}

/**
 * Compute distinct language pairs available under the selected Account > Product
 * hierarchy without duplicating accounts or products.
 * - Product = All (null): union of all pairs across the account.
 * - Specific Product P: union of pairs on P plus account-wide (All) pairs.
 */
export function availableLanguagePairs(
  pairs: readonly LanguagePair[] | undefined,
  accountId: string | null,
  productId: string | null,
): AvailableLanguagePair[] {
  if (!accountId || !pairs?.length) return []
  const byKey = new Map<string, AvailableLanguagePair>()
  for (const p of pairs) {
    if (p.accountId !== accountId) continue
    if (productId !== null && p.productId !== null && p.productId !== productId) continue
    const key = languagePairKey(p.sourceLocale, p.targetLocale)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        key,
        sourceLocale: p.sourceLocale,
        targetLocale: p.targetLocale,
        hasProductSpecific: p.productId !== null,
        hasAccountWide: p.productId === null,
      })
    } else {
      if (p.productId !== null) existing.hasProductSpecific = true
      if (p.productId === null) existing.hasAccountWide = true
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) =>
      a.sourceLocale.localeCompare(b.sourceLocale) ||
      a.targetLocale.localeCompare(b.targetLocale),
  )
}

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
