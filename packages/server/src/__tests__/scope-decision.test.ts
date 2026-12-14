/**
 * FILE: scope-decision.test.ts
 * PURPOSE: Scope creep as a review's only objection is a person's decision (lead, 2026-12-07; ADR 0030).
 *          "Fix first" on it made "Decide for me" close glot #1154, #1435 and tsumagoi #1440 and start
 *          the fixes again, although each was right or harmless.
 */
import { describe, expect, it } from 'vitest'
import { decideFix, REPAIR_GRACE_MS } from '../../supabase/functions/_shared/auto-decide.ts'
import { deriveBugState } from '../../supabase/functions/_shared/bug-state.ts'
import { agentPrReviewSchema, formatReviewComment, normalizeReview, toPublicReview, type AgentPrReviewRaw } from '../../supabase/functions/_shared/fix-review.ts'
import { localFollowupGate, localHandoff } from '../../supabase/functions/_shared/local-followup.ts'
import { reviewRefusal } from '../../supabase/functions/_shared/merge-queue.ts'
import { followupTrigger } from '../../supabase/functions/_shared/review-followup.ts'
import { scopeIsOnlyObjection } from '../../supabase/functions/_shared/scope-decision.ts'

// glot #1154: the English plural was asked for; the other languages came along.
const FILES = ['locales/en/misc.json', 'locales/ar/misc.json', 'locales/de/misc.json', 'locales/es/misc.json', 'locales/fr/misc.json']
const GLOT: AgentPrReviewRaw = {
  findings: [], removes_behavior: [], scope_creep: true, scope_files: FILES.slice(1), needs_human_decision: null, fixes_report: true, members: [],
  risk: 'low', summary: 'Adds the singular, and plural forms in 18 other languages.', verdict: 'merge',
}
const ctx = { ciFailed: false, diffTruncated: false, changedFiles: FILES }
const review = (over: Partial<AgentPrReviewRaw> = {}, c: Partial<typeof ctx> = {}) => normalizeReview({ ...GLOT, ...over }, { ...ctx, ...c })
const minor = [{ severity: 'minor' as const, file: FILES[0]!, line: 1, issue: 'x', suggested_fix: 'y' }]

describe('when scope is the only objection', () => {
  it('it stays "fix first", so nothing merges by itself, with a note that names the files', () => {
    const r = review()
    expect(scopeIsOnlyObjection(r)).toBe(true)
    expect(r.verdict).toBe('fix_first')
    expect(r.needs_human_decision).toBe('It also changes locales/ar/misc.json, locales/de/misc.json, locales/es/misc.json and 1 more, which the report did not ask for. Merge it, or ask for changes.')
    expect(scopeIsOnlyObjection(review({ findings: minor }))).toBe(true)
    expect(scopeIsOnlyObjection(review({ verdict: 'fix_first' })), 'the model said fix first and named nothing else').toBe(true)
  })

  it('without a file it can name from this pull request, it says so and is still a decision', () => {
    for (const scope_files of [undefined, [], ['src/elsewhere.ts', '../../etc/passwd']]) {
      const r = review({ scope_files } as never)
      expect(scopeIsOnlyObjection(r)).toBe(true)
      expect(r.needs_human_decision).toContain('could not name a file')
      expect(r.needs_human_decision).not.toMatch(/elsewhere|passwd/)
    }
    expect(agentPrReviewSchema.parse(GLOT).scope_files).toEqual(FILES.slice(1))
  })

  it('any other objection keeps today\'s verdict and is not this decision', () => {
    const cases: Array<[ReturnType<typeof review>, string]> = [
      [review({ findings: [{ ...minor[0]!, severity: 'major' }] }), 'fix_first'],
      [review({ risk: 'high' }), 'fix_first'],
      [review({ removes_behavior: ['Resume'] }), 'fix_first'],
      [review({}, { ciFailed: true }), 'fix_first'],
      [review({}, { diffTruncated: true }), 'fix_first'],
      [review({ verdict: 'fix_first', findings: minor }), 'fix_first'],
      [review({ needs_human_decision: 'Changes the default plan.' }), 'hold'],
      [review({ fixes_report: false }), 'hold'],
      [review({ verdict: 'hold' }), 'hold'],
      [review({ scope_creep: false }), 'merge'],
    ]
    for (const [r, verdict] of cases) {
      expect(r.verdict).toBe(verdict)
      expect(scopeIsOnlyObjection(r)).toBe(false)
    }
  })
})

describe('what Mushi does with it', () => {
  const row = { status: 'completed', verdict: 'fix_first', head_sha: 'h1', needs_human_decision: review().needs_human_decision }
  const attempt = { agent: 'cursor_cloud', pr_url: 'https://github.com/o/r/pull/1154', pr_state: 'open', merged_at: null, commit_sha: 'h1' }

  it('no paid follow-up starts: cloud, local, or handed over', () => {
    expect(followupTrigger({ review: row, attempt, prior: [] })).toEqual({ queue: false, reason: 'person_decides' })
    expect(followupTrigger({ review: { ...row, needs_human_decision: null }, attempt, prior: [] })).toEqual({ queue: true })
    const livePr = { open: true, headSha: 'h1', headRef: 'b', headRepoId: 1, baseRepoId: 1 }
    expect(localFollowupGate({ attempt, review: row, livePr, roundHeads: [], cloudFollowupsOn: false })).toMatchObject({ ok: false, code: 'PERSON_DECIDES' })
    expect(localHandoff({ kind: 'findings', attempt, review: { ...row, findings: 1 }, roundHeads: [], cloudFollowupsOn: false }).ok).toBe(false)
  })

  it('"Decide for me" never closes or redoes glot #1154, however old the review is', () => {
    const now = new Date('2026-11-22T15:26:09Z')
    const base = {
      pr: { open: true, merged: false, headSha: 'h1' }, report: { closed: false }, superseded: false, ci: 'green' as const, repairActive: false, prAttempts: 1, now,
      review: { status: 'completed' as const, verdict: 'fix_first' as const, headSha: 'h1', fixesReport: true, skipReason: null, completedAt: new Date(now.getTime() - 10 * REPAIR_GRACE_MS).toISOString(), needs_human_decision: row.needs_human_decision },
    }
    for (const over of [{}, { superseded: true }, { report: { closed: true } }, { prAttempts: 9 }, { ci: 'red' as const }]) expect(decideFix({ ...base, ...over }).do, JSON.stringify(over)).toBe('wait')
    expect(decideFix({ ...base, pr: { ...base.pr, headSha: 'h2' } }).do).toBe('rereview')
    expect(decideFix({ ...base, review: { ...base.review, needs_human_decision: null } }).do).toBe('close_redo')
  })

  it('a person reads one line with one action, and the pull request says who decides', () => {
    const state = deriveBugState({
      report: { status: 'fixing', diagnosed: true },
      truth: { state: 'pr_open' } as never,
      attempts: [{ id: 'f1', report_id: 'r1', status: 'completed', pr_url: attempt.pr_url, pr_number: 1154, pr_state: 'open' } as never],
      reviewVerdicts: new Map([['f1', 'fix_first']]),
      scopeNotes: new Map([['f1', row.needs_human_decision!]]),
    })
    expect(state).toMatchObject({ state: 'needs_you', line: `PR #1154 fixes it. ${row.needs_human_decision}`, action: { kind: 'review_pr', url: attempt.pr_url } })
    expect(toPublicReview({ ...row, fix_attempt_id: 'f1' } as never, 'h1').label).toBe('AI review: a person decides')
    const comment = formatReviewComment(review(), { model: 'm', headSha: 'h1', diff: { shownFiles: 5, totalFiles: 5, truncated: false }, reportUrl: null })
    expect(comment).toContain('### Mushi Mushi review: A person decides')
    expect(comment).toContain('locales/es/misc.json and 1 more')
    expect(comment).not.toContain('Fix first')
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'm', { verdict: 'fix_first', needsHumanDecision: row.needs_human_decision }).detail).toContain('A person decides')
  })
})
