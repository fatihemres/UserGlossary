/**
 * Platform-independent non-sensitive UI preference storage.
 * Never stores tokens, credentials, drafts, or private glossary records.
 */
export function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Optional preference storage. */
  }
}

export function removePreference(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    /* Optional preference storage. */
  }
}
