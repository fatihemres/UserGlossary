import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Check,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react'
import { Dialog } from './Editor'
import { LocaleCombobox } from './LocaleCombobox'
import { IconButton } from './Tooltip'
import {
  AdminApiError,
  createAdminUser,
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  listAdminUsers,
  reactivateAdminUser,
  read,
  resetAdminUserPassword,
  suspendAdminUser,
  updateAdminUser,
  type AuthSessionBinding,
} from './api'
import { UI_LABELS } from './domain/labels'
import {
  availableLanguagePairs,
  languagePairKey,
  locale,
  RECOMMENDED_LANGUAGE_PAIRS,
  type AdminUserRecord,
  type LanguagePair,
  type MemberGrant,
  type MemberRole,
  type Named,
  type PermissionKey,
  type PermissionMap,
  type ScopePermissionKey,
} from './domain/model'
import {
  compactScopePermissions,
  describeGrants,
  effectiveGrantMap,
  generateTemporaryPassword,
  GLOBAL_CATALOG_PERMISSION_ITEMS,
  PM_DEFAULT_PERMISSIONS,
  ROLE_FULL_LABELS,
  ROLE_LABELS,
  SCOPE_PERMISSION_GROUPS,
  summarizeGrantPermissions,
  TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS,
  validatePasswordStrength,
} from './domain/permissions'
import { writeClipboardText } from './platform/clipboard'

type SubView =
  | { mode: 'list' }
  | { mode: 'create' }
  | { mode: 'edit'; user: AdminUserRecord }
  | { mode: 'reset'; user: AdminUserRecord }
  | { mode: 'suspend'; user: AdminUserRecord }
  | { mode: 'reactivate'; user: AdminUserRecord }

type AccountCatalog = {
  products: Named[]
  pairs: LanguagePair[]
}

type Props = {
  currentUserId: string
  session: AuthSessionBinding
  online: boolean
}

export function UsersPage({ currentUserId, session, online }: Props) {
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [view, setView] = useState<SubView>({ mode: 'list' })
  const [users, setUsers] = useState<AdminUserRecord[]>([])
  const [accounts, setAccounts] = useState<Named[]>([])
  const [catalogByAccount, setCatalogByAccount] = useState<Record<string, AccountCatalog>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [banner, setBanner] = useState('')

  // Directory filters
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all')
  const [roleFilter, setRoleFilter] = useState<'all' | MemberRole>('all')

  // Form state
  const [email, setEmail] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState<MemberRole>('translator')
  const [tempPassword, setTempPassword] = useState('')
  const [copiedPw, setCopiedPw] = useState(false)
  const [permissionOverrides, setPermissionOverrides] = useState<PermissionMap>({})
  const [grants, setGrants] = useState<MemberGrant[]>([])
  const [editingGrantIdx, setEditingGrantIdx] = useState<number | null>(null)
  const [grantAccountId, setGrantAccountId] = useState('')
  const [grantProductId, setGrantProductId] = useState('')
  const [grantPairKey, setGrantPairKey] = useState('')
  const [customSource, setCustomSource] = useState('en-US')
  const [customTarget, setCustomTarget] = useState('tr-TR')
  const [draftGrantPerms, setDraftGrantPerms] = useState<Record<ScopePermissionKey, boolean>>({
    ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS,
  })
  const [grantError, setGrantError] = useState('')

  const [suspectedCompromise, setSuspectedCompromise] = useState(false)
  const [suspendReason, setSuspendReason] = useState('')
  const [ackTokenWindow, setAckTokenWindow] = useState(false)
  const [safeAfterIso, setSafeAfterIso] = useState('')

  const ensureAccountCatalog = useCallback(
    async (accountId: string) => {
      if (!accountId || !navigator.onLine || !isAuthSessionActive(session)) return
      try {
        const snap = await read(
          {
            accountId,
            productId: null,
            sourceLocale: 'en-US',
            targetLocale: 'tr-TR',
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        if (snap.accountId === accountId) {
          setCatalogByAccount((prev) => ({
            ...prev,
            [accountId]: { products: snap.products, pairs: snap.languagePairs ?? [] },
          }))
        }
      } catch {
        /* Best-effort catalog preload. */
      }
    },
    [session],
  )

  const loadDirectory = useCallback(async () => {
    if (!navigator.onLine || !isAuthSessionActive(session)) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const [dir, snap] = await Promise.all([
        listAdminUsers(session),
        read(
          { accountId: null, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
          session,
        ),
      ])
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setUsers(dir.users)
      setAccounts(snap.accounts)
      const initialCatalog: Record<string, AccountCatalog> = {}
      if (snap.accountId) {
        initialCatalog[snap.accountId] = {
          products: snap.products,
          pairs: snap.languagePairs ?? [],
        }
      }
      setCatalogByAccount((prev) => ({ ...prev, ...initialCatalog }))
      const acctIds = new Set<string>()
      for (const u of dir.users) for (const g of u.grants) acctIds.add(g.accountId)
      for (const a of snap.accounts) {
        if (!initialCatalog[a.id]) acctIds.add(a.id)
      }
      for (const id of acctIds) void ensureAccountCatalog(id)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
      setError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) setLoading(false)
    }
  }, [ensureAccountCatalog, session])

  useEffect(() => {
    void loadDirectory()
  }, [loadDirectory])

  useEffect(() => {
    if (grantAccountId && !catalogByAccount[grantAccountId]) {
      void ensureAccountCatalog(grantAccountId)
    }
  }, [grantAccountId, catalogByAccount, ensureAccountCatalog])

  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts])
  const productNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const cat of Object.values(catalogByAccount)) {
      for (const p of cat.products) map.set(p.id, p.name)
    }
    return map
  }, [catalogByAccount])

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase()
    return users.filter((u) => {
      if (statusFilter === 'active' && !u.active) return false
      if (statusFilter === 'suspended' && u.active) return false
      if (roleFilter !== 'all' && u.role !== roleFilter) return false
      if (!q) return true
      return u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
    })
  }, [users, search, statusFilter, roleFilter])

  const selectedCatalog = catalogByAccount[grantAccountId]
  const grantProducts = selectedCatalog?.products ?? []
  const grantPairOptions = useMemo(() => {
    const existing = availableLanguagePairs(
      selectedCatalog?.pairs,
      grantAccountId || null,
      grantProductId || null,
    )
    const seen = new Set(existing.map((p) => p.key))
    const combined = existing.map((p) => ({
      key: p.key,
      sourceLocale: p.sourceLocale,
      targetLocale: p.targetLocale,
    }))
    for (const rec of RECOMMENDED_LANGUAGE_PAIRS) {
      const k = languagePairKey(rec.sourceLocale, rec.targetLocale)
      if (!seen.has(k)) {
        seen.add(k)
        combined.push({ key: k, ...rec })
      }
    }
    return combined
  }, [selectedCatalog, grantAccountId, grantProductId])

  function resetGrantDraft() {
    setEditingGrantIdx(null)
    setGrantAccountId(accounts[0]?.id ?? '')
    setGrantProductId('')
    setGrantPairKey('')
    setCustomSource('en-US')
    setCustomTarget('tr-TR')
    setDraftGrantPerms({ ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS })
    setGrantError('')
  }

  function openCreate() {
    setEmail('')
    setDisplayName('')
    setRole('translator')
    setTempPassword(generateTemporaryPassword())
    setCopiedPw(false)
    setPermissionOverrides({})
    setGrants([])
    resetGrantDraft()
    setError('')
    setBanner('')
    setView({ mode: 'create' })
  }

  function openEdit(user: AdminUserRecord) {
    setEmail(user.email)
    setDisplayName(user.displayName)
    setRole(user.role)
    setPermissionOverrides({ ...(user.permissionOverrides ?? {}) })
    setGrants(
      user.grants.map((g) => ({
        ...g,
        permissions: g.permissions ? { ...g.permissions } : {},
      })),
    )
    resetGrantDraft()
    setError('')
    setBanner('')
    setView({ mode: 'edit', user })
  }

  function openReset(user: AdminUserRecord) {
    setTempPassword(generateTemporaryPassword())
    setCopiedPw(false)
    setError('')
    setBanner('')
    setView({ mode: 'reset', user })
  }

  function openSuspend(user: AdminUserRecord) {
    setSuspectedCompromise(false)
    setSuspendReason('')
    setError('')
    setBanner('')
    setView({ mode: 'suspend', user })
  }

  function openReactivate(user: AdminUserRecord) {
    setAckTokenWindow(false)
    if (user.suspendedAt) {
      const safeMs = new Date(user.suspendedAt).getTime() + 60 * 60 * 1000
      setSafeAfterIso(safeMs > Date.now() ? new Date(safeMs).toISOString() : '')
    } else {
      setSafeAfterIso('')
    }
    setError('')
    setBanner('')
    setView({ mode: 'reactivate', user })
  }

  function applyScopePreset(preset: 'default' | 'customer_contributor' | 'read_only' | 'full_scope') {
    if (preset === 'default') {
      setDraftGrantPerms({ ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS })
    } else if (preset === 'customer_contributor') {
      setDraftGrantPerms({
        ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS,
        createCustomerEntry: true,
      })
    } else if (preset === 'read_only') {
      setDraftGrantPerms({
        ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS,
        viewGlossary: true,
        createUserEntry: false,
        editOwnEntry: false,
        exportGlossary: false,
      })
    } else {
      setDraftGrantPerms({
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
        manageProducts: !grantProductId,
        manageLanguagePairs: true,
      })
    }
  }

  function toggleGlobalOverride(key: PermissionKey, checked: boolean) {
    setPermissionOverrides((prev) => {
      const next = { ...prev }
      const roleDefault = role === 'project_manager' ? PM_DEFAULT_PERMISSIONS[key] : false
      if (checked === roleDefault) delete next[key]
      else next[key] = checked
      return next
    })
  }

  function globalPermChecked(key: PermissionKey): boolean {
    if (typeof permissionOverrides[key] === 'boolean') return permissionOverrides[key]!
    return role === 'project_manager' ? PM_DEFAULT_PERMISSIONS[key] : false
  }

  function startEditGrant(idx: number) {
    const g = grants[idx]
    if (!g) return
    setEditingGrantIdx(idx)
    setGrantAccountId(g.accountId)
    setGrantProductId(g.productId ?? '')
    if (g.sourceLocale && g.targetLocale) {
      const key = languagePairKey(g.sourceLocale, g.targetLocale)
      const known = grantPairOptions.some((o) => o.key === key)
      if (known) setGrantPairKey(key)
      else {
        setGrantPairKey('custom')
        setCustomSource(g.sourceLocale)
        setCustomTarget(g.targetLocale)
      }
    } else {
      setGrantPairKey('')
    }
    setDraftGrantPerms(effectiveGrantMap(g.permissions))
    setGrantError('')
  }

  function saveGrantRow() {
    setGrantError('')
    if (!grantAccountId) {
      setGrantError('Select an account to assign.')
      return
    }
    let sourceLocale: string | null = null
    let targetLocale: string | null = null
    if (grantPairKey === 'custom') {
      const s = locale(customSource)
      const t = locale(customTarget)
      if (!s || !t || s === t) {
        setGrantError('Select two different full BCP-47 locales (e.g., en-US and de-DE).')
        return
      }
      sourceLocale = s
      targetLocale = t
    } else if (grantPairKey) {
      const [s, t] = grantPairKey.split('->')
      sourceLocale = s || null
      targetLocale = t || null
    }
    const cleanPerms = compactScopePermissions({
      ...draftGrantPerms,
      manageProducts: grantProductId ? false : draftGrantPerms.manageProducts,
    })
    const candidate: MemberGrant = {
      accountId: grantAccountId,
      productId: grantProductId || null,
      sourceLocale,
      targetLocale,
      permissions: cleanPerms,
    }
    const dupIdx = grants.findIndex(
      (g, idx) =>
        idx !== editingGrantIdx &&
        g.accountId === candidate.accountId &&
        g.productId === candidate.productId &&
        g.sourceLocale === candidate.sourceLocale &&
        g.targetLocale === candidate.targetLocale,
    )
    if (dupIdx >= 0) {
      setGrantError('This exact scope already exists. Edit it in the list below instead.')
      return
    }
    if (editingGrantIdx !== null) {
      setGrants((prev) => prev.map((g, i) => (i === editingGrantIdx ? candidate : g)))
    } else {
      setGrants((prev) => [...prev, candidate])
    }
    setEditingGrantIdx(null)
    setDraftGrantPerms({ ...TRANSLATOR_DEFAULT_SCOPE_PERMISSIONS })
  }

  function removeGrantRow(index: number) {
    setGrants((prev) => prev.filter((_, i) => i !== index))
    if (editingGrantIdx === index) setEditingGrantIdx(null)
  }

  async function copyTempPassword() {
    if (!tempPassword) return
    try {
      await writeClipboardText(tempPassword)
      setCopiedPw(true)
      setTimeout(() => setCopiedPw(false), 1800)
    } catch {
      /* Manual copy from the visible input remains available. */
    }
  }

  async function submitForm(e: FormEvent) {
    e.preventDefault()
    if (busy || !online || !navigator.onLine || !isAuthSessionActive(session)) return
    setError('')
    setBanner('')

    if (view.mode === 'create') {
      const pwErr = validatePasswordStrength(tempPassword)
      if (pwErr) {
        setError(pwErr)
        return
      }
      setBusy(true)
      try {
        await createAdminUser(
          {
            email: email.trim(),
            displayName: displayName.trim(),
            role,
            temporaryPassword: tempPassword,
            permissionOverrides: role === 'admin' ? {} : permissionOverrides,
            grants: role === 'admin' ? [] : grants,
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBanner(
          `Created ${displayName.trim()} (${ROLE_FULL_LABELS[role]}). Share the temporary password securely; password change is enforced on first sign-in.`,
        )
        setTempPassword('')
        setView({ mode: 'list' })
        await loadDirectory()
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
        setError(explain(err))
      } finally {
        if (mountedRef.current && isAuthSessionActive(session)) setBusy(false)
      }
      return
    }

    if (view.mode === 'edit') {
      setBusy(true)
      try {
        await updateAdminUser(
          {
            userId: view.user.userId,
            displayName: displayName.trim(),
            role,
            permissionOverrides: role === 'admin' ? {} : permissionOverrides,
            grants: role === 'admin' ? [] : grants,
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBanner(`Updated ${displayName.trim()} (${ROLE_FULL_LABELS[role]}).`)
        setView({ mode: 'list' })
        await loadDirectory()
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
        setError(explain(err))
      } finally {
        if (mountedRef.current && isAuthSessionActive(session)) setBusy(false)
      }
      return
    }

    if (view.mode === 'reset') {
      const pwErr = validatePasswordStrength(tempPassword)
      if (pwErr) {
        setError(pwErr)
        return
      }
      setBusy(true)
      try {
        await resetAdminUserPassword(
          {
            userId: view.user.userId,
            temporaryPassword: tempPassword,
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBanner(
          `Password reset for ${view.user.displayName}. Existing sessions were revoked and password change is required at next sign-in.`,
        )
        setTempPassword('')
        setView({ mode: 'list' })
        await loadDirectory()
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
        setError(explain(err))
      } finally {
        if (mountedRef.current && isAuthSessionActive(session)) setBusy(false)
      }
      return
    }

    if (view.mode === 'suspend') {
      setBusy(true)
      try {
        await suspendAdminUser(
          {
            userId: view.user.userId,
            suspectedCompromise,
            reason: suspendReason.trim(),
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBanner(`Suspended ${view.user.displayName}. Workspace access and sessions revoked.`)
        setView({ mode: 'list' })
        await loadDirectory()
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
        setError(explain(err))
      } finally {
        if (mountedRef.current && isAuthSessionActive(session)) setBusy(false)
      }
      return
    }

    if (view.mode === 'reactivate') {
      setBusy(true)
      try {
        await reactivateAdminUser(
          {
            userId: view.user.userId,
            acknowledgeTokenWindow: ackTokenWindow,
          },
          session,
        )
        if (!mountedRef.current || !isAuthSessionActive(session)) return
        setBanner(`Reactivated ${view.user.displayName}.`)
        setView({ mode: 'list' })
        await loadDirectory()
      } catch (err) {
        if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
        if (err instanceof AdminApiError && err.requiresTokenWindowAck && err.safeAfter) {
          setSafeAfterIso(err.safeAfter)
        }
        setError(explain(err))
      } finally {
        if (mountedRef.current && isAuthSessionActive(session)) setBusy(false)
      }
    }
  }

  function renderGlobalPermissionsSection() {
    if (role === 'admin') {
      return (
        <section className="perm-summary-box" aria-label="Administrator permissions">
          <strong>Administrator permissions (immutable)</strong>
          <small className="field-hint">
            Administrators always retain full glossary, catalog, user administration, permission
            assignment, {UI_LABELS.terminologyAuditTab}, {UI_LABELS.accessAuditTab}, and permanent
            deletion privileges.
          </small>
        </section>
      )
    }

    const customCount = Object.keys(permissionOverrides).length

    return (
      <section className="grant-builder" aria-label="Global and shared catalog permissions">
        <div className="bar">
          <strong>Global &amp; shared catalog permissions</strong>
          {customCount > 0 && (
            <button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() => setPermissionOverrides({})}
            >
              Reset to {ROLE_LABELS[role]} defaults
            </button>
          )}
        </div>
        <small className="field-hint">
          Accounts and Categories are shared globally across the workspace. User administration,
          permission assignment, and permanent deletion always remain Admin-only.
        </small>
        <div className="perm-grid">
          {GLOBAL_CATALOG_PERMISSION_ITEMS.map((item) => (
            <label key={item.key} className="checkbox-inline">
              <input
                type="checkbox"
                disabled={busy}
                checked={globalPermChecked(item.key)}
                onChange={(e) => toggleGlobalOverride(item.key, e.target.checked)}
              />
              {item.label}
            </label>
          ))}
        </div>

        {role === 'project_manager' && (
          <details className="perm-details" open={customCount > 0 || undefined}>
            <summary>
              Customize PM global operational defaults{' '}
              {customCount > 0 ? `(${customCount} customized)` : '(all enabled by default)'}
            </summary>
            <div className="perm-groups">
              {SCOPE_PERMISSION_GROUPS.filter((g) => g.group !== 'Scoped catalog').map((grp) => (
                <div key={grp.group} className="perm-group-block">
                  <span className="detail-label">{grp.group}</span>
                  {grp.items.map((item) => (
                    <label key={item.key} className="checkbox-inline">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={globalPermChecked(item.key)}
                        onChange={(e) => toggleGlobalOverride(item.key, e.target.checked)}
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </details>
        )}
      </section>
    )
  }

  function renderGrantEditor() {
    if (role === 'admin') return null
    const heading =
      role === 'translator'
        ? 'Translator scope assignments'
        : 'Optional per-scope permission overrides (PM)'
    return (
      <section className="grant-builder" aria-label={heading}>
        <strong>
          {role === 'translator'
            ? 'Scope assignments & permissions (Account › Product › Language pair)'
            : 'Optional per-scope overrides (when global PM defaults are restricted)'}
        </strong>
        <small className="field-hint">
          When multiple scopes match a term, a permission applies if any matching scope allows it.
          Product-specific write permissions never expand to account-wide All.
        </small>
        <div className="grant-controls">
          <label>
            Account
            <select
              aria-label="Account"
              disabled={busy || accounts.length === 0}
              value={grantAccountId}
              onChange={(e) => {
                setGrantAccountId(e.target.value)
                setGrantProductId('')
                setGrantPairKey('')
              }}
            >
              {accounts.length === 0 && <option value="">No accounts yet</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Product
            <select
              aria-label="Product"
              disabled={busy || !grantAccountId}
              value={grantProductId}
              onChange={(e) => {
                setGrantProductId(e.target.value)
                setGrantPairKey('')
              }}
            >
              <option value="">All products (account-wide)</option>
              {grantProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Language pair
            <select
              aria-label="Language pair"
              disabled={busy || !grantAccountId}
              value={grantPairKey}
              onChange={(e) => setGrantPairKey(e.target.value)}
            >
              <option value="">Any language pair</option>
              {grantPairOptions.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.sourceLocale} → {p.targetLocale}
                </option>
              ))}
              <option value="custom">Custom locales…</option>
            </select>
          </label>
        </div>
        {grantPairKey === 'custom' && (
          <div className="form-row">
            <LocaleCombobox
              label="Custom source locale"
              disabled={busy}
              value={customSource}
              onChange={setCustomSource}
            />
            <LocaleCombobox
              label="Custom target locale"
              disabled={busy}
              value={customTarget}
              onChange={setCustomTarget}
            />
          </div>
        )}

        <div className="scope-perms-box">
          <div className="bar">
            <span className="detail-label">Permissions for this scope</span>
            <div className="preset-buttons" role="group" aria-label="Scope permission presets">
              <button type="button" disabled={busy} onClick={() => applyScopePreset('default')}>
                Translator default
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => applyScopePreset('customer_contributor')}
              >
                + Customer terms
              </button>
              <button type="button" disabled={busy} onClick={() => applyScopePreset('read_only')}>
                Read-only
              </button>
              <button type="button" disabled={busy} onClick={() => applyScopePreset('full_scope')}>
                Full scope
              </button>
            </div>
          </div>
          <div className="perm-groups">
            {SCOPE_PERMISSION_GROUPS.map((grp) => (
              <div key={grp.group} className="perm-group-block">
                <span className="detail-label">{grp.group}</span>
                {grp.items.map((item) => {
                  const disabledProd = item.key === 'manageProducts' && Boolean(grantProductId)
                  const disabledByView =
                    item.key !== 'viewGlossary' && !draftGrantPerms.viewGlossary
                  return (
                    <label key={item.key} className="checkbox-inline">
                      <input
                        type="checkbox"
                        disabled={busy || disabledProd || disabledByView}
                        checked={disabledProd || disabledByView ? false : draftGrantPerms[item.key]}
                        onChange={(e) =>
                          setDraftGrantPerms((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                      />
                      {item.label}
                    </label>
                  )
                })}
              </div>
            ))}
          </div>
        </div>

        <div className="bar">
          <div className="actions">
            <button type="button" disabled={busy || !grantAccountId} onClick={saveGrantRow}>
              <Plus aria-hidden="true" />
              {editingGrantIdx !== null ? 'Update scope assignment' : 'Add scope assignment'}
            </button>
            {editingGrantIdx !== null && (
              <button type="button" className="plain" disabled={busy} onClick={resetGrantDraft}>
                Cancel edit
              </button>
            )}
          </div>
          <small className="field-hint">{grants.length} assigned</small>
        </div>
        {grantError && <p role="alert">{grantError}</p>}
        {grants.length > 0 ? (
          <ul className="grant-list">
            {grants.map((g, idx) => {
              const acct = accountNames.get(g.accountId) ?? 'Account'
              const prod = g.productId ? (productNames.get(g.productId) ?? 'Product') : 'All products'
              const pair =
                g.sourceLocale && g.targetLocale
                  ? `${g.sourceLocale} → ${g.targetLocale}`
                  : 'Any language pair'
              const permTags = summarizeGrantPermissions(g.permissions)
              return (
                <li
                  key={`${g.accountId}-${g.productId ?? 'all'}-${g.sourceLocale ?? 'any'}-${g.targetLocale ?? 'any'}`}
                  className={editingGrantIdx === idx ? 'grant-row editing' : 'grant-row'}
                >
                  <div className="grant-row-info">
                    <span>
                      <strong>{acct}</strong> › {prod} › {pair}
                    </span>
                    <div className="grant-perm-tags">
                      {permTags.map((tag) => (
                        <span
                          key={tag}
                          className={
                            tag.startsWith('+')
                              ? 'chip customer'
                              : tag.startsWith('-')
                                ? 'status-badge status-ambiguous'
                                : 'chip'
                          }
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="actions">
                    <IconButton
                      tooltip="Edit scope permissions"
                      ariaLabel={`Edit scope assignment ${idx + 1}`}
                      position="top"
                      align="end"
                      disabled={busy}
                      onClick={() => startEditGrant(idx)}
                    >
                      <Pencil aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      tooltip="Remove scope assignment"
                      ariaLabel={`Remove scope assignment ${idx + 1}`}
                      position="top"
                      align="end"
                      disabled={busy}
                      onClick={() => removeGrantRow(idx)}
                    >
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <small className="field-hint">
            {role === 'translator'
              ? 'No scopes assigned yet. A Translator without scopes sees an empty workspace until assigned.'
              : 'No per-scope overrides configured. PM inherits global permissions above.'}
          </small>
        )}
      </section>
    )
  }

  const dialogTitle =
    view.mode === 'create'
      ? UI_LABELS.addUser
      : view.mode === 'edit'
        ? `Edit user · ${view.user.displayName}`
        : view.mode === 'reset'
          ? `Reset password · ${view.user.displayName}`
          : view.mode === 'suspend'
            ? `Suspend user · ${view.user.displayName}`
            : view.mode === 'reactivate'
              ? `Reactivate user · ${view.user.displayName}`
              : ''

  return (
    <main className="wrap admin-page">
      <div className="bar title">
        <div>
          <h1>{UI_LABELS.usersAdmin}</h1>
          <small className="sync">
            Manage team accounts, default role templates, scoped assignments, and granular permissions.
          </small>
        </div>
        <div className="actions">
          {(search || statusFilter !== 'all' || roleFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setStatusFilter('all')
                setRoleFilter('all')
              }}
            >
              Reset filters
            </button>
          )}
          <IconButton
            tooltip="Refresh users"
            ariaLabel="Refresh users"
            align="end"
            disabled={loading || !online}
            onClick={() => void loadDirectory()}
          >
            <RefreshCw aria-hidden="true" />
          </IconButton>
          <button type="button" className="primary" disabled={!online} onClick={openCreate}>
            <UserPlus aria-hidden="true" />
            {UI_LABELS.addUser}
          </button>
        </div>
      </div>

      {!online && (
        <p role="alert">Offline. Reconnect to manage users and permissions.</p>
      )}
      {banner && <p role="status">{banner}</p>}
      {error && view.mode === 'list' && <p role="alert">{error}</p>}

      <section className="card admin-page-card">
        <div className="admin-filters">
          <input
            aria-label="Search users"
            placeholder="Search by name or email…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'suspended')}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
          <select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'all' | MemberRole)}
          >
            <option value="all">All roles</option>
            <option value="admin">Admin</option>
            <option value="project_manager">PM</option>
            <option value="translator">Translator</option>
          </select>
        </div>

        {loading ? (
          <p role="status">Loading users…</p>
        ) : filteredUsers.length === 0 ? (
          <p>No users match the current filter.</p>
        ) : (
          <div className="admin-user-list page-list">
            {filteredUsers.map((u) => {
              const isSelf = u.userId === currentUserId
              return (
                <article key={u.userId} className="admin-user-card">
                  <div className="bar">
                    <div className="admin-user-identity">
                      <strong dir="auto">{u.displayName || 'Unnamed member'}</strong>{' '}
                      <span className={`chip role-${u.role}`}>{ROLE_LABELS[u.role]}</span>{' '}
                      {u.active ? (
                        <span className="status-badge status-added">Active</span>
                      ) : (
                        <span className="status-badge status-invalid">Suspended</span>
                      )}
                      {u.mustChangePassword && (
                        <span className="status-badge status-ambiguous">
                          Password change required
                        </span>
                      )}
                      {isSelf && <small className="field-hint">(You)</small>}
                      <div className="admin-user-email">{u.email}</div>
                      <small className="field-hint">
                        {describeGrants(
                          u.role,
                          u.grants,
                          accountNames,
                          productNames,
                          u.permissionOverrides,
                        )}
                      </small>
                    </div>
                    <div className="actions">
                      <IconButton
                        tooltip="Edit user"
                        ariaLabel={`Edit user ${u.displayName}`}
                        position="top"
                        align="end"
                        disabled={!online}
                        onClick={() => openEdit(u)}
                      >
                        <Pencil aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        tooltip="Reset password"
                        ariaLabel={`Reset password for ${u.displayName}`}
                        position="top"
                        align="end"
                        disabled={!online}
                        onClick={() => openReset(u)}
                      >
                        <KeyRound aria-hidden="true" />
                      </IconButton>
                      {u.active ? (
                        <IconButton
                          tooltip={isSelf ? 'Cannot suspend own account' : 'Suspend user'}
                          ariaLabel={`Suspend user ${u.displayName}`}
                          position="top"
                          align="end"
                          disabled={!online || isSelf}
                          onClick={() => openSuspend(u)}
                        >
                          <ShieldAlert aria-hidden="true" />
                        </IconButton>
                      ) : (
                        <IconButton
                          tooltip="Reactivate user"
                          ariaLabel={`Reactivate user ${u.displayName}`}
                          position="top"
                          align="end"
                          disabled={!online}
                          onClick={() => openReactivate(u)}
                        >
                          <ShieldCheck aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {view.mode !== 'list' && (
        <Dialog
          wide={view.mode === 'create' || view.mode === 'edit'}
          title={dialogTitle}
          close={() => {
            if (busy) return
            setTempPassword('')
            setError('')
            setView({ mode: 'list' })
          }}
        >
          <form onSubmit={submitForm}>
            {(view.mode === 'create' || view.mode === 'edit') && (
              <>
                <div className="form-row">
                  <label>
                    Full name
                    <input
                      required
                      disabled={busy}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Ada Lovelace"
                    />
                  </label>
                  <label>
                    Email
                    <input
                      type="email"
                      required
                      readOnly={view.mode === 'edit'}
                      aria-readonly={view.mode === 'edit'}
                      disabled={busy}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="member@company.com"
                    />
                  </label>
                </div>

                <label>
                  Role
                  <select
                    disabled={busy}
                    value={role}
                    onChange={(e) => {
                      const nextRole = e.target.value as MemberRole
                      setRole(nextRole)
                      setPermissionOverrides({})
                    }}
                  >
                    <option value="translator">
                      Translator — scoped access &amp; own user entries (customizable)
                    </option>
                    <option value="project_manager">
                      Project Manager (PM) — full glossary, catalog, import &amp; export
                      (customizable)
                    </option>
                    <option value="admin">
                      Admin — full access, user administration &amp; permanent deletion
                    </option>
                  </select>
                </label>

                {view.mode === 'create' && (
                  <div className="temp-pw-block">
                    <label>
                      Temporary password (mandatory change on first sign-in)
                      <div className="temp-pw-row">
                        <input
                          required
                          disabled={busy}
                          value={tempPassword}
                          onChange={(e) => setTempPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setTempPassword(generateTemporaryPassword())}
                        >
                          Generate
                        </button>
                        <IconButton
                          tooltip={copiedPw ? 'Copied' : 'Copy temporary password'}
                          title="Copy temporary password"
                          ariaLabel="Copy temporary password"
                          position="top"
                          align="end"
                          className={copiedPw ? 'copied-btn' : undefined}
                          onClick={() => void copyTempPassword()}
                        >
                          {copiedPw ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        </IconButton>
                      </div>
                    </label>
                    <small className="field-hint">
                      Minimum 6 characters (up to 72 UTF-8 bytes; non-ASCII characters count as more
                      than 1 byte). Automatically generated temporary passwords remain strong by
                      default. The backend blocks workspace access until the user sets a new
                      password.
                    </small>
                  </div>
                )}

                {renderGlobalPermissionsSection()}
                {renderGrantEditor()}
              </>
            )}

            {view.mode === 'reset' && (
              <div className="temp-pw-block">
                <p>
                  Reset password for <strong>{view.user.displayName}</strong> ({view.user.email})?
                  All active sessions will be revoked immediately and the user must choose a new
                  password at next sign-in.
                </p>
                <label>
                  New temporary password
                  <div className="temp-pw-row">
                    <input
                      required
                      disabled={busy}
                      value={tempPassword}
                      onChange={(e) => setTempPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setTempPassword(generateTemporaryPassword())}
                    >
                      Generate
                    </button>
                    <IconButton
                      tooltip={copiedPw ? 'Copied' : 'Copy temporary password'}
                      title="Copy temporary password"
                      ariaLabel="Copy temporary password"
                      position="top"
                      align="end"
                      className={copiedPw ? 'copied-btn' : undefined}
                      onClick={() => void copyTempPassword()}
                    >
                      {copiedPw ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    </IconButton>
                  </div>
                </label>
                <small className="field-hint">
                  Minimum 6 characters (up to 72 UTF-8 bytes; non-ASCII characters count as more than
                  1 byte). Generated temporary passwords remain strong by default.
                </small>
              </div>
            )}

            {view.mode === 'suspend' && (
              <>
                <p>
                  Suspend <strong>{view.user.displayName}</strong> ({view.user.email})? Workspace
                  access is denied immediately on the backend and all active sessions are signed
                  out.
                </p>
                <label className="checkbox-inline">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={suspectedCompromise}
                    onChange={(e) => setSuspectedCompromise(e.target.checked)}
                  />
                  Suspected credential compromise (keep suspended until prior access tokens expire)
                </label>
                <label>
                  Reason (optional)
                  <input
                    disabled={busy}
                    value={suspendReason}
                    onChange={(e) => setSuspendReason(e.target.value)}
                    placeholder="Offboarding, role change, or security review"
                  />
                </label>
              </>
            )}

            {view.mode === 'reactivate' && (
              <>
                <p>
                  Reactivate <strong>{view.user.displayName}</strong> ({view.user.email})?
                </p>
                {safeAfterIso && (
                  <aside className="warning">
                    <strong>Access-token expiry safeguard</strong>
                    <div>
                      Previously issued access tokens may remain valid until{' '}
                      <code>{new Date(safeAfterIso).toLocaleString()}</code>. For suspected
                      credential compromise, wait until that time passes before reactivating.
                    </div>
                    <label className="checkbox-inline">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={ackTokenWindow}
                        onChange={(e) => setAckTokenWindow(e.target.checked)}
                      />
                      I confirm reactivation is safe within the 60-minute token-expiry window.
                    </label>
                  </aside>
                )}
              </>
            )}

            {error && <p role="alert">{error}</p>}

            <footer>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setTempPassword('')
                  setError('')
                  setView({ mode: 'list' })
                }}
              >
                Cancel
              </button>
              <button
                className={view.mode === 'suspend' ? 'destructive' : 'primary'}
                disabled={
                  busy ||
                  !online ||
                  (view.mode === 'reactivate' && Boolean(safeAfterIso) && !ackTokenWindow)
                }
              >
                {busy
                  ? 'Saving…'
                  : view.mode === 'create'
                    ? 'Create user'
                    : view.mode === 'edit'
                      ? 'Save user'
                      : view.mode === 'reset'
                        ? 'Confirm password reset'
                        : view.mode === 'suspend'
                          ? 'Confirm suspend'
                          : 'Confirm reactivate'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </main>
  )
}
