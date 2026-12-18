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
  const a = Array.from(label(account))
  const p = product === null ? [] : Array.from(label(product))
  const tag = checksum([account, product])
  const subset = selectedIds.length ? '__SELECTED-' + checksum([...selectedIds].sort()) : ''
  // Reserve five characters for the longest extension across all adapters.
  const suffix = '__' + tag + subset + '_USER_GLOSSARY_' + sourceLocale + '_' + targetLocale
  const stem = () => a.join('') + '__' + (product === null ? 'ALL' : 'PRODUCT-' + p.join('')) + suffix
  const bytes = (s: string) => utf8.encode(s.normalize('NFD')).length
  while (stem().length + 5 > 160 || bytes(stem()) + 5 > 200 || utf8.encode(stem()).length + 5 > 200) {
    if (a.length <= 1 && p.length <= 1) throw new Error('Invalid export locale length.')
    if (p.length <= 1 || (a.length > 1 && bytes(a.join('')) >= bytes(p.join('')))) a.pop()
    else p.pop()
  }
  return stem() + '.' + extension
}
