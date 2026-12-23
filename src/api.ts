import { createClient } from '@supabase/supabase-js'
import type { Action, Kind, Selection, Snapshot } from './domain/model'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
export const client =
  key &&
  !key.endsWith('REPLACE_ME') &&
  /^https:\/\/[^/]+\/?$|^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(url)
    ? createClient(url, key, {
        auth: { persistSession: false, detectSessionInUrl: false },
        global: {
          fetch: async (input, init) => {
            const result = await fetch(input, { ...init, cache: 'no-store' })
            if ((result.status === 401 || result.status === 403) && result.url.includes('/rest/v1/'))
              window.dispatchEvent(new Event('access-denied'))
            return result
          },
        },
      })
    : null

function fail(error: { code: string }): never {
  if (['42501', 'PGRST301', 'PGRST302', 'PGRST303'].includes(error.code))
    window.dispatchEvent(new Event('access-denied'))
  throw error
}

export async function revision() {
  const { data, error } = await client!.rpc('glossary_revision').abortSignal(AbortSignal.timeout(12000))
  if (error) fail(error)
  if (!Number.isSafeInteger(data)) throw new Error('Missing revision')
  return data as number
}

export async function read(scope: Selection) {
  const { data, error } = await client!
    .rpc('glossary_snapshot', {
      p_account: scope.accountId,
      p_source: scope.sourceLocale,
      p_target: scope.targetLocale,
    })
    .abortSignal(AbortSignal.timeout(30000))
  if (error) fail(error)
  if (!data || !Array.isArray(data.entries)) throw new Error('Missing snapshot')
  return data as Snapshot
}
export async function write(kind: Kind, action: Action, item: object) {
  const { data, error } = await client!.rpc('glossary_write', { kind, action, item })
  if (error) fail(error)
  return data as string
}

export function explain(error: unknown) {
  const { message: raw, code } = (error ?? {}) as { message?: unknown; code?: string }
  const message = typeof raw === 'string' ? raw : ''
  if (code === '42501' || code === 'PGRST301')
    return 'Access denied. Ask the project administrator to check your membership.'
  if (code === '23505') return 'This name or term already exists in this scope.'
  if (code === '23514' && (message?.includes('_safe_text') || message === 'Invalid catalog text'))
    return 'Remove unsupported characters and keep each field within 16,000 characters.'
  if (code === '23514' && message?.includes('valid_examples'))
    return 'Provide up to 4 complete examples, each within 4,000 characters.'
  if (code === '23514') return 'Check the fields. Product names All and General are reserved.'
  if (message === 'Default category cannot be changed')
    return 'The default General category cannot be renamed or archived.'
  if (message === 'Archived category exists')
    return 'An archived category with this name already exists. Restore it from the recycle bin first.'
  if (message === 'Cannot overwrite non-customer glossary entry')
    return 'Customer glossary updates cannot overwrite user-contributed or legacy entries.'
  if (message === 'Active dependents') return 'Move or archive active terms and products first.'
  if (message === 'Review alternatives')
    return 'Refresh and review overlapping translations. Only one conflicting translation may have blank notes.'
  if (message === 'Stale revision' || message?.startsWith('Inactive') || code === '23503')
    return 'This record or scope changed. Close and refresh before trying again.'
  return 'Could not confirm the request. Check the connection and refresh before retrying.'
}

export async function batch(op: string, context: object, items: object[]) {
  const { error } = await client!.rpc('glossary_batch', { op, context, items })
  if (error) fail(error)
}
export async function records(context: object) {
  const { data, error } = await client!.rpc('glossary_records', { context })
  if (error) fail(error)
  return data as (import('./domain/model').Entry & {
    kind?: 'account' | 'product' | 'category'
    at: string
    scope: string
    category?: string
    inactive: boolean
    inactiveProduct?: boolean
    inactiveCategory?: boolean
    actor: string
    operation: string
  })[]
}
