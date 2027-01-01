/**
 * FILE: merge-queue.test.ts
 * PURPOSE: "Merge when ready" decisions (ADR 0041) on the states the
 *          2026-10-23 console bulk merge met: BEHIND after another merge,
 *          a conflict, CI running or failed on the head, a closed PR.
 */
import { describe, expect, it } from 'vitest'
import { ADVISORY_CHECKS, checksView, conflictPrompt, failuresOnBase, NO_CI_DETAIL, nextQueueStep, nothingTested, queueLine, reviewRefusal } from '../../supabase/functions/_shared/merge-queue.ts'
import { VERIFY_CHECK_NAME } from '../../supabase/functions/_shared/fix-verify.ts'

const pr = (over: Partial<Parameters<typeof nextQueueStep>[0]> = {}) => ({
  state: 'open',
  merged: false,
  draft: false,
  mergeable: true,
  mergeableState: 'clean',
  headSha: 'abc',
  ...over,
})
const green = { pending: 0, failed: [] }

describe('nextQueueStep', () => {
  it('merges a clean or unstable PR with green checks', () => {
    expect(nextQueueStep(pr(), green)).toEqual({ do: 'merge' })
    expect(nextQueueStep(pr({ mergeableState: 'unstable' }), green)).toEqual({ do: 'merge' })
  })
  it('updates a branch that is behind (the twm #201/#204/#205 case), even with old checks running', () => {
    expect(nextQueueStep(pr({ mergeableState: 'behind' }), { pending: 2, failed: [] })).toEqual({ do: 'update' })
  })
  it('resolves a conflict before anything else (the tsumagoi #839 case)', () => {
    expect(nextQueueStep(pr({ mergeableState: 'dirty', mergeable: false }), { pending: 0, failed: ['CI'] })).toEqual({ do: 'resolve' })
  })
  it('waits while GitHub computes or CI runs, and blocks on failed CI', () => {
    expect(nextQueueStep(pr({ mergeable: null, mergeableState: 'unknown' }), green).do).toBe('wait')
    expect(nextQueueStep(pr(), { pending: 1, failed: [] })).toEqual({ do: 'wait', reason: 'CI is running (1 check left).' })
    expect(nextQueueStep(pr(), { pending: 0, failed: ['required', 'lint'] })).toMatchObject({ do: 'blocked', reason: expect.stringMatching(/^CI failed: "required", "lint"\. A CI-repair agent/) })
    expect(nextQueueStep(pr({ mergeableState: 'blocked' }), green).do).toBe('blocked')
  })
  it('is done when merged, drops a closed PR, and marks a draft ready', () => {
    expect(nextQueueStep(pr({ merged: true, state: 'closed' }), green)).toEqual({ do: 'done' })
    expect(nextQueueStep(pr({ state: 'closed' }), green).do).toBe('drop')
    expect(nextQueueStep(pr({ draft: true }), green)).toEqual({ do: 'ready' })
  })
})

describe('a repo where nothing tested the fix (ADR 0083)', () => {
  const none = checksView([], new Set())
  it('blocks a clean PR whose head has no check run and no commit status, unless the app allows it', () => {
    expect(none).toEqual({ pending: 0, failed: [], ran: [] })
    expect(nothingTested(none)).toBe(true)
    expect(nextQueueStep(pr(), none)).toEqual({ do: 'blocked', reason: NO_CI_DETAIL })
    expect(nextQueueStep(pr(), none, { mergeWithoutCi: true })).toEqual({ do: 'merge' })
  })
  it('blocks when every check was skipped (a paths filter, "Draft PRs run no CI")', () => {
    const skipped = checksView([{ name: 'build', status: 'completed', conclusion: 'skipped' }])
    expect(nextQueueStep(pr(), skipped).do).toBe('blocked')
  })
  it('counts a commit status that reported as CI, and never waits on one', () => {
    const vercel = checksView([], new Set(), [{ context: 'Vercel', state: 'success' }])
    expect(vercel.ran).toEqual(['Vercel'])
    expect(nextQueueStep(pr(), vercel)).toEqual({ do: 'merge' })
    const pendingStatus = checksView([], new Set(), [{ context: 'Vercel', state: 'pending' }])
    expect(nextQueueStep(pr(), pendingStatus).do).toBe('blocked')
    const redStatus = checksView([], new Set(), [{ context: 'legacy-ci', state: 'failure' }])
    expect(redStatus.failed).toEqual([])
    expect(nextQueueStep(pr(), redStatus)).toEqual({ do: 'merge' })
  })
  it('treats checks that were not read as unknown, not as none', () => {
    expect(nothingTested({ pending: 0, failed: [] })).toBe(false)
    expect(nextQueueStep(pr(), { pending: 0, failed: [] })).toEqual({ do: 'merge' })
  })
  it('still readies a draft first: its CI starts only once it is ready', () => {
    expect(nextQueueStep(pr({ draft: true }), none)).toEqual({ do: 'ready' })
  })
})

describe('failuresOnBase', () => {
  const base = { pending: 0, failed: ['npm audit'], ran: ['npm audit', 'build'] }
  it('blames the base when every failure fails there or did not run there (an aggregator)', () => {
    expect(failuresOnBase(['npm audit'], base)).toBe(true)
    expect(failuresOnBase(['gate', 'npm audit'], base)).toBe(true)
  })
  it('blames the PR when a failure passed on the base, or none fails there', () => {
    expect(failuresOnBase(['build', 'npm audit'], base)).toBe(false)
    expect(failuresOnBase(['gate'], base)).toBe(false)
    expect(failuresOnBase(['gate', 'npm audit'], { pending: 0, failed: ['npm audit'] })).toBe(false)
  })
})

describe('checksView / conflictPrompt / queueLine', () => {
  it('counts unfinished runs and names failures (neutral and skipped are fine)', () => {
    expect(
      checksView([
        { name: 'build', status: 'in_progress' },
        { name: 'required', status: 'completed', conclusion: 'failure' },
        { name: 'lighthouse', status: 'completed', conclusion: 'neutral' },
        { name: 'e2e', status: 'completed', conclusion: 'skipped' },
      ]),
    ).toEqual({ pending: 1, failed: ['required'], ran: ['required', 'lighthouse'] })
  })
  // 2026-12-05: a cancelled required check read as green (neither failed nor pending).
  it('a required check that was cancelled, stale or skipped is never green: pending, and named', () => {
    const required = new Set(['gate'])
    expect(checksView([{ name: 'gate', status: 'completed', conclusion: 'cancelled' }], required)).toEqual({ pending: 1, failed: [], ran: ['gate'], stopped: ['gate'] })
    expect(checksView([{ name: 'gate', status: 'completed', conclusion: 'stale' }], required).stopped).toEqual(['gate'])
    expect(checksView([{ name: 'gate', status: 'completed', conclusion: 'skipped' }], required)).toMatchObject({ pending: 1, stopped: ['gate'] })
    // An advisory check that stopped holds nothing.
    expect(checksView([{ name: 'gate', status: 'completed', conclusion: 'success' }, { name: 'lint', status: 'completed', conclusion: 'cancelled' }], required)).toEqual({ pending: 0, failed: [], ran: ['gate', 'lint'] })
    // Without declared required checks a cancelled holding check waits, a skipped one is a skip.
    expect(checksView([{ name: 'build', status: 'completed', conclusion: 'cancelled' }])).toMatchObject({ pending: 1, stopped: ['build'] })
    expect(checksView([{ name: 'e2e', status: 'completed', conclusion: 'skipped' }]).pending).toBe(0)
    // A re-run that passed is the newest run: green again.
    expect(
      checksView(
        [
          { id: 1, name: 'gate', status: 'completed', conclusion: 'cancelled', started_at: '2026-12-05T01:00:00Z' },
          { id: 2, name: 'gate', status: 'completed', conclusion: 'success', started_at: '2026-12-05T02:00:00Z' },
        ],
        required,
      ),
    ).toEqual({ pending: 0, failed: [], ran: ['gate'] })
    // The queue says why it waits.
    expect(nextQueueStep(pr(), { pending: 1, failed: [], ran: ['gate'], stopped: ['gate'] })).toMatchObject({ do: 'wait', reason: expect.stringContaining('gate stopped without a result') })
  })

  it('never waits for or fails on an advisory check, but still counts it as run', () => {
    const name = 'Compare @mushi-mushi/* to npm latest'
    expect(ADVISORY_CHECKS.has(name)).toBe(true)
    expect(
      checksView([
        { name, status: 'completed', conclusion: 'failure' },
        { name: 'gate', status: 'completed', conclusion: 'success' },
      ]),
    ).toEqual({ pending: 0, failed: [], ran: [name, 'gate'] })
    expect(checksView([{ name, status: 'queued' }]).pending).toBe(0)
    // Only the exact name: a required check that fails still fails.
    expect(checksView([{ name: `${name} (required)`, status: 'completed', conclusion: 'failure' }]).failed).toEqual([`${name} (required)`])
  })
  it.each([
    // requiredChecks reads rulesets only: a branch on GitHub's older protection names none.
    ['older branch protection', []],
    ['a ruleset without it', ['gate']],
    ['a ruleset that lists it', ['gate', 'Mushi verify', 'Mushi verify run']],
  ])('merges whatever "Mushi verify" says: %s', (_kind, names) => {
    const required = new Set(names)
    const gate = { name: 'gate', status: 'completed', conclusion: 'success' }
    const states = [
      ...['failure', 'neutral', 'cancelled', 'timed_out', 'stale', 'skipped', 'success'].map((conclusion) => ({ status: 'completed', conclusion })),
      { status: 'queued', conclusion: null },
      { status: 'in_progress', conclusion: null },
    ]
    for (const s of states) {
      const view = checksView([gate, { name: VERIFY_CHECK_NAME, ...s }, { name: `${VERIFY_CHECK_NAME} run`, ...s }], required)
      expect(view).toMatchObject({ pending: 0, failed: [] })
      expect(view.stopped).toBeUndefined()
      expect(nextQueueStep(pr({ mergeableState: 'unstable' }), view)).toEqual({ do: 'merge' })
    }
    // Not reported yet: nothing to wait for. A red gate still blocks.
    expect(checksView([gate], required)).toMatchObject({ pending: 0, failed: [] })
    expect(checksView([{ ...gate, conclusion: 'failure' }], required).failed).toEqual(['gate'])
  })
  it('a "no test" note is not CI: with nothing else on the commit, nothing tested it', () => {
    const job = { name: 'Mushi verify run', status: 'completed', conclusion: 'success' }
    const note = (conclusion: string) => checksView([job, { name: VERIFY_CHECK_NAME, status: 'completed', conclusion }])
    expect(nothingTested(note('neutral'))).toBe(true)
    expect(nothingTested(note('success'))).toBe(false)
  })
  it('holds only on the checks the base branch requires, when it names any (glot.it trains, 2026-11-25)', () => {
    const required = new Set(['gate'])
    const v3 = 'v3 mobile visual regression (PR)'
    // The advisory visual job failed every train; "gate" passed. That train is green.
    expect(
      checksView(
        [
          { name: v3, status: 'completed', conclusion: 'failure' },
          { name: 'gate', status: 'completed', conclusion: 'success' },
        ],
        required,
      ),
    ).toEqual({ pending: 0, failed: [], ran: [v3, 'gate'] })
    // A non-required check still running does not hold it either.
    expect(checksView([{ name: v3, status: 'in_progress' }, { name: 'gate', status: 'completed', conclusion: 'success' }], required).pending).toBe(0)
    // A failing required check still fails.
    expect(checksView([{ name: 'gate', status: 'completed', conclusion: 'failure' }], required).failed).toEqual(['gate'])
    // No rules declared: every check holds, as before.
    expect(checksView([{ name: v3, status: 'completed', conclusion: 'failure' }]).failed).toEqual([v3])
  })
  it('waits for a required check that has not reported yet (an aggregate appears last)', () => {
    const required = new Set(['gate'])
    expect(checksView([{ name: 'Lint & Build', status: 'completed', conclusion: 'success' }], required)).toEqual({ pending: 1, failed: [], ran: ['Lint & Build'] })
    expect(checksView([], required).pending).toBe(1)
  })
  it('counts a check by its newest run, so a draft guard stop is gone once CI ran after mark-ready', () => {
    expect(
      checksView([
        { id: 1, name: 'gate', status: 'completed', conclusion: 'failure', started_at: '2026-10-26T08:00:00Z' },
        { id: 2, name: 'gate', status: 'completed', conclusion: 'success', started_at: '2026-10-26T08:10:00Z' },
        { id: 3, name: 'build', status: 'completed', conclusion: 'success', started_at: '2026-10-26T08:10:00Z' },
        { id: 4, name: 'build', status: 'completed', conclusion: 'failure', started_at: '2026-10-26T08:20:00Z' },
      ]),
    ).toEqual({ pending: 0, failed: ['build'], ran: ['gate', 'build'] })
  })
  it('asks the agent to keep both sides and to say needs_human otherwise', () => {
    const p = conflictPrompt({ prUrl: 'https://github.com/o/r/pull/1', baseRef: 'main', headRef: 'fix/x' })
    expect(p).toContain('git merge origin/main')
    expect(p).toContain('Mushi verdict: needs_human')
    expect(p).not.toMatch(/report|reporter/i)
  })
  it('reads each state as one line', () => {
    expect(queueLine({ state: 'queued', detail: null })).toBe('Queued to merge.')
    expect(queueLine({ state: 'waiting', detail: 'CI is running (2 checks left).' })).toBe('CI is running (2 checks left).')
  })
})

describe('reviewRefusal', () => {
  it('waits for the re-review of an updated commit, and asks for it unless one runs', () => {
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'x', { verdict: 'merge', stale: true, rerunning: false })).toMatchObject({ state: 'waiting', requeueReview: true })
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'x', { verdict: 'merge', stale: true, rerunning: true })).toMatchObject({ state: 'waiting', requeueReview: false })
    expect(reviewRefusal('HEAD_MOVED', 'moved', null)).toEqual({ state: 'waiting', detail: 'moved', requeueReview: false })
  })
  it.each([
    ['repo_needs_a_person', '"Is it safe to ship?", AI and agents'],
    ['agents_paused', 'Mushi Mushi health, Safety stops'],
  ])('a newer commit nobody could review (%s) waits for a person: no review is asked for again and again', (skipReason, where) => {
    const r = reviewRefusal('REVIEW_NOT_MERGE', 'x', { verdict: 'merge', stale: true, rerunning: false, skipReason })
    expect(r).toMatchObject({ state: 'blocked', requeueReview: false, detail: expect.stringContaining(where) })
    // A review a person asked for runs: as for any other.
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'x', { verdict: 'merge', stale: true, rerunning: true, skipReason })).toMatchObject({ state: 'waiting', requeueReview: false })
  })

  it('says a person asks once the automatic reviews are used up, instead of waiting forever (P2-14)', () => {
    const capped = reviewRefusal('REVIEW_STALE', 'x', { verdict: 'merge', stale: true, rerunning: false, skipReason: 'round_cap' })
    expect(capped).toMatchObject({ state: 'blocked', requeueReview: false })
    expect(capped.detail).toMatch(/used the reviews it runs on its own for this pull request.*Re-run review/)
    // A person's re-run is under way: back to waiting for it.
    expect(reviewRefusal('REVIEW_STALE', 'x', { verdict: 'merge', stale: true, rerunning: true, skipReason: 'round_cap' })).toMatchObject({ state: 'waiting', requeueReview: false })
  })
  it('holds a fix-first, a hold and a PR without review, each saying what happens next', () => {
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'x', { verdict: 'fix_first' }).detail).toMatch(/asked for changes.*an agent makes them/)
    expect(reviewRefusal('REVIEW_HOLD', 'x', { verdict: 'hold' })).toMatchObject({ state: 'blocked', detail: expect.stringMatching(/only you can override/) })
    expect(reviewRefusal('REVIEW_NOT_MERGE', 'x', null).detail).toMatch(/no AI review yet/)
  })
})
