import { readPreference, writePreference } from '../platform/storage'

export type Theme = 'light' | 'dark'
export const THEME_STORAGE_KEY = 'ug-theme'

export function resolveInitialTheme(
  stored: string | null,
  prefersDark: boolean,
): { theme: Theme; shouldPersist: boolean } {
  if (stored === 'light' || stored === 'dark') {
    return { theme: stored, shouldPersist: false }
  }
  const effective: Theme = prefersDark ? 'dark' : 'light'
  // Migrate an existing 'system' (or legacy invalid) preference to the current effective theme.
  return { theme: effective, shouldPersist: stored !== null }
}

export function loadTheme(prefersDark: boolean): Theme {
  const stored = readPreference(THEME_STORAGE_KEY)
  const { theme, shouldPersist } = resolveInitialTheme(stored, prefersDark)
  if (shouldPersist) {
    writePreference(THEME_STORAGE_KEY, theme)
  }
  return theme
}

export function saveTheme(theme: Theme): void {
  writePreference(THEME_STORAGE_KEY, theme)
}
