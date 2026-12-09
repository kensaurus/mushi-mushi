/**
 * FILE: apps/admin/src/lib/bugStateForPage.test.ts
 * PURPOSE: Owner's live walk 2026-12-09 (F15): the header said "Diagnosed · Mushi Mushi found the
 *          likely cause" above "Why Mushi Mushi thinks this: Sorted; cause not diagnosed". Both now
 *          read one fact (causeNotDiagnosed). Same fixtures as the server's bug-state-sorted.test.ts.
 */
import { describe, expect, it } from 'vitest'
import type { ReportDetail } from '../components/report-detail/types'
import { bugStateForPage, SORTED_LABEL, type BugState } from './bugState'
import { causeNotDiagnosed } from './reportDiagnosis'
import { buildDiagnosisGraph } from './reportDiagnosisGraph'

const STAGE1_ONLY = { status: 'classified', source: 'widget', stage1_classification: { category: 'bug', severity: 'medium' }, stage2_analysis: null, stage2_partial: null, processing_error: null, fix_attempts: [] } as unknown as ReportDetail
const DIAGNOSED = { ...STAGE1_ONLY, stage2_analysis: { rootCause: 'The save handler awaits nothing.', confidence: 0.8 } } as unknown as ReportDetail

const OLD_SERVER: BugState = {
  state: 'diagnosed',
  label: 'Diagnosed',
  line: 'Mushi Mushi found the likely cause. Copy the fix prompt into your editor, or send it to a coding agent below.',
  action: { kind: 'fix', label: 'Copy the fix prompt' },
  fix_offered: true,
}

describe('the header and the Why section read one fact (F15)', () => {
  it('Stage 1 only: Why says Sorted, and the header says Sorted without "found the likely cause"', () => {
    expect(causeNotDiagnosed(STAGE1_ONLY)).toBe(true)
    expect(buildDiagnosisGraph(STAGE1_ONLY).verdict.label).toBe('Sorted; cause not diagnosed')
    const s = bugStateForPage(OLD_SERVER, causeNotDiagnosed(STAGE1_ONLY))
    expect(s.label).toBe(SORTED_LABEL)
    expect(s.line).not.toMatch(/found the likely cause/)
    expect(s.action).toEqual(OLD_SERVER.action)
  })

  it('Stage 2 ran: both keep Diagnosed', () => {
    expect(causeNotDiagnosed(DIAGNOSED)).toBe(false)
    expect(buildDiagnosisGraph(DIAGNOSED).verdict.label).not.toBe('Sorted; cause not diagnosed')
    expect(bugStateForPage(OLD_SERVER, causeNotDiagnosed(DIAGNOSED))).toBe(OLD_SERVER)
  })

  it('never touches another state', () => {
    const review: BugState = { ...OLD_SERVER, state: 'ready_to_review', label: 'Ready to review' }
    expect(bugStateForPage(review, true)).toBe(review)
  })
})
