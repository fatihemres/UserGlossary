import type { Named } from './model'
import { readPreference, removePreference, writePreference } from '../platform/storage'

export const MAX_RECENT_ACCOUNTS = 5
export const RECENT_ACCOUNTS_PREFIX = 'ug-recent-accounts:'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function normalizeAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null
}

export function recentAccountsKey(userId: string): string {
  return RECENT_ACCOUNTS_PREFIX + userId
}

export function normalizeRecentAccountIds(
  raw: unknown,
  limit = MAX_RECENT_ACCOUNTS,
): string[] {
  if (!Array.isArray(raw) || limit <= 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const id = normalizeAccountId(item)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= limit) break
  }
  return out
}

export function readRecentAccountIds(userId: string): string[] {
  if (!userId) return []
  try {
    const raw = readPreference(recentAccountsKey(userId))
    if (!raw) return []
    return normalizeRecentAccountIds(JSON.parse(raw))
  } catch {
    return []
  }
}

export function writeRecentAccountIds(userId: string, ids: readonly string[]): string[] {
  if (!userId) return []
  const normalized = normalizeRecentAccountIds(ids)
  const key = recentAccountsKey(userId)
  if (normalized.length === 0) {
    removePreference(key)
  } else {
    writePreference(key, JSON.stringify(normalized))
  }
  return normalized
}

export function clearRecentAccountIds(userId: string): void {
  if (!userId) return
  removePreference(recentAccountsKey(userId))
}

export function recordRecentAccountId(
  userId: string,
  accountId: string,
  authorizedIds?: ReadonlySet<string>,
): string[] {
  if (!userId) return []
  const normalized = normalizeAccountId(accountId)
  const existing = readRecentAccountIds(userId)
  const filteredExisting = authorizedIds
    ? existing.filter((id) => authorizedIds.has(id))
    : existing
  if (!normalized || (authorizedIds && !authorizedIds.has(normalized))) {
    return writeRecentAccountIds(userId, filteredExisting)
  }
  const next = [normalized, ...filteredExisting.filter((id) => id !== normalized)]
  return writeRecentAccountIds(userId, next)
}

export function pruneRecentAccountIds(
  userId: string,
  authorizedIds: ReadonlySet<string>,
): string[] {
  if (!userId) return []
  const raw = readPreference(recentAccountsKey(userId))
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    removePreference(recentAccountsKey(userId))
    return []
  }
  const normalized = normalizeRecentAccountIds(parsed)
  const authorized = normalized.filter((id) => authorizedIds.has(id))
  const serialized = authorized.length > 0 ? JSON.stringify(authorized) : null
  if (serialized !== raw) {
    writeRecentAccountIds(userId, authorized)
  }
  return authorized
}

export type OrderedAccountGroups = {
  recent: Named[]
  remaining: Named[]
  all: Named[]
}

const compareAccountNames = (a: Named, b: Named) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)

export function orderAccountsForSelector(
  accounts: readonly Named[],
  recentIds: readonly string[],
  query = '',
  maxRecent = MAX_RECENT_ACCOUNTS,
): OrderedAccountGroups {
  const byId = new Map<string, Named>()
  for (const acct of accounts) {
    const id = acct.id.toLowerCase()
    if (!byId.has(id)) byId.set(id, acct)
  }

  const recentAll: Named[] = []
  const recentSet = new Set<string>()
  for (const id of normalizeRecentAccountIds(recentIds, recentIds.length)) {
    if (recentAll.length >= maxRecent) break
    const found = byId.get(id)
    if (!found || recentSet.has(id)) continue
    recentSet.add(id)
    recentAll.push(found)
  }

  const remainingAll: Named[] = []
  for (const [id, acct] of byId.entries()) {
    if (!recentSet.has(id)) remainingAll.push(acct)
  }
  remainingAll.sort(compareAccountNames)

  const foldedQuery = query.normalize('NFC').trim().toLocaleLowerCase()
  const matches = (acct: Named) =>
    !foldedQuery || acct.name.normalize('NFC').toLocaleLowerCase().includes(foldedQuery)

  const recent = recentAll.filter(matches)
  const remaining = remainingAll.filter(matches)
  return {
    recent,
    remaining,
    all: [...recent, ...remaining],
  }
}
