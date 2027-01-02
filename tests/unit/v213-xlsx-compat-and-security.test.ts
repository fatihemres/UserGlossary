import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import * as X from 'xlsx'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { checkedZip, inspectCheckedZip } from '../../src/formats/ooxml'
import { parseWorkbook } from '../../src/formats/excel'
import { FIELD_INDEX, mapping, preview } from '../../src/domain/preview'
import { headers } from '../../src/formats/common'
import { DEFAULT_CATEGORY_ID, type Snapshot } from '../../src/domain/model'
import type { Scope } from '../../src/domain/glossary'

const scope: Scope = {
  accountId: '00000000-0000-4000-8000-0000000000aa',
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}

const snapshot: Snapshot = {
  accountId: scope.accountId,
  accounts: [{ id: scope.accountId, name: 'Synthetic Medical Localization', notes: '', revision: 1 }],
  products: [],
  categories: [{ id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 }],
  entries: [],
  revision: 1,
  changedAt: '2027-01-02T12:00:00Z',
}

type SyntheticSheetSpec = {
  name: string
  rows: string[][]
  state?: 'visible' | 'hidden' | 'veryHidden' | 'Hidden'
  merges?: X.Range[]
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function buildSyntheticXlsx(
  sheets: SyntheticSheetSpec[],
  extraFiles?: Record<string, Uint8Array>,
  options?: { includeSharePointCustomXml?: boolean },
): Uint8Array {
  const book = X.utils.book_new()
  for (const spec of sheets) {
    const ws = X.utils.aoa_to_sheet(spec.rows)
    if (spec.merges?.length) ws['!merges'] = spec.merges
    X.utils.book_append_sheet(book, ws, spec.name)
  }
  const base = new Uint8Array(
    X.write(book, { bookType: 'xlsx', type: 'array', bookSST: true, compression: true }),
  )
  const files = unzipSync(base)

  let wbXml = strFromU8(files['xl/workbook.xml'])
  for (const spec of sheets) {
    if (!spec.state || spec.state === 'visible') continue
    const escapedName = escapeXmlAttr(spec.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(<sheet\\b[^>]*name="${escapedName}"[^>]*?)(\\/?>)`)
    wbXml = wbXml.replace(re, `$1 state="${spec.state}"$2`)
  }
  files['xl/workbook.xml'] = strToU8(wbXml)

  const merged: Record<string, Uint8Array> = { ...files }

  if (options?.includeSharePointCustomXml) {
    merged['[Content_Types].xml'] = strToU8(
      strFromU8(merged['[Content_Types].xml']).replace(
        '</Types>',
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
          '<Override PartName="/customXml/itemProps2.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
          '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' +
          '</Types>',
      ),
    )
    merged['xl/_rels/workbook.xml.rels'] = strToU8(
      strFromU8(merged['xl/_rels/workbook.xml.rels']).replace(
        '</Relationships>',
        '<Relationship Id="rIdCxml1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/>' +
          '<Relationship Id="rIdCxml2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item2.xml"/>' +
          '</Relationships>',
      ),
    )
    merged['customXml/item1.xml'] = strToU8(
      '<?xml version="1.0" encoding="utf-8"?><ct:contentTypeSchema xmlns:ct="http://schemas.microsoft.com/office/2006/metadata/contentType"/>',
    )
    merged['customXml/item2.xml'] = strToU8(
      '<?mso-contentType?><FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"><Display>DocumentLibraryForm</Display><Edit>DocumentLibraryForm</Edit><New>DocumentLibraryForm</New></FormTemplates>',
    )
    merged['customXml/itemProps1.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{11111111-1111-4111-8111-111111111111}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>',
    )
    merged['customXml/itemProps2.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{22222222-2222-4222-8222-222222222222}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"/></ds:schemaRefs></ds:datastoreItem>',
    )
    merged['customXml/_rels/item1.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>',
    )
    merged['customXml/_rels/item2.xml.rels'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps2.xml"/></Relationships>',
    )
    merged['docProps/custom.xml'] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ContentTypeId"><vt:lpwstr>0x010100TEST</vt:lpwstr></property></Properties>',
    )
  }

  if (extraFiles) {
    for (const [k, v] of Object.entries(extraFiles)) merged[k] = v
  }
  return zipSync(merged, { level: 6 })
}

function paddedMemberWorkbook(
  original: Uint8Array,
  name: string,
  pad: Uint8Array,
  declared = pad.length,
): Uint8Array {
  const compressed = deflateRawSync(pad, { level: 9 })
  const data = Buffer.from(zipSync({ ...unzipSync(original), [name]: [compressed, { level: 0 }] }))
  const central = data.lastIndexOf(name) - 46
  if (central < 0 || data.readUInt32LE(central) !== 0x02014b50) {
    throw new Error('Missing central header for padded entry')
  }
  const local = data.readUInt32LE(central + 42)
  if (data.readUInt32LE(local) !== 0x04034b50) {
    throw new Error('Missing local header for padded entry')
  }
  const checksum = crc32(pad)
  for (const method of [local + 8, central + 10]) {
    data.writeUInt16LE(8, method) // DEFLATE
    data.writeUInt32LE(checksum, method + 6)
    data.writeUInt32LE(declared, method + 14)
  }
  return new Uint8Array(data)
}

describe('V2.1.3 XLSX [trash]/0000.dat & Office SharePoint customXml compatibility and security', () => {
  const cleanThreeSheetSpec: SyntheticSheetSpec[] = [
    {
      name: 'Legacy Terms OLD',
      state: 'hidden',
      merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }],
      rows: [
        ['Term', 'Target', 'notes'],
        ['Obsolete Term', 'Eski Çeviri', 'noun'],
      ],
    },
    {
      name: 'Current Terms Sept 2025',
      state: 'visible',
      rows: [
        ['en_US', 'tr_TR', 'part of speach', 'definition', 'remarks'],
        ['Calibration Frame', 'Kalibrasyon Çerçevesi', 'noun', 'Alignment reference\nLine 2', 'Translate'],
        ['Beam Alignment\u00A0', 'Işın Hizalama', 'noun', 'Unicode Türkçe · Αθήνα · مرحبا', 'DNT note'],
        ['Untranslated Row', '', 'adjective', 'Missing target test', ''],
      ],
    },
    {
      name: 'DNT_Ref_97',
      state: 'veryHidden',
      rows: [
        ['Code', 'Internal Review'],
        ['REF-01', 'Internal only'],
      ],
    },
  ]

  it('strips unreferenced [trash]/XXXX.dat and SharePoint customXml metadata before SheetJS, imports only the visible worksheet, and preserves all raw columns for manual mapping', () => {
    const discardedBinary = new Uint8Array([
      0x50, 0x4b, 0x03, 0x04, 0xd0, 0xcf, 0x11, 0xe0, 0x00, 0xff, 0xfe,
      ...strToU8('<f>WEBSERVICE("https://evil.test")</f><!DOCTYPE x>'),
    ])
    const bytes = buildSyntheticXlsx(
      cleanThreeSheetSpec,
      {
        '[trash]/0000.dat': discardedBinary,
        '[trash]/0001.dat': new Uint8Array(0),
        '[TRASH]/00AF.DAT': new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
      },
      { includeSharePointCustomXml: true },
    )

    // Prove discarded binary [trash] AND Office customXml metadata NEVER survive into the repacked ZIP passed to SheetJS
    const inspected = inspectCheckedZip(bytes)
    expect(inspected.discardedTrashParts).toEqual([
      '[trash]/0000.dat',
      '[trash]/0001.dat',
      '[TRASH]/00AF.DAT',
    ])
    const repackedEntries = Object.keys(unzipSync(inspected.zip))
    expect(repackedEntries.some((p) => /trash|\.dat$/i.test(p))).toBe(false)
    expect(repackedEntries.some((p) => /^customxml\//i.test(p))).toBe(false)
    expect(Object.keys(unzipSync(checkedZip(bytes))).some((p) => /trash|\.dat$|^customxml\//i.test(p))).toBe(false)
    const repackedText = strFromU8(inspected.zip)
    expect(repackedText).not.toContain('WEBSERVICE')
    expect(repackedText).not.toContain('mso-contentType')

    // Prove exact visible worksheet is imported with all 5 raw columns intact for manual mapping
    const parsed = parseWorkbook(bytes, false)
    expect(parsed.fixed).toBe(false)
    expect(parsed.note).toBe('Imported worksheet "Current Terms Sept 2025" (2 hidden sheets skipped).')
    expect(parsed.columns).toEqual(['en_US', 'tr_TR', 'part of speach', 'definition', 'remarks'])
    expect(parsed.rows).toEqual([
      ['Calibration Frame', 'Kalibrasyon Çerçevesi', 'noun', 'Alignment reference\nLine 2', 'Translate'],
      ['Beam Alignment\u00A0', 'Işın Hizalama', 'noun', 'Unicode Türkçe · Αθήνα · مرحبا', 'DNT note'],
      ['Untranslated Row', '', 'adjective', 'Missing target test', ''],
    ])

    // Preserve existing V2.1.2 manual mapping behavior (no customer-specific auto-mapping changes)
    const defaultMap = mapping(parsed, scope)
    expect(defaultMap[FIELD_INDEX.source]).toBe(-1)
    expect(defaultMap[FIELD_INDEX.target]).toBe(-1)
    expect(defaultMap[FIELD_INDEX.partOfSpeech]).toBe(-1)
    expect(defaultMap[FIELD_INDEX.notes]).toBe(3)

    // Manual column mapping can select any raw column (including remarks or definition, and part of speach)
    const manualMap = Array<number>(headers.length).fill(-1)
    manualMap[FIELD_INDEX.source] = 0
    manualMap[FIELD_INDEX.target] = 1
    manualMap[FIELD_INDEX.partOfSpeech] = 2
    manualMap[FIELD_INDEX.notes] = 4

    const items = preview(parsed, manualMap, snapshot, scope)
    expect(items[0].error).toBe('')
    expect(items[0].term).toMatchObject({
      source: 'Calibration Frame',
      target: 'Kalibrasyon Çerçevesi',
      partOfSpeech: 'noun',
      notes: 'Translate',
    })
    expect(items[1].error).toBe('')
    expect(items[1].term).toMatchObject({
      source: 'Beam Alignment\u00A0',
      target: 'Işın Hizalama',
      partOfSpeech: 'noun',
      notes: 'DNT note',
    })
    expect(items[2].error).toBe('Target is required')
  })

  it('keeps strict XML security inside customXml/ and rejects non-empty or non-SharePoint processing instructions, misplaced PIs, DOCTYPE, external rels, active tags, and binaries', () => {
    const baseBytes = buildSyntheticXlsx([cleanThreeSheetSpec[1]], undefined, {
      includeSharePointCustomXml: true,
    })
    const baseFiles = unzipSync(baseBytes)

    // 1. Non-empty <?mso-contentType ...?> body inside customXml/item2.xml rejected
    const nonEmptyPi = zipSync({
      ...baseFiles,
      'customXml/item2.xml': strToU8(
        '<?mso-contentType payload="1"?><FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"/>',
      ),
    })
    expect(() => parseWorkbook(nonEmptyPi, false)).toThrow(/processing instruction/i)

    // 2. Non-SharePoint PI inside customXml/item2.xml rejected
    for (const pi of ['<?xml-stylesheet type="text/xsl" href="evil.xsl"?>', '<?php system("id"); ?>', '<?mso-application progid="Excel.Sheet"?>']) {
      const otherPi = zipSync({
        ...baseFiles,
        'customXml/item2.xml': strToU8(
          `${pi}<FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"/>`,
        ),
      })
      expect(() => parseWorkbook(otherPi, false), pi).toThrow(/processing instruction/i)
    }

    // 3. <?mso-contentType?> nested inside root element (not document prolog) rejected
    const nestedPi = zipSync({
      ...baseFiles,
      'customXml/item2.xml': strToU8(
        '<FormTemplates xmlns="http://schemas.microsoft.com/sharepoint/v3/contenttype/forms"><?mso-contentType?></FormTemplates>',
      ),
    })
    expect(() => parseWorkbook(nestedPi, false)).toThrow(/processing instruction/i)

    // 4. <?mso-contentType?> outside customXml/item<N>.xml rejected (workbook, worksheet, itemProps, customXml/other.xml)
    for (const [part, xml] of [
      ['xl/workbook.xml', '<?mso-contentType?>' + strFromU8(baseFiles['xl/workbook.xml']).replace(/^<\?xml[^?]*\?>\s*/, '')],
      ['xl/worksheets/sheet1.xml', '<?mso-contentType?>' + strFromU8(baseFiles['xl/worksheets/sheet1.xml']).replace(/^<\?xml[^?]*\?>\s*/, '')],
      ['customXml/itemProps2.xml', '<?mso-contentType?><ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"/>'],
      ['customXml/other.xml', '<?mso-contentType?><root/>'],
    ] as const) {
      const misplacedPi = zipSync({ ...baseFiles, [part]: strToU8(xml) })
      expect(() => parseWorkbook(misplacedPi, false), part).toThrow(/processing instruction/i)
    }

    // 5. DOCTYPE/XXE inside customXml/item2.xml still rejected
    const doctypeCustomXml = zipSync({
      ...baseFiles,
      'customXml/item2.xml': strToU8(
        '<?mso-contentType?><!DOCTYPE x [<!ENTITY e "boom">]><FormTemplates/>',
      ),
    })
    expect(() => parseWorkbook(doctypeCustomXml, false)).toThrow(/DOCTYPE/i)

    // 6. Active/script/oleObject tag inside customXml/item1.xml still rejected
    const scriptCustomXml = zipSync({
      ...baseFiles,
      'customXml/item1.xml': strToU8('<root><script>alert(1)</script></root>'),
    })
    expect(() => parseWorkbook(scriptCustomXml, false)).toThrow(/unsafe or active content/i)

    // 7. External relationship inside customXml/_rels/item1.xml.rels still rejected
    const extCustomRel = zipSync({
      ...baseFiles,
      'customXml/_rels/item1.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="https://evil.test/x.xml" TargetMode="External"/></Relationships>',
      ),
    })
    expect(() => parseWorkbook(extCustomRel, false)).toThrow(/external link/i)

    // 8. Non-XML binary file under customXml/ rejected
    const binInCustomXml = zipSync({
      ...baseFiles,
      'customXml/payload.bin': new Uint8Array([1, 2, 3]),
    })
    expect(() => parseWorkbook(binInCustomXml, false)).toThrow(/unsafe or unsupported file/i)
  })

  it('rejects any [trash]/0000.dat entry referenced by .rels or [Content_Types].xml (including percent-, double-, entity-encoded, or backslash targets)', () => {
    const baseBytes = buildSyntheticXlsx(cleanThreeSheetSpec, {
      '[trash]/0000.dat': new Uint8Array([1, 2, 3, 4]),
    })
    const baseFiles = unzipSync(baseBytes)

    // 1. Referenced via root _rels/.rels
    const relRoot = zipSync({
      ...baseFiles,
      '_rels/.rels': strToU8(
        strFromU8(baseFiles['_rels/.rels']).replace(
          '</Relationships>',
          '<Relationship Id="rIdTrash" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="[trash]/0000.dat"/></Relationships>',
        ),
      ),
    })
    expect(() => parseWorkbook(relRoot, false)).toThrow(/discarded package content/i)

    // 2. Referenced via xl/_rels/workbook.xml.rels (relative, percent-encoded, double-encoded, XML-entity, backslash)
    for (const target of [
      '../[trash]/0000.dat',
      '/[trash]/0000.dat',
      '/%5Btrash%5D/0000.dat',
      '/%255btrash%255d/0000.dat',
      '/&#91;trash&#93;/0000.dat',
      '\\[trash]\\0000.dat',
    ]) {
      const wbRel = zipSync({
        ...baseFiles,
        'xl/_rels/workbook.xml.rels': strToU8(
          strFromU8(baseFiles['xl/_rels/workbook.xml.rels']).replace(
            '</Relationships>',
            `<Relationship Id="rIdTrash" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="${target}"/></Relationships>`,
          ),
        ),
      })
      expect(() => parseWorkbook(wbRel, false), target).toThrow(/discarded package content|unsafe relationship/i)
    }

    // 3. Referenced via [Content_Types].xml Override (raw, percent-encoded, backslash)
    for (const partName of ['/[trash]/0000.dat', '/%5btrash%5d/0000.dat', '\\[trash]\\0000.dat']) {
      const ctOverride = zipSync({
        ...baseFiles,
        '[Content_Types].xml': strToU8(
          strFromU8(baseFiles['[Content_Types].xml']).replace(
            '</Types>',
            `<Override PartName="${partName}" ContentType="application/octet-stream"/></Types>`,
          ),
        ),
      })
      expect(() => parseWorkbook(ctOverride, false), partName).toThrow(/discarded package content/i)
    }

    // 4. Referenced via [Content_Types].xml Default Extension="dat" when [trash] exists
    const ctDefaultDat = zipSync({
      ...baseFiles,
      '[Content_Types].xml': strToU8(
        strFromU8(baseFiles['[Content_Types].xml']).replace(
          '</Types>',
          '<Default Extension="dat" ContentType="application/octet-stream"/></Types>',
        ),
      ),
    })
    expect(() => parseWorkbook(ctDefaultDat, false)).toThrow(/discarded \.dat package entries/i)
  })

  it('rejects unsupported paths under [trash]/, misplaced [trash]/ paths, and ZIP bombs / CRC tampering in [trash]/0000.dat', () => {
    const baseBytes = buildSyntheticXlsx([cleanThreeSheetSpec[1]])
    const baseFiles = unzipSync(baseBytes)

    for (const badPath of [
      '[trash]/0000.xml',
      '[trash]/0000.rels',
      '[trash]/0000.bin',
      '[trash]/vbaProject.bin',
      '[trash]/sub/0000.dat',
      '[trash]/nothex.dat',
      '[trash]/000.dat',
      '[trash]/0000.dat.bak',
      'xl/[trash]/0000.dat',
      '[trash]/',
    ]) {
      const tampered = zipSync({
        ...baseFiles,
        [badPath]: strToU8('<x/>'),
      })
      expect(() => parseWorkbook(tampered, false), badPath).toThrow(
        /unsafe or unsupported file|macros or VBA/i,
      )
    }

    // Forged declared size (ZIP bomb) inside [trash]/0000.dat still fails closed during unpack
    const forgedTrash = paddedMemberWorkbook(
      baseBytes,
      '[trash]/0000.dat',
      new Uint8Array(20 * 1024 * 1024).fill(65),
      16,
    )
    expect(() => parseWorkbook(forgedTrash, false)).toThrow(/exceeds declared/)

    // Expanded 48 MiB budget still counts [trash]/0000.dat
    const hugeTrash = paddedMemberWorkbook(
      baseBytes,
      '[trash]/0000.dat',
      new Uint8Array(48 * 1024 * 1024),
    )
    expect(() => parseWorkbook(hugeTrash, false)).toThrow(/48 MiB/)

    // 200-member archive cap still counts [trash] entries
    const manyTrash = zipSync({
      ...baseFiles,
      ...Object.fromEntries(
        Array.from({ length: 201 }, (_, i) => [
          `[trash]/${i.toString(16).padStart(4, '0')}.dat`,
          new Uint8Array([1]),
        ]),
      ),
    })
    expect(() => parseWorkbook(manyTrash, false)).toThrow(/48 MiB expanded or 200 archive members/)

    // Case-insensitive duplicate [trash]/0000.dat + [TRASH]/0000.DAT rejected
    const dupTrash = zipSync({
      ...baseFiles,
      '[trash]/0000.dat': new Uint8Array([1]),
      '[TRASH]/0000.DAT': new Uint8Array([2]),
    })
    expect(() => parseWorkbook(dupTrash, false)).toThrow(/Invalid, damaged or unsupported/)

    // CRC mismatch in [trash]/0000.dat rejected
    const withTrash = Buffer.from(
      zipSync({ ...baseFiles, '[trash]/0000.dat': new Uint8Array([1, 2, 3, 4]) }, { level: 0 }),
    )
    const idx = withTrash.indexOf('[trash]/0000.dat')
    expect(idx).toBeGreaterThan(0)
    withTrash[idx + '[trash]/0000.dat'.length] ^= 0xff
    expect(() => parseWorkbook(new Uint8Array(withTrash), false)).toThrow(/Invalid, damaged or unsupported/)
  })
})

describe('V2.1.3 Worksheet visibility selection & fail-closed hidden-sheet protection', () => {
  it('skips a hidden sheet even if it is named "Glossary" and selects the visible worksheet', () => {
    const bytes = buildSyntheticXlsx([
      {
        name: 'Glossary',
        state: 'hidden',
        rows: [
          ['Source', 'Target'],
          ['Stale Term', 'Eski Terim'],
        ],
      },
      {
        name: 'R&D — Türkçe Sept 2025',
        state: 'visible',
        rows: [
          ['en-US', 'tr-TR', 'Comment'],
          ['Active Term', 'Aktif Terim', 'Use in release notes'],
        ],
      },
    ])

    const parsed = parseWorkbook(bytes, false)
    expect(parsed.note).toBe('Imported worksheet "R&D — Türkçe Sept 2025" (1 hidden sheet skipped).')
    expect(parsed.rows).toEqual([['Active Term', 'Aktif Terim', 'Use in release notes']])

    const map = mapping(parsed, scope)
    expect(map[FIELD_INDEX.source]).toBe(0)
    expect(map[FIELD_INDEX.target]).toBe(1)
    expect(map[FIELD_INDEX.notes]).toBe(2)
  })

  it('treats non-canonical state casing (state="Hidden") fail-closed as hidden', () => {
    const bytes = buildSyntheticXlsx([
      {
        name: 'Old Mixed Case',
        state: 'Hidden',
        rows: [
          ['Source', 'Target'],
          ['Old', 'Eski'],
        ],
      },
      {
        name: 'Visible Sheet',
        state: 'visible',
        rows: [
          ['Source', 'Target'],
          ['New', 'Yeni'],
        ],
      },
    ])
    const parsed = parseWorkbook(bytes, false)
    expect(parsed.note).toBe('Imported worksheet "Visible Sheet" (1 hidden sheet skipped).')
    expect(parsed.rows).toEqual([['New', 'Yeni']])
  })

  it('fails closed when all worksheets are hidden or veryHidden (never silently imports hidden sheets)', () => {
    const bytes = buildSyntheticXlsx([
      {
        name: 'Hidden Sheet 1',
        state: 'hidden',
        rows: [
          ['Source', 'Target'],
          ['Hidden A', 'Gizli A'],
        ],
      },
      {
        name: 'VeryHidden Sheet 2',
        state: 'veryHidden',
        rows: [
          ['Source', 'Target'],
          ['Hidden B', 'Gizli B'],
        ],
      },
    ])
    expect(() => parseWorkbook(bytes, false)).toThrow(/contains only hidden worksheets/i)
  })

  it('prefers visible "Glossary" over other visible tabs and skips visible "Metadata" ahead of data sheets', () => {
    const withGlossarySecond = buildSyntheticXlsx([
      {
        name: 'Cover Notes',
        state: 'visible',
        rows: [
          ['Heading', 'Info'],
          ['Draft', 'Ignore'],
        ],
      },
      {
        name: 'Glossary',
        state: 'visible',
        rows: [
          ['Source', 'Target'],
          ['Approved', 'Onaylı'],
        ],
      },
    ])
    const parsedGlossary = parseWorkbook(withGlossarySecond, false)
    expect(parsedGlossary.note).toBe('Imported worksheet "Glossary" (2 sheets in workbook).')
    expect(parsedGlossary.rows).toEqual([['Approved', 'Onaylı']])

    const withMetadataFirst = buildSyntheticXlsx([
      {
        name: 'Metadata',
        state: 'visible',
        rows: [
          ['Key', 'Value'],
          ['Version', '2.1.3'],
        ],
      },
      {
        name: 'Sept 2025 Terms',
        state: 'visible',
        rows: [
          ['Source', 'Target'],
          ['Target Term', 'Hedef Terim'],
        ],
      },
    ])
    const parsedNonMeta = parseWorkbook(withMetadataFirst, false)
    expect(parsedNonMeta.note).toBe('Imported worksheet "Sept 2025 Terms" (2 sheets in workbook).')
    expect(parsedNonMeta.rows).toEqual([['Target Term', 'Hedef Terim']])
  })

  it('still rejects formulas and formula errors even when located inside a hidden worksheet', () => {
    const bytes = buildSyntheticXlsx([
      {
        name: 'Hidden With Formula',
        state: 'hidden',
        rows: [
          ['Source', 'Target'],
          ['Bad', 'Kötü'],
        ],
      },
      {
        name: 'Visible Clean',
        state: 'visible',
        rows: [
          ['Source', 'Target'],
          ['Good', 'İyi'],
        ],
      },
    ])
    const files = unzipSync(bytes)
    const withHiddenFormula = zipSync({
      ...files,
      'xl/worksheets/sheet1.xml': strToU8(
        strFromU8(files['xl/worksheets/sheet1.xml']).replace(
          '<row r="2">',
          '<row r="2"><c r="C2"><f>1+1</f><v>2</v></c>',
        ),
      ),
    })
    expect(() => parseWorkbook(withHiddenFormula, false)).toThrow(/formula.*C2/i)

    const errBook = X.utils.book_new()
    const hiddenErr = X.utils.aoa_to_sheet([
      ['Source', 'Target'],
      ['Bad', 'Kötü'],
    ])
    hiddenErr.B2 = { t: 'e', v: 0x17, w: '#REF!' }
    X.utils.book_append_sheet(errBook, hiddenErr, 'HiddenErr')
    X.utils.book_append_sheet(
      errBook,
      X.utils.aoa_to_sheet([
        ['Source', 'Target'],
        ['Good', 'İyi'],
      ]),
      'VisibleClean',
    )
    errBook.Workbook = {
      Sheets: [
        { name: 'HiddenErr', Hidden: 1 },
        { name: 'VisibleClean', Hidden: 0 },
      ],
    }
    const errBytes = new Uint8Array(X.write(errBook, { bookType: 'xlsx', type: 'array' }))
    expect(() => parseWorkbook(errBytes, false)).toThrow(/#REF!.*B2/)
  })

  it('applies identical visible-sheet preference and all-hidden rejection to legacy .xls workbooks', () => {
    const xlsBook = X.utils.book_new()
    X.utils.book_append_sheet(
      xlsBook,
      X.utils.aoa_to_sheet([
        ['Source', 'Target'],
        ['Obsolete XLS', 'Eski XLS'],
      ]),
      'LegacyHidden',
    )
    X.utils.book_append_sheet(
      xlsBook,
      X.utils.aoa_to_sheet([
        ['Source', 'Target'],
        ['Current XLS', 'Güncel XLS'],
      ]),
      'CurrentVisible',
    )
    xlsBook.Workbook = {
      Sheets: [
        { name: 'LegacyHidden', Hidden: 1 },
        { name: 'CurrentVisible', Hidden: 0 },
      ],
    }
    const xlsBytes = new Uint8Array(X.write(xlsBook, { bookType: 'xls', type: 'array' }))
    const parsed = parseWorkbook(xlsBytes, true)
    expect(parsed.note).toBe('Imported worksheet "CurrentVisible" (1 hidden sheet skipped).')
    expect(parsed.rows).toEqual([['Current XLS', 'Güncel XLS']])

    xlsBook.Workbook = {
      Sheets: [
        { name: 'LegacyHidden', Hidden: 1 },
        { name: 'CurrentVisible', Hidden: 2 },
      ],
    }
    const allHiddenXls = new Uint8Array(X.write(xlsBook, { bookType: 'xls', type: 'array' }))
    expect(() => parseWorkbook(allHiddenXls, true)).toThrow(/contains only hidden worksheets/i)
  })
})
