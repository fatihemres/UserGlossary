import { PDFDocument } from '@cantoo/pdf-lib'
import { requireValid, type ExportData } from './common'

const META_LABELS: Record<string, string> = {
  account: 'Account',
  product: 'Product filter',
  scope: 'Scope',
  selection: 'Selection',
  sourceLocale: 'Source locale',
  targetLocale: 'Target locale',
  exportedAt: 'Exported (UTC)',
  entries: 'Entries',
  usage: 'Reference notes',
  accountNotes: 'Account notes',
}

// Shape complete lines in the browser, including contextual Arabic glyphs.
// Embed the rendered pages so the reader does not need the same fonts.
export async function pdf({ metadata, entries }: ExportData) {
  const doc = await PDFDocument.create()
  doc.setTitle(`User Glossary — ${metadata.account}`)
  const canvas = document.createElement('canvas')
  canvas.width = 1240
  canvas.height = 1754
  const ctx = canvas.getContext('2d')!
  let y = 0

  function start() {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, 1240, 1754)
    ctx.direction = 'ltr'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#086959'
    ctx.font = 'bold 30px sans-serif'
    ctx.fillText('User Glossary', 70, 74)
    ctx.fillStyle = '#52657a'
    ctx.font = '20px sans-serif'
    ctx.fillText(
      `${metadata.account} · ${metadata.sourceLocale} → ${metadata.targetLocale}`,
      305,
      74,
      770,
    )
    ctx.fillStyle = '#086959'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText(`Page ${doc.getPageCount() + 1}`, 1090, 74)
    ctx.strokeStyle = '#d4e2dd'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(70, 96)
    ctx.lineTo(1170, 96)
    ctx.stroke()
    y = 138
  }

  async function finish() {
    requireValid(doc.getPageCount() < 250, 'PDF exceeds 250 pages. Select fewer terms or use HTML.')
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.94),
    )
    requireValid(blob, 'Unable to render PDF.')
    const image = await doc.embedJpg(await blob.arrayBuffer())
    doc.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 })
  }

  async function drawDivider() {
    if (y > 1520) {
      await finish()
      start()
      return
    }
    ctx.strokeStyle = '#e2e9ef'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(70, y - 14)
    ctx.lineTo(1170, y - 14)
    ctx.stroke()
    y += 18
  }

  async function field(label: string, text: string, boldValue = false) {
    if (y > 1630) {
      await finish()
      start()
    }
    ctx.direction = 'ltr'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#086959'
    ctx.font = 'bold 20px sans-serif'
    ctx.fillText(label, 70, y, 215)
    for (const paragraph of text.split(/\r\n?|\n/)) {
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(paragraph)
      let line = ''
      const valueFont = (boldValue ? 'bold ' : '') + '24px sans-serif'
      async function draw() {
        if (y > 1660) {
          await finish()
          start()
        }
        ctx.direction = rtl ? 'rtl' : 'ltr'
        ctx.textAlign = rtl ? 'right' : 'left'
        ctx.font = valueFont
        ctx.fillStyle = '#142339'
        ctx.fillText(line, rtl ? 1170 : 305, y, 865)
        y += 35
        line = ''
      }
      ctx.font = valueFont
      for (const word of paragraph.split(/(\s+)/)) {
        if (line && ctx.measureText(line + word).width > 860) await draw()
        if (ctx.measureText(word).width <= 860) line += word
        else {
          for (const ch of word) {
            if (ctx.measureText(line + ch).width > 860) await draw()
            line += ch
          }
        }
      }
      await draw()
    }
  }

  start()
  for (const [k, v] of Object.entries(metadata)) {
    if (!v) continue
    if (k.startsWith('Product notes for ')) {
      await field('Product', k.slice('Product notes for '.length))
      await field('Product notes', v)
    } else {
      await field(META_LABELS[k] ?? k, v)
    }
  }

  for (const [i, item] of entries.entries()) {
    y += 16
    await drawDivider()
    const sourceHeading = item.partOfSpeechLabel
      ? `${item.source} (${item.partOfSpeechLabel})`
      : item.source
    await field(`${i + 1}. Source`, sourceHeading, true)
    await field('Target', item.target, true)
    await field(
      'Details',
      [
        `Product: ${item.product}`,
        `Category: ${item.category}`,
        item.provenanceLabel ? `Provenance: ${item.provenanceLabel}` : 'Provenance: Not recorded',
      ].join('  ·  '),
    )
    for (const [idx, ex] of item.examples.entries()) {
      if (ex.mode === 'bilingual') {
        await field(`Example ${idx + 1} (${item.sourceLocale})`, ex.source)
        await field(`Example ${idx + 1} (${item.targetLocale})`, ex.target)
      } else {
        await field(`Example ${idx + 1} (Target)`, ex.target)
      }
    }
    if (item.notes) await field('Notes', item.notes)
  }

  await finish()
  return doc.save()
}
