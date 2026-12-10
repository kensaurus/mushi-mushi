/**
 * FILE: packages/server/src/__tests__/mcp-breakdown-words.test.ts
 * PURPOSE: The hosted MCP's report breakdown follows the console's first-read rule (review r7 S4)
 *          in a `breakdown` object beside the stored codes, which are never rewritten: below the
 *          agreement gate a first read is described by its family only and says it is a first
 *          read; a check's finding says it is a prediction; includeRaw is the stored row. The
 *          server's gate decides like the console's.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BREAKDOWN_NOTE, breakdownWordsOf, shapedBreakdown } from '../../supabase/functions/mcp/breakdown-words.ts'
import { projectReportDetail, projectReportListRow } from '../../supabase/functions/mcp/report-shapes.ts'
import { firstReadSpeciesShown } from '../../supabase/functions/_shared/first-read-rules.ts'
import { speciesWordsAllowed } from '../../../../apps/admin/src/lib/firstReadAgreement.ts'

const firstRead = { id: 'r1', status: 'new', eb_primary: 'dead', eb_secondary: 'body', experience: { source: 'stage1' }, source: 'widget', reporter_kind: 'end_user' }

describe('breakdownWordsOf', () => {
  it('below the gate, a first read is described by its family only and says it is a first read', () => {
    expect(breakdownWordsOf(firstRead, false)).toEqual({
      kind: 'first_read', words: 'Failure', family_only: true, family: 'F', species_code: 'dead', note: BREAKDOWN_NOTE.first_read,
    })
  })

  it('at or above the gate, a first read gets its full words, still marked as a first read', () => {
    expect(breakdownWordsOf(firstRead, true)).toEqual({
      kind: 'first_read', words: 'Stuck, no way forward', family_only: false, family: 'F', species_code: 'dead', note: BREAKDOWN_NOTE.first_read_full,
    })
  })

  it("a check's finding is a prediction in full words, first read or not; Sentry is not a check", () => {
    const finding = { eb_primary: 'mis', experience: { source: 'stage1' }, source: 'ux_scorecard', reporter_kind: 'machine' }
    expect(breakdownWordsOf(finding, false)).toEqual({
      kind: 'predicted', words: "Would show as: Numbers don't agree", family_only: false, family: 'R', species_code: 'mis', first_read: true, note: BREAKDOWN_NOTE.predicted,
    })
    expect(breakdownWordsOf({ ...finding, source: 'sentry' }, false)!.kind).toBe('first_read')
    // A person's report is never a prediction.
    expect(breakdownWordsOf({ ...finding, experience: { source: 'stage2' }, reporter_kind: 'operator' }, false)!.kind).toBe('checked')
  })

  it('a checked breakdown says it is checked; no breakdown gives none', () => {
    expect(breakdownWordsOf({ eb_primary: 'mis', experience: { source: 'stage2' } }, false)).toMatchObject({ kind: 'checked', words: "Numbers don't agree", species_code: 'mis' })
    expect(breakdownWordsOf({ eb_primary: 'none' }, false)).toBeNull()
    expect(breakdownWordsOf({ eb_primary: null }, false)).toBeNull()
  })
})

describe('shapedBreakdown on the documented projections', () => {
  it('adds the object and leaves the stored codes exactly as they are', () => {
    const row = { ...firstRead, metadata_source: null, end_user_id: 'u' }
    const out = shapedBreakdown(projectReportListRow(row, false), row, false, false)
    expect(out).toMatchObject({ eb_primary: 'dead', eb_secondary: 'body', breakdown: { kind: 'first_read', family_only: true, family: 'F', species_code: 'dead' } })
    expect(out).not.toHaveProperty('experience')
    expect(out).not.toHaveProperty('end_user_id')
    const check = { id: 'r2', eb_primary: 'mis', experience: { source: 'stage2' }, source: null, metadata_source: 'ux_scorecard' }
    expect((shapedBreakdown(projectReportListRow(check, false), check, false, false).breakdown as { kind: string }).kind).toBe('predicted')
  })

  it('shapes the detail projection, and leaves includeRaw and rows with no breakdown as they are', () => {
    const detail = shapedBreakdown(projectReportDetail(firstRead, false), firstRead, false, false)
    expect(detail).toMatchObject({ eb_primary: 'dead', eb_secondary: 'body', breakdown: { family_only: true } })
    const raw = projectReportDetail(firstRead, true)
    expect(shapedBreakdown(raw, firstRead, true, false)).toBe(raw)
    const plain = projectReportListRow({ id: 'r3', eb_primary: null }, false)
    expect(shapedBreakdown(plain, { id: 'r3', eb_primary: null }, false, false)).toBe(plain)
  })

  it('every non-raw report projection in the hosted MCP goes through it', () => {
    const src = readFileSync(join(__dirname, '../../supabase/functions/mcp/index.ts'), 'utf8')
    const calls = src.match(/projectReport(Detail|ListRow)\(/g) ?? []
    const shaped = src.match(/shapedBreakdown\(projectReport(Detail|ListRow)\(/g) ?? []
    expect(calls.length).toBeGreaterThan(0)
    expect(shaped.length).toBe(calls.length)
  })
})

describe('the gate decides alike on the server and in the console', () => {
  const rec = (n: number, familiesKappa: number | null, path = 'stored', measuredOn = '2026-12-11') => ({ bar: 0.6, minN: 30, gatePath: 'stored', measurements: [{ path, measuredOn, n, familiesKappa }] })
  it.each([
    [rec(40, 0.6)], [rec(40, 0.59)], [rec(29, 0.9)], [rec(40, null)], [rec(100, 0.9, 'body_replay')],
    [{ bar: 0.6, minN: 30, gatePath: 'stored', measurements: [] }],
  ])('%#', (r) => {
    expect(firstReadSpeciesShown(r)).toBe(speciesWordsAllowed(r))
  })

  it('the committed record keeps first reads to their family today', () => {
    const record = JSON.parse(readFileSync(join(__dirname, '../../supabase/functions/_shared/first-read-agreement.json'), 'utf8'))
    expect(firstReadSpeciesShown(record)).toBe(false)
  })
})
