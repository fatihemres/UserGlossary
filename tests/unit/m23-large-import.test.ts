import { describe, expect, it } from 'vitest'
import * as X from 'xlsx'
import {
  buildRejectedRowsCsv,
  planImportBatches,
  reconcileRemainingTerms,
  revalidateValidEntries,
  runChunkedImport,
  type ImportBatchProgress,
} from '../../src/domain/importBatch'
import { mapping, preview, review } from '../../src/domain/preview'
import { parseDelimited } from '../../src/formats/text'
import { parseWorkbook } from '../../src/formats/excel'
import { maxBatchBytes, maxBatchRows, maxRows } from '../../src/formats/common'
import { DEFAULT_CATEGORY_ID, type Snapshot } from '../../src/domain/model'
import type { Scope, Term } from '../../src/domain/glossary'

const scope: Scope = {
  accountId: '11111111-1111-4111-8111-111111111111',
  productId: null,
  sourceLocale: 'en-US',
  targetLocale: 'tr-TR',
}

const emptySnapshot: Snapshot = {
  accountId: scope.accountId,
  accounts: [{ id: scope.accountId, name: 'Large Glossary Co', notes: '', revision: 1 }],
  products: [],
  categories: [{ id: DEFAULT_CATEGORY_ID, name: 'General', notes: '', isDefault: true, revision: 1 }],
  entries: [],
  revision: 10,
  changedAt: '2026-12-22T18:00:00Z',
}

function makeTerm(i: number, notes = ''): Term {
  return {
    ...scope,
    id: 'new-' + i,
    categoryId: DEFAULT_CATEGORY_ID,
    partOfSpeech: 'noun',
    provenance: 'customer_glossary',
    examples: [],
    source: 'Term_' + i,
    target: 'Terim_' + i,
    notes,
  }
}

describe('M2.3 Large glossary import batching, validation, cancellation & duplicate-free retry', () => {
  it('plans bounded <=250-row and <=4 MiB batches with blank-note bases ordered ahead of noted alternatives', () => {
    const terms: Term[] = [
      { ...makeTerm(0, 'Noted alternative first'), source: 'Shared', target: 'Alternatif' },
      ...Array.from({ length: 1200 }, (_, i) => makeTerm(i + 1, i % 3 === 0 ? 'Note ' + i : '')),
      { ...makeTerm(1201, ''), source: 'Shared', target: 'Temel' },
    ]
    const batches = planImportBatches(terms)
    expect(batches.length).toBe(Math.ceil(terms.length / maxBatchRows))
    expect(batches.every((b) => b.length <= maxBatchRows)).toBe(true)
    expect(batches.reduce((sum, b) => sum + b.length, 0)).toBe(terms.length)
    // Blank-note base for "Shared" is placed in Batch 1 ahead of noted alternative in later batch
    const flat = batches.flat()
    const baseIdx = flat.findIndex((t) => t.source === 'Shared' && t.target === 'Temel')
    const altIdx = flat.findIndex((t) => t.source === 'Shared' && t.target === 'Alternatif')
    expect(baseIdx).toBeLessThan(altIdx)

    // Wide rows with large notes/examples dynamically split below 4 MiB per batch
    const wideTerms = Array.from({ length: 600 }, (_, i) => makeTerm(i, 'x'.repeat(12000)))
    const wideBatches = planImportBatches(wideTerms)
    expect(wideBatches.length).toBeGreaterThan(1)
    for (const chunk of wideBatches) {
      expect(new TextEncoder().encode(JSON.stringify(chunk)).length).toBeLessThanOrEqual(maxBatchBytes)
    }
  })

  it('chains revisions sequentially, stops cleanly on cancellation, and reports accurate partial counts', async () => {
    const terms = Array.from({ length: 1250 }, (_, i) => makeTerm(i))
    const seenRevisions: number[] = []
    const seenSizes: number[] = []
    const progressLog: ImportBatchProgress[] = []
    let cancel = false

    const result = await runChunkedImport({
      scope,
      startRevision: 40,
      reviewed: false,
      terms,
      isCancelled: () => cancel,
      isOnline: () => true,
      submitBatch: async (ctx, items) => {
        seenRevisions.push(ctx.revision)
        seenSizes.push(items.length)
        if (seenSizes.length === 2) cancel = true
      },
      explainError: (e) => String(e),
      onProgress: (p) => progressLog.push(p),
    })

    expect(seenSizes).toEqual([maxBatchRows, maxBatchRows])
    expect(seenRevisions).toEqual([40, 40 + maxBatchRows])
    expect(result).toMatchObject({
      status: 'cancelled',
      totalTerms: 1250,
      committedTerms: maxBatchRows * 2,
      remainingTerms: 1250 - maxBatchRows * 2,
      completedBatches: 2,
      totalBatches: Math.ceil(1250 / maxBatchRows),
    })
    expect(progressLog.at(-1)?.status).toBe('cancelled')
  })

  it('reconciles interrupted/ambiguous batches against a fresh snapshot with zero duplicate records', async () => {
    const terms = Array.from({ length: 1200 }, (_, i) => makeTerm(i))
    // Simulate Batch 1 + ambiguous Batch 2 already persisted on the server
    const committedOnServer = planImportBatches(terms)
      .slice(0, 2)
      .flat()
      .map((t, i) => ({ ...t, id: 'db-' + i, revision: 1 }))
    const freshSnapshot: Snapshot = {
      ...emptySnapshot,
      revision: 1010,
      entries: committedOnServer,
    }

    const reconciled = reconcileRemainingTerms(terms, freshSnapshot)
    expect(reconciled.alreadySaved).toHaveLength(maxBatchRows * 2)
    expect(reconciled.remaining).toHaveLength(1200 - maxBatchRows * 2)
    expect(reconciled.invalidCount).toBe(0)
    expect(reconciled.hasConflicts).toBe(false)

    // Resume commits ONLY the remaining terms starting from fresh revision 1010
    const committedChunks: Term[][] = []
    let expectedRev = freshSnapshot.revision
    const resumed = await runChunkedImport({
      scope,
      startRevision: freshSnapshot.revision,
      reviewed: false,
      terms: reconciled.remaining,
      skippedExisting: reconciled.alreadySaved.length,
      isCancelled: () => false,
      isOnline: () => true,
      submitBatch: async (ctx, items) => {
        expect(ctx.revision).toBe(expectedRev)
        expectedRev += items.length
        committedChunks.push(items)
      },
      explainError: (e) => String(e),
      onProgress: () => {},
    })

    const remainingCount = 1200 - maxBatchRows * 2
    expect(committedChunks).toHaveLength(Math.ceil(remainingCount / maxBatchRows))
    expect(committedChunks.reduce((s, c) => s + c.length, 0)).toBe(remainingCount)
    expect(resumed).toMatchObject({
      status: 'completed',
      totalTerms: 1200,
      committedTerms: remainingCount,
      skippedExisting: maxBatchRows * 2,
      remainingTerms: 0,
    })
  })

  it('validates 5,000-row Xbench TXT and 2,500-row XLSX upfront, detecting cross-batch duplicates and conflicts before any commit', () => {
    // 5,000-row Xbench TXT with literal quotes and a cross-batch duplicate at row 4999
    const lines: string[] = []
    for (let i = 0; i < 4998; i++) {
      lines.push(`Term "${i}"\tTerim "${i}"\tNote ${i}`)
    }
    lines.push('Term "0"\tTerim "0"\tNote 0') // Duplicate of row 1 at row 4999!
    lines.push('Term "1"\tAlternative "1"\tDifferent context') // Conflict with row 2 at row 5000!

    const parsedTxt = parseDelimited('\uFEFF' + lines.join('\r\n'), '\t', 'auto', 'txt')
    expect(parsedTxt.rows).toHaveLength(5000)
    const checkedTxt = review(
      preview(parsedTxt, mapping(parsedTxt, scope), emptySnapshot, scope),
      emptySnapshot,
      true,
    )
    expect(checkedTxt[4998].error).toContain('Duplicate')
    expect(checkedTxt[4999].error).toBe('')
    expect(checkedTxt[4999].warning).toContain('Review')

    // 2,500-row external XLSX parses cleanly beyond old 1,000-row cap
    const aoa = [['en-US', 'tr-TR', 'POS', 'Notes']]
    for (let i = 0; i < 2500; i++) {
      aoa.push([`ExcelTerm_${i}`, `ExcelÇeviri_${i}`, 'Noun', i % 10 === 0 ? `Note ${i}` : ''])
    }
    const book = X.utils.book_new()
    const ws = X.utils.aoa_to_sheet(aoa)
    ws['!autofilter'] = { ref: 'A1:D2501' }
    X.utils.book_append_sheet(book, ws, 'Terms')
    const xlsxBytes = new Uint8Array(
      X.write(book, { bookType: 'xlsx', type: 'array', bookSST: true, compression: true }),
    )
    const parsedXlsx = parseWorkbook(xlsxBytes, false)
    expect(parsedXlsx.rows).toHaveLength(2500)
    expect(planImportBatches(preview(parsedXlsx, mapping(parsedXlsx, scope), emptySnapshot, scope).map((c) => c.term))).toHaveLength(Math.ceil(2500 / maxBatchRows))

    // Exceeding 25,000 rows fails with actionable message
    const tooMany = Array.from({ length: maxRows + 1 }, (_, i) => `S${i}\tT${i}`).join('\n')
    expect(() => parseDelimited(tooMany, '\t', false, 'txt')).toThrow(/25,000/)
  })

  it('distinguishes missing Source vs Target, revalidates remaining valid entries, and exports formula-safe rejected CSV', () => {
    const raw =
      'Source\tTarget\tNotes\n' +
      'Save\tKaydet\tPrimary CTA\n' +
      '\tEksik kaynak\tMissing source note\n' +
      'Missing target\t\tMissing target note\n' +
      '   \t   \tBoth empty\n' +
      'Save\tSakla\tAlternative verb\n' +
      'Save\tKaydet\tPrimary CTA\n' +
      '=SUM(A1)\t\tFormula-like invalid row\n' +
      'Deploy\tDağıt\tClean row'

    const parsed = parseDelimited(raw, '\t', true, 'txt')
    const initial = review(
      preview(parsed, mapping(parsed, scope), emptySnapshot, scope),
      emptySnapshot,
      true,
    )

    expect(initial[0].error).toBe('')
    expect(initial[1].error).toBe('Source is required')
    expect(initial[2].error).toBe('Target is required')
    expect(initial[3].error).toBe('Source and target are required')
    expect(initial[4].error).toBe('')
    expect(initial[4].warning).toContain('Review')
    expect(initial[5].error).toBe('Duplicate in this scope')
    expect(initial[6].error).toBe('Target is required')
    expect(initial[7].error).toBe('')

    // Revalidate strictly the non-error subset (rows 1, 5, 8)
    const reval = revalidateValidEntries(initial, emptySnapshot)
    expect(reval.rejected.map((r) => [r.rowNumber, r.reason])).toEqual([
      [2, 'Source is required'],
      [3, 'Target is required'],
      [4, 'Source and target are required'],
      [6, 'Duplicate in this scope'],
      [7, 'Target is required'],
    ])
    expect(reval.remainingInvalid).toBe(0)
    expect(reval.validTerms.map((t) => `${t.source}->${t.target}`)).toEqual([
      'Save->Kaydet',
      'Save->Sakla',
      'Deploy->Dağıt',
    ])
    // Conflict dependency between remaining valid rows 1 and 5 is preserved after revalidation!
    expect(reval.hasConflicts).toBe(true)
    expect(reval.warningCount).toBe(1)

    // Rejected CSV includes BOM, original row numbers, rejection reasons, original columns, and formula guard
    const csv = buildRejectedRowsCsv(parsed, reval.rejected)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"Original row","Rejection reason","Source","Target","Notes"')
    expect(csv).toContain('"2","Source is required","","Eksik kaynak","Missing source note"')
    expect(csv).toContain('"3","Target is required","Missing target","","Missing target note"')
    expect(csv).toContain('"4","Source and target are required","   ","   ","Both empty"')
    expect(csv).toContain('"6","Duplicate in this scope","Save","Kaydet","Primary CTA"')
    expect(csv).toContain('"7","Target is required","\'=SUM(A1)","","Formula-like invalid row"')
  })
})
