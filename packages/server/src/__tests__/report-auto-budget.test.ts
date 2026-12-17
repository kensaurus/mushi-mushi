/**
 * FILE: packages/server/src/__tests__/report-auto-budget.test.ts
 * PURPOSE: One budget per report for automatic work (review r3 P1-2) and "may already be fixed"
 *          (P1-3), 2026-12-10. Report 156e1414 had two fix PRs and six AI review runs (~59k
 *          tokens); Decide for me then closed the second PR after three holds that said "the
 *          drawer already has an object list before View SQL and a Copy control" and started
 *          another fix. The caps were per PR and per path; nothing counted per report.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  activeAutoPause,
  AUTO_FIX_ATTEMPTS_PER_REPORT,
  AUTO_REVIEWS_PER_REPORT,
  autoPauseFor,
  autoPauseLine,
  autoPauseOf,
  automaticFixRefusal,
  countFixAttempts,
  fixBudgetSpent,
  reviewBudgetSpent,
} from '../../supabase/functions/_shared/report-auto-budget.ts'
import { decideFix, MAX_PR_ATTEMPTS_PER_REPORT, MAYBE_FIXED_WAIT, HOLD_GRACE_MS, type DecideInput } from '../../supabase/functions/_shared/auto-decide.ts'
import { decideAutomaticFixGate } from '../../supabase/functions/_shared/autofix-brakes.ts'
import { bugStateReportInput, deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { agentPrReviewSchema, AGENT_PR_REVIEW_SYSTEM_PROMPT, formatReviewComment, normalizeReview, REVIEW_SKIP_REASONS, type AgentPrReviewRaw } from '../../supabase/functions/_shared/fix-review.ts'
import { runAutoDecide, type AutoDecideDeps } from '../../supabase/functions/merge-queue/auto-decide.ts'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const DONE = { status: 'completed' }

describe('the per-report numbers', () => {
  it('are 2 fix attempts and 6 AI reviews, and Decide for me reads the same fix number', () => {
    expect(AUTO_FIX_ATTEMPTS_PER_REPORT).toBe(2)
    expect(AUTO_REVIEWS_PER_REPORT).toBe(6)
    expect(MAX_PR_ATTEMPTS_PER_REPORT).toBe(AUTO_FIX_ATTEMPTS_PER_REPORT)
    expect(fixBudgetSpent(1)).toBe(false)
    expect(fixBudgetSpent(2)).toBe(true)
    expect(reviewBudgetSpent(5)).toBe(false)
    expect(reviewBudgetSpent(6)).toBe(true)
  })

  it('a skipped job spent nothing and does not count', () => {
    expect(countFixAttempts([DONE, { status: 'failed' }, { status: 'skipped' }, { status: 'skipped_safety' }, { status: 'cancelled' }])).toBe(2)
  })
})

describe('automaticFixRefusal (every automatic path)', () => {
  it('report 156e1414 (two fixes, both started by a person): no automatic third fix', () => {
    const r = automaticFixRefusal([DONE, DONE], {})
    expect(r?.why).toBe('fix_budget')
    expect(r?.reason).toMatch(/^Needs you: this bug has had 2 fix attempts/)
  })

  it('one fix so far: allowed', () => {
    expect(automaticFixRefusal([DONE], null)).toBeNull()
  })

  it('a stored stop refuses even with budget left, and names its own reason', () => {
    const meta = { auto_paused: autoPauseFor('maybe_fixed', { fixes: 1, reviews: 2 }, new Date('2026-12-10T00:00:00Z')) }
    expect(automaticFixRefusal([DONE], meta)?.why).toBe('maybe_fixed')
  })
})

describe('the stored stop (custom_metadata.auto_paused)', () => {
  const stop = autoPauseFor('fix_budget', { fixes: 2, reviews: 6 }, new Date('2026-12-10T00:00:00Z'))

  it('reads from the whole metadata and from the list alias alike', () => {
    expect(autoPauseOf({ folded_into: {}, auto_paused: stop })).toEqual(stop)
    expect(autoPauseOf(stop)).toEqual(stop)
    expect(autoPauseOf({ folded_into: {} })).toBeNull()
    expect(autoPauseOf({ auto_paused: { why: 'whatever' } })).toBeNull()
    expect(autoPauseOf(null)).toBeNull()
  })

  it('says the plain reason with the spent counts', () => {
    expect(autoPauseLine(stop)).toBe('Mushi Mushi stopped working on this bug on its own after 2 fixes and 6 AI reviews. Read the evidence, then start a fix yourself or close the bug.')
    expect(autoPauseLine({ ...stop, fixes: 1, reviews: 1 })).toMatch(/after 1 fix and 1 AI review\./)
  })

  it('"may already be fixed" says to check it, and when its acceptance check runs', () => {
    const maybe = autoPauseFor('maybe_fixed', { fixes: 2, reviews: 6 }, new Date(), { note: 'The drawer already lists objects first.', checkQueued: true })
    expect(autoPauseLine(maybe)).toMatch(/^The AI review thinks this may already be fixed/)
    expect(autoPauseLine(maybe)).toMatch(/acceptance check is running against production/)
  })
})

describe('Decide for me reads the per-report budget (decideFix)', () => {
  const NOW = new Date('2026-12-09T23:01:00Z')
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
  const input = (over: Partial<DecideInput> = {}, review: Partial<NonNullable<DecideInput['review']>> = {}): DecideInput => ({
    pr: { open: true, merged: false, headSha: 'h1' },
    report: { closed: false },
    superseded: false,
    review: { status: 'completed', verdict: 'hold', headSha: 'h1', fixesReport: true, skipReason: null, completedAt: ago(HOLD_GRACE_MS + 1), ...review },
    ci: 'green',
    repairActive: false,
    prAttempts: 1,
    now: NOW,
    ...over,
  })

  it('#1457 (the second fix on the report): closed and parked, never a third fix', () => {
    const d = decideFix(input({ prAttempts: 2, fixAttempts: 2 }))
    expect(d.do).toBe('close_park')
    expect(d.reason).toMatch(/has had 2 fix attempts/)
  })

  it('fix attempts without a PR count too', () => {
    expect(decideFix(input({ prAttempts: 1, fixAttempts: 2 })).do).toBe('close_park')
    expect(decideFix(input({ prAttempts: 1, fixAttempts: 1 })).do).toBe('close_redo')
  })

  it('a stored stop parks it with budget left', () => {
    expect(decideFix(input({ prAttempts: 1, fixAttempts: 1, paused: true })).do).toBe('close_park')
  })

  it('"may already be fixed" never closes or redoes, whatever the verdict', () => {
    for (const verdict of ['hold', 'fix_first', 'merge'] as const) {
      expect(decideFix(input({}, { verdict, possiblyAlreadyFixed: true }))).toEqual({ do: 'wait', reason: MAYBE_FIXED_WAIT })
    }
  })
})

describe('the automatic fix gate (fix-worker, every automatic job)', () => {
  const report = { source: 'widget', proactive_trigger: null, confidence: 0.9, stage1_model: 'claude' }

  it('refuses a third fix and asks for the stop to be stored', () => {
    const v = decideAutomaticFixGate({ mode: 'confident', report, attempts: [DONE, DONE] })
    expect(v).toMatchObject({ allowed: false, brake: 'report_budget', pause: 'fix_budget' })
  })

  it('refuses while a stop is stored', () => {
    const custom_metadata = { auto_paused: autoPauseFor('review_budget', { fixes: 1, reviews: 6 }, new Date()) }
    expect(decideAutomaticFixGate({ mode: 'confident', report: { ...report, custom_metadata }, attempts: [DONE] })).toMatchObject({ allowed: false, brake: 'report_budget', pause: 'review_budget' })
  })
})

describe('the bug says "Your decision" with the counts (bug-state)', () => {
  const stop = autoPauseFor('fix_budget', { fixes: 2, reviews: 6 }, new Date('2026-12-09T23:01:00Z'))
  const closed: TruthAttempt = { id: 'a1457', report_id: 'r', status: 'completed', pr_url: 'u', pr_number: 1457, pr_state: 'closed', created_at: '2026-12-09T15:41:58Z', updated_at: '2026-12-09T23:01:08Z' }

  function stateOf(status: string, attempts: TruthAttempt[], meta: Record<string, unknown>) {
    const report = bugStateReportInput({ status, source: 'widget', confidence: 0.9, stage2_analysis: { confidence: 0.9 }, custom_metadata: meta })
    const truth = deriveReportFixTruth({ reportId: 'r', report: { id: 'r', status }, attempts })
    return deriveBugState({ report, truth, attempts, now: Date.parse('2026-12-10T02:00:00Z') })
  }

  it('reads the stop from the list alias too', () => {
    expect(bugStateReportInput({ status: 'triaged', auto_paused: stop }).auto_paused).toEqual(stop)
  })

  it('a stopped report with its PR closed: Your decision, with the plain reason and counts', () => {
    const s = stateOf('triaged', [closed], { auto_paused: stop })
    expect(s.state).toBe('needs_you')
    expect(s.line).toBe(autoPauseLine(stop))
    expect(s.close_offered).toBe(true)
  })

  it("a person's own fix running on a stopped report still reads as drafting", () => {
    const running: TruthAttempt = { ...closed, id: 'a3', status: 'running', pr_url: null, pr_number: null, pr_state: null, created_at: '2026-12-10T01:00:00Z' }
    expect(stateOf('fixing', [running, closed], { auto_paused: stop }).state).toBe('drafting')
  })

  it('an open PR the review thinks may already be fixed: a person checks it, with the PR to open', () => {
    const open: TruthAttempt = { ...closed, pr_state: 'open' }
    const maybe = autoPauseFor('maybe_fixed', { fixes: 2, reviews: 3 }, new Date())
    const s = stateOf('fixing', [open], { auto_paused: maybe })
    expect(s.state).toBe('needs_you')
    expect(s.line).toMatch(/^The AI review thinks this may already be fixed/)
    expect(s.action.kind).toBe('review_pr')
  })
})

describe('the review answers "may it already be fixed?" in its own field (fix-review)', () => {
  const RAW: AgentPrReviewRaw = {
    findings: [],
    removes_behavior: [],
    scope_creep: false,
    scope_files: null,
    needs_human_decision: null,
    fixes_report: true,
    members: [],
    risk: 'low',
    summary: 'Changes which SQL the drawer copies.',
    verdict: 'hold',
  }

  it('the schema takes it, and an answer without it still parses', () => {
    expect(agentPrReviewSchema.safeParse(RAW).success).toBe(true)
    expect(agentPrReviewSchema.safeParse({ ...RAW, possibly_already_fixed: true, already_fixed_evidence: 'The drawer already lists objects before View SQL.' }).success).toBe(true)
  })

  it('normalizes it, keeps evidence only with the flag, and never changes the verdict', () => {
    const yes = normalizeReview({ ...RAW, verdict: 'merge', possibly_already_fixed: true, already_fixed_evidence: 'x'.repeat(800) }, { ciFailed: false, diffTruncated: false })
    expect(yes.possibly_already_fixed).toBe(true)
    expect(yes.already_fixed_evidence).toHaveLength(500)
    expect(yes.verdict).toBe('merge')
    const no = normalizeReview({ ...RAW, possibly_already_fixed: false, already_fixed_evidence: 'ignored' }, { ciFailed: false, diffTruncated: false })
    expect(no.possibly_already_fixed).toBe(false)
    expect(no.already_fixed_evidence).toBeNull()
    expect(normalizeReview(RAW, { ciFailed: false, diffTruncated: false }).possibly_already_fixed).toBe(false)
  })

  it('the instructions ask for it explicitly', () => {
    expect(AGENT_PR_REVIEW_SYSTEM_PROMPT).toMatch(/set possibly_already_fixed to true/)
    expect(AGENT_PR_REVIEW_SYSTEM_PROMPT).toMatch(/already_fixed_evidence/)
  })

  it('the PR comment says so', () => {
    const review = normalizeReview({ ...RAW, possibly_already_fixed: true, already_fixed_evidence: 'The drawer already lists objects before View SQL.' }, { ciFailed: false, diffTruncated: false })
    const body = formatReviewComment(review, { model: 'claude-opus-5-5', headSha: 'abc1234', diff: { shownFiles: 1, totalFiles: 1, truncated: false }, reportUrl: null })
    expect(body).toMatch(/\*\*May already be fixed:\*\* The drawer already lists objects before View SQL\./)
  })

  it('the report budget skip has its own words', () => {
    expect(REVIEW_SKIP_REASONS.report_review_cap).toMatch(/6 AI reviews on this bug/)
  })
})

describe('Decide for me on report 156e1414 (runAutoDecide)', () => {
  const NOW = new Date('2026-12-09T23:01:00Z')
  const LONG_AGO = new Date(NOW.getTime() - HOLD_GRACE_MS - 60_000).toISOString()

  function scenario(possiblyAlreadyFixed: boolean) {
    const attempt = { id: 'a1457', project_id: 'p1', report_id: 'r156', agent: 'cursor_cloud', branch: 'b', commit_sha: 'h1', pr_url: 'https://github.com/acme/app/pull/1457', pr_number: 1457, repo_id: null, summary: null, created_at: '2026-12-09T15:41:58Z' }
    const siblings = [
      { id: 'a1457', report_id: 'r156', pr_url: 'u1457', pr_state: 'open', merged_at: null, created_at: '2026-12-09T15:41:58Z' },
      { id: 'a1414', report_id: 'r156', pr_url: 'u1414', pr_state: 'closed', merged_at: null, created_at: '2026-12-07T00:55:11Z' },
    ]
    const review = { id: 'rv', fix_attempt_id: 'a1457', status: 'completed', risk: 'low', verdict: 'hold', head_sha: 'h1', fixes_report: true, skip_reason: null, completed_at: LONG_AGO, comment_url: null, created_at: LONG_AGO, possibly_already_fixed: possiblyAlreadyFixed }
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'project_settings') return { data: [{ project_id: 'p1' }] }
      if (q.table === 'fix_attempts' && q.op === 'select') {
        if (q.columns?.startsWith('id, project_id, report_id, agent')) return { data: [attempt] }
        if (q.columns?.startsWith('id, report_id, pr_url')) return { data: siblings }
        if (q.columns === 'report_id, status, created_at') return { data: [{ report_id: 'r156', status: 'completed' }, { report_id: 'r156', status: 'completed' }] }
        return { data: null, count: 0 }
      }
      if (q.table === 'fix_reviews') return { data: [review] }
      if (q.table === 'fix_merge_queue' || q.table === 'fix_review_followups') return { data: [] }
      if (q.table === 'reports' && q.op === 'select') return { data: [{ id: 'r156', status: 'fixing', custom_metadata: {} }] }
      return { data: null }
    })
    const closed: number[] = []
    const deps: AutoDecideDeps = {
      now: () => NOW,
      token: async () => 'tok',
      pull: async (_t, _r, n) => ({ number: n, draft: false, state: 'open', merged: false, headSha: 'h1', htmlUrl: null, headRef: null, baseRef: 'main' }),
      checks: async () => ({ pending: 0, failed: [], ran: ['test'] }),
      // A small console layout fix: low risk, so it is the agent's work, not a person's read (2026-12-17).
      files: async () => ({ files: [{ filename: 'apps/admin/src/components/Panel.tsx' }], complete: true }),
      closePr: async (_t, _r, n) => {
        closed.push(n)
      },
      requeueReview: vi.fn(async () => 'requeued' as const),
    }
    return { db, queries, deps, closed }
  }

  it('the second fix held after its grace: closed and parked, the stop stored, no new fix', async () => {
    const s = scenario(false)
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ close_park: 1 })
    expect(s.closed).toEqual([1457])
    const updates = findQueries(s.queries, 'reports', 'update').map((q) => q.payload as Record<string, unknown>)
    expect(updates[0]).toMatchObject({ status: 'triaged' })
    expect(updates.some((u) => (u.custom_metadata as { auto_paused?: { why?: string } } | undefined)?.auto_paused?.why === 'fix_budget')).toBe(true)
  })

  it('a review that thinks it may already be fixed: the PR stays open and nothing is redone', async () => {
    const s = scenario(true)
    const out = await runAutoDecide(s.db, s.deps)
    expect(out.tally).toEqual({ wait: 1 })
    expect(out.decisions[0]!.reason).toBe(MAYBE_FIXED_WAIT)
    expect(s.closed).toEqual([])
    expect(findQueries(s.queries, 'reports', 'update')).toEqual([])
  })
})

// The lead's follow-up (2026-12-10): the budget counts from the last reopen, and a stop stored
// before it no longer applies. On 156e1414 (reopened 9 Dec 15:40) #1414 is before the window.
describe('the budget window starts at the last reopen', () => {
  const REOPENED = '2026-12-09T15:40:37Z'
  const before = { status: 'completed', created_at: '2026-12-07T00:55:11Z' }
  const after = { status: 'completed', created_at: '2026-12-09T15:41:58Z' }

  it('counts only fix attempts created after the reopen; all time when never reopened', () => {
    expect(countFixAttempts([before, after], REOPENED)).toBe(1)
    expect(countFixAttempts([before, after], null)).toBe(2)
    // An attempt with no creation time counts: never under-count.
    expect(countFixAttempts([{ status: 'completed' }], REOPENED)).toBe(1)
  })

  it('156e1414 after its reopen: one fix in the window, so one more automatic fix may start', () => {
    expect(automaticFixRefusal([before, after], {}, REOPENED)).toBeNull()
    expect(automaticFixRefusal([before, after, { status: 'completed', created_at: '2026-12-10T01:00:00Z' }], {}, REOPENED)?.why).toBe('fix_budget')
  })

  it('a stop stored before the reopen no longer applies; one stored after it does', () => {
    const old = autoPauseFor('fix_budget', { fixes: 2, reviews: 6 }, new Date('2026-12-08T00:00:00Z'))
    const fresh = autoPauseFor('fix_budget', { fixes: 2, reviews: 6 }, new Date('2026-12-10T00:00:00Z'))
    expect(activeAutoPause({ auto_paused: old }, REOPENED)).toBeNull()
    expect(activeAutoPause({ auto_paused: fresh }, REOPENED)).toEqual(fresh)
    expect(activeAutoPause({ auto_paused: old }, null)).toEqual(old)
    expect(automaticFixRefusal([after], { auto_paused: old }, REOPENED)).toBeNull()
  })

  it('the bug no longer says "Your decision" for a stop from before the reopen', () => {
    const old = autoPauseFor('fix_budget', { fixes: 2, reviews: 6 }, new Date('2026-12-08T00:00:00Z'))
    expect(bugStateReportInput({ status: 'classified', custom_metadata: { auto_paused: old }, reopened_at: REOPENED }).auto_paused).toBeNull()
    expect(bugStateReportInput({ status: 'classified', auto_paused: old, reopened_at: '2026-12-07T00:00:00Z' }).auto_paused).toEqual(old)
  })

  it('the gate reads the window from the report', () => {
    const report = { source: 'widget', proactive_trigger: null, confidence: 0.9, stage1_model: 'claude', reopened_at: REOPENED }
    // Any other rule may still hold it (strata, the dial); the budget does not.
    expect(decideAutomaticFixGate({ mode: 'confident', report, attempts: [before, after] })).not.toMatchObject({ brake: 'report_budget' })
    expect(decideAutomaticFixGate({ mode: 'confident', report: { ...report, reopened_at: null }, attempts: [before, after] })).toMatchObject({ brake: 'report_budget' })
  })
})
