/**
 * FILE: packages/server/src/__tests__/breakdown-words.test.ts
 * PURPOSE: A report's `breakdown` object follows the console's first-read rule (review r7 S4) beside
 *          the stored codes, which are never rewritten: below the agreement gate a first read is
 *          described by its family only and says it is a first read; a check's finding says it is
 *          a prediction. The api's report routes work it out once (_shared/breakdown-words.ts), and
 *          both MCP transports keep it in the documented projections (report-shapes.ts), so the
 *          published stdio package gets the same object as the hosted MCP. The server's gate decides
 *          like the console's.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BREAKDOWN_NOTE, breakdownWordsOf, firstReadSpeciesShown } from '../../supabase/functions/_shared/breakdown-words.ts'
import { projectReportDetail, projectReportListRow } from '../../supabase/functions/mcp/report-shapes.ts'
import { speciesWordsAllowed } from '../../../../apps/admin/src/lib/firstReadAgreement.ts'

const FUNCTIONS = join(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(join(FUNCTIONS, rel), 'utf8')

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

  it('reads a check named only in custom_metadata.source or environment.platform, as the list route passes them', () => {
    const viaMeta = { eb_primary: 'mis', experience: { source: 'stage2' }, source: null, custom_metadata: { source: 'ux_scorecard' } }
    expect(breakdownWordsOf(viaMeta, false)!.kind).toBe('predicted')
    const viaPlatform = { eb_primary: 'mis', experience: { source: 'stage2' }, source: null, custom_metadata: null, environment: { platform: 'audit' } }
    expect(breakdownWordsOf(viaPlatform, false)!.kind).toBe('predicted')
  })

  it('a checked breakdown says it is checked; no breakdown gives none', () => {
    expect(breakdownWordsOf({ eb_primary: 'mis', experience: { source: 'stage2' } }, false)).toMatchObject({ kind: 'checked', words: "Numbers don't agree", species_code: 'mis' })
    expect(breakdownWordsOf({ eb_primary: 'none' }, false)).toBeNull()
    expect(breakdownWordsOf({ eb_primary: null }, false)).toBeNull()
  })
})

describe('the documented projections keep the api\'s `breakdown`', () => {
  const breakdown = breakdownWordsOf(firstRead, false)

  it('a list row keeps it beside the stored codes, which are unchanged', () => {
    const row = { ...firstRead, breakdown, metadata_source: null, end_user_id: 'u' }
    const out = projectReportListRow(row, false)
    expect(out).toMatchObject({ eb_primary: 'dead', eb_secondary: 'body', breakdown: { kind: 'first_read', family_only: true, family: 'F', species_code: 'dead' } })
    expect(out).not.toHaveProperty('experience')
    expect(out).not.toHaveProperty('end_user_id')
  })

  it('a detail row keeps it; includeRaw keeps it as a route field; a row with none has none', () => {
    expect(projectReportDetail({ ...firstRead, breakdown }, false)).toMatchObject({ eb_primary: 'dead', eb_secondary: 'body', breakdown: { family_only: true } })
    expect(projectReportDetail({ ...firstRead, breakdown }, true)).toHaveProperty('breakdown')
    expect(projectReportListRow({ id: 'r3', eb_primary: null }, false)).not.toHaveProperty('breakdown')
    expect(projectReportDetail({ id: 'r3', eb_primary: null }, false)).not.toHaveProperty('breakdown')
  })
})

describe('the api works it out once, for both transports', () => {
  const reports = read('api/routes/reports.ts')

  it('the list and detail routes add `breakdown` only when there is one', () => {
    expect(reports).toMatch(/import \{ breakdownWordsOf \} from '\.\.\/\.\.\/_shared\/breakdown-words\.ts'/)
    expect(reports.match(/breakdownWordsOf\(/g) ?? []).toHaveLength(2)
    expect(reports.match(/\.\.\.\(breakdown \? \{ breakdown \} : \{\}\)/g) ?? []).toHaveLength(2)
    // The list reads reporter_kind for the rule without adding it to each row.
    expect(reports).toContain('.select(`${BREAKDOWN_COLUMNS}, reporter_kind, ${PROVENANCE_COLUMNS}`)')
  })

  it('the hosted MCP no longer works it out itself', () => {
    const hosted = read('mcp/index.ts')
    expect(hosted).not.toMatch(/shapedBreakdown|from '\.\/breakdown-words\.ts'/)
  })

  it('api does not load first-read-rules.ts for it (upload budget)', () => {
    expect(read('_shared/breakdown-words.ts')).not.toMatch(/from '\.\/first-read-rules\.ts'/)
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
    const record = JSON.parse(read('_shared/first-read-agreement.json'))
    expect(firstReadSpeciesShown(record)).toBe(false)
  })
})
