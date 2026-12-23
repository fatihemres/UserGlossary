/**
 * Hash-based client router compatible with Firebase Hosting Spark, Cloudflare Pages,
 * offline PWA static-shell caching (canonical '/' only), page refresh, browser
 * Back/Forward navigation, and future V3 Tauri desktop apps.
 */
export type AppRoute =
  | 'glossary'
  | 'admin-users'
  | 'admin-terminology-audit'
  | 'admin-audit-history'

export const ROUTE_HASH: Record<AppRoute, string> = {
  glossary: '#/',
  'admin-users': '#/admin/users',
  'admin-terminology-audit': '#/admin/terminology-audit',
  'admin-audit-history': '#/admin/audit-history',
}

export function isAdminRoute(route: AppRoute): boolean {
  return route !== 'glossary'
}

function normalizePath(raw: string): string {
  const cleaned = raw
    .replace(/^#/, '')
    .split('?')[0]
    .replace(/\/+$/, '')
    .toLowerCase()
  return cleaned || '/'
}

export function parseRoute(hash: string, pathname = '/'): AppRoute {
  const candidate = hash && hash !== '#' ? normalizePath(hash) : normalizePath(pathname)
  if (candidate === '/admin/users') return 'admin-users'
  if (candidate === '/admin/terminology-audit') return 'admin-terminology-audit'
  if (candidate === '/admin/audit-history') return 'admin-audit-history'
  return 'glossary'
}

export function navigateTo(route: AppRoute): void {
  const target = ROUTE_HASH[route]
  if (window.location.hash !== target) {
    window.location.hash = target
  }
}
