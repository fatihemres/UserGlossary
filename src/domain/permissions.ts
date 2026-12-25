import type {
  Entry,
  GlobalCatalogPermissionKey,
  MemberGrant,
  MemberProfile,
  MemberRole,
  PermissionKey,
  PermissionMap,
  ScopePermissionKey,
  ScopePermissionMap,
} from './model'

export const ROLE_LABELS: Record<MemberRole, string> = {
  admin: 'Admin',
  project_manager: 'PM',
  translator: 'Translator',
}

export const ROLE_FULL_LABELS: Record<MemberRole, string> = {
  admin: 'Administrator',
  project_manager: 'Project Manager',
  translator: 'Translator',
}

export const TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS: Readonly<Record<ScopePermissionKey, boolean>> = {
  viewGlossary: true,
  createUserEntry: true,
  editOwnEntry: true,
  editOtherEntry: false,
  createCustomerEntry: false,
  editCustomerEntry: false,
  softDeleteOwnEntry: false,
  softDeleteOtherEntry: false,
  importUserGlossary: false,
  importCustomerGlossary: false,
  mergeCustomerGlossary: false,
  exportGlossary: true,
  restoreArchivedEntry: false,
  manageProducts: false,
  manageLanguagePairs: false,
}

export const PM_DEFAULT_PERMISSIONS: Readonly<Record<PermissionKey, boolean>> = {
  viewGlossary: true,
  createUserEntry: true,
  editOwnEntry: true,
  editOtherEntry: true,
  createCustomerEntry: true,
  editCustomerEntry: true,
  softDeleteOwnEntry: true,
  softDeleteOtherEntry: true,
  importUserGlossary: true,
  importCustomerGlossary: true,
  mergeCustomerGlossary: true,
  exportGlossary: true,
  restoreArchivedEntry: true,
  manageAccounts: true,
  manageProducts: true,
  manageCategories: true,
  manageLanguagePairs: true,
}

export const SCOPE_PERMISSION_GROUPS: readonly {
  group: string
  items: readonly { key: ScopePermissionKey; label: string; shortLabel: string }[]
}[] = [
  {
    group: 'Access & export',
    items: [
      { key: 'viewGlossary', label: 'View glossary', shortLabel: 'View' },
      { key: 'exportGlossary', label: 'Export glossary', shortLabel: 'Export' },
    ],
  },
  {
    group: 'User Glossary',
    items: [
      { key: 'createUserEntry', label: 'Create User Glossary entries', shortLabel: 'Create User' },
      { key: 'editOwnEntry', label: 'Edit own entries', shortLabel: 'Edit own' },
      { key: 'editOtherEntry', label: "Edit other users' entries", shortLabel: 'Edit others' },
    ],
  },
  {
    group: 'Customer Glossary',
    items: [
      {
        key: 'createCustomerEntry',
        label: 'Create Customer Glossary entries',
        shortLabel: 'Create Customer',
      },
      {
        key: 'editCustomerEntry',
        label: 'Edit Customer Glossary entries',
        shortLabel: 'Edit Customer',
      },
    ],
  },
  {
    group: 'Soft deletion & recovery',
    items: [
      {
        key: 'softDeleteOwnEntry',
        label: 'Soft-delete own entries (archive)',
        shortLabel: 'Soft-delete own',
      },
      {
        key: 'softDeleteOtherEntry',
        label: "Soft-delete other users' or Customer entries (archive)",
        shortLabel: 'Soft-delete others',
      },
      {
        key: 'restoreArchivedEntry',
        label: 'Inspect & restore archived entries',
        shortLabel: 'Restore archived',
      },
    ],
  },
  {
    group: 'Import & merge',
    items: [
      {
        key: 'importUserGlossary',
        label: 'Import User Glossary files',
        shortLabel: 'Import User',
      },
      {
        key: 'importCustomerGlossary',
        label: 'Import Customer Glossary (add new)',
        shortLabel: 'Import Customer',
      },
      {
        key: 'mergeCustomerGlossary',
        label: 'Update/merge Customer Glossary imports',
        shortLabel: 'Merge Customer',
      },
    ],
  },
  {
    group: 'Scoped catalog',
    items: [
      {
        key: 'manageProducts',
        label: 'Manage products in this account (All-products scope)',
        shortLabel: 'Manage products',
      },
      {
        key: 'manageLanguagePairs',
        label: 'Add language pairs in this scope',
        shortLabel: 'Manage pairs',
      },
    ],
  },
] as const

export const GLOBAL_CATALOG_PERMISSION_ITEMS: readonly {
  key: GlobalCatalogPermissionKey
  label: string
  shortLabel: string
}[] = [
  {
    key: 'manageAccounts',
    label: 'Manage accounts (global — create, edit, archive, restore)',
    shortLabel: 'Manage accounts',
  },
  {
    key: 'manageProducts',
    label: 'Manage products across authorized accounts',
    shortLabel: 'Manage products',
  },
  {
    key: 'manageCategories',
    label: 'Manage shared categories (global — create, rename, archive, restore)',
    shortLabel: 'Manage categories',
  },
  {
    key: 'manageLanguagePairs',
    label: 'Add language pairs across authorized scopes',
    shortLabel: 'Manage pairs',
  },
] as const

const SHORT_LABEL_BY_KEY = new Map<PermissionKey, string>([
  ...SCOPE_PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.key, i.shortLabel] as const)),
  ...GLOBAL_CATALOG_PERMISSION_ITEMS.map((i) => [i.key, i.shortLabel] as const),
])

export function isAdmin(profile?: MemberProfile | null): boolean {
  return profile?.role === 'admin'
}

export function effectiveGrantPermission(
  permissions: ScopePermissionMap | undefined,
  key: ScopePermissionKey,
): boolean {
  if (permissions && typeof permissions[key] === 'boolean') return permissions[key]!
  return TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS[key]
}

export function effectiveGrantMap(
  permissions?: ScopePermissionMap,
): Record<ScopePermissionKey, boolean> {
  const out = { ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS }
  if (permissions) {
    for (const k of Object.keys(out) as ScopePermissionKey[]) {
      if (typeof permissions[k] === 'boolean') out[k] = permissions[k]!
    }
  }
  return out
}

/**
 * Normalize a scope permission map to minimal diff against Translator defaults
 * (keeping default grants concise while preserving explicit overrides).
 */
export function compactScopePermissions(
  map: Record<ScopePermissionKey, boolean>,
): ScopePermissionMap {
  const diff: ScopePermissionMap = {}
  for (const k of Object.keys(TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS) as ScopePermissionKey[]) {
    if (map[k] !== TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS[k]) diff[k] = map[k]
  }
  return diff
}

/**
 * Mirrors glossary_private.has_global_permission(p_perm).
 */
export function hasGlobalPermission(
  profile: MemberProfile | null | undefined,
  perm: PermissionKey,
): boolean {
  if (!profile) return false
  if (profile.role === 'admin') return true
  const ov = profile.permissionOverrides
  if (profile.role === 'project_manager') {
    return typeof ov?.[perm] === 'boolean' ? ov[perm]! : true
  }
  if (
    perm === 'manageAccounts' ||
    perm === 'manageProducts' ||
    perm === 'manageCategories' ||
    perm === 'manageLanguagePairs'
  ) {
    return typeof ov?.[perm] === 'boolean' ? ov[perm]! : false
  }
  return false
}

/**
 * Mirrors glossary_private.has_scope_permission(p_perm, acct, prod, src, dst, mode).
 * Overlapping grants combine by deterministic union (any matching grant allows).
 * Product-specific write grants never expand to account-wide All (productId === null).
 */
export function hasScopePermission(
  profile: MemberProfile | null | undefined,
  perm: ScopePermissionKey,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  mode: 'read' | 'write' = 'write',
): boolean {
  if (!profile) return false
  if (profile.role === 'admin') return true
  if (profile.role === 'project_manager') {
    if (hasGlobalPermission(profile, 'viewGlossary') && hasGlobalPermission(profile, perm)) {
      return true
    }
  }
  if (!accountId) return false
  return profile.grants.some((g) => {
    if (g.accountId !== accountId) return false
    if (mode === 'read') {
      if (productId !== null && g.productId !== null && g.productId !== productId) return false
    } else {
      if (g.productId !== null && (productId === null || g.productId !== productId)) return false
    }
    if (
      g.sourceLocale !== null &&
      (g.sourceLocale !== sourceLocale || g.targetLocale !== targetLocale)
    ) {
      return false
    }
    return (
      effectiveGrantPermission(g.permissions, 'viewGlossary') &&
      effectiveGrantPermission(g.permissions, perm)
    )
  })
}

export function canManageAccounts(profile?: MemberProfile | null): boolean {
  return hasGlobalPermission(profile, 'manageAccounts')
}

export function canManageCategories(profile?: MemberProfile | null): boolean {
  return hasGlobalPermission(profile, 'manageCategories')
}

export function canManageProducts(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
): boolean {
  if (!profile || !accountId) return false
  if (profile.role === 'admin') return true
  if (profile.role === 'project_manager' && hasGlobalPermission(profile, 'manageProducts')) {
    return true
  }
  if (
    profile.role === 'translator' &&
    hasGlobalPermission(profile, 'manageProducts') &&
    profile.grants.some(
      (g) => g.accountId === accountId && effectiveGrantPermission(g.permissions, 'viewGlossary'),
    )
  ) {
    return true
  }
  return profile.grants.some(
    (g) =>
      g.accountId === accountId &&
      g.productId === null &&
      effectiveGrantPermission(g.permissions, 'viewGlossary') &&
      effectiveGrantPermission(g.permissions, 'manageProducts'),
  )
}

export function canManageLanguagePairs(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale?: string,
  targetLocale?: string,
): boolean {
  if (!profile || !accountId) return false
  if (profile.role === 'admin') return true
  if (hasGlobalPermission(profile, 'manageLanguagePairs')) {
    if (profile.role === 'project_manager') return true
    return profile.grants.some(
      (g) =>
        g.accountId === accountId &&
        (productId === null || g.productId === null || g.productId === productId) &&
        effectiveGrantPermission(g.permissions, 'viewGlossary'),
    )
  }
  return profile.grants.some(
    (g) =>
      g.accountId === accountId &&
      (g.productId === null || (productId !== null && g.productId === productId)) &&
      (!sourceLocale ||
        !targetLocale ||
        g.sourceLocale === null ||
        (g.sourceLocale === sourceLocale && g.targetLocale === targetLocale)) &&
      effectiveGrantPermission(g.permissions, 'viewGlossary') &&
      effectiveGrantPermission(g.permissions, 'manageLanguagePairs'),
  )
}

export function canManageCatalog(profile?: MemberProfile | null): boolean {
  return (
    canManageAccounts(profile) ||
    canManageCategories(profile) ||
    hasGlobalPermission(profile, 'manageProducts')
  )
}

export function canWriteCustomerGlossary(
  profile: MemberProfile | null | undefined,
  accountId?: string | null,
  productId?: string | null,
  sourceLocale?: string,
  targetLocale?: string,
): boolean {
  if (!profile) return false
  if (profile.role === 'admin') return true
  if (accountId && sourceLocale && targetLocale) {
    return (
      hasScopePermission(
        profile,
        'createCustomerEntry',
        accountId,
        productId ?? null,
        sourceLocale,
        targetLocale,
        'write',
      ) ||
      hasScopePermission(
        profile,
        'importCustomerGlossary',
        accountId,
        productId ?? null,
        sourceLocale,
        targetLocale,
        'write',
      ) ||
      hasScopePermission(
        profile,
        'mergeCustomerGlossary',
        accountId,
        productId ?? null,
        sourceLocale,
        targetLocale,
        'write',
      )
    )
  }
  return hasGlobalPermission(profile, 'createCustomerEntry')
}

export function canCreateCustomerInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
): boolean {
  return hasScopePermission(
    profile,
    'createCustomerEntry',
    accountId,
    productId,
    sourceLocale,
    targetLocale,
    'write',
  )
}

export function canCreateUserInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
): boolean {
  return hasScopePermission(
    profile,
    'createUserEntry',
    accountId,
    productId,
    sourceLocale,
    targetLocale,
    'write',
  )
}

export function canCreateTermInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
): boolean {
  return (
    canCreateUserInScope(profile, accountId, productId, sourceLocale, targetLocale) ||
    canCreateCustomerInScope(profile, accountId, productId, sourceLocale, targetLocale)
  )
}

export function canImportUserInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  if (
    hasScopePermission(
      profile,
      'importUserGlossary',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'write',
    )
  ) {
    return true
  }
  if (productId === null && products) {
    return products.some((p) =>
      hasScopePermission(
        profile,
        'importUserGlossary',
        accountId,
        p.id,
        sourceLocale,
        targetLocale,
        'write',
      ),
    )
  }
  return false
}

export function canImportCustomerInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  if (
    hasScopePermission(
      profile,
      'importCustomerGlossary',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'write',
    )
  ) {
    return true
  }
  if (productId === null && products) {
    return products.some((p) =>
      hasScopePermission(
        profile,
        'importCustomerGlossary',
        accountId,
        p.id,
        sourceLocale,
        targetLocale,
        'write',
      ),
    )
  }
  return false
}

export function canMergeCustomerInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  if (
    hasScopePermission(
      profile,
      'mergeCustomerGlossary',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'write',
    )
  ) {
    return true
  }
  if (productId === null && products) {
    return products.some((p) =>
      hasScopePermission(
        profile,
        'mergeCustomerGlossary',
        accountId,
        p.id,
        sourceLocale,
        targetLocale,
        'write',
      ),
    )
  }
  return false
}

export function canImportAnythingInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  return (
    canImportUserInScope(profile, accountId, productId, sourceLocale, targetLocale, products) ||
    canImportCustomerInScope(profile, accountId, productId, sourceLocale, targetLocale, products) ||
    canMergeCustomerInScope(profile, accountId, productId, sourceLocale, targetLocale, products)
  )
}

export function canExportInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  if (
    hasScopePermission(
      profile,
      'exportGlossary',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'read',
    )
  ) {
    return true
  }
  if (productId === null && products) {
    return products.some((p) =>
      hasScopePermission(
        profile,
        'exportGlossary',
        accountId,
        p.id,
        sourceLocale,
        targetLocale,
        'read',
      ),
    )
  }
  return false
}

export function canRestoreInScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
  products?: readonly { id: string }[],
): boolean {
  if (
    hasScopePermission(
      profile,
      'restoreArchivedEntry',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'read',
    )
  ) {
    return true
  }
  if (productId === null && products) {
    return products.some((p) =>
      hasScopePermission(
        profile,
        'restoreArchivedEntry',
        accountId,
        p.id,
        sourceLocale,
        targetLocale,
        'read',
      ),
    )
  }
  return false
}

/**
 * Determine which products (and whether account-wide All) a user can write to
 * inside a specific account and language pair for a given write permission (or any term create).
 */
export function writableProductScope(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  sourceLocale: string,
  targetLocale: string,
  perm?: ScopePermissionKey,
): { allowAll: boolean; allowedProductIds: Set<string> | null } {
  if (!profile || !accountId) return { allowAll: false, allowedProductIds: new Set() }
  const permsToCheck: ScopePermissionKey[] = perm ? [perm] : ['createUserEntry', 'createCustomerEntry']
  if (profile.role === 'admin') return { allowAll: true, allowedProductIds: null }
  if (
    profile.role === 'project_manager' &&
    hasGlobalPermission(profile, 'viewGlossary') &&
    permsToCheck.some((p) => hasGlobalPermission(profile, p))
  ) {
    return { allowAll: true, allowedProductIds: null }
  }
  const allowed = new Set<string>()
  let allowAll = false
  for (const g of profile.grants) {
    if (g.accountId !== accountId) continue
    if (
      g.sourceLocale !== null &&
      (g.sourceLocale !== sourceLocale || g.targetLocale !== targetLocale)
    ) {
      continue
    }
    if (!effectiveGrantPermission(g.permissions, 'viewGlossary')) continue
    if (!permsToCheck.some((p) => effectiveGrantPermission(g.permissions, p))) continue
    if (g.productId === null) {
      allowAll = true
    } else {
      allowed.add(g.productId)
    }
  }
  return { allowAll, allowedProductIds: allowAll ? null : allowed }
}

/**
 * Mirrors glossary_private.apply_change_v3 edit rules.
 */
export function canEditEntry(
  profile: MemberProfile | null | undefined,
  entry: Entry,
): boolean {
  if (!profile) return false
  if (profile.role === 'admin') return true
  if (entry.provenance === 'customer_glossary') {
    return hasScopePermission(
      profile,
      'editCustomerEntry',
      entry.accountId,
      entry.productId,
      entry.sourceLocale,
      entry.targetLocale,
      'write',
    )
  }
  if (entry.createdBy === profile.userId && entry.provenance === 'user_contribution') {
    return (
      hasScopePermission(
        profile,
        'editOwnEntry',
        entry.accountId,
        entry.productId,
        entry.sourceLocale,
        entry.targetLocale,
        'write',
      ) ||
      hasScopePermission(
        profile,
        'editOtherEntry',
        entry.accountId,
        entry.productId,
        entry.sourceLocale,
        entry.targetLocale,
        'write',
      )
    )
  }
  return hasScopePermission(
    profile,
    'editOtherEntry',
    entry.accountId,
    entry.productId,
    entry.sourceLocale,
    entry.targetLocale,
    'write',
  )
}

/**
 * Mirrors glossary_private.apply_change_v3 soft-delete (archive) rules.
 */
export function canSoftDeleteEntry(
  profile: MemberProfile | null | undefined,
  entry: Entry,
): boolean {
  if (!profile) return false
  if (profile.role === 'admin') return true
  if (entry.createdBy === profile.userId && entry.provenance === 'user_contribution') {
    return (
      hasScopePermission(
        profile,
        'softDeleteOwnEntry',
        entry.accountId,
        entry.productId,
        entry.sourceLocale,
        entry.targetLocale,
        'write',
      ) ||
      hasScopePermission(
        profile,
        'softDeleteOtherEntry',
        entry.accountId,
        entry.productId,
        entry.sourceLocale,
        entry.targetLocale,
        'write',
      )
    )
  }
  return hasScopePermission(
    profile,
    'softDeleteOtherEntry',
    entry.accountId,
    entry.productId,
    entry.sourceLocale,
    entry.targetLocale,
    'write',
  )
}

export function canPromoteEntryToCustomer(
  profile: MemberProfile | null | undefined,
  accountId: string | null,
  productId: string | null,
  sourceLocale: string,
  targetLocale: string,
): boolean {
  return (
    hasScopePermission(
      profile,
      'createCustomerEntry',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'write',
    ) &&
    hasScopePermission(
      profile,
      'editCustomerEntry',
      accountId,
      productId,
      sourceLocale,
      targetLocale,
      'write',
    )
  )
}

const utf8Encoder = new TextEncoder()
export const PASSWORD_MIN_CODE_POINTS = 6
export const PASSWORD_MAX_UTF8_BYTES = 72

/**
 * Simplified V2.1 password policy aligned with verified Supabase GoTrue limits:
 * - Minimum 6 Unicode code points (matches GoTrue utf8.RuneCountInString).
 * - Maximum 72 UTF-8 bytes (matches GoTrue / bcrypt hard byte limit).
 * - No mandatory character-class requirements (uppercase/lowercase/digit/symbol).
 * Auto-generated temporary passwords remain strong via generateTemporaryPassword().
 */
export function validatePasswordStrength(password: string): string | null {
  if (!password) return 'Password is required.'
  if (Array.from(password).length < PASSWORD_MIN_CODE_POINTS)
    return 'Password must be at least 6 characters.'
  if (utf8Encoder.encode(password).length > PASSWORD_MAX_UTF8_BYTES)
    return 'Password must be 72 UTF-8 bytes or fewer (up to 72 ASCII characters; fewer for multi-byte characters).'
  return null
}

/**
 * Cryptographically random temporary password meeting all strength rules (16 chars).
 */
export function generateTemporaryPassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const digits = '23456789'
  const symbols = '!@#$%&*-_+='
  const all = upper + lower + digits + symbols
  const pick = (pool: string) => {
    const arr = new Uint32Array(1)
    crypto.getRandomValues(arr)
    return pool[arr[0] % pool.length]
  }
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)]
  while (chars.length < Math.max(12, length)) chars.push(pick(all))
  for (let i = chars.length - 1; i > 0; i--) {
    const arr = new Uint32Array(1)
    crypto.getRandomValues(arr)
    const j = arr[0] % (i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

export function summarizeGrantPermissions(permissions?: ScopePermissionMap): string[] {
  const effective = effectiveGrantMap(permissions)
  const diffs: string[] = []
  for (const k of Object.keys(TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS) as ScopePermissionKey[]) {
    if (effective[k] !== TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS[k]) {
      const label = SHORT_LABEL_BY_KEY.get(k) ?? k
      diffs.push(effective[k] ? `+${label}` : `-${label}`)
    }
  }
  return diffs.length > 0 ? diffs : ['Default Translator permissions']
}

export function describeGrants(
  role: MemberRole,
  grants: readonly MemberGrant[],
  accountNames: ReadonlyMap<string, string>,
  productNames: ReadonlyMap<string, string>,
  permissionOverrides?: PermissionMap,
): string {
  if (role === 'admin') return 'Global access, user management, permissions & permanent deletion'
  if (role === 'project_manager') {
    const restricted = Object.entries(permissionOverrides ?? {})
      .filter(([, v]) => v === false)
      .map(([k]) => `-${SHORT_LABEL_BY_KEY.get(k as PermissionKey) ?? k}`)
    const base =
      restricted.length > 0
        ? `PM (customized: ${restricted.slice(0, 3).join(', ')}${restricted.length > 3 ? ` +${restricted.length - 3}` : ''})`
        : 'Global glossary & catalog access'
    return grants.length > 0 ? `${base} · ${grants.length} scope override(s)` : base
  }
  const globalExtras = Object.entries(permissionOverrides ?? {})
    .filter(([, v]) => v === true)
    .map(([k]) => `+${SHORT_LABEL_BY_KEY.get(k as PermissionKey) ?? k}`)
  if (grants.length === 0) {
    return globalExtras.length > 0
      ? `No scopes assigned · Global: ${globalExtras.join(', ')}`
      : 'No scopes assigned'
  }
  const parts = grants.slice(0, 2).map((g) => {
    const acct = accountNames.get(g.accountId) ?? 'Account'
    const prod = g.productId ? (productNames.get(g.productId) ?? 'Product') : 'All'
    const pair = g.sourceLocale && g.targetLocale ? `${g.sourceLocale}→${g.targetLocale}` : 'Any pair'
    const customTags = summarizeGrantPermissions(g.permissions)
    const suffix =
      customTags[0] === 'Default Translator permissions'
        ? ''
        : ` [${customTags.slice(0, 2).join(', ')}${customTags.length > 2 ? '…' : ''}]`
    return `${acct} › ${prod} (${pair})${suffix}`
  })
  const scopeText =
    grants.length > 2 ? `${parts.join('; ')} +${grants.length - 2} more` : parts.join('; ')
  return globalExtras.length > 0
    ? `${scopeText} · Global: ${globalExtras.join(', ')}`
    : scopeText
}
