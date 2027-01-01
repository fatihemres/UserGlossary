declare const __APP_VERSION__: string

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/

export function formatAppVersion(version: string): string {
  const clean = version.trim().replace(/^v/i, '')
  if (!SEMVER_RE.test(clean)) {
    throw new Error(`Invalid application version: ${version}`)
  }
  return `v${clean}`
}

export const APP_VERSION: string = __APP_VERSION__
export const APP_VERSION_LABEL: string = formatAppVersion(APP_VERSION)
