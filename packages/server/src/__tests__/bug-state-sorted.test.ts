/**
 * FILE: packages/server/src/__tests__/bug-state-sorted.test.ts
 * PURPOSE: Owner's live walk 2026-12-09 (F15). The bug page's header said "Diagnosed · Mushi Mushi
 *          found the likely cause" while "Why Mushi Mushi thinks this" said "Sorted; cause not
 *          diagnosed" (Stage 1 ran, Stage 2 did not). The header now follows the same fact.
 *          The console's twin test (apps/admin/src/lib/reportDiagnosisGraph.test.ts) uses the same
 *          two fixtures for its verdict.
 */
import { describe, expect, it } from 'vitest'

import { SORTED_LABEL, SORTED_LINE, bugStateReportInput, deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { strataMap, type FixOutcomeStrata } from '../../supabase/functions/_shared/fix-outcome-strata.ts'

/** Stage 1 sorted it; Stage 2 never ran. */
const STAGE1_ONLY_ROW = { status: 'classified', source: 'widget', stage1_classification: { category: 'bug', severity: 'medium' }, stage2_analysis: null }
/** Stage 2 wrote a cause. */
const DIAGNOSED_ROW = { ...STAGE1_ONLY_ROW, stage2_analysis: { rootCause: 'The save handler awaits nothing.', confidence: 0.8 }, stage2_model: 'claude-sonnet-4-6' }

const stateOf = (row: Record<string, unknown>, strata?: FixOutcomeStrata) =>
  deriveBugState({ report: bugStateReportInput(row), truth: null, attempts: [], deployLive: null, ...(strata ? { strata } : {}) })
/** Fixes for Stage 1-read Sentry issues rarely ship, so such a report leads with "look first" (ADR 0134). */
const SENTRY_RARELY_SHIPS = strataMap([{ method: 'stage1', source_kind: 'sentry', n: 122, shipped_ok: 28, look_first: true, auto_certified: false, spend_certified: false }])

describe('Sorted, not Diagnosed, when only Stage 1 ran (F15)', () => {
  it('reads the fact from the detail row and from the list aliases', () => {
    expect(bugStateReportInput(STAGE1_ONLY_ROW).stage1_only).toBe(true)
    expect(bugStateReportInput(DIAGNOSED_ROW).stage1_only).toBeUndefined()
    // The Bugs list selects aliases, not the jsonb.
    expect(bugStateReportInput({ status: 'classified', stage1_category: 'bug' }).stage1_only).toBe(true)
    expect(bugStateReportInput({ status: 'classified', stage1_category: 'bug', stage2_category: 'bug' }).stage1_only).toBeUndefined()
    expect(bugStateReportInput({ status: 'classified', stage1_category: 'bug', stage2_model: 'claude-sonnet-4-6' }).stage1_only).toBeUndefined()
    // Sorted without any model (a template report, a person's triage): not "Stage 1 only".
    expect(bugStateReportInput({ status: 'classified' }).stage1_only).toBeUndefined()
  })

  it('the header says Sorted and never "found the likely cause"', () => {
    const s = stateOf(STAGE1_ONLY_ROW)
    expect(s.state).toBe('diagnosed')
    expect(s.label).toBe(SORTED_LABEL)
    expect(s.line).toBe(SORTED_LINE)
    expect(s.line).not.toMatch(/found the likely cause/)
    expect(s.action.kind).toBe('fix')
  })

  it('with Stage 2 it stays Diagnosed with the cause line', () => {
    const s = stateOf(DIAGNOSED_ROW)
    expect(s.label).toBe('Diagnosed')
    expect(s.line).toMatch(/^Mushi Mushi found the likely cause\./)
  })

  it('a look-first report keeps its reason and still says Sorted', () => {
    const s = stateOf({ ...STAGE1_ONLY_ROW, source: 'sentry', stage1_model: 'claude-haiku-4-5' }, SENTRY_RARELY_SHIPS)
    expect(s.label).toBe(SORTED_LABEL)
    expect(s.fix_offered).toBe(false)
  })
})
