import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { Dialog } from './Editor'
import { IconButton } from './Tooltip'
import {
  explain,
  isAuthSessionActive,
  isStaleSessionError,
  listAdminUsers,
  read,
  terminologyAuditBatch,
  terminologyAuditPage,
  write,
  type AuthSessionBinding,
} from './api'
import {
  buildTerminologyAuditDiffs,
  describeTerminologySnapshot,
  OPERATION_SOURCE_LABELS,
  TERM_AUDIT_ACTION_BADGE,
  TERM_AUDIT_ACTION_LABELS,
} from './domain/auditDiff'
import { UI_LABELS } from './domain/labels'
import type {
  AdminUserRecord,
  Named,
  PaginatedResult,
  TerminologyAuditAction,
  TerminologyAuditBatchSummary,
  TerminologyAuditPageItem,
  TerminologyAuditRecord,
} from './domain/model'
import { ROLE_LABELS } from './domain/permissions'

type BatchExpansion = {
  loading: boolean
  error: string
  data: PaginatedResult<TerminologyAuditRecord> | null
}

type Props = {
  session: AuthSessionBinding
  online: boolean
}

export function TerminologyAuditPage({ session, online }: Props) {
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [users, setUsers] = useState<AdminUserRecord[]>([])
  const [accounts, setAccounts] = useState<Named[]>([])
  const [result, setResult] = useState<PaginatedResult<TerminologyAuditPageItem>>({
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: 25,
    hasMore: false,
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [banner, setBanner] = useState('')

  // Server-side filters & pagination
  const [query, setQuery] = useState('')
  const [userId, setUserId] = useState('')
  const [action, setAction] = useState('')
  const [operationSource, setOperationSource] = useState('')
  const [accountId, setAccountId] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  // Expanded grouped batches & per-entry actions
  const [expandedBatches, setExpandedBatches] = useState<Record<string, BatchExpansion>>({})
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [permDeleteTarget, setPermDeleteTarget] = useState<TerminologyAuditRecord | null>(null)
  const [permDeleteConfirmed, setPermDeleteConfirmed] = useState(false)
  const [permDeleteBusy, setPermDeleteBusy] = useState(false)

  useEffect(() => {
    if (!navigator.onLine || !isAuthSessionActive(session)) return
    let active = true
    Promise.all([
      listAdminUsers(session),
      read(
        { accountId: null, productId: null, sourceLocale: 'en-US', targetLocale: 'tr-TR' },
        session,
      ),
    ])
      .then(([dir, snap]) => {
        if (!active || !mountedRef.current || !isAuthSessionActive(session)) return
        setUsers(dir.users)
        setAccounts(snap.accounts)
      })
      .catch(() => {
        /* Filter dropdown preloads are best-effort; main audit query surfaces errors. */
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
      const data = await terminologyAuditPage(
        {
          userId: userId || undefined,
          action: action || undefined,
          operationSource: operationSource || undefined,
          accountId: accountId || undefined,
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
  }, [userId, action, operationSource, accountId, dateFrom, dateTo, query, page, pageSize, session])

  useEffect(() => {
    void loadPage()
  }, [loadPage])

  function resetFilters() {
    setQuery('')
    setUserId('')
    setAction('')
    setOperationSource('')
    setAccountId('')
    setDateFrom('')
    setDateTo('')
    setPage(1)
  }

  async function loadBatchDetails(batchId: string, batchPage = 1) {
    if (!isAuthSessionActive(session)) return
    setExpandedBatches((prev) => ({
      ...prev,
      [batchId]: { loading: true, error: '', data: prev[batchId]?.data ?? null },
    }))
    try {
      const data = await terminologyAuditBatch(batchId, batchPage, 25, session)
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setExpandedBatches((prev) => ({
        ...prev,
        [batchId]: { loading: false, error: '', data },
      }))
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setExpandedBatches((prev) => ({
        ...prev,
        [batchId]: {
          loading: false,
          error: isStaleSessionError(err) ? '' : explain(err),
          data: prev[batchId]?.data ?? null,
        },
      }))
    }
  }

  function toggleBatch(batchId: string) {
    if (expandedBatches[batchId]) {
      setExpandedBatches((prev) => {
        const next = { ...prev }
        delete next[batchId]
        return next
      })
    } else {
      void loadBatchDetails(batchId, 1)
    }
  }

  async function refreshAfterMutation(batchId?: string | null) {
    await loadPage()
    if (batchId && expandedBatches[batchId]) {
      const curBatchPage = expandedBatches[batchId].data?.page ?? 1
      await loadBatchDetails(batchId, curBatchPage)
    }
  }

  async function restoreEntry(rec: TerminologyAuditRecord) {
    if (
      !online ||
      !navigator.onLine ||
      !isAuthSessionActive(session) ||
      rec.currentState !== 'archived' ||
      !rec.currentRevision
    )
      return
    setRestoringId(rec.entryId)
    setError('')
    setBanner('')
    try {
      await write(
        'term',
        'restore',
        {
          id: rec.entryId,
          revision: rec.currentRevision,
        },
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      setBanner(`Restored "${rec.source}" → "${rec.target}" (${rec.accountName}).`)
      await refreshAfterMutation(rec.batchId)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
      setError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) setRestoringId(null)
    }
  }

  async function confirmPermanentDelete() {
    if (
      !permDeleteTarget ||
      !permDeleteConfirmed ||
      !online ||
      !navigator.onLine ||
      !isAuthSessionActive(session) ||
      permDeleteBusy ||
      !permDeleteTarget.currentRevision
    )
      return
    setPermDeleteBusy(true)
    setError('')
    setBanner('')
    try {
      await write(
        'term',
        'permanent_delete',
        {
          id: permDeleteTarget.entryId,
          revision: permDeleteTarget.currentRevision,
          confirmPermanentDelete: true,
        },
        session,
      )
      if (!mountedRef.current || !isAuthSessionActive(session)) return
      const label = `"${permDeleteTarget.source}" → "${permDeleteTarget.target}"`
      const targetBatchId = permDeleteTarget.batchId
      setPermDeleteTarget(null)
      setPermDeleteConfirmed(false)
      setBanner(
        `Permanently deleted ${label}. Its independent audit record has been preserved.`,
      )
      await refreshAfterMutation(targetBatchId)
    } catch (err) {
      if (!mountedRef.current || !isAuthSessionActive(session) || isStaleSessionError(err)) return
      setError(explain(err))
    } finally {
      if (mountedRef.current && isAuthSessionActive(session)) setPermDeleteBusy(false)
    }
  }

  function renderEntryCard(rec: TerminologyAuditRecord, nested = false) {
    const diffs = buildTerminologyAuditDiffs(rec)
    const beforeDetails = describeTerminologySnapshot(rec.beforeSnapshot)
    const afterDetails = describeTerminologySnapshot(rec.afterSnapshot)
    const showOpBadge = rec.operationSource && rec.operationSource !== 'single'
    const isArchived = rec.currentState === 'archived' && Boolean(rec.currentRevision)

    return (
      <article
        key={rec.id}
        className={nested ? 'audit-row term-audit-row nested' : 'audit-row term-audit-row'}
      >
        <div className="bar">
          <div className="audit-headline">
            <span className={`status-badge ${TERM_AUDIT_ACTION_BADGE[rec.action]}`}>
              {TERM_AUDIT_ACTION_LABELS[rec.action]}
            </span>
            {showOpBadge && (
              <span className="chip">
                {OPERATION_SOURCE_LABELS[rec.operationSource!]}
              </span>
            )}
            <strong dir="auto">{rec.source}</strong> → <strong dir="auto">{rec.target}</strong>
          </div>
          <small>{new Date(rec.createdAt).toLocaleString()}</small>
        </div>

        <small className="audit-meta">
          Actor: <strong>{rec.actorName}</strong>
          {rec.actorRole ? (
            <span className={`chip role-${rec.actorRole}`}>{ROLE_LABELS[rec.actorRole]}</span>
          ) : null}
          <span>
            · {rec.accountName} › {rec.productName} · {rec.sourceLocale} → {rec.targetLocale}
          </span>
          {rec.currentState === 'deleted' && rec.action !== 'permanent_delete' && (
            <span className="status-badge status-invalid">Permanently deleted</span>
          )}
        </small>

        {diffs.length > 0 && (
          <div className="audit-diff-table" aria-label="Field-level changes">
            {diffs.map((d) => (
              <div key={d.field} className="audit-diff-row">
                <strong>{d.field}</strong>
                <del dir="auto">{d.before}</del>
                <span aria-hidden="true">→</span>
                <ins dir="auto">{d.after}</ins>
              </div>
            ))}
          </div>
        )}

        {(beforeDetails.length > 0 || afterDetails.length > 0) && (
          <details className="audit-snapshot-details">
            <summary>
              {rec.action === 'permanent_delete'
                ? 'Preserved record snapshot'
                : rec.action === 'create'
                  ? 'Created record values'
                  : 'Original & updated record values'}
            </summary>
            <div className="audit-snapshot-grid">
              {beforeDetails.length > 0 && (
                <div className="audit-snapshot-col">
                  <span className="detail-label">
                    {rec.action === 'permanent_delete' ? 'Deleted record values' : 'Original values'}
                  </span>
                  <dl className="audit-dl">
                    {beforeDetails.map((d) => (
                      <div key={d.field}>
                        <dt>{d.field}</dt>
                        <dd dir="auto">{d.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {afterDetails.length > 0 && (
                <div className="audit-snapshot-col">
                  <span className="detail-label">
                    {rec.action === 'create' ? 'Saved values' : 'Updated values'}
                  </span>
                  <dl className="audit-dl">
                    {afterDetails.map((d) => (
                      <div key={d.field}>
                        <dt>{d.field}</dt>
                        <dd dir="auto">{d.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          </details>
        )}

        {rec.action === 'archive' && isArchived && (
          <div className="bar audit-restore-bar">
            <small className="field-hint">Currently soft-deleted (archived)</small>
            <div className="actions">
              <button
                type="button"
                disabled={!online || restoringId === rec.entryId}
                onClick={() => void restoreEntry(rec)}
              >
                <RotateCcw aria-hidden="true" />
                {restoringId === rec.entryId ? 'Restoring…' : 'Restore entry'}
              </button>
              <button
                type="button"
                className="danger plain"
                disabled={!online || restoringId === rec.entryId}
                onClick={() => {
                  setPermDeleteTarget(rec)
                  setPermDeleteConfirmed(false)
                  setError('')
                }}
              >
                <Trash2 aria-hidden="true" />
                {UI_LABELS.permanentDelete}
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }

  function renderBatchCard(batch: TerminologyAuditBatchSummary) {
    const exp = expandedBatches[batch.batchId]
    const isExpanded = Boolean(exp)
    const breakdown = (Object.entries(batch.actionCounts) as [TerminologyAuditAction, number][])
      .filter(([, n]) => n > 0)
      .map(([act, n]) => ({ act, n }))

    return (
      <article key={batch.id} className="audit-row term-audit-row batch-audit-row">
        <div className="bar">
          <div className="audit-headline">
            <span className="chip customer">
              <Layers aria-hidden="true" />
              {OPERATION_SOURCE_LABELS[batch.operationSource]}
            </span>
            <strong>{batch.entryCount.toLocaleString()} entries</strong>
            {breakdown.map(({ act, n }) => (
              <span key={act} className={`status-badge ${TERM_AUDIT_ACTION_BADGE[act]}`}>
                {n.toLocaleString()} {TERM_AUDIT_ACTION_LABELS[act]}
              </span>
            ))}
          </div>
          <small>{new Date(batch.createdAt).toLocaleString()}</small>
        </div>

        <small className="audit-meta">
          Actor: <strong>{batch.actorName}</strong>
          {batch.actorRole ? (
            <span className={`chip role-${batch.actorRole}`}>{ROLE_LABELS[batch.actorRole]}</span>
          ) : null}
          <span>
            · {batch.accountName} › {batch.productName} · {batch.sourceLocale} → {batch.targetLocale}
          </span>
        </small>

        {batch.sampleSources.length > 0 && (
          <small className="field-hint">
            Sample terms: {batch.sampleSources.join(', ')}
            {batch.entryCount > batch.sampleSources.length
              ? ` (+${(batch.entryCount - batch.sampleSources.length).toLocaleString()} more)`
              : ''}
          </small>
        )}

        <div className="bar audit-restore-bar">
          <button
            type="button"
            aria-expanded={isExpanded}
            onClick={() => toggleBatch(batch.batchId)}
          >
            {isExpanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            {isExpanded
              ? 'Collapse entries'
              : `Expand entries (${batch.entryCount.toLocaleString()})`}
          </button>
        </div>

        {exp && (
          <div className="batch-entries-container">
            {exp.loading && <p role="status">Loading batch entries…</p>}
            {exp.error && <p role="alert">{exp.error}</p>}
            {exp.data && (
              <>
                <div className="audit-list page-list">
                  {exp.data.items.map((item) => renderEntryCard(item, true))}
                </div>
                {exp.data.totalCount > exp.data.pageSize && (
                  <div className="bar pagination-bar">
                    <small className="field-hint">
                      Batch page {exp.data.page} of{' '}
                      {Math.max(1, Math.ceil(exp.data.totalCount / exp.data.pageSize))} (
                      {exp.data.totalCount.toLocaleString()} entries)
                    </small>
                    <div className="actions">
                      <button
                        type="button"
                        disabled={exp.loading || exp.data.page <= 1}
                        onClick={() => void loadBatchDetails(batch.batchId, exp.data!.page - 1)}
                      >
                        <ChevronLeft aria-hidden="true" />
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={exp.loading || !exp.data.hasMore}
                        onClick={() => void loadBatchDetails(batch.batchId, exp.data!.page + 1)}
                      >
                        Next
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </article>
    )
  }

  const totalPages = Math.max(1, Math.ceil(result.totalCount / result.pageSize))
  const startIdx = result.totalCount === 0 ? 0 : (result.page - 1) * result.pageSize + 1
  const endIdx = Math.min(result.totalCount, result.page * result.pageSize)
  const hasFilters = Boolean(
    query || userId || action || operationSource || accountId || dateFrom || dateTo,
  )

  return (
    <main className="wrap admin-page">
      <div className="bar title">
        <div>
          <h1>{UI_LABELS.terminologyAuditTab}</h1>
          <small className="sync">
            Immutable record of all terminology creations, edits, imports, bulk changes, soft
            deletions, restorations, and permanent deletions.
          </small>
        </div>
        <div className="actions">
          {hasFilters && (
            <button type="button" onClick={resetFilters}>
              Reset filters
            </button>
          )}
          <IconButton
            tooltip="Refresh terminology log"
            ariaLabel="Refresh terminology log"
            align="end"
            disabled={loading || !online}
            onClick={() => void loadPage()}
          >
            <RefreshCw aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      {!online && (
        <p role="alert">Offline. Reconnect to inspect terminology log records.</p>
      )}
      {banner && <p role="status">{banner}</p>}
      {error && <p role="alert">{error}</p>}

      <section className="card admin-page-card">
        <div className="term-audit-filters">
          <input
            aria-label="Search terminology log"
            placeholder="Search source, target, notes, actor…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
          />
          <select
            aria-label="Filter terminology log by user"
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
            aria-label="Filter terminology log by action"
            value={action}
            onChange={(e) => {
              setAction(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All actions</option>
            <option value="create">Created</option>
            <option value="edit">Edited</option>
            <option value="archive">Soft-deleted</option>
            <option value="restore">Restored</option>
            <option value="permanent_delete">Permanently deleted</option>
          </select>
          <select
            aria-label="Filter terminology log by operation"
            value={operationSource}
            onChange={(e) => {
              setOperationSource(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All operations</option>
            <option value="single">Single changes</option>
            <option value="import">Imports</option>
            <option value="merge_customer">Customer Glossary merges</option>
            <option value="bulk_move">Bulk product changes</option>
            <option value="bulk_archive">Bulk soft-deletes</option>
            <option value="bulk_restore">Bulk restores</option>
            <option value="category_reassign">Category reassignments</option>
          </select>
          <select
            aria-label="Filter terminology log by account"
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <div className="audit-date-pair">
            <input
              type="date"
              aria-label="Filter terminology log from date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value)
                setPage(1)
              }}
            />
            <input
              type="date"
              aria-label="Filter terminology log to date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value)
                setPage(1)
              }}
            />
          </div>
        </div>

        {loading ? (
          <p role="status">Loading terminology log…</p>
        ) : result.items.length === 0 ? (
          <p>No terminology activity matches the current filters.</p>
        ) : (
          <div className="audit-list page-list">
            {result.items.map((item) =>
              item.kind === 'batch' ? renderBatchCard(item) : renderEntryCard(item),
            )}
          </div>
        )}

        <div className="bar pagination-bar">
          <small className="field-hint">
            Showing {startIdx.toLocaleString()}–{endIdx.toLocaleString()} of{' '}
            {result.totalCount.toLocaleString()} item(s) · Page {result.page} of {totalPages}
          </small>
          <div className="actions">
            <select
              aria-label="Terminology log items per page"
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

      {permDeleteTarget && (
        <Dialog
          title="Permanently delete term"
          close={() => {
            if (permDeleteBusy) return
            setPermDeleteTarget(null)
            setPermDeleteConfirmed(false)
          }}
        >
          <section className="perm-delete-confirm" aria-label="Permanent deletion confirmation">
            <aside className="warning">
              <strong>Permanently delete soft-deleted entry?</strong>
              <p>
                <strong dir="auto">{permDeleteTarget.source}</strong> →{' '}
                <strong dir="auto">{permDeleteTarget.target}</strong>
              </p>
              <p>
                {permDeleteTarget.accountName} › {permDeleteTarget.productName} ·{' '}
                {permDeleteTarget.sourceLocale} → {permDeleteTarget.targetLocale}
              </p>
              <p>
                This action is Admin-only and cannot be undone. The glossary record will be
                permanently removed while an independent permanent-deletion audit record and full
                historical snapshot are preserved in {UI_LABELS.terminologyAuditTab}.
              </p>
              <label className="checkbox-inline">
                <input
                  type="checkbox"
                  disabled={permDeleteBusy}
                  checked={permDeleteConfirmed}
                  onChange={(e) => setPermDeleteConfirmed(e.target.checked)}
                />
                I understand this entry will be permanently removed while preserving its independent
                audit history.
              </label>
            </aside>
            <footer>
              <button
                type="button"
                disabled={permDeleteBusy}
                onClick={() => {
                  setPermDeleteTarget(null)
                  setPermDeleteConfirmed(false)
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="destructive"
                disabled={permDeleteBusy || !online || !permDeleteConfirmed}
                onClick={() => void confirmPermanentDelete()}
              >
                {permDeleteBusy ? 'Deleting…' : 'Confirm permanent deletion'}
              </button>
            </footer>
          </section>
        </Dialog>
      )}
    </main>
  )
}
