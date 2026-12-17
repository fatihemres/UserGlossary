const utf8 = new TextEncoder()

function label(name: string) {
  const safe = name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_')
  let result = ''
  for (const char of safe) {
    if (utf8.encode(result + char).length > 72) break
    result += char
  }
  return result || '_'
}

// FNV-1a over the original name tuple, before lossy display transformations.
function checksum(parts: (string | null)[]) {
  let hash = 0xcbf29ce484222325n
  for (const byte of utf8.encode(JSON.stringify(parts))) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return hash.toString(16).padStart(16, '0')
}

export function exportFilename(
  account: string,
  product: string | null,
  sourceLocale: string,
  targetLocale: string,
  extension: string,
  selectedIds: readonly string[] = [],
) {
  const filter = product === null ? 'ALL' : 'PRODUCT-' + label(product)
  const tag = checksum([account, product])
  const subset = selectedIds.length ? '__SELECTED-' + checksum([...selectedIds].sort()) : ''
  return `${label(account)}__${filter}__${tag}${subset}_USER_GLOSSARY_${sourceLocale}_${targetLocale}.${extension}`
}
