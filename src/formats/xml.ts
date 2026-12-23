import {
  exampleCells,
  grid,
  headers,
  provenanceLabel,
  requireValid,
  v1Headers,
  xmlEscape as esc,
  type ExportData,
} from './common'
import { validField, type TermExample } from '../domain/glossary'
import { partOfSpeechMeta } from '../domain/model'

const ns = 'urn:iso:std:iso:30042:ed-2'
const declaration = '<?xml version="1.0" encoding="UTF-8"?>'
const v1Fields = ['source', 'target', 'scope', 'notes', 'account', 'sourceLocale', 'targetLocale']

export function xml({ metadata, entries, rows }: ExportData, tbx: boolean) {
  requireValid(!tbx || entries.length > 0, 'TBX requires at least one term.')
  requireValid(
    rows.every((r) => r.every((v) => validField(v))) &&
      Object.entries(metadata).every(([k, v]) => validField(k) && validField(v)),
    'Correct unsupported characters or oversized fields in terms and catalog guidance before XML or TBX export.',
  )
  const meta = esc(JSON.stringify(metadata))
  if (!tbx) {
    return (
      declaration +
      '<glossary version="2"><metadata>' +
      meta +
      '</metadata>' +
      entries
        .map(
          (item) =>
            '<entry>' +
            '<source>' +
            esc(item.source) +
            '</source>' +
            '<target>' +
            esc(item.target) +
            '</target>' +
            '<product>' +
            esc(item.product) +
            '</product>' +
            '<category>' +
            esc(item.category) +
            '</category>' +
            '<partOfSpeech>' +
            esc(item.partOfSpeech ?? '') +
            '</partOfSpeech>' +
            '<provenance>' +
            esc(item.provenance ?? '') +
            '</provenance>' +
            '<examples>' +
            item.examples
              .map((ex) =>
                ex.mode === 'bilingual'
                  ? '<example mode="bilingual"><source>' +
                    esc(ex.source) +
                    '</source><target>' +
                    esc(ex.target) +
                    '</target></example>'
                  : '<example mode="target_only"><target>' + esc(ex.target) + '</target></example>',
              )
              .join('') +
            '</examples>' +
            '<notes>' +
            esc(item.notes) +
            '</notes>' +
            '<account>' +
            esc(item.account) +
            '</account>' +
            '<sourceLocale>' +
            esc(item.sourceLocale) +
            '</sourceLocale>' +
            '<targetLocale>' +
            esc(item.targetLocale) +
            '</targetLocale>' +
            '</entry>',
        )
        .join('') +
      '</glossary>'
    )
  }

  // Standards-compliant TBX-Basic 1.2.1 DCA (ISO 30042 ed-2).
  // Maps POS onto TBX-Basic's 6 valid picklist values (noun, verb, adjective, adverb, properNoun, other).
  return (
    declaration +
    '<tbx xmlns="' +
    ns +
    '" type="TBX-Basic" style="dca" xml:lang="en"><tbxHeader><fileDesc><sourceDesc><p>' +
    meta +
    '</p></sourceDesc></fileDesc></tbxHeader><text><body>' +
    entries
      .map((item, i) => {
        const tbxPos = item.partOfSpeech ? partOfSpeechMeta(item.partOfSpeech)?.tbx : null
        const posXml = tbxPos ? '<termNote type="partOfSpeech">' + tbxPos + '</termNote>' : ''
        const srcContexts = item.examples
          .filter((ex): ex is Extract<TermExample, { mode: 'bilingual' }> => ex.mode === 'bilingual')
          .map((ex) => '<descrip type="context">' + esc(ex.source) + '</descrip>')
          .join('')
        const tgtContexts = item.examples
          .map((ex) => '<descrip type="context">' + esc(ex.target) + '</descrip>')
          .join('')
        return (
          '<conceptEntry id="c' +
          (i + 1) +
          '"><admin type="customerSubset">' +
          esc(item.account) +
          '</admin><admin type="projectSubset">' +
          esc(item.product) +
          '</admin><descrip type="subjectField">' +
          esc(item.category) +
          '</descrip>' +
          (item.notes ? '<note>' + esc(item.notes) + '</note>' : '') +
          '<langSec xml:lang="' +
          esc(item.sourceLocale) +
          '"><termSec><term>' +
          esc(item.source) +
          '</term>' +
          posXml +
          srcContexts +
          '</termSec></langSec>' +
          '<langSec xml:lang="' +
          esc(item.targetLocale) +
          '"><termSec><term>' +
          esc(item.target) +
          '</term>' +
          posXml +
          tgtContexts +
          '</termSec></langSec>' +
          '</conceptEntry>'
        )
      })
      .join('') +
    '</body></text></tbx>'
  )
}

function children(el: Element, names: string) {
  const list = Array.from(el.children)
  requireValid(list.map((c) => c.tagName).join(' ') === names, 'Unexpected XML element structure.')
  return list
}

function value(el: Element) {
  requireValid(!el.childElementCount, `XML element <${el.tagName}> must contain plain text only.`)
  return el.textContent ?? ''
}

export function parseXML(text: string, tbx: boolean) {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  requireValid(
    !/<!|<\?(?!xml\s)/i.test(clean),
    'DTD, entities, comments, CDATA and processing instructions are forbidden in XML/TBX imports.',
  )
  const doc = new DOMParser().parseFromString(clean, 'application/xml')
  const root = doc.documentElement
  requireValid(
    !doc.querySelector('parsererror') && doc.getElementsByTagName('*').length < 400000,
    'Malformed or oversized XML/TBX document.',
  )

  if (!tbx) {
    requireValid(
      root.tagName === 'glossary' && root.firstElementChild?.tagName === 'metadata',
      'Expected a User Glossary XML document (<glossary version="2"> or <glossary version="1">).',
    )
    const ver = root.getAttribute('version')
    if (ver === '1') {
      return grid(
        Array.from(root.children)
          .slice(1)
          .map((entry) => {
            requireValid(entry.tagName === 'entry', 'Expected <entry> inside <glossary>.')
            return children(entry, v1Fields.join(' ')).map(value)
          }),
        v1Headers,
        true,
      )
    }
    requireValid(
      ver === '2',
      'Unsupported glossary XML version. Expected version="2" or version="1".',
    )
    const v2Order =
      'source target product category partOfSpeech provenance examples notes account sourceLocale targetLocale'
    return grid(
      Array.from(root.children)
        .slice(1)
        .map((entry, idx) => {
          requireValid(entry.tagName === 'entry', `XML entry ${idx + 1}: expected <entry>.`)
          const [src, tgt, prod, cat, posEl, provEl, exWrap, notes, acct, sLoc, tLoc] = children(
            entry,
            v2Order,
          )
          const exList: TermExample[] = Array.from(exWrap.children).map((exEl, j) => {
            requireValid(
              exEl.tagName === 'example',
              `XML entry ${idx + 1}, example ${j + 1}: expected <example>.`,
            )
            const mode = exEl.getAttribute('mode')
            if (mode === 'bilingual') {
              const [es, et] = children(exEl, 'source target')
              return { mode: 'bilingual', source: value(es), target: value(et) }
            }
            requireValid(
              mode === 'target_only',
              `XML entry ${idx + 1}, example ${j + 1}: invalid example mode.`,
            )
            const [et] = children(exEl, 'target')
            return { mode: 'target_only', target: value(et) }
          })
          requireValid(exList.length <= 4, `XML entry ${idx + 1}: maximum 4 examples allowed.`)
          const posCode = value(posEl)
          const posLabel = posCode ? (partOfSpeechMeta(posCode as never)?.label ?? posCode) : ''
          const provCode = value(provEl)
          const provText =
            provCode === 'customer_glossary' || provCode === 'user_contribution'
              ? provenanceLabel(provCode)
              : provCode
          return [
            value(src),
            value(tgt),
            value(prod),
            value(cat),
            posLabel,
            provText,
            ...exampleCells(exList),
            value(notes),
            value(acct),
            value(sLoc),
            value(tLoc),
          ]
        }),
      headers,
      true,
    )
  }

  // TBX-Basic DCA edition 2 (supports both V1 and V2 conceptEntry structures)
  requireValid(
    root.tagName === 'tbx' &&
      root.getAttribute('style') === 'dca' &&
      root.getAttribute('type') === 'TBX-Basic' &&
      root.hasAttribute('xml:lang') &&
      Array.from(doc.getElementsByTagName('*')).every((el) => el.namespaceURI === ns),
    'Expected TBX-Basic DCA, edition 2 (namespace urn:iso:std:iso:30042:ed-2).',
  )
  const [head, bodyText] = children(root, 'tbxHeader text')
  value(children(children(children(head, 'fileDesc')[0], 'sourceDesc')[0], 'p')[0])
  const ids = new Set<string>()

  return grid(
    Array.from(children(bodyText, 'body')[0].children).map((entry, idx) => {
      const id = entry.getAttribute('id')
      requireValid(
        entry.tagName === 'conceptEntry' && id && /^[a-z_][\w.-]*$/i.test(id) && !ids.has(id),
        `TBX entry ${idx + 1}: invalid or duplicate conceptEntry id.`,
      )
      ids.add(id)

      const parts = Array.from(entry.children)
      const langs = parts.filter((el) => el.tagName === 'langSec')
      requireValid(langs.length === 2, `TBX entry ${id}: expected exactly 2 langSec elements.`)
      const locales = langs.map((l) => l.getAttribute('xml:lang') ?? '')
      requireValid(
        locales.every(Boolean) && locales[0] !== locales[1],
        `TBX entry ${id}: langSec elements must declare two distinct xml:lang locales.`,
      )

      let account = ''
      let product = ''
      let category = 'General'
      let note = ''
      let sawCustomer = false
      let sawProject = false

      for (const child of parts) {
        if (child.tagName === 'langSec') continue
        if (child.tagName === 'admin' && child.getAttribute('type') === 'customerSubset') {
          requireValid(!sawCustomer, `TBX entry ${id}: duplicate customerSubset.`)
          account = value(child)
          sawCustomer = true
        } else if (child.tagName === 'admin' && child.getAttribute('type') === 'projectSubset') {
          requireValid(!sawProject, `TBX entry ${id}: duplicate projectSubset.`)
          product = value(child)
          sawProject = true
        } else if (child.tagName === 'descrip' && child.getAttribute('type') === 'subjectField') {
          category = value(child) || 'General'
        } else if (child.tagName === 'note') {
          note = value(child)
        } else {
          requireValid(false, `TBX entry ${id}: unsupported element <${child.tagName}>.`)
        }
      }
      requireValid(sawCustomer && sawProject, `TBX entry ${id}: missing customerSubset or projectSubset.`)

      const parseLangSec = (langEl: Element) => {
        const termSecs = children(langEl, 'termSec')
        const termChildren = Array.from(termSecs[0].children)
        requireValid(
          termChildren.length >= 1 && termChildren[0].tagName === 'term',
          `TBX entry ${id}: termSec must begin with <term>.`,
        )
        const termText = value(termChildren[0])
        let pos = ''
        const contexts: string[] = []
        for (const c of termChildren.slice(1)) {
          if (c.tagName === 'termNote' && c.getAttribute('type') === 'partOfSpeech') {
            pos = value(c)
          } else if (c.tagName === 'descrip' && c.getAttribute('type') === 'context') {
            contexts.push(value(c))
          } else {
            requireValid(false, `TBX entry ${id}: unsupported termSec child <${c.tagName}>.`)
          }
        }
        return { termText, pos, contexts }
      }

      const srcSec = parseLangSec(langs[0])
      const tgtSec = parseLangSec(langs[1])
      const rawPos = srcSec.pos || tgtSec.pos
      const posLabel = rawPos
        ? (partOfSpeechMeta(
            (rawPos === 'properNoun' ? 'proper_noun' : rawPos) as never,
          )?.label ?? rawPos)
        : ''

      // Reconstruct up to 4 contexts cleanly: pair matching source/target contexts as bilingual,
      // remaining target-only contexts as target_only (explicitly documented as lossy for mixed order).
      const examples: TermExample[] = []
      const pairCount = Math.min(srcSec.contexts.length, tgtSec.contexts.length, 4)
      for (let j = 0; j < pairCount; j++) {
        examples.push({ mode: 'bilingual', source: srcSec.contexts[j], target: tgtSec.contexts[j] })
      }
      for (let j = pairCount; j < Math.min(tgtSec.contexts.length, 4); j++) {
        examples.push({ mode: 'target_only', target: tgtSec.contexts[j] })
      }

      return [
        srcSec.termText,
        tgtSec.termText,
        product,
        category,
        posLabel,
        '',
        ...exampleCells(examples),
        note,
        account,
        locales[0],
        locales[1],
      ]
    }),
    headers,
    true,
  )
}
