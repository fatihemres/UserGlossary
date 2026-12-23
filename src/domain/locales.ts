/**
 * Curated BCP-47 localization locale catalog with human-readable labels,
 * regional names, native autonyms, and multi-field search filtering.
 */
import { locale } from './model'

export const CURATED_LOCALE_CODES: readonly string[] = [
  'en-US',
  'en-GB',
  'en-AU',
  'en-CA',
  'en-IE',
  'en-IN',
  'tr-TR',
  'ar-SA',
  'ar-AE',
  'ar-EG',
  'ar-MA',
  'ar-JO',
  'el-GR',
  'de-DE',
  'de-AT',
  'de-CH',
  'fr-FR',
  'fr-CA',
  'fr-BE',
  'fr-CH',
  'es-ES',
  'es-MX',
  'es-419',
  'es-AR',
  'es-CO',
  'es-US',
  'pt-BR',
  'pt-PT',
  'it-IT',
  'it-CH',
  'nl-NL',
  'nl-BE',
  'pl-PL',
  'ru-RU',
  'uk-UA',
  'cs-CZ',
  'sk-SK',
  'hu-HU',
  'ro-RO',
  'bg-BG',
  'hr-HR',
  'sr-RS',
  'sl-SI',
  'sv-SE',
  'da-DK',
  'nb-NO',
  'fi-FI',
  'et-EE',
  'lv-LV',
  'lt-LT',
  'he-IL',
  'fa-IR',
  'hi-IN',
  'bn-IN',
  'ta-IN',
  'ur-PK',
  'th-TH',
  'vi-VN',
  'id-ID',
  'ms-MY',
  'fil-PH',
  'ja-JP',
  'ko-KR',
  'zh-CN',
  'zh-TW',
  'zh-HK',
  'az-AZ',
  'ka-GE',
  'kk-KZ',
  'uz-UZ',
  'sw-KE',
  'af-ZA',
  'ca-ES',
  'eu-ES',
  'gl-ES',
  'ga-IE',
  'cy-GB',
  'is-IS',
  'mt-MT',
  'sq-AL',
  'mk-MK',
  'bs-BA',
  'hy-AM',
  'mn-MN',
  'km-KH',
  'lo-LA',
  'my-MM',
  'ne-NP',
  'si-LK',
  'am-ET',
] as const

export type LocaleOption = {
  code: string
  languageName: string
  regionName: string
  nativeName: string
  label: string
  searchText: string
}

const langNames = new Intl.DisplayNames(['en'], { type: 'language' })
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })

function safeDisplayName(display: Intl.DisplayNames, tag: string): string {
  try {
    return display.of(tag) ?? tag
  } catch {
    return tag
  }
}

function safeNativeLanguage(code: string): string {
  try {
    const native = new Intl.DisplayNames([code], { type: 'language' })
    const base = code.split('-')[0]
    return native.of(base) ?? ''
  } catch {
    return ''
  }
}

export function describeLocale(code: string): LocaleOption {
  const canonical = locale(code) ?? code.trim()
  const parts = canonical.split('-')
  const baseLang = parts[0] ?? canonical
  const regionCode = parts[parts.length - 1] ?? ''
  const languageName = safeDisplayName(langNames, baseLang)
  const regionName =
    regionCode && regionCode !== baseLang ? safeDisplayName(regionNames, regionCode) : ''
  const fullDisplay = safeDisplayName(langNames, canonical)
  const nativeName = safeNativeLanguage(canonical)
  const label = regionName ? `${languageName} (${regionName})` : fullDisplay
  const searchText = [canonical, languageName, regionName, fullDisplay, nativeName]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return {
    code: canonical,
    languageName,
    regionName,
    nativeName,
    label,
    searchText,
  }
}

export const LOCALE_CATALOG: readonly LocaleOption[] = CURATED_LOCALE_CODES.map(describeLocale)

const CATALOG_BY_CODE = new Map(LOCALE_CATALOG.map((o) => [o.code.toLowerCase(), o]))

export function localeDisplayLabel(code: string): string {
  const clean = code.trim()
  if (!clean) return ''
  const known = CATALOG_BY_CODE.get(clean.toLowerCase())
  if (known) return `${known.label} (${known.code})`
  const canonical = locale(clean)
  if (!canonical) return clean
  const desc = describeLocale(canonical)
  return `${desc.label} (${desc.code})`
}

export function filterLocaleOptions(
  query: string,
  extraCodes: readonly string[] = [],
): LocaleOption[] {
  const seen = new Set(LOCALE_CATALOG.map((o) => o.code))
  const pool: LocaleOption[] = [...LOCALE_CATALOG]
  for (const raw of extraCodes) {
    const canonical = locale(raw)
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical)
      pool.push(describeLocale(canonical))
    }
  }
  const q = query.trim().toLowerCase()
  if (!q) return pool
  const tokens = q.split(/\s+/).filter(Boolean)
  return pool.filter((opt) => tokens.every((tok) => opt.searchText.includes(tok)))
}
