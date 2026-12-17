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

// Equivalent synthetic fixture to the independent forged-size case. Both
// headers understate the same 20 MiB member. Never inflate this in the test.
export function forged(original: Uint8Array) {
  const name = 'xl/pad.txt'
  const bytes = zipSync(
    { ...unzipSync(original), [name]: new Uint8Array(20 * 1024 * 1024).fill(65) },
    { level: 9 },
  )
  const data = Buffer.from(bytes)
  const local = data.indexOf(name),
    central = data.lastIndexOf(name)
  if (local < 30 || central <= local) throw new Error('Fixture error')
  data.writeUInt32LE(16, local - 30 + 22)
  data.writeUInt32LE(16, central - 46 + 24)
  return data
}
