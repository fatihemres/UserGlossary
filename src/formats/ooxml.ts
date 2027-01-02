import { Inflate, zipSync } from 'fflate'
import { SaxesParser } from 'saxes'
import { FormatError, maxBytes, requireValid } from './common'

const budget = 48 * 1024 * 1024
const invalid = 'Invalid, damaged or unsupported workbook archive.'
const tooLarge = 'Workbook exceeds 48 MiB expanded or 200 archive members.'
const utf8 = new TextDecoder('utf-8', { fatal: true })
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

const HYPERLINK_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
const DANGEROUS_FORMULA_EXPR =
  /\[|\b(?:WEBSERVICE|HYPERLINK|CALL|EXEC|REGISTER|RTD|SQL\.REQUEST|IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTFEED|IMPORTRANGE)\s*\(/i

// Harmless non-XML visual/print/comment parts commonly written by Excel, LibreOffice,
// Google Sheets and Apple Numbers. Validated for ZIP bounds/CRC during unpack, then
// stripped so untrusted media/printer/VML binaries never reach SheetJS.
const BENIGN_NON_XML_PART =
  /^(?:xl\/printerSettings\/[\w.-]+\.bin|docProps\/thumbnail\.[a-z0-9]+|xl\/media\/[^/]+|xl\/drawings\/[^/]+\.vml)$/i

// Unreferenced OPC trash tombstones written by Microsoft Office / Excel incremental saves
// (e.g. [trash]/0000.dat). Validated for ZIP bounds/budget/CRC during unpack, verified to be
// unreferenced by [Content_Types].xml and all .rels parts, and stripped before SheetJS.
const TRASH_PART_PREFIX = /^\[trash\]\//i
const UNREFERENCED_TRASH_PART = /^\[trash\]\/[0-9a-f]{4,8}\.dat$/i
const TRASH_REF_SEGMENT = /(?:^|\/)\[trash\](?:\/|$)/i

// SharePoint / Microsoft 365 document-library metadata parts under customXml/.
// Validated via strict XML inspection (allowing only the empty <?mso-contentType?> marker
// inside customXml/item<N>.xml) and then stripped so unused Office metadata never reaches SheetJS.
const CUSTOM_XML_PREFIX = /^customXml\//i
const CUSTOM_XML_ITEM = /^customXml\/item\d+\.xml$/i

const MACRO_PATH = /(?:^|\/)(?:vbaProject\.bin|vbaData\.xml|macrosheets\/|dialogsheets\/)/i
const EMBEDDED_PATH = /(?:^|\/)(?:embeddings\/|activeX\/|ctrlProps\/)/i
const EXTERNAL_PATH = /(?:^|\/)(?:externalLinks\/|connections\.xml|queryTables\/)/i

export type SheetVisibility = 'visible' | 'hidden' | 'veryHidden'

export type WorkbookSheetMeta = {
  name: string
  state: SheetVisibility
}

export type CheckedZipResult = {
  zip: Uint8Array
  sheets: WorkbookSheetMeta[]
  discardedTrashParts: string[]
}

function referencesTrash(raw: string): boolean {
  let current = raw.trim().replace(/\\/g, '/')
  for (let i = 0; i < 3; i++) {
    if (TRASH_REF_SEGMENT.test(current)) return true
    try {
      const decoded = decodeURIComponent(current).replace(/\\/g, '/')
      if (decoded === current) break
      current = decoded
    } catch {
      return /(?:^|\/)(?:\[|%5b)trash(?:\]|%5d)(?:\/|$)/i.test(current)
    }
  }
  return TRASH_REF_SEGMENT.test(current)
}

function hasControlChar(s: string) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

// Classic single-disk ZIP. Check both directories, then inflate only bounded
// slices. No output buffer is allocated from a member's declared size.
function unpack(bytes: Uint8Array) {
  requireValid(bytes.length >= 22 && bytes.length <= maxBytes, invalid)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)

  // Locate End-of-Central-Directory (supporting optional valid ZIP comment, zero trailing garbage).
  const minEnd = Math.max(0, bytes.length - 22 - 65535)
  let end = -1
  for (let pos = bytes.length - 22; pos >= minEnd; pos--) {
    if (u32(pos) === 0x06054b50 && pos + 22 + u16(pos + 20) === bytes.length) {
      end = pos
      break
    }
  }
  requireValid(end >= 0 && !u32(end + 4), invalid)
  const count = u16(end + 10)
  requireValid(count <= 200, tooLarge)
  const directory = u32(end + 16)
  requireValid(count && count === u16(end + 8) && directory + u32(end + 12) === end, invalid)

  const files: Record<string, Uint8Array> = Object.create(null)
  const names = new Set<string>()
  let pos = directory
  let total = 0
  const spans: [number, number][] = []

  for (let i = 0; i < count; i++) {
    requireValid(pos + 46 <= end && u32(pos) === 0x02014b50 && !u16(pos + 34), invalid)
    const flags = u16(pos + 8)
    const method = u16(pos + 10)
    const crc = u32(pos + 16)
    const compressed = u32(pos + 20)
    const size = u32(pos + 24)
    const local = u32(pos + 42)
    requireValid(size <= budget - total, tooLarge)
    requireValid(
      !(flags & 1),
      'Password-protected or encrypted workbooks are not supported. Save an unencrypted copy and retry.',
    )
    requireValid(!(flags & ~0x80e) && (method === 0 || method === 8), invalid)
    const name = utf8.decode(bytes.subarray(pos + 46, pos + 46 + u16(pos + 28)))
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32)
    const key = name.toLowerCase()
    requireValid(
      pos <= end &&
        name.length > 0 &&
        !names.has(key) &&
        !hasControlChar(name) &&
        !name.includes('\\') &&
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

    let length = 0
    let checksum = -1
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

type XmlInspectState = {
  sheets: WorkbookSheetMeta[]
  hasDatDefaultContentType: boolean
}

function inspectXml(name: string, value: Uint8Array, state: XmlInspectState) {
  const encoding =
    value[0] === 255 && value[1] === 254
      ? 'utf-16le'
      : value[0] === 254 && value[1] === 255
        ? 'utf-16be'
        : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(value)
  const lowerName = name.toLowerCase()
  const isWorkbook = lowerName === 'xl/workbook.xml'
  const isWorksheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(name)
  const isWorksheetRels = /^xl\/worksheets\/_rels\/[^/]+\.rels$/i.test(name)
  const isCustomXmlItem = CUSTOM_XML_ITEM.test(name)
  const isRels = /\.rels$/i.test(name)
  const isContentTypes = lowerName === '[content_types].xml'

  const parser = new SaxesParser({ xmlns: true })
  const stack: string[] = []
  let seenRoot = false
  let currentCellRef = ''
  let captureKind: '' | 'definedName' | 'ruleFormula' = ''
  let captured = ''

  parser.on('xmldecl', ({ encoding: declared, version }) => {
    const enc = declared?.toLowerCase()
    requireValid(
      version === '1.0' &&
        (!enc ||
          enc === encoding ||
          (enc === 'us-ascii' && encoding === 'utf-8') ||
          (enc === 'utf-16' && encoding !== 'utf-8')),
      `Unsafe XML declaration or mismatched encoding in ${name}.`,
    )
  })
  parser.on('doctype', () =>
    requireValid(
      false,
      `Workbook contains unsafe XML (DOCTYPE/entity declaration) in ${name}. Save a fresh values-only copy and retry.`,
    ),
  )
  parser.on('processinginstruction', ({ target, body }) => {
    const benignSharePointContentTypeMarker =
      isCustomXmlItem && !seenRoot && target === 'mso-contentType' && body.trim() === ''
    requireValid(
      benignSharePointContentTypeMarker,
      `Workbook contains unsafe XML (processing instruction) in ${name}. Save a fresh values-only copy and retry.`,
    )
  })
  parser.on('opentag', ({ local, attributes }) => {
    seenRoot = true
    const lower = local.toLowerCase()
    if (isWorksheet && lower === 'c') {
      currentCellRef = attributes.r?.value?.trim() ?? ''
    }

    if (isWorkbook && lower === 'sheet' && stack.includes('sheets')) {
      const sheetName = attributes.name?.value ?? ''
      const rawState = (attributes.state?.value ?? '').trim().toLowerCase()
      const visibility: SheetVisibility =
        !rawState || rawState === 'visible'
          ? 'visible'
          : rawState === 'veryhidden'
            ? 'veryHidden'
            : 'hidden'
      state.sheets.push({ name: sheetName, state: visibility })
    }

    // Always block embedded objects, ActiveX controls, scripts, DDE/OLE links, external workbook refs & table formulas.
    if (
      /^(?:externalReference|oleObject|control|script|object|embeddedObject|ddeLink|oleLink|webPr|connection|calculatedColumnFormula|totalsRowFormula)$/i.test(
        local,
      )
    ) {
      requireValid(
        false,
        `Workbook contains unsafe or active content (<${local}> in ${name}). Remove formulas, embedded objects, or links and save a values-only copy.`,
      )
    }

    // Worksheet cell formulas (<f> inside <sheetData>) are strictly rejected.
    if (isWorksheet && lower === 'f' && stack.includes('sheetdata')) {
      const where = currentCellRef ? ` at cell ${currentCellRef}` : ''
      requireValid(
        false,
        `Remove formulas before import: formula found in ${name}${where}. Copy and paste values only in Excel, then retry.`,
      )
    }

    // <formula>, <formula1>, <formula2> are allowed ONLY inside benign <dataValidation> or <cfRule>
    // (Excel dropdown lists & conditional formatting), and still checked for external links/functions.
    if (/^formula[12]?$/i.test(local)) {
      const inBenignUiRule =
        isWorksheet && (stack.includes('datavalidation') || stack.includes('cfrule'))
      requireValid(
        inBenignUiRule,
        `Remove formulas before import: <${local}> found in ${name}. Save a values-only copy and retry.`,
      )
      captureKind = 'ruleFormula'
      captured = ''
    }

    // <definedName>: allow benign AutoFilter / Print Area / plain A1 range names; block XLM macros & formula functions.
    if (lower === 'definedname') {
      for (const flag of ['function', 'vbProcedure', 'xlm', 'publishToServer']) {
        const val = attributes[flag]?.value?.trim().toLowerCase()
        requireValid(
          !val || val === '0' || val === 'false',
          `Workbook contains active macro definition (<definedName> in ${name}). Remove macros and retry.`,
        )
      }
      captureKind = 'definedName'
      captured = ''
    }

    // Relationships & Content Types validation
    if (isRels && lower === 'relationship') {
      const relType = (attributes.Type?.value ?? '').trim()
      const relTarget = (attributes.Target?.value ?? '').trim()
      const targetMode = (attributes.TargetMode?.value ?? 'Internal').trim().toLowerCase()

      requireValid(
        !/macroenabled|macrosheet|vbaproject|activex|oleobject|externalLink|\/package$|connections|attachedTemplate|control/i.test(
          relType,
        ),
        `Workbook contains unsafe active or external relationship (${relType}) in ${name}. Remove macros, embedded objects, or external links and retry.`,
      )

      requireValid(
        !referencesTrash(relTarget),
        `Workbook contains an unsafe reference to discarded package content (${relTarget}) in ${name}. Save a fresh .xlsx copy and retry.`,
      )

      if (targetMode !== 'internal') {
        // Allow ONLY benign http(s)/mailto cell hyperlinks inside worksheet rels (stripped on import; never executed).
        const benignCellHyperlink =
          isWorksheetRels &&
          relType === HYPERLINK_REL &&
          /^(?:https?:\/\/|mailto:)/i.test(relTarget) &&
          !hasControlChar(relTarget)
        requireValid(
          benignCellHyperlink,
          `Workbook contains an unsafe external link or relationship in ${name}. Remove external links and save a values-only copy.`,
        )
      } else {
        requireValid(
          !/^(?:[a-z][a-z0-9+.-]*:|\/\/)|\\/i.test(relTarget.replace(/\s/g, '')),
          `Workbook contains an unsafe relationship target in ${name}. Remove links and retry.`,
        )
      }
    } else if (isContentTypes) {
      if (lower === 'override') {
        const partName = (attributes.PartName?.value ?? '').trim()
        requireValid(
          !referencesTrash(partName),
          `Workbook declares an unsafe reference to discarded package content (${partName}) in [Content_Types].xml. Save a fresh .xlsx copy and retry.`,
        )
      }
      if (lower === 'default' && (attributes.Extension?.value ?? '').trim().toLowerCase() === 'dat') {
        state.hasDatDefaultContentType = true
      }
      for (const attr of Object.values(attributes)) {
        const field = attr.local.toLowerCase()
        const v = attr.value.trim()
        if (field !== 'contenttype') continue
        // SheetJS writes an unused default for .bin even in plain XLSX; printerSettings is harmless and stripped.
        if (
          local === 'Default' &&
          attributes.Extension?.value === 'bin' &&
          v === 'application/vnd.ms-excel.sheet.binary.macroEnabled.main'
        )
          continue
        if (v === 'application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings') continue
        requireValid(
          !/macroenabled|macrosheet|vbaproject|activex|oleobject|externalLink|\/package$|connections|attachedTemplate/i.test(
            v,
          ),
          `Workbook declares unsafe active macros, embedded objects, or external connections (${v}) in [Content_Types].xml. Save a standard macro-free .xlsx copy and retry.`,
        )
      }
    } else {
      for (const attr of Object.values(attributes)) {
        const field = attr.local.toLowerCase()
        const v = attr.value.trim()
        if (field === 'targetmode') {
          requireValid(
            v.toLowerCase() === 'internal',
            `Workbook contains an unsafe external target in ${name}. Remove external links and retry.`,
          )
        }
        if (field === 'contenttype' || field === 'type') {
          requireValid(
            !/macroenabled|macrosheet|vbaproject|activex|oleobject|externalLink|\/package$|connections|attachedTemplate/i.test(
              v,
            ),
            `Workbook contains unsafe active content (${v}) in ${name}. Remove formulas, macros, or embedded objects and retry.`,
          )
        }
      }
    }

    stack.push(lower)
  })

  parser.on('text', (chunk) => {
    if (captureKind) captured += chunk
  })

  parser.on('closetag', (tag) => {
    const lower = tag.local.toLowerCase()
    if (captureKind === 'definedName' && lower === 'definedname') {
      const expr = captured.trim()
      if (expr) {
        requireValid(
          !DANGEROUS_FORMULA_EXPR.test(expr) && !/[|()]/.test(expr),
          `Workbook contains a formula or external link in a defined name (${name}). Save a values-only copy and retry.`,
        )
      }
      captureKind = ''
      captured = ''
    } else if (captureKind === 'ruleFormula' && /^formula[12]?$/i.test(tag.local)) {
      const expr = captured.trim()
      if (expr) {
        requireValid(
          !DANGEROUS_FORMULA_EXPR.test(expr),
          `Workbook contains an external or unsafe formula inside a sheet rule (${name}). Save a values-only copy and retry.`,
        )
      }
      captureKind = ''
      captured = ''
    }
    if (isWorksheet && lower === 'c') currentCellRef = ''
    stack.pop()
  })

  try {
    parser.write(text).close()
  } catch (err) {
    if (err instanceof FormatError) throw err
    requireValid(
      false,
      `Unsafe or malformed XML found in ${name}. Save a fresh values-only copy from Excel and retry.`,
    )
  }

  if (encoding === 'utf-8') return value
  return new TextEncoder().encode(text.replace(/^<\?xml\s.*?\?>/s, ''))
}

export function inspectCheckedZip(bytes: Uint8Array): CheckedZipResult {
  const files = unpack(bytes)
  requireValid(
    files['xl/workbook.xml'] && files['[Content_Types].xml'] && files['_rels/.rels'],
    'Workbook is missing required Excel XML structure. Save a fresh .xlsx file and retry.',
  )

  const safeFiles: Record<string, Uint8Array> = Object.create(null)
  const xmlState: XmlInspectState = { sheets: [], hasDatDefaultContentType: false }
  const discardedTrashParts: string[] = []
  let total = 0

  for (const [name, value] of Object.entries(files)) {
    if (name.endsWith('/') && !value.length) continue
    requireValid(
      !MACRO_PATH.test(name),
      `Workbook contains macros or VBA code (${name}). Save a macro-free .xlsx file and retry.`,
    )
    requireValid(
      !EMBEDDED_PATH.test(name),
      `Workbook contains unsafe embedded objects or ActiveX controls (${name}). Remove embedded objects and retry.`,
    )
    requireValid(
      !EXTERNAL_PATH.test(name),
      `Workbook contains unsafe external links or data connections (${name}). Break external links and save a values-only copy.`,
    )

    if (TRASH_PART_PREFIX.test(name)) {
      requireValid(
        UNREFERENCED_TRASH_PART.test(name),
        `Workbook contains an unsafe or unsupported file (${name}). Remove formulas, macros, embedded objects, or links and retry.`,
      )
      // Verified for ZIP bounds, expansion budget & CRC during unpack; stripped so discarded binary
      // content never enters the repacked archive or reaches SheetJS.
      discardedTrashParts.push(name)
      continue
    }

    const isXml = /\.(xml|rels)$/i.test(name)
    if (isXml) {
      const normalized = inspectXml(name, value, xmlState)
      if (CUSTOM_XML_PREFIX.test(name)) {
        // Validated strictly for XML safety above; strip unused SharePoint/Office customXml
        // metadata so it never enters the repacked archive or reaches SheetJS.
        continue
      }
      safeFiles[name] = normalized
      total += normalized.length
      requireValid(total <= budget, tooLarge)
    } else if (BENIGN_NON_XML_PART.test(name)) {
      // Verified for ZIP bounds & CRC during unpack; stripped so binary media/printer settings never reach SheetJS.
      continue
    } else {
      requireValid(
        false,
        `Workbook contains an unsafe or unsupported file (${name}). Remove formulas, macros, embedded objects, or links and retry.`,
      )
    }
  }

  requireValid(
    !(discardedTrashParts.length > 0 && xmlState.hasDatDefaultContentType),
    'Workbook declares a content type for discarded .dat package entries in [Content_Types].xml. Save a fresh .xlsx copy and retry.',
  )

  return {
    zip: zipSync(safeFiles, { level: 0 }),
    sheets: xmlState.sheets,
    discardedTrashParts,
  }
}

export function checkedZip(bytes: Uint8Array) {
  return inspectCheckedZip(bytes).zip
}

// SheetJS normalizes decoded CRLF to LF. Read the original text runs when
// present, decoding OOXML escapes exactly once after XML entity resolution.
export function exactString(cell: { r?: string; v?: unknown }) {
  if (!cell.r || !/_x000d_|&#(?:13|x0*d);/i.test(cell.r)) return cell.v
  const parser = new SaxesParser({ fragment: true })
  let text = ''
  let inText = false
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
