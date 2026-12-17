import type { Scope, Term } from './glossary'

export type Named = { id: string; name: string; notes: string; revision: number }
export type Entry = Term & { revision: number }
export type Snapshot = {
  accounts: Named[]
  products: Named[]
  entries: Entry[]
  accountId: string | null
  revision: number
  changedAt: string
}
export type Selection = Omit<Scope, 'accountId'> & { accountId: string | null }
export const defaults: Selection = {
  accountId: null,
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}
export type Kind = 'account' | 'product' | 'term'
export type Action = 'create' | 'edit' | 'archive' | 'restore'
export function locale(value: string) {
  try {
    const [code] = Intl.getCanonicalLocales(value.trim())
    return /^[a-z]{2,3}(-[A-Z][a-z]{3})?-([A-Z]{2}|[0-9]{3})$/.test(code) ? code : null
  } catch {
    return null
  }
}
export function productName(products: Named[], id: string | null) {
  if (!id) return 'General'
  const product = products.find((p) => p.id === id)
  if (!product) throw new Error('Product no longer available.')
  return product.name
}
