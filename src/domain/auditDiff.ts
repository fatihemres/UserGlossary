import { UI_LABELS } from './labels'
import {
  partOfSpeechMeta,
  type TerminologyAuditAction,
  type TerminologyAuditRecord,
  type TerminologyOperationSource,
} from './model'

export type AuditFieldDiff = {
  field: string
  before: string
  after: string
}

export type AuditRecordDetail = {
  field: string
  value: string
}

export const TERM_AUDIT_ACTION_LABELS: Record<TerminologyAuditAction, string> = {
  create: 'Created',
  edit: 'Edited',
  archive: 'Soft-deleted',
  restore: 'Restored',
  permanent_delete: 'Permanently deleted',
}

export const TERM_AUDIT_ACTION_BADGE: Record<TerminologyAuditAction, string> = {
  create: 'status-added',
  edit: 'status-updated',
  archive: 'status-ambiguous',
  restore: 'status-added',
  permanent_delete: 'status-invalid',
}

export const OPERATION_SOURCE_LABELS: Record<TerminologyOperationSource, string> = {
  single: 'Single change',
  import: 'Import',
  merge_customer: 'Customer Glossary merge',
  bulk_move: 'Bulk product change',
  bulk_archive: 'Bulk soft-delete',
  bulk_restore: 'Bulk restore',
  category_reassign: 'Category reassignment',
}

export function formatExamplesSnapshot(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return '(none)'
  return raw
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return ''
      const ex = item as { mode?: string; source?: string; target?: string }
      if (ex.mode === 'bilingual') {
        return `${idx + 1}. ${ex.source ?? ''} → ${ex.target ?? ''}`
      }
      return `${idx + 1}. [Target only] ${ex.target ?? ''}`
    })
    .filter(Boolean)
    .join('\n')
}

export function formatSnapshotField(snap: Record<string, unknown> | null, key: string): string {
  if (!snap) return ''
  const v = snap[key]
  if (key === 'part_of_speech') {
    const pos = partOfSpeechMeta(typeof v === 'string' ? (v as never) : null)
    return pos ? `${pos.label} (${pos.abbrev})` : 'Unclassified'
  }
  if (key === 'provenance') {
    if (v === 'customer_glossary') return UI_LABELS.customerGlossary
    if (v === 'user_contribution') return UI_LABELS.userGlossary
    return 'Legacy / unrecorded'
  }
  if (key === 'product_name') {
    return typeof v === 'string' && v.trim() ? v : snap.product_id ? 'Product' : 'All'
  }
  if (key === 'category_name') {
    return typeof v === 'string' && v.trim() ? v : 'General'
  }
  if (key === 'examples') {
    return formatExamplesSnapshot(v)
  }
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)
}

const AUDITED_FIELDS: readonly [string, string][] = [
  ['source', 'Source'],
  ['target', 'Target'],
  ['category_name', 'Category'],
  ['product_name', 'Product'],
  ['part_of_speech', 'Part of Speech'],
  ['provenance', 'Glossary type'],
  ['notes', 'Notes'],
  ['examples', 'Example sentences'],
]

/**
 * Compute complete field-level before/after differences across all 8 audited
 * terminology fields (Source, Target, Category, Product, POS, Provenance, Notes, Examples).
 */
export function buildTerminologyAuditDiffs(
  rec: Pick<TerminologyAuditRecord, 'beforeSnapshot' | 'afterSnapshot'>,
): AuditFieldDiff[] {
  if (!rec.beforeSnapshot || !rec.afterSnapshot) return []
  const out: AuditFieldDiff[] = []
  for (const [key, label] of AUDITED_FIELDS) {
    const before = formatSnapshotField(rec.beforeSnapshot, key)
    const after = formatSnapshotField(rec.afterSnapshot, key)
    if (before !== after) {
      out.push({
        field: label,
        before: before || '(empty)',
        after: after || '(empty)',
      })
    }
  }
  return out
}

/**
 * Render readable field-by-field values for an entire terminology snapshot
 * (used for Created, Soft-deleted, Restored, and Permanently deleted full record inspection).
 */
export function describeTerminologySnapshot(
  snap: Record<string, unknown> | null,
): AuditRecordDetail[] {
  if (!snap) return []
  return AUDITED_FIELDS.map(([key, label]) => ({
    field: label,
    value: formatSnapshotField(snap, key) || '(empty)',
  }))
}
