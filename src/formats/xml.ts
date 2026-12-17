import { grid, requireValid, xmlEscape as esc, type ExportData } from './common'
import { validField } from '../domain/glossary'

const ns = 'urn:iso:std:iso:30042:ed-2'
const declaration = '<?xml version="1.0" encoding="UTF-8"?>'
const fields = ['source', 'target', 'scope', 'notes', 'account', 'sourceLocale', 'targetLocale']
export function xml({ metadata, rows }: ExportData, tbx: boolean) {
  requireValid(!tbx || rows.length, 'TBX requires at least one term.')
  requireValid(
    rows.every((r) => r.every((v) => validField(v))) &&
      Object.entries(metadata).every(([k, v]) => validField(k) && validField(v)),
    'Correct unsupported characters or oversized fields in terms and catalog guidance before XML or TBX export.',
  )
  const meta = esc(JSON.stringify(metadata))
  if (!tbx)
    return (
      declaration +
      '<glossary version="1"><metadata>' +
      meta +
      '</metadata>' +
      rows
        .map(
          (r) =>
            '<entry>' +
            fields.map((f, i) => '<' + f + '>' + esc(r[i]) + '</' + f + '>').join('') +
            '</entry>',
        )
        .join('') +
      '</glossary>'
    )
  return (
    declaration +
    '<tbx xmlns="' +
    ns +
    '" type="TBX-Basic" style="dca" xml:lang="en"><tbxHeader><fileDesc><sourceDesc><p>' +
    meta +
    '</p></sourceDesc></fileDesc></tbxHeader><text><body>' +
    rows
      .map(
        (r, i) =>
          '<conceptEntry id="c' +
          (i + 1) +
          '"><admin type="customerSubset">' +
          esc(r[4]) +
          '</admin><admin type="projectSubset">' +
          esc(r[2]) +
          '</admin>' +
          (r[3] ? '<note>' + esc(r[3]) + '</note>' : '') +
          [0, 1]
            .map(
              (j) =>
                '<langSec xml:lang="' +
                esc(r[5 + j]) +
                '"><termSec><term>' +
                esc(r[j]) +
                '</term></termSec></langSec>',
            )
            .join('') +
          '</conceptEntry>',
      )
      .join('') +
    '</body></text></tbx>'
  )
}
function children(el: Element, names: string) {
  const list = Array.from(el.children)
  requireValid(list.map((c) => c.tagName).join(' ') === names)
  return list
}
function value(el: Element) {
  requireValid(!el.childElementCount)
  return el.textContent ?? ''
}
export function parseXML(text: string, tbx: boolean) {
  requireValid(
    !/<!|<\?(?!xml\s)/i.test(text),
    'DTD, entities, processing instructions and declarations are forbidden.',
  )
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const root = doc.documentElement
  requireValid(!doc.querySelector('parsererror') && doc.getElementsByTagName('*').length < 15000)
  if (!tbx) {
    requireValid(
      root.tagName === 'glossary' &&
        root.getAttribute('version') === '1' &&
        root.firstElementChild?.tagName === 'metadata',
    )
    return grid(
      Array.from(root.children)
        .slice(1)
        .map((entry) => {
          requireValid(entry.tagName === 'entry')
          return children(entry, fields.join(' ')).map(value)
        }),
    )
  }
  requireValid(
    root.tagName === 'tbx' &&
      root.getAttribute('style') === 'dca' &&
      root.getAttribute('type') === 'TBX-Basic' &&
      root.hasAttribute('xml:lang') &&
      Array.from(doc.getElementsByTagName('*')).every((el) => el.namespaceURI === ns),
    'Expected TBX-Basic DCA, edition 2.',
  )
  const [head, bodyText] = children(root, 'tbxHeader text')
  value(children(children(children(head, 'fileDesc')[0], 'sourceDesc')[0], 'p')[0])
  const ids = new Set<string>()
  return grid(
    Array.from(children(bodyText, 'body')[0].children).map((entry) => {
      const id = entry.getAttribute('id')
      requireValid(entry.tagName === 'conceptEntry' && id && /^[a-z_][\w.-]*$/i.test(id) && !ids.has(id))
      ids.add(id)
      const hasNote = entry.childElementCount === 5
      const parts = children(
        entry,
        hasNote ? 'admin admin note langSec langSec' : 'admin admin langSec langSec',
      )
      requireValid(
        parts[0].getAttribute('type') === 'customerSubset' &&
          parts[1].getAttribute('type') === 'projectSubset',
      )
      const langs = parts.slice(-2)
      const locales = langs.map((l) => l.getAttribute('xml:lang') ?? '')
      requireValid(locales.every(Boolean) && locales[0] !== locales[1])
      return [
        ...langs.map((l) => value(children(children(l, 'termSec')[0], 'term')[0])),
        value(parts[1]),
        hasNote ? value(parts[2]) : '',
        value(parts[0]),
        ...locales,
      ]
    }),
  )
}
