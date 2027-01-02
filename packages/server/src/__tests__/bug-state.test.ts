/**
 * FILE: packages/server/src/__tests__/bug-state.test.ts
 * PURPOSE: One status per bug (ADR 0075 §4). Regression guard for the live
 *          bug page of 2026-11-30 that read "Failed at Fix", "Not started"
 *          and "CI NOT STARTED" at once: a fix attempt failed before it
 *          opened a PR, so CI never started.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BUG_STATE_LIST_COLUMNS,
  bugStateReportInput,
  deriveBugState,
  agentReasonHead,
  fixOfferReason,
  offersFix,
  reportFromPerson,
  verdictLine,
  SHIP_CHECK_WINDOW_MS,
  type BugStateReport,
} from '../../supabase/functions/_shared/bug-state.ts'
import { deriveReportFixTruth, type TruthAttempt } from '../../supabase/functions/_shared/fix-report-truth.ts'
import { latestReviewVerdicts } from '../../supabase/functions/_shared/fix-report-truth-load.ts'
import { reportSourceKindOf } from '../../supabase/functions/_shared/report-source-kind.ts'
import { lookFirstSentence, strataMap, type FixOutcomeStrata } from '../../supabase/functions/_shared/fix-outcome-strata.ts'
import type { LiveConfirmation } from '../../supabase/functions/_shared/assessment.ts'

const PERSON: BugStateReport = { status: 'classified', source: 'widget', confidence: 0.9, diagnosed: true }
const GUESS: BugStateReport = { status: 'classified', source: 'sentry', proactive_trigger: 'rage-click', confidence: 0.55, stage1_model: 'claude-haiku-4-5', diagnosed: true }
/** ADR 0134: fixes for Stage 1-read Sentry issues provably ship less than one time in three. */
const SENTRY_RARELY_SHIPS: FixOutcomeStrata = strataMap([
  { method: 'stage1', source_kind: 'sentry', n: 122, shipped_ok: 28, look_first: true, auto_certified: false, spend_certified: false },
])

function attempt(over: Partial<TruthAttempt> = {}): TruthAttempt {
  return { id: 'a1', report_id: 'r1', status: 'failed', created_at: '2026-11-30T01:00:00Z', ...over }
}

function stateOf(
  report: BugStateReport,
  attempts: TruthAttempt[] = [],
  extra: { healthy?: string[]; checked?: string[]; deployLive?: { state: 'live' | 'not_live' | 'unknown' }; strata?: FixOutcomeStrata; confirmed?: LiveConfirmation | null } = {},
) {
  const truth = attempts.length
    ? deriveReportFixTruth({
        reportId: 'r1',
        report: { id: 'r1', status: report.status },
        attempts,
        healthyKeyProviders: new Set(extra.healthy ?? []),
        checkedKeyProviders: new Set(extra.checked ?? []),
      })
    : null
  return deriveBugState({ report, truth, attempts, deployLive: extra.deployLive ?? null, strata: extra.strata ?? SENTRY_RARELY_SHIPS, confirmed: extra.confirmed ?? null })
}

describe('the live contradiction (2026-11-30)', () => {
  it('a failed attempt with no PR and no check run is Fix failed with one Retry', () => {
    const s = stateOf({ ...PERSON, status: 'classified' }, [attempt({ error: 'Agent exited 1', check_run_conclusion: null, pr_url: null })])
    expect(s.state).toBe('fix_failed')
    expect(s.label).toBe('Fix failed')
    expect(s.action).toEqual({ kind: 'retry', label: 'Try again' })
    expect(s.line).toMatch(/before it opened a pull request/)
    expect(s.line).not.toMatch(/CI|not started/i)
  })

  it('the same attempt with the agent saying a person must decide is Needs you', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'needs_human' })])
    expect(s.state).toBe('needs_you')
    expect(s.action.kind).toBe('triage')
  })

  it('names the agent answer, so the Fixes queue offers the decision on the row (item 28)', () => {
    expect(stateOf(PERSON, [attempt({ failure_category: 'needs_human' })]).agent_verdict).toBe('needs_human')
    expect(stateOf(PERSON, [attempt({ failure_category: 'already_fixed' })]).agent_verdict).toBe('already_fixed')
    // A failed run that is not the agent's answer has none.
    expect(stateOf(PERSON, [attempt({ failure_category: 'cursor_api_error' })]).agent_verdict).toBeUndefined()
  })

  // Re-check 2026-12-01 (R19): the bug page quotes the agent's reason beside the decision.
  it('carries the agent\'s own reason in one sentence for the bug page to quote', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'already_fixed', error: 'agent found nothing to change: The guard already handles an empty list. No edit needed.' })])
    expect(s.agent_reason).toBe('The guard already handles an empty list.')
    expect(stateOf(PERSON, [attempt({ failure_category: 'needs_human', error: null })]).agent_reason).toBeNull()
  })
})

describe('a bug Mushi drafted no fix for on its own says why (ADR 0127 §4)', () => {
  const note = (why: string, over: Record<string, unknown> = {}) =>
    stateOf(bugStateReportInput({ status: 'classified', source: 'ux_scorecard', confidence: 0.9, custom_metadata: { not_drafted: { why, at: '2026-12-24T00:00:00Z' } }, ...over }))

  it('names the reason after the usual line, and a person can still fix it', () => {
    const s = note('source_floor')
    expect(s.state).toBe('diagnosed')
    expect(s.action).toEqual(stateOf({ ...PERSON, source: 'ux_scorecard' }).action)
    // Whose numbers they are: a reader on another server has fixes of their own (measured on ours).
    expect(s.line).toMatch(/measured across Mushi Mushi's own apps, few of its fixes for this kind of report shipped\.$/)
    expect(note('ask_cap').line).toMatch(/enough of its fixes were already waiting for your OK\.$/)
  })

  it('says nothing for an unknown reason, or one from before the report was reopened', () => {
    expect(note('something').line).not.toMatch(/drafted no fix/)
    expect(note('ask_cap', { reopened_at: '2026-12-25T00:00:00Z' }).line).not.toMatch(/drafted no fix/)
  })
})

describe('live numbers walk (2026-12-01): "230 bugs need you"', () => {
  const SIGNAL: BugStateReport = { ...GUESS, signal: true }
  const closedPr = attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/5', pr_number: 5, pr_state: 'closed' })

  it('an unpromoted machine guess whose fix PR closed waits for Promote, never Needs you (143 of 230)', () => {
    const s = stateOf(SIGNAL, [closedPr])
    expect(s).toMatchObject({ state: 'new', action: { kind: 'promote' }, fix_offered: false })
  })

  it('an unpromoted guess with an agent verdict or a failed run is not Needs you or Fix failed either', () => {
    expect(stateOf(SIGNAL, [attempt({ failure_category: 'needs_human' })]).state).toBe('new')
    expect(stateOf(SIGNAL, [attempt({ error: 'Agent exited 1' })]).state).toBe('new')
  })

  it('a guess that was dismissed or fixed is still Closed or Merged', () => {
    expect(stateOf({ ...SIGNAL, status: 'dismissed' }, [closedPr]).state).toBe('closed')
    expect(stateOf({ ...SIGNAL, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 2, merged_at: '2026-11-30T03:00:00Z' })]).state).toBe('merged')
  })

  it('an open PR the review held is a decision, not "Ready to review" (live bug page)', () => {
    const pr = attempt({ id: 'a7', status: 'completed', pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open' })
    const held = deriveBugState({
      report: PERSON,
      truth: deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'classified' }, attempts: [pr] }),
      attempts: [pr],
      reviewVerdicts: new Map([['a7', 'hold']]),
    })
    expect(held).toMatchObject({ state: 'needs_you', action: { kind: 'review_pr', label: 'Open PR #7' } })
    expect(held.line).toMatch(/review says not to merge PR #7/)
    expect(held.line).not.toMatch(/ready/i)
    const asked = deriveBugState({ report: PERSON, truth: deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'classified' }, attempts: [pr] }), attempts: [pr], reviewVerdicts: new Map([['a7', 'fix_first']]) })
    expect(asked.state).toBe('needs_you')
    const ok = deriveBugState({ report: PERSON, truth: deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'classified' }, attempts: [pr] }), attempts: [pr], reviewVerdicts: new Map([['a7', 'merge']]) })
    expect(ok.state).toBe('ready_to_review')
  })
})

describe('every state', () => {
  it('New: not diagnosed yet, nothing to press', () => {
    const s = stateOf({ status: 'new', source: 'widget', diagnosed: false })
    expect(s).toMatchObject({ state: 'new', label: 'New', action: { kind: 'none', label: '' }, fix_offered: false })
  })

  it('Needs you: the diagnosis failed', () => {
    const s = stateOf({ status: 'new', source: 'widget', diagnosed: false, processing_error: 'stage1: 401 from provider' })
    expect(s).toMatchObject({ state: 'needs_you', action: { kind: 'retry_diagnosis' } })
  })

  it('an autofix_blocked stamp is not a failed diagnosis', () => {
    const s = stateOf({ status: 'new', source: 'widget', diagnosed: false, processing_error: 'autofix_blocked: 5 PRs open' })
    expect(s.state).toBe('new')
  })

  it("Diagnosed: a person's report leads with Fix", () => {
    const s = stateOf(PERSON)
    // ADR 0069 / 0075 §5: the prompt is the main path; dispatch stays secondary.
    expect(s).toMatchObject({ state: 'diagnosed', label: 'Diagnosed', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true })
  })

  it('Diagnosed: a report whose kind rarely ships leads with the evidence, not Fix, and stays out of Needs you', () => {
    const s = stateOf(GUESS)
    expect(s).toMatchObject({ state: 'diagnosed', action: { kind: 'triage' }, fix_offered: false })
    expect(s.line).toBe(lookFirstSentence('rarely_ships', 'sentry'))
    expect(s.fix_offer_reason).toBe(s.line)
    expect(s.line).toContain('Sentry issues')
    // ADR 0133: the model's own number is never in the words.
    expect(s.line).not.toMatch(/\d+%/)
  })

  it('Diagnosed: a reopened bug says it came back', () => {
    expect(stateOf({ ...PERSON, status: 'reopened' }).line).toMatch(/came back/)
  })

  it('Drafting: an attempt is running', () => {
    const s = stateOf(PERSON, [attempt({ status: 'running' })])
    expect(s).toMatchObject({ state: 'drafting', label: 'Drafting', action: { kind: 'none' } })
  })

  it('Drafting: fixing set by hand with no attempt', () => {
    expect(stateOf({ ...PERSON, status: 'fixing' }).state).toBe('drafting')
  })

  it('Ready to review: an open PR, with its link', () => {
    const s = stateOf({ ...PERSON, status: 'fixing' }, [
      attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/12', pr_number: 12, pr_state: 'open' }),
    ])
    expect(s).toMatchObject({
      state: 'ready_to_review',
      label: 'Ready to review',
      action: { kind: 'review_pr', label: 'Review PR #12', url: 'https://github.com/o/r/pull/12' },
    })
  })

  it('Fix failed: red CI on an open PR opens the PR', () => {
    const s = stateOf(PERSON, [
      attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/3', pr_number: 3, pr_state: 'open', check_run_conclusion: 'failure' }),
    ])
    expect(s).toMatchObject({ state: 'fix_failed', action: { kind: 'review_pr', url: 'https://github.com/o/r/pull/3' } })
    expect(s.line).toMatch(/checks failed on PR #3/)
  })

  it('Fix failed: an infra stop says the fix was not tested', () => {
    const s = stateOf(PERSON, [
      attempt({
        status: 'completed',
        pr_url: 'https://github.com/o/r/pull/4',
        pr_number: 4,
        pr_state: 'open',
        check_run_conclusion: 'cancelled',
        ci_infra: { infra: true, kind: 'runner_lost', at: '2026-11-30T02:00:00Z' },
      }),
    ])
    expect(s.state).toBe('fix_failed')
    expect(s.line).toMatch(/not tested/)
  })

  it('Fix failed: out of agent credits still offers Try again', () => {
    const s = stateOf(PERSON, [attempt({ error: "ActionRequiredError: You're out of usage." })])
    expect(s).toMatchObject({ state: 'fix_failed', action: { kind: 'retry' } })
    expect(s.line).toMatch(/credits/)
  })

  it('Needs you: a refused key asks for a working key, not a retry', () => {
    const s = stateOf(PERSON, [attempt({ error: 'Anthropic 401 invalid x-api-key' })], { checked: ['anthropic'] })
    expect(s).toMatchObject({ state: 'needs_you', action: { kind: 'connect_key', provider: 'anthropic', label: 'Fix the Anthropic key' } })
  })

  it('a refused key that now has a healthy replacement is a plain retry', () => {
    const s = stateOf(PERSON, [attempt({ error: 'Anthropic 401 invalid x-api-key' })], { checked: ['anthropic'], healthy: ['anthropic'] })
    expect(s).toMatchObject({ state: 'fix_failed', action: { kind: 'retry' } })
  })

  it('Diagnosed, not Needs you: a PR closed without merging is a decision already made (2026-12-01)', () => {
    // 48 of glot.it's 230 "bugs need you" were PRs someone had already closed.
    const s = stateOf(PERSON, [attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/9', pr_number: 9, pr_state: 'closed' })])
    expect(s).toMatchObject({ state: 'diagnosed', action: { kind: 'fix', label: 'Copy the fix prompt' } })
    expect(s.line).toMatch(/^PR #9 was closed without merging/)
    // The line says "or close the bug": the page offers that close beside the main button (P-SBC2).
    expect(s.close_offered).toBe(true)
  })

  // P-SBC5 (2026-12-04): for ~5 min after 56 worker PRs closed, 17 reports invited a retry while
  // the release-ship check was still linking them to the merged batch that listed them.
  it('a PR that closed a moment ago says Mushi is checking for a batch, and offers no retry yet', () => {
    const closedAt = Date.parse('2026-12-04T10:55:00Z')
    const closed = attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1363', pr_number: 1363, pr_state: 'closed', updated_at: '2026-12-04T10:55:00Z' })
    const at = (ms: number, a: TruthAttempt = closed) =>
      deriveBugState({ report: PERSON, truth: deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: PERSON.status }, attempts: [a], healthyKeyProviders: new Set(), checkedKeyProviders: new Set() }), attempts: [a], now: ms })
    const soon = at(closedAt + 5 * 60_000)
    expect(soon).toMatchObject({ state: 'drafting', label: 'Checking', action: { kind: 'none' } })
    expect(soon.line).toMatch(/^PR #1363 closed without merging a moment ago\. Mushi Mushi is checking whether another PR, such as a batch, shipped this change/)
    expect(soon.line).not.toMatch(/Copy the fix prompt/)
    expect(soon.close_offered).toBeFalsy()
    // A job rewrites closed fixes about once a day: that is no new close (2027-01-01).
    const old = { ...closed, auto_decide_checked_at: '2026-11-25T10:00:00Z' }
    expect(at(closedAt + 5 * 60_000, old)).toMatchObject({ state: 'diagnosed', close_offered: true })
    expect(at(closedAt + 5 * 60_000, { ...closed, auto_decide_checked_at: '2026-12-04T10:40:00Z' }).label).toBe('Checking')
    // After the window, nothing linked it: the plain closed-PR answer.
    expect(at(closedAt + SHIP_CHECK_WINDOW_MS)).toMatchObject({ state: 'diagnosed', action: { label: 'Copy the fix prompt' }, close_offered: true })
    // Already linked to the PR that shipped it: never "checking".
    expect(at(closedAt + 60_000, { ...closed, merged_via_pr_number: 1420 }).label).not.toBe('Checking')
  })

  // Console walk 2026-12-04 (report page gap B): a fix PR folded into a batch keeps the report in
  // Fixing (F8), and the chip said Diagnosed beside a Status of Fixing.
  it('Fixing, not Diagnosed: a PR closed because it was folded into a batch that has not shipped', () => {
    const closed = attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed' })
    const s = stateOf({ ...PERSON, status: 'fixing', folded_into_pr: 1698 }, [closed])
    expect(s).toMatchObject({ state: 'drafting', label: 'Fixing', action: { kind: 'none' } })
    expect(s.line).toBe('PR #1692 closed, folded into PR #1698. The bug stays in Fixing until #1698 ships.')
    // Not folded, or no longer in Fixing: the closed PR reads as before.
    expect(stateOf({ ...PERSON, status: 'classified', folded_into_pr: 1698 }, [closed]).state).toBe('diagnosed')
    expect(stateOf({ ...PERSON, status: 'fixing' }, [closed]).state).toBe('diagnosed')
  })

  it('reads the fold from the detail row and from the list alias', () => {
    expect(bugStateReportInput({ status: 'fixing', custom_metadata: { folded_into: { pr_number: 1698 } } }).folded_into_pr).toBe(1698)
    expect(bugStateReportInput({ status: 'fixing', folded_into_pr: '1698' }).folded_into_pr).toBe(1698)
    expect(bugStateReportInput({ status: 'fixing' }).folded_into_pr).toBeNull()
    expect(bugStateReportInput({ status: 'fixing', custom_metadata: { folded_into: { pr_number: 1698, merged_at: '2026-12-04T07:04:00Z' } } }).folded_into_merged).toBe(true)
    expect(bugStateReportInput({ status: 'fixing', folded_into_merged_at: '2026-12-04T07:04:00Z' }).folded_into_merged).toBe(true)
    expect(bugStateReportInput({ status: 'fixing', folded_into_pr: '1698' }).folded_into_merged).toBe(false)
  })

  // R11 (2026-12-07): the batch merged, and Mushi found no proof it carried this fix (a reworked fix
  // needs its lines; lead's content rule). Waiting 14 days in Fixing taught nobody anything: ask.
  it('Needs you: the batch merged without this fix\'s lines, so a person says whether it shipped', () => {
    const closed = attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed' })
    const s = stateOf({ ...PERSON, status: 'fixing', folded_into_pr: 1698, folded_into_merged: true }, [closed])
    expect(s).toMatchObject({ state: 'needs_you', action: { kind: 'link_shipped', label: 'Say if #1698 shipped it' } })
    expect(s.line).toBe("PR #1698 merged, but Mushi Mushi can't find the lines of PR #1692 in it. Did #1698 ship this fix? Say so, close the bug, or try the fix again.")
    // A bug nobody will answer for can be closed right there.
    expect(s.close_offered).toBe(true)
  })

  // Lead, R11: never asked twice for the same batch and fix. Answered "It didn't ship" (the bug leaves
  // Fixing), or a new fix started: the question is gone.
  it('the question ends once answered or once a new fix starts', () => {
    const closed = attempt({ status: 'completed', pr_url: 'https://github.com/o/r/pull/1692', pr_number: 1692, pr_state: 'closed' })
    const answered = stateOf({ ...PERSON, status: 'classified', folded_into_pr: 1698, folded_into_merged: true }, [closed])
    expect(answered.action.kind).not.toBe('link_shipped')
    const newer = attempt({ id: 'a2', status: 'running', created_at: '2026-12-08T00:00:00Z' })
    expect(stateOf({ ...PERSON, status: 'fixing', folded_into_pr: 1698, folded_into_merged: true }, [newer, closed]).action.kind).not.toBe('link_shipped')
  })

  it('Needs you: a skipped fix', () => {
    const s = stateOf(PERSON, [attempt({ status: 'skipped_no_sandbox' })])
    expect(s).toMatchObject({ state: 'needs_you', action: { kind: 'triage' } })
  })

  // ADR 0134: the failure states read the person rule and the two vetoes, never the kind's counts.
  it('Needs you: a bug no model read stops after its first failed attempt (ADR 0075 §6)', () => {
    const s = stateOf({ ...GUESS, stage1_model: 'heuristic' }, [attempt({ error: 'Agent exited 1' })])
    expect(s).toMatchObject({ state: 'needs_you', action: { kind: 'triage' }, fix_offered: false })
    expect(s.line).toBe('The fix failed, and no person reported this bug. Check the evidence before you try again.')
  })

  it('a failed fix has the same state with or without the kind counts, so the sidebar counts need no extra read', () => {
    const failed = [attempt({ error: 'Agent exited 1' })]
    expect(stateOf(GUESS, failed).state).toBe(stateOf(GUESS, failed, { strata: new Map() }).state)
  })

  it('Merged: a merged PR not seen in production', () => {
    const s = stateOf({ ...PERSON, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z' })], {
      deployLive: { state: 'not_live' },
    })
    expect(s).toMatchObject({ state: 'merged', label: 'Merged', action: { kind: 'none' } })
    expect(s.line).toMatch(/PR #7 is merged\. It is not in production yet/)
  })

  it('Merged without a deploy check (the list) never claims Live', () => {
    const s = stateOf({ ...PERSON, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, pr_state: 'merged' })])
    expect(s.state).toBe('merged')
  })

  it('Live: merged and running in production, and says nobody confirmed it yet (ADR 0139)', () => {
    const s = stateOf({ ...PERSON, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z' })], {
      deployLive: { state: 'live' },
    })
    expect(s).toMatchObject({ state: 'live', label: 'Live' })
    expect(s.line).toBe('The fix in PR #7 is merged and running in production. Not confirmed yet.')
  })

  it('Confirmed only at E4: an acceptance check or a stopped signal after the fix went live (ADR 0139)', () => {
    const merged = [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z', live_at: '2026-11-30T05:00:00Z' })]
    const acc = stateOf({ ...PERSON, status: 'fixed' }, merged, { confirmed: { by: 'acceptance', at: '2026-11-30T06:00:00Z' } })
    expect(acc).toMatchObject({ state: 'live', label: 'Confirmed', live_since: '2026-11-30T05:00:00Z' })
    expect(acc.line).toBe('The fix in PR #7 is merged and running in production. Its acceptance check passed in production after the fix went live.')
    const sig = stateOf({ ...PERSON, status: 'fixed' }, merged, { confirmed: { by: 'signal', at: null } })
    expect(sig.label).toBe('Confirmed')
    expect(stateOf({ ...PERSON, status: 'fixed' }, merged).label).toBe('Live')
    for (const st of [acc, sig]) expect(`${st.label} ${st.line}`).not.toMatch(/\bfixed\b/i)
  })

  it('a fix shipped inside another PR says Shipped, not Merged (ADR 0119, live walk 2026-12-05)', () => {
    const batch = stateOf({ ...PERSON, status: 'fixed' }, [
      attempt({ status: 'completed', pr_url: 'u', pr_number: 1391, pr_state: 'closed', merged_at: null, shipped_at: '2026-12-05T11:58:37Z', merged_via_pr_number: 1392 }),
    ])
    expect(batch).toMatchObject({ state: 'merged', label: 'Shipped' })
    expect(batch.line).toBe('The fix shipped in PR #1392. Mushi Mushi has not seen it in production yet.')
    const own = stateOf({ ...PERSON, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z' })])
    expect(own).toMatchObject({ state: 'merged', label: 'Merged' })
  })

  it('a fix with no go-live date says why, and what to do: never "not seen yet" for ever (2027-01-02)', () => {
    const now = Date.parse('2027-01-02T00:00:00Z')
    const merged = (over: Record<string, unknown>, opts: Record<string, unknown> = {}) =>
      stateOf({ ...PERSON, status: 'fixed' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, pr_state: 'merged', merged_at: '2026-10-25T09:00:00Z', shipped_at: '2026-10-25T09:00:00Z', ...over } as never)], { now, ...opts })
    // Merged before Mushi Mushi kept go-live dates: nobody ever looked.
    expect(merged({ live_checked_at: null })).toMatchObject({
      state: 'merged', label: 'Merged', no_go_live: 'not_recorded',
      line: 'The fix in PR #7 was merged on 25 October 2026. Mushi Mushi did not record go-live dates yet. If the bug still happens, reopen it.',
    })
    expect(merged({ live_checked_at: null, pr_state: 'closed', merged_at: null, merged_via_pr_number: 9 })).toMatchObject({ label: 'Shipped', line: expect.stringMatching(/^The fix shipped in PR #9 on 25 October 2026\. Mushi Mushi did not record/) })
    // A server fix that old: the date is missing for the same reason.
    expect(merged({ live_checked_at: null, files_changed: ['supabase/functions/api/index.ts'] }).no_go_live).toBe('not_recorded')
    // Looked for 30 days, and found no deploy with it.
    expect(merged({ live_checked_at: '2026-11-24T00:00:00Z' })).toMatchObject({ no_go_live: 'gave_up', line: expect.stringContaining('looked for 30 days and saw no deploy that contains it') })
    // No live site: done.
    expect(merged({ live_checked_at: null, no_live_site: true })).toMatchObject({ no_go_live: 'no_site', line: 'The fix in PR #7 is merged. This app has no live site, so the fix is done.' })
    // Still waiting, or a check that saw the old commit running: as before.
    const fresh = merged({ live_checked_at: '2027-01-01T23:55:00Z', merged_at: '2027-01-01T09:00:00Z', shipped_at: '2027-01-01T09:00:00Z' })
    expect(fresh.line).toBe('The fix in PR #7 is merged. Mushi Mushi has not seen it in production yet.')
    expect(fresh).not.toHaveProperty('no_go_live')
    expect(merged({ live_checked_at: null }, { deployLive: { state: 'not_live' } }).line).toContain('It is not in production yet.')
  })

  it('Verified reads Confirmed (E4, ADR 0139), never "not seen in production" (SBC 2957ac2e, 2026-12-05)', () => {
    for (const deployLive of [undefined, { state: 'unknown' as const }, { state: 'not_live' as const }]) {
      const own = stateOf({ ...PERSON, status: 'verified' }, [attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z' })], { deployLive })
      expect(own).toMatchObject({ state: 'live', label: 'Confirmed' })
      expect(own.line).toBe('The fix in PR #7 is merged. It is confirmed.')
      const batch = stateOf({ ...PERSON, status: 'verified' }, [
        attempt({ status: 'completed', pr_url: 'u', pr_number: 1403, pr_state: 'closed', merged_at: null, shipped_at: '2026-12-05T07:04:00Z', merged_via_pr_number: 1423 }),
      ], { deployLive })
      expect(batch.state).toBe('live')
      expect(batch.line).toBe('The fix shipped in PR #1423. It is confirmed.')
      expect(batch.line).not.toMatch(/not seen it in production/)
    }
    expect(stateOf({ ...PERSON, status: 'verified' })).toMatchObject({ state: 'closed', label: 'Confirmed', line: 'It is confirmed. No fix PR was merged from Mushi Mushi.' })
    // Below E4 a hand-closed bug never reads Confirmed.
    expect(stateOf({ ...PERSON, status: 'fixed' })).toMatchObject({ state: 'closed', label: 'Closed', line: 'Closed as done, not confirmed. No fix PR was merged from Mushi Mushi.' })
  })

  // REGRESSION (2027-01-02): a bug confirmed because its error stayed away read as if somebody had seen it work.
  it.each([
    ['a person', null, 'A person confirmed it works.'],
    ['a person, after an older proof', { kind: 'signal', at: '2026-12-01T00:00:00Z', stamped: '2026-12-09T00:00:00Z' }, 'A person confirmed it works.'],
    ['a security re-check', { kind: 'security_recheck', at: '2026-12-09T00:00:00Z' }, 'The check that found it ran again and passed.'],
    ['an AI re-scan', { kind: 'ai_rescan' }, 'The check that found it ran again and passed.'],
    ['an acceptance check', { kind: 'acceptance', at: '2026-12-09T00:00:00Z' }, 'Its acceptance check passed in production after the fix went live.'],
    ['an error that stayed away', { kind: 'signal', at: '2026-12-09T00:00:00Z' }, 'The error has not come back for 3 days since the fix went live, and people used the app.'],
  ])('a bug confirmed by %s says so, from a list row and from the whole row', (_who, r, line) => {
    const proof = r as { kind: string; at?: string; stamped?: string } | null
    const base = { source: 'sdk', status: 'verified', verified_at: proof?.stamped ?? null }
    const list = bugStateReportInput({ ...base, resolution_kind: proof?.kind ?? null, resolution_at: proof?.at ?? null })
    const whole = bugStateReportInput({ ...base, custom_metadata: proof ? { resolution: proof } : {} })
    for (const report of [list, whole]) {
      expect(stateOf(report)).toMatchObject({ label: 'Confirmed', line: `${line} No fix PR was merged from Mushi Mushi.` })
    }
  })

  // ADR 0139: below E4 no done bug says "fixed" on screen, in its chip or its line.
  it('every done outcome below E4 reads Live, Shipped, Merged or Closed, never "fixed"', () => {
    const own = attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z' })
    const liveOwn = attempt({ status: 'completed', pr_url: 'u', pr_number: 7, merged_at: '2026-11-30T03:00:00Z', live_at: '2026-11-30T05:00:00Z' })
    const batch = attempt({ status: 'completed', pr_url: 'u', pr_number: 1391, pr_state: 'closed', merged_at: null, shipped_at: '2026-12-05T11:58:37Z', merged_via_pr_number: 1392 })
    const closedPr = attempt({ status: 'completed', pr_url: 'u', pr_number: 1307, pr_state: 'closed', merged_at: null })
    const outcomes = []
    for (const status of ['fixed', 'resolved']) {
      for (const attempts of [[], [closedPr], [own], [liveOwn], [batch]]) {
        for (const deployLive of [undefined, { state: 'live' as const }, { state: 'not_live' as const }, { state: 'unknown' as const }]) {
          outcomes.push(stateOf({ ...PERSON, status }, attempts, { deployLive }))
        }
      }
    }
    expect(new Set(outcomes.map((o) => o.label))).toEqual(new Set(['Closed', 'Merged', 'Shipped', 'Live']))
    for (const o of outcomes) expect(`${o.label} | ${o.line}`).not.toMatch(/\bfixed\b|修正済み|直りました/i)
  })

  it('a merged attempt wins over older failures', () => {
    const s = stateOf({ ...PERSON, status: 'fixed' }, [
      attempt({ id: 'old', status: 'failed', created_at: '2026-11-29T00:00:00Z' }),
      attempt({ id: 'new', status: 'completed', pr_url: 'u', pr_number: 8, merged_at: '2026-11-30T03:00:00Z', created_at: '2026-11-30T00:00:00Z' }),
    ])
    expect(s.state).toBe('merged')
  })

  it('Closed: dismissed', () => {
    const s = stateOf({ ...PERSON, status: 'dismissed' }, [attempt()])
    expect(s).toMatchObject({ state: 'closed', label: 'Closed', action: { kind: 'none' } })
  })

  it('Closed: marked fixed by hand with no merged PR', () => {
    expect(stateOf({ ...PERSON, status: 'fixed' }).state).toBe('closed')
  })
})

describe('fix offer (moved from the console, review B1)', () => {
  it("a person's report, the owner's test and a prompted widget report lead with Fix", () => {
    expect(offersFix({ source: 'widget', confidence: 0.1 })).toBe(true)
    expect(offersFix({ source: null, metadata_source: 'admin_test_report' })).toBe(true)
    expect(offersFix({ source: 'widget', proactive_trigger: 'rage-click', confidence: 0.2 })).toBe(true)
  })

  // ADR 0134: the model's own number decides nothing; the kind of report and two vetoes do.
  it('a report nobody sent leads with Fix unless no model read it, Stage 2 called it ambiguous, or its kind rarely ships', () => {
    expect(reportFromPerson({ source: 'sdk', proactive_trigger: 'window-error' })).toBe(false)
    // A low or high number changes nothing.
    expect(offersFix({ source: 'sentry', confidence: 0.3, stage1_model: 'claude' })).toBe(true)
    expect(offersFix({ source: 'code_audit', confidence: 1 })).toBe(true)
    // No model read it (Stage 1's fallback), or nothing at all.
    expect(offersFix({ source: 'code_audit', confidence: 0.4, stage1_model: 'heuristic' })).toBe(false)
    expect(offersFix({ source: 'code_audit', confidence: null })).toBe(false)
    // Stage 2 called it ambiguous.
    expect(offersFix({ source: 'sentry', confidence: 0.4, stage2_model: 'claude', stage2_confidence: 0.4 })).toBe(false)
    expect(offersFix({ source: 'sentry', confidence: 0.6, stage2_model: 'claude', stage2_confidence: 0.6 })).toBe(true)
    // Its kind rarely ships; another kind does not.
    expect(offersFix({ source: 'sentry', stage1_model: 'claude', confidence: 0.99 }, SENTRY_RARELY_SHIPS)).toBe(false)
    expect(offersFix({ source: 'site_watch', stage1_model: 'claude', confidence: 0.99 }, SENTRY_RARELY_SHIPS)).toBe(true)
    // A person's report leads with Fix whatever its kind.
    expect(offersFix({ source: 'widget', stage1_model: 'heuristic', confidence: 0.4 }, SENTRY_RARELY_SHIPS)).toBe(true)
  })

  it('says why in words, never a number (ADR 0133)', () => {
    expect(fixOfferReason({ source: 'sentry', signal: true })).toMatch(/^No person reported this\. Mushi Mushi found it on its own/)
    expect(fixOfferReason({ source: 'code_audit', confidence: 0.4, stage1_model: 'heuristic' })).toBe(lookFirstSentence('not_diagnosed', 'code_audit'))
    expect(fixOfferReason({ source: 'sentry', stage2_model: 'm', stage2_confidence: 0.3 })).toBe(lookFirstSentence('ambiguous', 'sentry'))
    expect(fixOfferReason({ source: 'widget', confidence: 0.1 })).toBeNull()
    for (const r of [lookFirstSentence('not_diagnosed', 'sentry'), lookFirstSentence('ambiguous', 'api'), lookFirstSentence('rarely_ships', 'sentry')]) {
      expect(r).not.toMatch(/\d/)
    }
  })

  it('the labelled sample bug never offers a fix, even diagnosed and sure', () => {
    expect(offersFix({ source: 'api', metadata_source: 'mushi_sample', confidence: 0.99 })).toBe(false)
    const s = stateOf({ ...PERSON, status: 'classified', metadata_source: 'mushi_sample', confidence: 0.99, diagnosed: true })
    expect(s).toMatchObject({ state: 'diagnosed', fix_offered: false, action: { kind: 'none' } })
    expect(s.line).toMatch(/sample bug/)
  })

  it('source kinds match the console list', () => {
    expect(reportSourceKindOf({ source: 'cloudwatch' })).toBe('alarm')
    expect(reportSourceKindOf({ source: 'sdk_health' })).toBe('task')
    expect(reportSourceKindOf({ source: 'site_audit' })).toBe('check')
    expect(reportSourceKindOf({ source: 'sentry', metadata_source: 'admin_test_report' })).toBe('test')
    expect(reportSourceKindOf({ source: 'whatever' })).toBe('user')
  })

  // Live walk 2026-12-01: an older audit loop filed its findings through the widget.
  it('an audit-loop finding filed through the widget is a check, not a person: no model read it, so it looks first', () => {
    const row = { source: 'widget', metadata_source: 'audit-loop-2026-10-26', platform: 'audit', confidence: 0.5, stage1_model: 'heuristic' }
    expect(reportFromPerson(row)).toBe(false)
    expect(offersFix(row)).toBe(false)
    expect(bugStateReportInput({ status: 'classified', source: 'widget', environment: { platform: 'audit' } }).platform).toBe('audit')
    expect(bugStateReportInput({ status: 'classified', source: 'widget', env_platform: 'audit' }).platform).toBe('audit')
  })
})

describe('one adapter for the list and the detail row', () => {
  it('reads the list aliases', () => {
    const r = bugStateReportInput({
      status: 'new',
      source: 'sentry',
      metadata_source: null,
      confidence: null,
      stage2_confidence: '0.92',
      stage2_category: 'bug',
    })
    expect(r).toMatchObject({ confidence: 0.92, diagnosed: true, source: 'sentry' })
  })

  it('reads the detail row (full jsonb), confidence column first', () => {
    const r = bugStateReportInput({
      status: 'new',
      source: 'widget',
      custom_metadata: { source: 'admin_test_report' },
      confidence: 0.4,
      stage2_analysis: { confidence: 0.95, summary: 'x' },
    })
    expect(r).toMatchObject({ confidence: 0.4, diagnosed: true, metadata_source: 'admin_test_report' })
  })

  it('a brand-new row is not diagnosed', () => {
    expect(bugStateReportInput({ status: 'new', source: 'widget' }).diagnosed).toBe(false)
  })

  it('the list route selects every column the adapter reads', () => {
    const route = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
    const start = route.indexOf("app.get('/v1/admin/reports', adminOrApiKey()")
    const select = route.slice(start, route.indexOf('{ count: \'exact\' }', start))
    const columns = new Set(select.slice(select.lastIndexOf("'id, ")).split(',').map((c) => c.replace(/'/g, '').trim()))
    // A column the adapter reads but the list never selects would make the list and the page disagree.
    for (const col of BUG_STATE_LIST_COLUMNS) expect(columns, col).toContain(col)
  })
})

describe('latestReviewVerdicts (the review read behind a held PR)', () => {
  it('keeps the newest verdict per attempt, in any row order', () => {
    const m = latestReviewVerdicts([
      { fix_attempt_id: 'a', verdict: 'merge', created_at: '2026-11-30T02:00:00Z' },
      { fix_attempt_id: 'a', verdict: 'hold', created_at: '2026-11-30T03:00:00Z' },
      { fix_attempt_id: 'b', verdict: 'fix_first', created_at: '2026-11-30T05:00:00Z' },
      { fix_attempt_id: 'b', verdict: 'merge', created_at: '2026-11-30T04:00:00Z' },
    ])
    expect(m.get('a')).toBe('hold')
    expect(m.get('b')).toBe('fix_first')
  })
})

describe('"a person must decide this" says which decision (live walk 2026-12-01: 21 of 30 Needs you rows)', () => {
  const NEEDS = 'Agent says this needs a person: Mushi verdict: needs_human '

  it('the row chip is "Your decision", so the Needs you section never holds a chip named after itself', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'needs_human', error: `${NEEDS}The copy is a product decision.` })])
    expect(s.state).toBe('needs_you')
    expect(s.label).toBe('Your decision')
  })

  it('too little evidence: add detail or close it', () => {
    for (const note of [
      "I didn't change any files. The report has no concrete defect to fix.",
      "I couldn't find a code path that would cause this, so I changed nothing.",
      "I didn't change anything. The report gives an error string and nothing else: no route, stack trace, release, role or query.",
      'I made no changes. Nothing in the evidence points to a root cause, and the earlier attempt was held for guessing at one.',
    ]) {
      expect(verdictLine('needs_human', NEEDS + note)).toBe('The report has too little detail to tie to code. Add what you know, or close the bug.')
    }
  })

  it('a backlog item, not a bug: plan it or close it', () => {
    expect(verdictLine('needs_human', `${NEEDS}I made no changes. The report is accurate, but BL-164 is a large cleanup job, not a bug that a small patch can fix.`)).toMatch(/larger task/)
    expect(verdictLine('needs_human', `${NEEDS}I didn't change anything. BL-047 is a backlog feature that was put off, not a bug.`)).toMatch(/larger task/)
  })

  // Screens check 2026-12-05: the Fixes row quoted the note, and the user could not tell which button retries it.
  it('a cloud agent that was not given the files says the worker (whole repo) retries it', () => {
    const line = 'The coding agent was not given the files this needs. Send it to your worker, which has the whole repo, or close the bug.'
    expect(verdictLine('needs_human', `${NEEDS}The supplied files do not contain the admin components or styles that render these routes. Provide the shared admin typography rules.`)).toBe(line)
    expect(verdictLine('needs_human', `${NEEDS}The fix is not in the provided files.`)).toBe(line)
  })

  it('a real decision quotes the agent, past its "I changed nothing"', () => {
    expect(verdictLine('needs_human', `${NEEDS}I changed nothing. **Which tier** should get the new limit is a pricing call for you.`)).toBe(
      'The coding agent needs your decision: "Which tier should get the new limit is a pricing call for you."',
    )
    expect(agentReasonHead(`${NEEDS}I made no changes.`)).toBeNull()
    expect(verdictLine('needs_human', null)).toBe('The coding agent says a person must decide this. Read its notes, then decide.')
  })

  it('a file name in the reason is not a sentence end', () => {
    // Live 2026-12-04: Needs you read "The root ." for this reason.
    const reason = `${NEEDS}The root \`.mcp.json\` launches \`mushi-stdio\` with \`@mushi-mushi/mcp@latest\`. Confirm the version.`
    expect(agentReasonHead(reason)).toBe('The root .mcp.json launches mushi-stdio with @mushi-mushi/mcp@latest.')
  })

  it('the quote keeps globs, snake_case and "#" in the text; only emphasis marks go (live 2026-12-05)', () => {
    // Read "ETAXPAYSTEPS / ETAXUNVERIFIE" and "Bash()" before.
    const reason = `${NEEDS}Replace \`Bash(*)\` and mcp__playwright__* in ETAX_PAY_STEPS per PR #1431, a **narrow** _one-line_ change.`
    expect(agentReasonHead(reason)).toBe('Replace Bash(*) and mcp__playwright__* in ETAX_PAY_STEPS per PR #1431, a narrow one-line change.')
    expect(agentReasonHead(`${NEEDS}## Decide\n> The **tier** is yours.`)).toBe('Decide The tier is yours.')
  })

  it('the other verdicts keep their lines', () => {
    expect(verdictLine('already_fixed', 'whatever')).toMatch(/already fixed/)
    expect(verdictLine('wrong_repo', null)).toMatch(/another repository/)
  })
})

// r7.2 (2026-12-06): reports answered "already live" or "only the owner can do this" every week.
describe('the same agent answer twice, and "already done" (r7.2)', () => {
  const NEEDS = 'Agent says this needs a person: Mushi verdict: needs_human '

  it('says Mushi will not run it again on its own after the same answer twice in a row', () => {
    const once = stateOf(PERSON, [attempt({ failure_category: 'needs_human', error: `${NEEDS}Only the owner can change this setting.` })])
    expect(once.line).not.toContain('will not run it again')
    expect(once.agent_repeated).toBeUndefined()
    const twice = stateOf(PERSON, [
      attempt({ id: 'a1', failure_category: 'needs_human', error: `${NEEDS}Only the owner can change this setting.`, created_at: '2026-11-20T00:00:00Z' }),
      attempt({ id: 'a2', failure_category: 'needs_human', error: `${NEEDS}Only the owner can change this setting.`, created_at: '2026-11-27T00:00:00Z' }),
    ])
    expect(twice.state).toBe('needs_you')
    expect(twice.line).toContain('will not run it again on its own')
    // The console draws "paused" from this flag instead of printing the sentence (owner 2026-12-08).
    expect(twice.agent_repeated).toBe(true)
    expect(twice.agent_reason).toBe('Only the owner can change this setting.')
  })

  it('"already live" offers a close with the notes as evidence; it never closes on its own', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'needs_human', error: `${NEEDS}I changed nothing: the new rank rule is already live on main.` })])
    expect(s.state).toBe('needs_you')
    expect(s.close_offered).toBe(true)
    expect(s.line).toBe('The coding agent says this is already done. Check its notes, then close the bug with them as the evidence.')
    // A real decision offers no close.
    expect(stateOf(PERSON, [attempt({ failure_category: 'needs_human', error: `${NEEDS}Which tier gets it is a pricing call.` })]).close_offered).toBeUndefined()
  })
})

// Live test run 3 (2026-12-07): the bug line is short (260), so the agent's answer to an "Ask for changes"
// was cut mid-word there too. The line now ends at a sentence with "…", and the whole answer rides along
// as `answer` for the bug page to show on request.
describe("an ask the agent answered without changing code: a short line, and the whole answer", () => {
  const RUN3 = 'A keyboard user can reach and open the Not scored group after 9c5b515. The group chip is a `button` (`screens-group-unscored`). Enter or Space sets that filter, and the group’s `details` opens because `open` is true when `filter === g.id`. The heading is a `summary` in the tab order. Neither control is disabled or taken out of the tab order.\n\nThe Download button does not say why it is disabled.'
  const line = `The changes a person asked for were not made. The agent changed nothing. It said: ${RUN3} The pull request is still open.`
  const open = attempt({ id: 'a1', status: 'completed', pr_url: 'https://github.com/o/r/pull/1421', pr_number: 1421, pr_state: 'draft' })
  const truth = deriveReportFixTruth({ reportId: 'r1', report: { id: 'r1', status: 'fixing' }, attempts: [open], healthyKeyProviders: new Set(), checkedKeyProviders: new Set() })

  it('a long answer: the line ends at a sentence within 260, and `answer` holds all of it', () => {
    expect(truth?.state).toBe('pr_open')
    const s = deriveBugState({ report: { ...PERSON, status: 'fixing' }, truth, attempts: [open], deployLive: null, asks: new Map([['a1', { state: 'needs_person', line }]]) })
    expect(s.state).toBe('needs_you')
    expect(s.line.length).toBeLessThanOrEqual(260)
    expect(s.line).toMatch(/\.…$/)
    expect((s.line.match(/`/g) ?? []).length % 2).toBe(0)
    expect(s.answer).toBe(line)
  })

  it('a short answer fits the line, and there is no separate answer', () => {
    const short = 'The changes a person asked for were not made. The agent changed nothing. It said: Both are already true. The pull request is still open.'
    const s = deriveBugState({ report: { ...PERSON, status: 'fixing' }, truth, attempts: [open], deployLive: null, asks: new Map([['a1', { state: 'needs_person', line: short }]]) })
    expect(s.line).toBe(short)
    expect(s.answer).toBeUndefined()
  })
})

// Owner walk 2026-12-09 (F10/F17): SERVER-4E was fixed on master, and two later tries answered
// "not actionable" because the code already handled it. That reads as a close to confirm, not a question.
describe('an agent that finds the fix already on the default branch (F10)', () => {
  it('"not actionable" with notes that say it is already fixed offers the close, and says so', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'not_actionable', error: 'Mushi verdict: not_actionable Nothing to change: this was already fixed on main by fa57067 (src/api/report.ts:41).' })])
    expect(s.state).toBe('needs_you')
    expect(s.agent_verdict).toBe('not_actionable')
    expect(s.close_offered).toBe(true)
    expect(s.line).toBe('The coding agent says this is already done. Check its notes, then close the bug with them as the evidence.')
  })

  it('a plain "not actionable" keeps its own line and offers no close', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'not_actionable', error: 'Mushi verdict: not_actionable Nothing in the evidence ties it to code.' })])
    expect(s.close_offered).toBeUndefined()
    expect(s.line).toBe('The coding agent found nothing in the code to change. Read the evidence and decide.')
  })

  it('an already_fixed verdict waits in Needs you for a person, never as a failed fix', () => {
    const s = stateOf(PERSON, [attempt({ failure_category: 'already_fixed', error: 'Mushi verdict: already_fixed Fixed by fa57067.' })])
    expect(s.state).toBe('needs_you')
    expect(s.label).not.toBe('Fix failed')
    expect(s.agent_verdict).toBe('already_fixed')
  })
})
