import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Named } from '../../src/domain/model'
import {
  clearRecentAccountIds,
  MAX_RECENT_ACCOUNTS,
  normalizeRecentAccountIds,
  orderAccountsForSelector,
  pruneRecentAccountIds,
  readRecentAccountIds,
  recentAccountsKey,
  recordRecentAccountId,
} from '../../src/domain/recentAccounts'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

const makeUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('recent accounts persistence and selector ordering', () => {
  const originalStorage = globalThis.localStorage
  const userA = makeUuid(100)
  const userB = makeUuid(200)

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: createMemoryStorage(),
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: originalStorage,
    })
  })

  it('persists at most 5 deduplicated UUIDs in MRU order without storing names or content', () => {
    const ids = [1, 2, 3, 4, 5, 6].map(makeUuid)
    for (const id of ids) {
      recordRecentAccountId(userA, id)
    }
    const stored = readRecentAccountIds(userA)
    expect(stored).toEqual([ids[5], ids[4], ids[3], ids[2], ids[1]])
    expect(stored).toHaveLength(MAX_RECENT_ACCOUNTS)

    // Re-selecting an earlier recent moves it to the top without duplicating
    const updated = recordRecentAccountId(userA, ids[2])
    expect(updated).toEqual([ids[2], ids[5], ids[4], ids[3], ids[1]])

    // Raw localStorage value holds strictly UUIDs — no names or extra properties
    const raw = localStorage.getItem(recentAccountsKey(userA))!
    expect(JSON.parse(raw)).toEqual(updated)
    expect(raw).not.toMatch(/name|notes|secret/i)
  })

  it('isolates recent accounts per user and clears cleanly on withdrawal', () => {
    const acct1 = makeUuid(1)
    const acct2 = makeUuid(2)
    recordRecentAccountId(userA, acct1)
    recordRecentAccountId(userB, acct2)

    expect(readRecentAccountIds(userA)).toEqual([acct1])
    expect(readRecentAccountIds(userB)).toEqual([acct2])

    clearRecentAccountIds(userA)
    expect(readRecentAccountIds(userA)).toEqual([])
    expect(localStorage.getItem(recentAccountsKey(userA))).toBeNull()
    expect(readRecentAccountIds(userB)).toEqual([acct2])
  })

  it('prunes unauthorized or malformed entries from storage and never renders them', () => {
    const authorized1 = makeUuid(1)
    const revoked2 = makeUuid(2)
    const authorized3 = makeUuid(3)
    localStorage.setItem(
      recentAccountsKey(userA),
      JSON.stringify([authorized1.toUpperCase(), 'Customer Secret Name', revoked2, authorized3]),
    )

    expect(normalizeRecentAccountIds(JSON.parse(localStorage.getItem(recentAccountsKey(userA))!))).toEqual([
      authorized1,
      revoked2,
      authorized3,
    ])

    const pruned = pruneRecentAccountIds(userA, new Set([authorized1, authorized3]))
    expect(pruned).toEqual([authorized1, authorized3])
    expect(JSON.parse(localStorage.getItem(recentAccountsKey(userA))!)).toEqual([
      authorized1,
      authorized3,
    ])

    // When all stored entries are revoked, remove the key completely
    expect(pruneRecentAccountIds(userA, new Set())).toEqual([])
    expect(localStorage.getItem(recentAccountsKey(userA))).toBeNull()
  })

  it('orders up to 5 authorized recent accounts first, remaining alphabetically, with zero duplicates and search filtering', () => {
    const accounts: Named[] = [
      { id: makeUuid(1), name: 'Zeta Corp', notes: '', revision: 1 },
      { id: makeUuid(2), name: 'Alpha Labs', notes: '', revision: 1 },
      { id: makeUuid(3), name: 'Gamma Systems', notes: '', revision: 1 },
      { id: makeUuid(4), name: 'Beta Media', notes: '', revision: 1 },
      { id: makeUuid(5), name: 'Delta Cloud', notes: '', revision: 1 },
      { id: makeUuid(6), name: 'Epsilon Tech', notes: '', revision: 1 },
      { id: makeUuid(7), name: 'Omega Retail', notes: '', revision: 1 },
    ]
    const unauthorizedId = makeUuid(99)
    const recentIds = [
      makeUuid(7),
      unauthorizedId,
      makeUuid(1),
      makeUuid(5),
      makeUuid(3),
      makeUuid(7), // duplicate
      makeUuid(6),
      makeUuid(4), // 6th valid -> must NOT be in top 5 recent
    ]

    const full = orderAccountsForSelector(accounts, recentIds)
    expect(full.recent.map((a) => a.name)).toEqual([
      'Omega Retail',
      'Zeta Corp',
      'Delta Cloud',
      'Gamma Systems',
      'Epsilon Tech',
    ])
    expect(full.remaining.map((a) => a.name)).toEqual(['Alpha Labs', 'Beta Media'])
    expect(full.all).toHaveLength(accounts.length)
    expect(new Set(full.all.map((a) => a.id)).size).toBe(accounts.length)

    // Search filters both groups while preserving recent-first then alphabetical order and zero duplicates
    const filtered = orderAccountsForSelector(accounts, recentIds, 'a')
    expect(filtered.recent.map((a) => a.name)).toEqual([
      'Omega Retail',
      'Zeta Corp',
      'Delta Cloud',
      'Gamma Systems',
    ])
    expect(filtered.remaining.map((a) => a.name)).toEqual(['Alpha Labs', 'Beta Media'])
    expect(new Set(filtered.all.map((a) => a.id)).size).toBe(filtered.all.length)
  })

  it('handles blocked or corrupted localStorage gracefully', () => {
    localStorage.setItem(recentAccountsKey(userA), '{not-valid-json')
    expect(readRecentAccountIds(userA)).toEqual([])
    expect(pruneRecentAccountIds(userA, new Set([makeUuid(1)]))).toEqual([])
    expect(localStorage.getItem(recentAccountsKey(userA))).toBeNull()

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError')
      },
    })
    expect(readRecentAccountIds(userA)).toEqual([])
    expect(recordRecentAccountId(userA, makeUuid(1))).toEqual([makeUuid(1)])
    expect(() => clearRecentAccountIds(userA)).not.toThrow()
  })
})
