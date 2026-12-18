import { PDFDocument } from '@cantoo/pdf-lib'
import { requireValid, type ExportData } from './common'

// Shape complete lines in the browser, including contextual Arabic glyphs.
// Embed the rendered pages so the reader does not need the same fonts.
export async function pdf({ metadata, rows }: ExportData) {
  const doc = await PDFDocument.create()
  doc.setTitle('User Glossary')
  const canvas = document.createElement('canvas')
  canvas.width = 1240
  canvas.height = 1754
  const ctx = canvas.getContext('2d')!
  let y = 0
  function start() {
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 1240, 1754)
    ctx.direction = 'ltr'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#086959'
    ctx.font = 'bold 32px sans-serif'
    ctx.fillText('User Glossary', 70, 80)
    ctx.font = '22px sans-serif'
    ctx.fillText(String(doc.getPageCount() + 1), 1120, 80)
    y = 136
  }
  async function finish() {
    requireValid(doc.getPageCount() < 250, 'PDF exceeds 250 pages. Select fewer terms or use HTML.')
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.94))
    requireValid(blob, 'Unable to render PDF.')
    const image = await doc.embedJpg(await blob.arrayBuffer())
    doc.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 })
  }
  async function field(label: string, text: string) {
    if (y > 1630) {
      await finish()
      start()
    }
    ctx.direction = 'ltr'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#086959'
    ctx.font = 'bold 21px sans-serif'
    ctx.fillText(label, 70, y, 210)
    for (const paragraph of text.split(/\r\n?|\n/)) {
      const rtl = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(paragraph)
      let line = ''
      async function draw() {
        if (y > 1660) {
          await finish()
          start()
        }
        ctx.direction = rtl ? 'rtl' : 'ltr'
        ctx.textAlign = rtl ? 'right' : 'left'
        ctx.font = '26px sans-serif'
        ctx.fillStyle = '#142339'
        ctx.fillText(line, rtl ? 1170 : 305, y, 865)
        y += 39
        line = ''
      }
      ctx.font = '26px sans-serif'
      for (const word of paragraph.split(/(\s+)/)) {
        if (line && ctx.measureText(line + word).width > 860) await draw()
        if (ctx.measureText(word).width <= 860) line += word
        else
          for (const ch of word) {
            if (ctx.measureText(line + ch).width > 860) await draw()
            line += ch
          }
      }
      await draw()
    }
  }
  start()
  for (const [k, v] of Object.entries(metadata))
    if (v) {
      if (k.startsWith('Product notes for ')) {
        await field('Product', k.slice('Product notes for '.length))
        await field('Product notes', v)
      } else await field(k, v)
    }
  for (const [i, r] of rows.entries()) {
    y += 22
    if (y > 1480) {
      await finish()
      start()
    }
    await field(i + 1 + '. Source', r[0])
    await field('Target', r[1])
    await field('Scope', r[2])
    if (r[3]) await field('Notes', r[3])
  }
  await finish()
  return doc.save()
}
