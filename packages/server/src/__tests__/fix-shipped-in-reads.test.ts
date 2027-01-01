/**
 * FILE: packages/server/src/__tests__/fix-shipped-in-reads.test.ts
 * PURPOSE: A fix whose PR closed unmerged because its change shipped in a
 *          batch PR (F1, 2026-12-04). Four live reports were already marked
 *          fixed by hand, so nothing on their pages said which PR shipped
 *          them, or offered to link it. The reads now carry the merged PR
 *          (merged_via_pr_*), the bug's one status line names it instead of
 *          the fix's own closed PR, and a report marked fixed whose newest PR
 *          closed unmerged says it can be linked.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { deriveBugState, type BugStateReport } from '../../supabase/functions/_shared/bug-state.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { TRUTH_ATTEMPT_COLUMNS } from '../../supabase/functions/_shared/fix-report-truth-load.ts'

const FIXED: BugStateReport = { status: 'fixed', source: 'widget', confidence: 0.9, diagnosed: true }

function attempt(over: Partial<TruthAttempt> = {}): TruthAttempt {
  return { id: 'a1', report_id: 'r1', status: 'completed', pr_url: 'https://github.com/o/r/pull/1307', pr_number: 1307, created_at: '2026-12-02T14:24:50Z', ...over }
}

function stateOf(report: BugStateReport, attempts: TruthAttempt[], deployLive: { state: 'live' | 'not_live' | 'unknown' } | null = null) {
  const truth = deriveReportFixTruth({
    reportId: 'r1',
    report: { id: 'r1', status: report.status },
    attempts,
    healthyKeyProviders: new Set(),
    checkedKeyProviders: new Set(),
  })
  return deriveBugState({ report, truth, attempts, deployLive })
}

// Since 2026-12-05 a batch-shipped attempt keeps its own closed PR: shipped_at, never merged_at.
const LINKED = attempt({ pr_state: 'closed', merged_at: null, shipped_at: '2026-12-03T05:40:09Z', merged_via_pr_number: 1339 })

describe('the bug status names the PR a fix shipped in (F1)', () => {
  it('a fix linked to a batch says it shipped in the batch, not that its closed PR merged', () => {
    const s = stateOf(FIXED, [LINKED], { state: 'not_live' })
    expect(s).toMatchObject({ state: 'merged', action: { kind: 'none' } })
    expect(s.line).toBe('The fix shipped in PR #1339. It is not in production yet.')
    expect(s.line).not.toMatch(/#1307/)
  })

  it('live in production says so with the batch PR', () => {
    expect(stateOf(FIXED, [{ ...LINKED, live_at: '2026-12-03T10:00:00Z' }]).line).toBe('The fix shipped in PR #1339 and is running in production. Not confirmed yet.')
    expect(stateOf(FIXED, [LINKED], { state: 'live' }).line).toBe('The fix shipped in PR #1339 and is running in production. Not confirmed yet.')
  })

  it('a fix merged on its own PR keeps the old line', () => {
    const s = stateOf(FIXED, [attempt({ pr_number: 7, merged_at: '2026-12-03T05:40:09Z' })], { state: 'not_live' })
    expect(s.line).toBe('The fix in PR #7 is merged. It is not in production yet.')
  })

  it('marked fixed by hand with its newest PR closed unmerged: says it can be linked', () => {
    const s = stateOf(FIXED, [attempt({ pr_state: 'closed' })])
    expect(s).toMatchObject({ state: 'closed', action: { kind: 'none' } })
    expect(s.line).toBe('Closed as done, not confirmed. Its fix PR #1307 closed without merging. If its change shipped in another PR, link that PR.')
  })

  it('marked fixed with no fix PR at all keeps the plain line', () => {
    expect(stateOf(FIXED, [attempt({ pr_url: null, pr_number: null, status: 'failed' })]).line).toBe('Closed as done, not confirmed. No fix PR was merged from Mushi Mushi.')
    expect(stateOf(FIXED, []).line).toBe('Closed as done, not confirmed. No fix PR was merged from Mushi Mushi.')
  })
})

describe('"fixed by PR #N" counts the batch PR (F1)', () => {
  it('the report truth names the PR the fix shipped in', () => {
    const t = deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'fixed' }, attempts: [LINKED, attempt({ id: 'a0', pr_number: 1290, pr_state: 'closed', created_at: '2026-12-01T00:00:00Z' })] })
    expect(t.mergedPrNumber).toBe(1339)
  })
})

describe('the reads carry merged_via_pr_* (F1)', () => {
  const fnSrc = (rel: string) => readFileSync(resolve(__dirname, '../../supabase/functions', rel), 'utf8')

  it('every report fix truth reads the merged PR', () => {
    expect(TRUTH_ATTEMPT_COLUMNS.split(',').map((c) => c.trim())).toContain('merged_via_pr_number')
  })

  it('and when a pull request was closed: the three days before a bug needs you start there', () => {
    expect(TRUTH_ATTEMPT_COLUMNS.split(',').map((c) => c.trim())).toEqual(expect.arrayContaining(['completed_at', 'auto_decide_checked_at']))
  })

  it("the bug page's fix attempts read it, so the page can link it", () => {
    const src = fnSrc('api/routes/reports.ts')
    const detail = /\.from\('fix_attempts'\)\s*\.select\(\s*\/\/[^\n]*\n\s*'([^']+)'/.exec(src)
    expect(detail, 'report detail fix_attempts select').not.toBeNull()
    const cols = detail![1]!.split(',').map((c) => c.trim())
    expect(cols).toEqual(expect.arrayContaining(['pr_state', 'merged_at', 'merged_via_pr_number', 'merged_via_pr_url']))
  })
})
