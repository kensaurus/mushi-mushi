/**
 * FILE: packages/server/src/__tests__/bug-state-reopened.test.ts
 * PURPOSE: One state for a bug that came back after its fix shipped (review r3 P1-1, 2026-12-10).
 *
 * Report 156e1414 showed three states at once: the header "Live since 7 Dec … Not confirmed yet",
 * the reporter view "Looking into it", and the fix trail "PR #1457 closed, folded into #1418 (not
 * merged yet)". What happened: #1414 shipped inside #1418 on 7 Dec, the report was reopened on
 * 9 Dec 15:40Z, a person started #1457, Decide for me closed it after three holds and handed the
 * report back as `classified`. Only `status = 'reopened'` hid the old merge, and the status had
 * moved on. The fold note was #1414's, not #1457's.
 */
import { describe, expect, it } from 'vitest'

import { bugStateReportInput, deriveBugState, foldIsAbout, type BugStateReport } from '../../supabase/functions/_shared/bug-state.ts'
import {
  deriveReportFixTruth,
  fixDispatchResolvedBlock,
  isFixUndone,
  undoneFixOf,
  type TruthAttempt,
} from '../../supabase/functions/_shared/fix-report-truth.ts'
import { reporterFacingStatus } from '../../supabase/functions/_shared/reporter-fix-notice.ts'

const REPORT_ID = '156e1414'
const REOPENED_AT = '2026-12-09T15:40:37.146Z'

/** #1414: closed, its change shipped inside the batch #1418 on 7 Dec and went live. */
const SHIPPED_1414: TruthAttempt = {
  id: 'a1414',
  report_id: REPORT_ID,
  status: 'completed',
  pr_url: 'https://github.com/o/r/pull/1414',
  pr_number: 1414,
  pr_state: 'closed',
  merged_at: null,
  shipped_at: '2026-12-07T05:39:21Z',
  merged_via_pr_number: 1418,
  live_at: '2026-12-07T05:43:43Z',
  created_at: '2026-12-07T00:55:11Z',
  updated_at: '2026-12-09T15:44:06Z',
  regressed_at: '2026-12-09T15:44:01Z',
}

/** #1457: the new fix after the reopen, closed by Decide for me at 23:01. */
const CLOSED_1457: TruthAttempt = {
  id: 'a1457',
  report_id: REPORT_ID,
  status: 'completed',
  pr_url: 'https://github.com/o/r/pull/1457',
  pr_number: 1457,
  pr_state: 'closed',
  merged_at: null,
  created_at: '2026-12-09T15:41:58Z',
  updated_at: '2026-12-09T23:01:08Z',
}

const FOLD_NOTE = { pr_number: 1418, pr_url: 'https://github.com/o/r/pull/1418', from_pr_number: 1414, at: '2026-12-07T06:19:20Z' }

function reportRow(status: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status,
    source: 'widget',
    confidence: 0.9,
    stage2_analysis: { confidence: 0.9 },
    reopened_at: REOPENED_AT,
    custom_metadata: { folded_into: FOLD_NOTE },
    ...extra,
  }
}

function stateOf(row: Record<string, unknown>, attempts: TruthAttempt[], now = Date.parse('2026-12-10T02:00:00Z')) {
  const report = bugStateReportInput(row)
  const truth = deriveReportFixTruth({ reportId: REPORT_ID, report: { id: REPORT_ID, status: report.status, reopened_at: report.reopened_at }, attempts })
  return { truth, state: deriveBugState({ report, truth, attempts, now }) }
}

describe('a fix a reopen undid is history (isFixUndone)', () => {
  it('a fix shipped before the reopen is undone, one shipped after it is not', () => {
    const report = { status: 'classified', reopened_at: REOPENED_AT }
    expect(isFixUndone({ ...SHIPPED_1414, regressed_at: null }, report)).toBe(true)
    expect(isFixUndone({ ...SHIPPED_1414, regressed_at: null, shipped_at: '2026-12-10T01:00:00Z' }, report)).toBe(false)
  })

  it('a regressed fix is undone even with no reopen time', () => {
    expect(isFixUndone(SHIPPED_1414, { status: 'classified', reopened_at: null })).toBe(true)
  })

  it('a reopened status with no reopen time still undoes every fix (older rows)', () => {
    expect(isFixUndone({ ...SHIPPED_1414, regressed_at: null }, { status: 'reopened' })).toBe(true)
    expect(isFixUndone({ ...SHIPPED_1414, regressed_at: null }, { status: 'classified' })).toBe(false)
  })

  it('names the PR the undone fix shipped in', () => {
    expect(undoneFixOf([CLOSED_1457, SHIPPED_1414], { status: 'classified', reopened_at: REOPENED_AT })).toEqual({
      prNumber: 1418,
      shippedAt: '2026-12-07T05:39:21Z',
      reopenedAt: REOPENED_AT,
    })
  })
})

describe('report 156e1414: one state, not three', () => {
  it('merged and live, never reopened: Live', () => {
    const { state } = stateOf(reportRow('fixed', { reopened_at: null, custom_metadata: {} }), [{ ...SHIPPED_1414, regressed_at: null }])
    expect(state.state).toBe('live')
    expect(state.reopened).toBeUndefined()
  })

  it('reopened, handed back as classified after the new fix closed: never Live', () => {
    const { truth, state } = stateOf(reportRow('classified'), [CLOSED_1457, SHIPPED_1414])
    expect(truth.state).not.toBe('resolved')
    expect(truth.fixed).toBe(false)
    expect(state.state).not.toBe('live')
    expect(state.label).toBe('Came back')
    expect(state.live_since).toBeUndefined()
    expect(state.line).not.toMatch(/running in production|Not confirmed yet/)
    expect(state.reopened).toEqual({ pr_number: 1418, shipped_at: '2026-12-07T05:39:21Z', reopened_at: REOPENED_AT, line: 'Shipped in PR #1418, then reopened.' })
  })

  it('reopened with a new fix running: "Came back — a new fix is under way"', () => {
    const running: TruthAttempt = { ...CLOSED_1457, status: 'running', pr_url: null, pr_number: null, pr_state: null }
    const { state } = stateOf(reportRow('fixing'), [running, SHIPPED_1414])
    expect(state.state).toBe('drafting')
    expect(state.label).toBe('Came back')
    expect(state.line).toMatch(/^A new fix is under way\./)
    expect(state.reopened?.pr_number).toBe(1418)
  })

  it('reopened with the new fix PR open: its review, labelled Came back', () => {
    const open: TruthAttempt = { ...CLOSED_1457, pr_state: 'open' }
    const { state } = stateOf(reportRow('fixing'), [open, SHIPPED_1414])
    expect(state.state).toBe('ready_to_review')
    expect(state.label).toBe('Came back')
    expect(state.line).toMatch(/PR #1457/)
  })

  it('a decision keeps its own chip and carries the history', () => {
    const open: TruthAttempt = { ...CLOSED_1457, pr_state: 'open' }
    const report = bugStateReportInput(reportRow('fixing'))
    const attempts = [open, SHIPPED_1414]
    const truth = deriveReportFixTruth({ reportId: REPORT_ID, report: { id: REPORT_ID, status: 'fixing', reopened_at: REOPENED_AT }, attempts })
    const state = deriveBugState({ report, truth, attempts, reviewVerdicts: new Map([['a1457', 'hold']]) })
    expect(state.state).toBe('needs_you')
    expect(state.label).toBe('Your decision')
    expect(state.reopened?.line).toBe('Shipped in PR #1418, then reopened.')
  })

  it('a fix merged after the reopen reads Live again, with no reopened history', () => {
    const merged1457: TruthAttempt = { ...CLOSED_1457, pr_state: 'merged', merged_at: '2026-12-10T01:00:00Z', shipped_at: '2026-12-10T01:00:00Z', live_at: '2026-12-10T01:10:00Z' }
    const { state } = stateOf(reportRow('fixed'), [merged1457, SHIPPED_1414])
    expect(state.state).toBe('live')
    expect(state.line).toMatch(/PR #1457/)
    expect(state.live_since).toBe('2026-12-10T01:10:00Z')
    expect(state.reopened).toBeUndefined()
  })

  it('closed as done after a reopen with no new merge: never "Live since 7 Dec"', () => {
    const { state } = stateOf(reportRow('fixed'), [CLOSED_1457, SHIPPED_1414])
    expect(state.state).toBe('closed')
    expect(state.live_since).toBeUndefined()
  })
})

describe('the fold note is about one PR (foldIsAbout)', () => {
  const folded = bugStateReportInput(reportRow('fixing'))

  it('reads from_pr_number from the list aliases and the full row alike', () => {
    expect(folded.folded_from_pr).toBe(1414)
    expect(bugStateReportInput({ folded_into_pr: '1418', folded_from_pr: '1414', folded_at: FOLD_NOTE.at, reopened_at: REOPENED_AT }).folded_from_pr).toBe(1414)
  })

  it('applies to #1414, never to the later #1457', () => {
    expect(foldIsAbout(folded, SHIPPED_1414)).toBe(true)
    expect(foldIsAbout(folded, CLOSED_1457)).toBe(false)
  })

  it('a note without from_pr_number applies only to a fix started before the fold', () => {
    const legacy: Pick<BugStateReport, 'folded_from_pr' | 'folded_at'> = { folded_from_pr: null, folded_at: FOLD_NOTE.at }
    expect(foldIsAbout(legacy, SHIPPED_1414)).toBe(true)
    expect(foldIsAbout(legacy, CLOSED_1457)).toBe(false)
  })

  it('a later fix whose PR closed is not "folded into #1418": the fold branch stays out', () => {
    // Before review r3, a `fixing` report with any fold note and a closed latest PR read Fixing behind the batch.
    const report = bugStateReportInput({ ...reportRow('fixing'), reopened_at: null })
    const attempts = [CLOSED_1457]
    const truth = deriveReportFixTruth({ reportId: REPORT_ID, report: { id: REPORT_ID, status: 'fixing' }, attempts })
    const state = deriveBugState({ report, truth, attempts, now: Date.parse('2026-12-10T02:00:00Z') })
    expect(state.line).not.toMatch(/folded into/i)
  })
})

describe('a person may start a new fix on a reopened bug (fixDispatchResolvedBlock)', () => {
  it('a reopened bug handed back as classified is not "Already fixed by PR #1418"', () => {
    expect(fixDispatchResolvedBlock({ id: REPORT_ID, status: 'classified', reopened_at: REOPENED_AT }, [CLOSED_1457, SHIPPED_1414])).toBeNull()
  })

  it('a fixed bug with a current merge is still refused', () => {
    const block = fixDispatchResolvedBlock({ id: REPORT_ID, status: 'classified', reopened_at: null }, [{ ...SHIPPED_1414, regressed_at: null }])
    expect(block?.code).toBe('ALREADY_FIXED')
  })
})

describe('the reporter sees the same reopen (reporterFacingStatus)', () => {
  it('a reopened report handed back for a new look reads reopened ("Looking into it again")', () => {
    expect(reporterFacingStatus({ status: 'classified', reopened_at: REOPENED_AT })).toBe('reopened')
    expect(reporterFacingStatus({ status: 'triaged', reopened_at: REOPENED_AT })).toBe('reopened')
  })

  it('a new fix under way still reads fixing; a never-reopened report keeps its status', () => {
    expect(reporterFacingStatus({ status: 'fixing', reopened_at: REOPENED_AT })).toBe('fixing')
    expect(reporterFacingStatus({ status: 'classified', reopened_at: null })).toBe('classified')
  })
})
