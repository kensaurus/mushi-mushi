/**
 * FILE: packages/server/src/__tests__/mcp-breakdown-words.test.ts
 * PURPOSE: The hosted MCP's report breakdown follows the console's first-read rule (review r7 S4):
 *          below the agreement gate a first read reports only its family and says it is a first
 *          read; a check's finding says it is a prediction; includeRaw is the stored row. The
 *          server's gate decides like the console's.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BREAKDOWN_NOTE, shapedBreakdown, withBreakdownWords } from '../../supabase/functions/mcp/breakdown-words.ts'
import { projectReportDetail, projectReportListRow } from '../../supabase/functions/mcp/report-shapes.ts'
import { firstReadSpeciesShown } from '../../supabase/functions/_shared/first-read-rules.ts'
import { speciesWordsAllowed } from '../../../../apps/admin/src/lib/firstReadAgreement.ts'

const firstRead = { id: 'r1', status: 'new', eb_primary: 'dead', eb_secondary: 'body', experience: { source: 'stage1' }, source: 'widget', reporter_kind: 'end_user' }

describe('withBreakdownWords', () => {
  it('below the gate, a first read reports its family letter and says it is a first read', () => {
    expect(withBreakdownWords(firstRead, false)).toMatchObject({
      eb_primary: 'F',
      eb_secondary: null,
      breakdown: { kind: 'first_read', words: 'Failure', family_only: true, note: BREAKDOWN_NOTE.first_read },
    })
  })

  it('at or above the gate, a first read keeps its code and full words, still marked as a first read', () => {
    expect(withBreakdownWords(firstRead, true)).toMatchObject({
      eb_primary: 'dead',
      eb_secondary: 'body',
      breakdown: { kind: 'first_read', words: 'Stuck, no way forward', family_only: false },
    })
  })

  it("a check's finding is a prediction in full words, first read or not; Sentry is not a check", () => {
    const finding = { eb_primary: 'mis', experience: { source: 'stage1' }, source: 'ux_scorecard', reporter_kind: 'machine' }
    expect(withBreakdownWords(finding, false)).toMatchObject({
      eb_primary: 'mis',
      breakdown: { kind: 'predicted', words: "Would show as: Numbers don't agree", first_read: true, note: BREAKDOWN_NOTE.predicted },
    })
    expect((withBreakdownWords({ ...finding, source: 'sentry' }, false).breakdown as { kind: string }).kind).toBe('first_read')
    // A person's report is never a prediction.
    expect((withBreakdownWords({ ...finding, experience: { source: 'stage2' }, reporter_kind: 'operator' }, false).breakdown as { kind: string }).kind).toBe('checked')
  })

  it('a checked breakdown is unchanged and says it is checked; no breakdown adds nothing', () => {
    expect(withBreakdownWords({ eb_primary: 'mis', experience: { source: 'stage2' } }, false)).toMatchObject({ eb_primary: 'mis', breakdown: { kind: 'checked', words: "Numbers don't agree" } })
    const none = { eb_primary: 'none' }
    expect(withBreakdownWords(none, false)).toBe(none)
    expect(withBreakdownWords({ eb_primary: null }, false)).not.toHaveProperty('breakdown')
  })
})

describe('shapedBreakdown on the documented projections', () => {
  it('judges a list row with what the list carries (experience, metadata_source) and keeps it short', () => {
    const row = { ...firstRead, metadata_source: null, end_user_id: 'u' }
    const out = shapedBreakdown(projectReportListRow(row, false), row, false, false)
    expect(out).toMatchObject({ eb_primary: 'F', eb_secondary: null, breakdown: { kind: 'first_read' } })
    expect(out).not.toHaveProperty('experience')
    expect(out).not.toHaveProperty('end_user_id')
    const check = { id: 'r2', eb_primary: 'mis', experience: { source: 'stage2' }, source: null, metadata_source: 'ux_scorecard' }
    expect((shapedBreakdown(projectReportListRow(check, false), check, false, false).breakdown as { kind: string }).kind).toBe('predicted')
  })

  it('shapes the detail projection, and leaves includeRaw as stored', () => {
    expect(shapedBreakdown(projectReportDetail(firstRead, false), firstRead, false, false)).toMatchObject({ eb_primary: 'F', breakdown: { family_only: true } })
    const raw = projectReportDetail(firstRead, true)
    expect(shapedBreakdown(raw, firstRead, true, false)).toBe(raw)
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
