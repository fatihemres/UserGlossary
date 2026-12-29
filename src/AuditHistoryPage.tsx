import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { IconButton } from './Tooltip'
import {
  accessAuditPage,
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  listAdminUsers,
  type AuthSessionBinding,
} from './api'
import { UI_LABELS } from './domain/labels'
import type { AdminAuditRecord, AdminUserRecord, MemberRole, PaginatedResult } from './domain/model'
import { ROLE_FULL_LABELS, ROLE_LABELS } from './domain/permissions'

const ACCESS_AUDIT_LABELS: Record<string, string> = {
  create_user: 'User created',
  update_user: 'User & permissions updated',
  reset_password: 'Password reset',
  suspend_user: 'User suspended',
  reactivate_user: 'User reactivated',
  complete_password_change: 'Password changed by user',
}

const ACCESS_AUDIT_BADGE: Record<string, string> = {
  create_user: 'status-added',
  update_user: 'status-updated',
  reset_password: 'status-ambiguous',
  suspend_user: 'status-invalid',
  reactivate_user: 'status-added',
  complete_password_change: 'status-updated',
}

type Props = {
  session: AuthSessionBinding
  online: boolean
}

export function AuditHistoryPage({ session, online }: Props) {
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [users, setUsers] = useState<AdminUserRecord[]>([])
  const [result, setResult] = useState<PaginatedResult<AdminAuditRecord>>({
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: 25,
    hasMore: false,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Server-side filters & pagination
  const [query, setQuery] = useState('')
  const [userId, setUserId] = useState('')
  const [action, setAction] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  useEffect(() => {
    if (!navigator.onLine || !isAuthSessionActive(session)) return
    let active = true
    listAdminUsers(session)
      .then((dir) => {
        if (active && mountedRef.current && isAuthSessionActive(session)) setUsers(dir.users)
      })
      .catch(() => {
        /* User filter preload is best-effort. */
      })
    return () => {
      active = false
    }
  }, [session])

  const loadPage = useCallback(async () => {
    if (!navigator.onLine || !isAuthSessionActive(session)) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const data = await accessAuditPage(
        {
          userId: userId || undefined,
          action: action || undefined,
          dateFrom: dateFrom ? `${dateFrom}T00:00:00.000Z` : undefined,
          dateTo: dateTo ? `${dateTo}T23:59:59.999Z` : undefined,
          query: query.trim() || undefined,
          page,
          pageSize,
        },
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setResult(data)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
      setError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) setLoading(false)
    }
  }, [userId, action, dateFrom, dateTo, query, page, pageSize, session])

  useEffect(() => {
    void loadPage()
  }, [loadPage])

  function resetFilters() {
    setQuery('')
    setUserId('')
    setAction('')
    setDateFrom('')
    setDateTo('')
    setPage(1)
  }

  const totalPages = Math.max(1, Math.ceil(result.totalCount / result.pageSize))
  const startIdx = result.totalCount === 0 ? 0 : (result.page - 1) * result.pageSize + 1
  const endIdx = Math.min(result.totalCount, result.page * result.pageSize)
  const hasFilters = Boolean(query || userId || action || dateFrom || dateTo)

  return (
    <main className="wrap admin-page">
      <div className="bar title">
        <div>
          <h1>{UI_LABELS.accessAuditTab}</h1>
          <small className="sync">
            Administrative and access activity: user creation, role and permission updates, password
            resets, suspensions, and reactivations.
          </small>
        </div>
        <div className="actions">
          {hasFilters && (
            <button type="button" onClick={resetFilters}>
              Reset filters
            </button>
          )}
          <IconButton
            tooltip="Refresh administrator log"
            ariaLabel="Refresh administrator log"
            align="end"
            disabled={loading || !online}
            onClick={() => void loadPage()}
          >
            <RefreshCw aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      {!online && <p role="alert">Offline. Reconnect to inspect administrator log records.</p>}
      {error && <p role="alert">{error}</p>}

      <section className="card admin-page-card">
        <div className="term-audit-filters">
          <input
            aria-label="Search administrator log"
            placeholder="Search actor, target, role, reason…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
          />
          <select
            aria-label="Filter administrator log by user"
            value={userId}
            onChange={(e) => {
              setUserId(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All users</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.displayName} ({ROLE_LABELS[u.role]})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter administrator log by action"
            value={action}
            onChange={(e) => {
              setAction(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All actions</option>
            <option value="create_user">User created</option>
            <option value="update_user">User &amp; permissions updated</option>
            <option value="reset_password">Password reset</option>
            <option value="suspend_user">User suspended</option>
            <option value="reactivate_user">User reactivated</option>
            <option value="complete_password_change">Password changed by user</option>
          </select>
          <div className="audit-date-pair">
            <input
              type="date"
              aria-label="Filter administrator log from date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value)
                setPage(1)
              }}
            />
            <input
              type="date"
              aria-label="Filter administrator log to date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value)
                setPage(1)
              }}
            />
          </div>
        </div>

        {loading ? (
          <p role="status">Loading administrator log…</p>
        ) : result.items.length === 0 ? (
          <p>No user administration activity matches the current filters.</p>
        ) : (
          <div className="audit-list page-list">
            {result.items.map((entry) => {
              const overrides =
                entry.details?.permissionOverrides &&
                typeof entry.details.permissionOverrides === 'object'
                  ? Object.entries(entry.details.permissionOverrides as Record<string, unknown>)
                  : []
              return (
                <article key={entry.id} className="audit-row term-audit-row">
                  <div className="bar">
                    <div className="audit-headline">
                      <span
                        className={`status-badge ${ACCESS_AUDIT_BADGE[entry.action] ?? 'status-updated'}`}
                      >
                        {ACCESS_AUDIT_LABELS[entry.action] ?? entry.action}
                      </span>
                      {entry.targetName && <strong dir="auto">{entry.targetName}</strong>}
                    </div>
                    <small>{new Date(entry.createdAt).toLocaleString()}</small>
                  </div>
                  <small className="audit-meta">
                    Actor: <strong>{entry.actorName}</strong>
                    {entry.actorRole ? (
                      <span className={`chip role-${entry.actorRole}`}>
                        {ROLE_LABELS[entry.actorRole]}
                      </span>
                    ) : null}
                    {entry.targetName ? <span>· Target: {entry.targetName}</span> : null}
                    {typeof entry.details?.role === 'string' ? (
                      <span>
                        · Role:{' '}
                        {ROLE_FULL_LABELS[entry.details.role as MemberRole] ?? entry.details.role}
                      </span>
                    ) : null}
                    {typeof entry.details?.grantCount === 'number' &&
                    entry.details.role !== 'admin' ? (
                      <span>· Scopes: {entry.details.grantCount}</span>
                    ) : null}
                    {entry.details?.customPermissions === true ? (
                      <span className="chip customer">Custom permissions</span>
                    ) : null}
                    {entry.details?.sessionsRevoked === true ? (
                      <span>· Sessions revoked</span>
                    ) : null}
                    {entry.details?.suspectedCompromise === true ? (
                      <span className="status-badge status-invalid">
                        Suspected compromise flagged
                      </span>
                    ) : null}
                    {typeof entry.details?.reason === 'string' && entry.details.reason ? (
                      <span>· Reason: {entry.details.reason}</span>
                    ) : null}
                  </small>
                  {overrides.length > 0 && (
                    <small className="field-hint">
                      Global overrides:{' '}
                      {overrides.map(([k, v]) => `${v ? '+' : '-'}${k}`).join(', ')}
                    </small>
                  )}
                </article>
              )
            })}
          </div>
        )}

        <div className="bar pagination-bar">
          <small className="field-hint">
            Showing {startIdx.toLocaleString()}–{endIdx.toLocaleString()} of{' '}
            {result.totalCount.toLocaleString()} item(s) · Page {result.page} of {totalPages}
          </small>
          <div className="actions">
            <select
              aria-label="Administrator log items per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setPage(1)
              }}
            >
              <option value={10}>10 / page</option>
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
            </select>
            <button
              type="button"
              disabled={loading || result.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft aria-hidden="true" />
              Previous
            </button>
            <button
              type="button"
              disabled={loading || !result.hasMore}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    </main>
  )
}
