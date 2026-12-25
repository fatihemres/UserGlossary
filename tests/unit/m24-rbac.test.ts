import { describe, expect, it } from 'vitest'
import {
  canCreateCustomerInScope,
  canCreateTermInScope,
  canEditEntry,
  canExportInScope,
  canImportCustomerInScope,
  canManageAccounts,
  canManageCatalog,
  canManageProducts,
  canMergeCustomerInScope,
  canRestoreInScope,
  canSoftDeleteEntry,
  canWriteCustomerGlossary,
  describeGrants,
  generateTemporaryPassword,
  isAdmin,
  summarizeGrantPermissions,
  validatePasswordStrength,
  writableProductScope,
} from '../../src/domain/permissions'
import { describeLocale, filterLocaleOptions, localeDisplayLabel } from '../../src/domain/locales'
import { isAdminRoute, parseRoute, ROUTE_HASH } from '../../src/domain/routes'
import {
  buildTerminologyAuditDiffs,
  describeTerminologySnapshot,
} from '../../src/domain/auditDiff'
import { searchTerms } from '../../src/domain/glossary'
import { DEFAULT_CATEGORY_ID, type Entry, type MemberProfile } from '../../src/domain/model'

const acctA = '11111111-1111-4111-8111-111111111111'
const acctB = '11111111-1111-4111-8111-111111111112'
const prodStudio = '22222222-2222-4222-8222-222222222221'
const prodMobile = '22222222-2222-4222-8222-222222222222'

const adminProfile: MemberProfile = {
  userId: 'u-admin',
  displayName: 'Alex Morgan',
  role: 'admin',
  mustChangePassword: false,
  grants: [],
}
const pmProfile: MemberProfile = {
  userId: 'u-pm',
  displayName: 'Deniz Kaya',
  role: 'project_manager',
  mustChangePassword: false,
  grants: [],
}
const translatorProfile: MemberProfile = {
  userId: 'u-tr',
  displayName: 'Elena Papadopoulou',
  role: 'translator',
  mustChangePassword: false,
  grants: [
    {
      accountId: acctA,
      productId: prodStudio,
      sourceLocale: 'en-US',
      targetLocale: 'tr-TR',
    },
  ],
}
const translatorAllProdProfile: MemberProfile = {
  userId: 'u-tr-all',
  displayName: 'Account Wide Translator',
  role: 'translator',
  mustChangePassword: false,
  grants: [
    {
      accountId: acctA,
      productId: null,
      sourceLocale: 'en-US',
      targetLocale: 'de-DE',
    },
  ],
}

function makeEntry(patch: Partial<Entry> = {}): Entry {
  return {
    id: 'e-1',
    revision: 1,
    accountId: acctA,
    productId: prodStudio,
    categoryId: DEFAULT_CATEGORY_ID,
    sourceLocale: 'en-US',
    targetLocale: 'tr-TR',
    source: 'Save',
    target: 'Kaydet',
    partOfSpeech: 'verb',
    provenance: 'user_contribution',
    examples: [],
    notes: '',
    createdBy: 'u-tr',
    ...patch,
  }
}

describe('M2.4 RBAC permissions & password helpers', () => {
  it('enforces Admin, PM, and Translator role capability boundaries', () => {
    expect(isAdmin(adminProfile)).toBe(true)
    expect(isAdmin(pmProfile)).toBe(false)
    expect(isAdmin(translatorProfile)).toBe(false)

    expect(canManageCatalog(adminProfile)).toBe(true)
    expect(canManageCatalog(pmProfile)).toBe(true)
    expect(canManageCatalog(translatorProfile)).toBe(false)

    expect(canWriteCustomerGlossary(adminProfile)).toBe(true)
    expect(canWriteCustomerGlossary(pmProfile)).toBe(true)
    expect(canWriteCustomerGlossary(translatorProfile)).toBe(false)
  })

  it('enforces Translator Account > Product > Language pair write scopes and All-scope isolation', () => {
    // Product-specific grant allows writing ONLY to Studio in en-US -> tr-TR (NOT All, NOT Mobile, NOT de-DE, NOT acctB)
    expect(canCreateTermInScope(translatorProfile, acctA, prodStudio, 'en-US', 'tr-TR')).toBe(true)
    expect(canCreateTermInScope(translatorProfile, acctA, null, 'en-US', 'tr-TR')).toBe(false)
    expect(canCreateTermInScope(translatorProfile, acctA, prodMobile, 'en-US', 'tr-TR')).toBe(false)
    expect(canCreateTermInScope(translatorProfile, acctA, prodStudio, 'en-US', 'de-DE')).toBe(false)
    expect(canCreateTermInScope(translatorProfile, acctB, prodStudio, 'en-US', 'tr-TR')).toBe(false)

    const prodScope = writableProductScope(translatorProfile, acctA, 'en-US', 'tr-TR')
    expect(prodScope.allowAll).toBe(false)
    expect(Array.from(prodScope.allowedProductIds ?? [])).toEqual([prodStudio])

    // Account-wide grant allows writing to All and any product in acctA for en-US -> de-DE only
    expect(canCreateTermInScope(translatorAllProdProfile, acctA, null, 'en-US', 'de-DE')).toBe(true)
    expect(canCreateTermInScope(translatorAllProdProfile, acctA, prodMobile, 'en-US', 'de-DE')).toBe(
      true,
    )
    expect(canCreateTermInScope(translatorAllProdProfile, acctA, null, 'en-US', 'tr-TR')).toBe(false)
  })

  it('restricts Translator edits strictly to own User Glossary entries within assigned scope', () => {
    expect(canEditEntry(translatorProfile, makeEntry())).toBe(true)
    // Own Customer Glossary entry -> DENIED
    expect(
      canEditEntry(translatorProfile, makeEntry({ provenance: 'customer_glossary' })),
    ).toBe(false)
    // Own legacy null-provenance entry -> DENIED
    expect(canEditEntry(translatorProfile, makeEntry({ provenance: null }))).toBe(false)
    // Someone else's User Glossary entry -> DENIED
    expect(canEditEntry(translatorProfile, makeEntry({ createdBy: 'u-pm' }))).toBe(false)
    // Own entry in unassigned product / All / other language pair -> DENIED
    expect(canEditEntry(translatorProfile, makeEntry({ productId: null }))).toBe(false)
    expect(canEditEntry(translatorProfile, makeEntry({ targetLocale: 'de-DE' }))).toBe(false)

    // PM & Admin can edit any entry
    expect(
      canEditEntry(pmProfile, makeEntry({ provenance: 'customer_glossary', createdBy: 'u-admin' })),
    ).toBe(true)
  })

  it('validates simplified 6-code-point / 72-UTF-8-byte password policy, generates strong temporary passwords, and formats grant summaries', () => {
    // Minimum 6 Unicode code points (ASCII, Turkish, Arabic, Emoji)
    expect(validatePasswordStrength('')).toContain('required')
    expect(validatePasswordStrength('12345')).toContain('6')
    expect(validatePasswordStrength('çğıöş')).toContain('6')
    expect(validatePasswordStrength('مرحبا')).toContain('6')
    // 3 emoji = 3 code points, JS .length === 6, 12 UTF-8 bytes -> rejected!
    expect(validatePasswordStrength('😀😀😀')).toContain('6')
    expect(validatePasswordStrength('😀😀😀😀😀')).toContain('6')

    expect(validatePasswordStrength('abcdef')).toBeNull()
    expect(validatePasswordStrength('123456')).toBeNull()
    expect(validatePasswordStrength('ALLUPPERCASE')).toBeNull()
    expect(validatePasswordStrength('çğıöşü')).toBeNull()
    expect(validatePasswordStrength('مرحباا')).toBeNull()
    expect(validatePasswordStrength('😀😀😀😀😀😀')).toBeNull()

    // Maximum 72 UTF-8 bytes (exact boundary & overflow across ASCII, Turkish, Arabic, Emoji)
    expect(validatePasswordStrength('a'.repeat(72))).toBeNull()
    expect(validatePasswordStrength('a'.repeat(73))).toContain('72')
    expect(validatePasswordStrength('ü'.repeat(36))).toBeNull() // 72 UTF-8 bytes
    expect(validatePasswordStrength('ü'.repeat(37))).toContain('72') // 74 UTF-8 bytes
    expect(validatePasswordStrength('م'.repeat(36))).toBeNull() // 72 UTF-8 bytes
    expect(validatePasswordStrength('م'.repeat(37))).toContain('72') // 74 UTF-8 bytes
    expect(validatePasswordStrength('😀'.repeat(18))).toBeNull() // 72 UTF-8 bytes
    expect(validatePasswordStrength('😀'.repeat(19))).toContain('72') // 76 UTF-8 bytes

    const generated = generateTemporaryPassword()
    expect(Array.from(generated).length).toBeGreaterThanOrEqual(16)
    expect(new TextEncoder().encode(generated).length).toBeLessThanOrEqual(72)
    expect(/[A-Z]/.test(generated)).toBe(true)
    expect(/[a-z]/.test(generated)).toBe(true)
    expect(/[0-9]/.test(generated)).toBe(true)
    expect(/[^A-Za-z0-9]/.test(generated)).toBe(true)
    expect(validatePasswordStrength(generated)).toBeNull()

    const summary = describeGrants(
      'translator',
      translatorProfile.grants,
      new Map([[acctA, 'Acme']]),
      new Map([[prodStudio, 'Studio']]),
    )
    expect(summary).toBe('Acme › Studio (en-US→tr-TR)')
  })

  it('supports granular per-scope permissions (Uber vs Cisco Customer Glossary & overlapping grants)', () => {
    const customTranslator: MemberProfile = {
      userId: 'u-tr-custom',
      displayName: 'Uber Lead Translator',
      role: 'translator',
      mustChangePassword: false,
      permissionOverrides: {},
      grants: [
        // Uber (acctA): All products -> allowed to create Customer Glossary entries + soft-delete own
        {
          accountId: acctA,
          productId: null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          permissions: {
            createCustomerEntry: true,
            softDeleteOwnEntry: true,
          },
        },
        // Overlapping Uber Studio: additionally allowed to merge Customer Glossary + restore archived
        {
          accountId: acctA,
          productId: prodStudio,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          permissions: {
            mergeCustomerGlossary: true,
            restoreArchivedEntry: true,
          },
        },
        // Cisco (acctB): default Translator permissions ONLY (no Customer Glossary, no export)
        {
          accountId: acctB,
          productId: null,
          sourceLocale: 'en-US',
          targetLocale: 'tr-TR',
          permissions: {
            exportGlossary: false,
          },
        },
      ],
    }

    // Uber allowed Customer Glossary creation; Cisco denied!
    expect(canCreateCustomerInScope(customTranslator, acctA, null, 'en-US', 'tr-TR')).toBe(true)
    expect(canCreateCustomerInScope(customTranslator, acctA, prodStudio, 'en-US', 'tr-TR')).toBe(true)
    expect(canCreateCustomerInScope(customTranslator, acctB, null, 'en-US', 'tr-TR')).toBe(false)

    // Overlapping union: Studio gets mergeCustomerGlossary, while Uber All / Mobile do NOT!
    expect(canMergeCustomerInScope(customTranslator, acctA, prodStudio, 'en-US', 'tr-TR')).toBe(true)
    expect(canMergeCustomerInScope(customTranslator, acctA, null, 'en-US', 'tr-TR')).toBe(false)
    expect(canMergeCustomerInScope(customTranslator, acctA, prodMobile, 'en-US', 'tr-TR')).toBe(false)
    expect(canImportCustomerInScope(customTranslator, acctA, prodStudio, 'en-US', 'tr-TR')).toBe(false)

    // Export enabled on Uber, disabled on Cisco
    expect(canExportInScope(customTranslator, acctA, null, 'en-US', 'tr-TR')).toBe(true)
    expect(canExportInScope(customTranslator, acctB, null, 'en-US', 'tr-TR')).toBe(false)

    // Soft-delete own enabled on Uber (not others / not Customer), disabled on Cisco
    expect(
      canSoftDeleteEntry(customTranslator, makeEntry({ accountId: acctA, createdBy: 'u-tr-custom' })),
    ).toBe(true)
    expect(
      canSoftDeleteEntry(customTranslator, makeEntry({ accountId: acctA, createdBy: 'u-pm' })),
    ).toBe(false)
    expect(
      canSoftDeleteEntry(
        customTranslator,
        makeEntry({ accountId: acctA, provenance: 'customer_glossary', createdBy: 'u-tr-custom' }),
      ),
    ).toBe(false)
    expect(
      canSoftDeleteEntry(customTranslator, makeEntry({ accountId: acctB, createdBy: 'u-tr-custom' })),
    ).toBe(false)

    // Restore allowed on Uber Studio (not Cisco)
    expect(canRestoreInScope(customTranslator, acctA, prodStudio, 'en-US', 'tr-TR')).toBe(true)
    expect(canRestoreInScope(customTranslator, acctB, null, 'en-US', 'tr-TR')).toBe(false)

    // Global catalog remains disabled unless explicitly granted
    expect(canManageAccounts(customTranslator)).toBe(false)
    expect(canManageProducts(customTranslator, acctA)).toBe(false)

    expect(summarizeGrantPermissions(customTranslator.grants[0].permissions)).toContain(
      '+Create Customer',
    )
    expect(summarizeGrantPermissions(customTranslator.grants[2].permissions)).toContain('-Export')
  })

  it('filters searchable locale catalog by language name, regional name, native name, and BCP-47 code', () => {
    expect(filterLocaleOptions('turkish').map((o) => o.code)).toContain('tr-TR')
    expect(filterLocaleOptions('türkçe').map((o) => o.code)).toContain('tr-TR')
    expect(filterLocaleOptions('saudi').map((o) => o.code)).toContain('ar-SA')
    expect(filterLocaleOptions('latin america').map((o) => o.code)).toContain('es-419')
    expect(filterLocaleOptions('de-DE').map((o) => o.code)).toEqual(['de-DE'])
    expect(localeDisplayLabel('tr-TR')).toMatch(/Turkish.*tr-TR/)
    expect(describeLocale('fr-LU').code).toBe('fr-LU')
  })

  it('parses protected Admin page routes consistently across hashes, pathnames, and fallbacks', () => {
    expect(parseRoute('', '/')).toBe('glossary')
    expect(parseRoute(ROUTE_HASH.glossary, '/')).toBe('glossary')
    expect(parseRoute(ROUTE_HASH['admin-users'], '/')).toBe('admin-users')
    expect(parseRoute(ROUTE_HASH['admin-terminology-audit'], '/')).toBe('admin-terminology-audit')
    expect(parseRoute(ROUTE_HASH['admin-audit-history'], '/')).toBe('admin-audit-history')
    // Trailing slashes, mixed case, query strings, and pathname fallback
    expect(parseRoute('#/ADMIN/Users/?tab=1', '/')).toBe('admin-users')
    expect(parseRoute('', '/admin/terminology-audit/')).toBe('admin-terminology-audit')
    expect(parseRoute('', '/admin/audit-history')).toBe('admin-audit-history')
    // Explicit hash overrides stale pathname
    expect(parseRoute('#/', '/admin/users')).toBe('glossary')
    // Unknown route safely falls back to glossary
    expect(parseRoute('#/admin/unknown', '/')).toBe('glossary')

    expect(isAdminRoute('glossary')).toBe(false)
    expect(isAdminRoute('admin-users')).toBe(true)
    expect(isAdminRoute('admin-terminology-audit')).toBe(true)
    expect(isAdminRoute('admin-audit-history')).toBe(true)
  })

  it('computes field-level diffs and full snapshots across all 8 audited terminology fields', () => {
    const beforeSnapshot = {
      source: 'Dropoff',
      target: 'Bırakma',
      category_name: 'General',
      product_name: 'All',
      part_of_speech: 'noun',
      provenance: 'user_contribution',
      notes: 'Old note',
      examples: [{ mode: 'bilingual', source: 'Confirm dropoff', target: 'Bırakmayı onayla' }],
    }
    const afterSnapshot = {
      source: 'Drop-off',
      target: 'Varış noktası',
      category_name: 'UI & Navigation',
      product_name: 'Driver App',
      part_of_speech: 'phrase',
      provenance: 'customer_glossary',
      notes: 'Updated Uber guidance',
      examples: [
        { mode: 'bilingual', source: 'Set drop-off point', target: 'Varış noktasını belirle' },
        { mode: 'target_only', target: 'Varış noktası güncellendi.' },
      ],
    }

    const diffs = buildTerminologyAuditDiffs({ beforeSnapshot, afterSnapshot })
    expect(diffs.map((d) => d.field)).toEqual([
      'Source',
      'Target',
      'Category',
      'Product',
      'Part of Speech',
      'Glossary type',
      'Notes',
      'Example sentences',
    ])
    expect(diffs.find((d) => d.field === 'Category')).toEqual({
      field: 'Category',
      before: 'General',
      after: 'UI & Navigation',
    })
    expect(diffs.find((d) => d.field === 'Product')).toEqual({
      field: 'Product',
      before: 'All',
      after: 'Driver App',
    })
    expect(diffs.find((d) => d.field === 'Glossary type')).toEqual({
      field: 'Glossary type',
      before: 'User Glossary',
      after: 'Customer Glossary',
    })
    expect(diffs.find((d) => d.field === 'Example sentences')?.after).toContain('[Target only]')

    const described = describeTerminologySnapshot(afterSnapshot)
    expect(described).toHaveLength(8)
    expect(described.find((d) => d.field === 'Part of Speech')?.value).toBe('Phrase (phr.)')
  })

  it('defaults searchTerms to Source only and isolates Source only vs Target only with locale casing', () => {
    const terms = [
      makeEntry({ id: 'e-1', source: 'Internet', target: 'İnternet bağlantısı' }),
      makeEntry({ id: 'e-2', source: 'Search', target: 'Arama' }),
    ]
    // Default (Source only) matches source and never matches target-only text
    expect(searchTerms(terms, 'internet').map((t) => t.id)).toEqual(['e-1'])
    expect(searchTerms(terms, 'bağlantısı').map((t) => t.id)).toEqual([])
    expect(searchTerms(terms, 'arama').map((t) => t.id)).toEqual([])

    // Explicit Source only matches English source only
    expect(searchTerms(terms, 'search', { field: 'source' }).map((t) => t.id)).toEqual(['e-2'])
    expect(searchTerms(terms, 'arama', { field: 'source' }).map((t) => t.id)).toEqual([])

    // Explicit Target only matches Turkish target with locale-aware dotted-I casing and never source-only text
    expect(searchTerms(terms, 'internet', { field: 'target' }).map((t) => t.id)).toEqual(['e-1'])
    expect(searchTerms(terms, 'arama', { field: 'target' }).map((t) => t.id)).toEqual(['e-2'])
    expect(searchTerms(terms, 'search', { field: 'target' }).map((t) => t.id)).toEqual([])
  })
})
