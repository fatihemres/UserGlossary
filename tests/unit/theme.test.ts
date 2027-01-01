import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  loadTheme,
  resolveInitialTheme,
  saveTheme,
  THEME_STORAGE_KEY,
} from '../../src/domain/theme'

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

describe('appearance theme resolution and System migration', () => {
  const originalStorage = globalThis.localStorage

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

  it('migrates an existing System preference to the current effective theme and persists it', () => {
    expect(resolveInitialTheme('system', true)).toEqual({ theme: 'dark', shouldPersist: true })
    expect(resolveInitialTheme('system', false)).toEqual({ theme: 'light', shouldPersist: true })

    localStorage.setItem(THEME_STORAGE_KEY, 'system')
    expect(loadTheme(true)).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    localStorage.setItem(THEME_STORAGE_KEY, 'system')
    expect(loadTheme(false)).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('preserves explicit Light and Dark preferences regardless of OS scheme', () => {
    expect(resolveInitialTheme('light', true)).toEqual({ theme: 'light', shouldPersist: false })
    expect(resolveInitialTheme('dark', false)).toEqual({ theme: 'dark', shouldPersist: false })

    saveTheme('dark')
    expect(loadTheme(false)).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    saveTheme('light')
    expect(loadTheme(true)).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('defaults fresh browsers to effective scheme without writing storage until selection', () => {
    expect(loadTheme(true)).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()

    expect(loadTheme(false)).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
  })

  it('recovers safely when localStorage is unavailable or holds invalid values', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia')
    expect(loadTheme(true)).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError')
      },
    })
    expect(loadTheme(false)).toBe('light')
    expect(() => saveTheme('dark')).not.toThrow()
  })
})
