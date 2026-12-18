import { Inflate, zipSync } from 'fflate'
import { SaxesParser } from 'saxes'
import { maxBytes, requireValid } from './common'

const budget = 16 * 1024 * 1024
const invalid = 'Invalid, damaged or unsupported workbook archive.'
const tooLarge = 'Workbook exceeds 16 MiB expanded or 200 members.'
const unsafe = 'Remove formulas, macros, embedded objects, links or unsafe XML before import.'
const utf8 = new TextDecoder('utf-8', { fatal: true })
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

// Classic single-disk ZIP. Check both directories, then inflate only bounded
// slices. No output buffer is allocated from a member's declared size.
function unpack(bytes: Uint8Array) {
  requireValid(bytes.length >= 22 && bytes.length <= maxBytes, invalid)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  const end = bytes.length - 22
  requireValid(u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20), invalid)
  const count = u16(end + 10)
  requireValid(count <= 200, tooLarge)
  const directory = u32(end + 16)
  requireValid(count && count === u16(end + 8) && directory + u32(end + 12) === end, invalid)
  const files: Record<string, Uint8Array> = Object.create(null)
  const names = new Set<string>()
  let pos = directory,
    total = 0
  const spans: [number, number][] = []
  for (let i = 0; i < count; i++) {
    requireValid(pos + 46 <= end && u32(pos) === 0x02014b50 && !u16(pos + 34), invalid)
    const flags = u16(pos + 8),
      method = u16(pos + 10),
      crc = u32(pos + 16)
    const compressed = u32(pos + 20),
      size = u32(pos + 24),
      local = u32(pos + 42)
    requireValid(size <= budget - total, tooLarge)
    requireValid(!(flags & ~0x80e) && (method === 0 || method === 8), invalid)
    const name = utf8.decode(bytes.subarray(pos + 46, pos + 46 + u16(pos + 28)))
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32)
    const key = name.toLowerCase()
    requireValid(
      pos <= end &&
        !names.has(key) &&
        /^[\w.[\] /-]+$/.test(name) &&
        !name.startsWith('/') &&
        !name.includes('//') &&
        !name.includes('..') &&
        !/(^|\/)(\.{1,2}|__proto__)(\/|$)/i.test(name),
      invalid,
    )
    names.add(key)
    requireValid(
      local + 30 <= directory &&
        u32(local) === 0x04034b50 &&
        flags === u16(local + 6) &&
        method === u16(local + 8),
      invalid,
    )
    const filenameEnd = local + 30 + u16(local + 26)
    const start = filenameEnd + u16(local + 28)
    let stop = start + compressed
    requireValid(
      stop <= directory && utf8.decode(bytes.subarray(local + 30, filenameEnd)) === name,
      invalid,
    )
    let info = local + 14
    if (flags & 8) {
      info = stop + (u32(stop) === 0x08074b50 ? 4 : 0)
      stop = info + 12
    }
    requireValid(
      stop <= directory && u32(info) === crc && u32(info + 4) === compressed && u32(info + 8) === size,
      invalid,
    )
    requireValid(!spans.some(([a, b]) => local < b && stop > a), invalid)
    spans.push([local, stop])
    let length = 0,
      checksum = -1
    const chunks: Uint8Array[] = []
    function consume(block: Uint8Array) {
      total += block.length
      length += block.length
      requireValid(total <= budget, tooLarge)
      requireValid(length <= size, 'Expanded workbook member exceeds declared size.')
      for (const byte of block) checksum = (checksum >>> 8) ^ crcTable[(checksum ^ byte) & 255]
      if (block.length) chunks.push(block)
    }
    const input = bytes.subarray(start, start + compressed)
    if (!method) consume(input)
    else {
      requireValid(compressed >= 2, invalid)
      const stream = new Inflate(consume)
      for (let j = 0; j < compressed; j += 1024)
        stream.push(input.subarray(j, j + 1024), j + 1024 >= compressed)
    }
    requireValid(length === size && ~checksum >>> 0 === crc, invalid)
    const value = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      value.set(chunk, offset)
      offset += chunk.length
    }
    files[name] = value
  }
  requireValid(pos === end && spans.reduce((n, [a, b]) => n + b - a, 0) === directory, invalid)
  return files
}

function inspect(value: Uint8Array) {
  const encoding =
    value[0] === 255 && value[1] === 254
      ? 'utf-16le'
      : value[0] === 254 && value[1] === 255
        ? 'utf-16be'
        : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(value)
  const parser = new SaxesParser({ xmlns: true })
  parser.on('xmldecl', ({ encoding: declared, version }) => {
    const enc = declared?.toLowerCase()
    requireValid(
      version === '1.0' && (!enc || enc === encoding || (enc === 'utf-16' && encoding !== 'utf-8')),
      unsafe,
    )
  })
  parser.on('doctype', () => requireValid(false, unsafe))
  parser.on('processinginstruction', () => requireValid(false, unsafe))
  parser.on('opentag', ({ local, attributes }) => {
    requireValid(
      !/^(f|formula[12]?|definedName|hyperlink|externalReference|oleObject|control|drawing|script|object|embeddedObject|ddeLink|oleLink)$/i.test(
        local,
      ),
      unsafe,
    )
    for (const attr of Object.values(attributes)) {
      const field = attr.local.toLowerCase(),
        v = attr.value.trim()
      if (field === 'targetmode') requireValid(v.toLowerCase() === 'internal', unsafe)
      // SheetJS declares an unused default for .bin even in plain XLSX.
      // No .bin member can pass the XML-only package check below.
      if (
        local === 'Default' &&
        attributes.Extension?.value === 'bin' &&
        field === 'contenttype' &&
        v === 'application/vnd.ms-excel.sheet.binary.macroEnabled.main'
      )
        continue
      if (field === 'contenttype' || field === 'type')
        requireValid(
          !/macroenabled|macrosheet|vbaproject|activex|oleobject|externalLink|hyperlink|\/package$|connections|attachedTemplate/i.test(
            v,
          ),
          unsafe,
        )
      if (field === 'target')
        requireValid(!/^(?:[a-z][a-z0-9+.-]*:|\/\/)|[\\%]/i.test(v.replace(/\s/g, '')), unsafe)
    }
  })
  try {
    parser.write(text).close()
  } catch {
    requireValid(false, unsafe)
  }
  if (encoding === 'utf-8') return value
  return new TextEncoder().encode(text.replace(/^<\?xml\s.*?\?>/s, ''))
}

export function checkedZip(bytes: Uint8Array) {
  const files = unpack(bytes)
  requireValid(files['xl/workbook.xml'] && files['[Content_Types].xml'] && files['_rels/.rels'], invalid)
  let total = 0
  for (const [name, value] of Object.entries(files)) {
    if (name.endsWith('/') && !value.length) continue
    requireValid(
      /\.(xml|rels)$/i.test(name) && !/vba|externalLinks|embeddings|macrosheets|activeX/i.test(name),
      unsafe,
    )
    files[name] = inspect(value)
    total += files[name].length
    requireValid(total <= budget, tooLarge)
  }
  return zipSync(files, { level: 0 })
}

// SheetJS normalizes decoded CRLF to LF. Read the original text runs when
// present, decoding OOXML escapes exactly once after XML entity resolution.
export function exactString(cell: { r?: string; v?: unknown }) {
  if (!cell.r || !/_x000d_|&#(?:13|x0*d);/i.test(cell.r)) return cell.v
  const parser = new SaxesParser({ fragment: true })
  let text = '',
    inText = false
  parser.on('opentag', (tag) => {
    inText = /(^|:)t$/.test(tag.name)
  })
  parser.on('text', (value) => {
    if (inText) text += value
  })
  parser.on('closetag', () => {
    inText = false
  })
  parser.write(cell.r).close()
  return text.replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}
