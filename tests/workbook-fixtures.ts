import { crc32, deflateRawSync } from 'node:zlib'
import { strToU8, unzipSync, zipSync } from 'fflate'

export function unsafeWorkbooks(original: Uint8Array) {
  const files = unzipSync(original)
  const cases: Record<string, Uint8Array> = {}
  function add(name: string, path: string, transform: (s: string) => string, wide = false) {
    const text = transform(new TextDecoder().decode(files[path]))
    const data = wide
      ? Buffer.from('\uFEFF' + text.replace('UTF-8', 'UTF-16'), 'utf16le')
      : strToU8(text)
    cases[name] = zipSync({ ...files, [path]: data })
  }
  add('formula', 'xl/worksheets/sheet1.xml', (s) =>
    s.replace(
      '<sheetData>',
      '<sheetData><x:f xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">2+2</x:f>',
    ),
  )
  add(
    'link',
    'xl/_rels/workbook.xml.rels',
    (s) => s.replace('<Relationship ', '<Relationship TargetMode="Ext&#101;rnal" '),
    true,
  )
  add('macro', '[Content_Types].xml', (s) =>
    s.replace('spreadsheetml.sheet.main', 'ms-excel.sheet.macroEnabled.main'),
  )
  add('unsafe', 'xl/workbook.xml', (s) => s.replace('?>', '?><!DOCTYPE workbook [<!ENTITY x "bad">]>'))
  add('object', 'xl/worksheets/sheet1.xml', (s) => s.replace('<sheetData>', '<oleObject/><sheetData>'))
  cases.binary = zipSync({ ...files, 'xl/embeddings/object.bin': new Uint8Array([1]) })
  return cases
}

// Use native DEFLATE and CRC for the large members. Store the compressed
// bytes verbatim so fflate handles the ZIP layout without compressing twice.
// Only the method, CRC and expanded size need updating in the two headers.
function paddedWorkbook(original: Uint8Array, name: string, pad: Uint8Array, declared = pad.length) {
  const compressed = deflateRawSync(pad, { level: 9 })
  const data = Buffer.from(zipSync({ ...unzipSync(original), [name]: [compressed, { level: 0 }] }))
  const central = data.lastIndexOf(name) - 46
  if (central < 0 || data.readUInt32LE(central) !== 0x02014b50) throw new Error('Missing ZIP entry')
  const local = data.readUInt32LE(central + 42)
  if (data.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid local ZIP header')
  const checksum = crc32(pad)
  for (const method of [local + 8, central + 10]) {
    data.writeUInt16LE(8, method) // DEFLATE
    data.writeUInt32LE(checksum, method + 6)
    data.writeUInt32LE(declared, method + 14)
  }
  return data
}

// Both headers understate the same 20 MiB member. Never inflate this in the test.
export function forged(original: Uint8Array) {
  return paddedWorkbook(original, 'xl/pad.txt', new Uint8Array(20 * 1024 * 1024).fill(65), 16)
}

export function oversizedWorkbook(original: Uint8Array) {
  // The pad alone fits the budget. The real workbook parts put the total over it.
  return paddedWorkbook(original, 'xl/pad.xml', new Uint8Array(48 * 1024 * 1024))
}
