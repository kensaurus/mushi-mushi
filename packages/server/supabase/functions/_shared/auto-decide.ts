/**
 * FILE: packages/server/supabase/functions/_shared/auto-decide.ts
 * PURPOSE: "Decide for me" (ADR 0055): what Mushi does with an open agent fix
 *          PR when no person will, from what the AI review (ADR 0030)
 *          already stored and what GitHub says now. No model is asked again:
 *          Opus judges the code, this file only maps its verdict to an action.
 *
 *          On 2026-10-30 the owner's apps held 607 open fix PRs. About 250
 *          had an Opus "merge" verdict but nobody put them in the merge queue
 *          (ADR 0041 waits for a person), and 157 "hold" PRs waited for a
 *          person who never came. The owner asked: "do the judgment for me
 *          please - make it fully automated".
 *
 *          The rules, in order:
 *            - the PR is closed or merged on GitHub → record it, nothing else;
 *            - the report is closed, or another open PR for it is better →
 *              close this one as superseded;
 *            - no finished review on the PR's head yet → wait (or ask Opus
 *              again when the verdict is about an older head);
 *            - "merge" and CI not red → queue it (trains merge it, ADR 0044);
 *            - "merge" with red CI, or "fix first" → give the follow-up and
 *              CI-repair agents (ADR 0032) their time, then close and redo;
 *            - "hold" → close and redo after a short grace, once no follow-up agent is at work
 *              (a low-risk hold gets the same two rounds as "fix first", review-followup);
 *            - but a high-risk fix, or one whose risk is not known, is never closed for what its
 *              review or CI says: it waits for a person to read it (keepForPerson; the
 *              owner's choice, 2026-12-17);
 *          and a redo is a fresh fix with the review's findings in its
 *          prompt, at most MAX_PR_ATTEMPTS_PER_REPORT pull requests per
 *          report; after that the report waits for a person. Decide for me
 *          starts no agent itself: it puts the report back in line, and a
 *          fix lane or spend-down's held retry starts the redo (the close
 *          comment says so, since an app may have neither on).
 *
 *          The quality gate (ADR 0102, gateQueue) sits on "queue": a screen
 *          score drop, a broken design rule or a stalled first-time user test
 *          holds the PR, and a screen change from a model the app does not
 *          trust waits for a person. A held PR is neither queued nor closed.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import { keptForPerson, type FixRisk } from './fix-risk.ts'
import { PERSON_DECIDES_WHY, scopeIsOnlyObjection } from './scope-decision.ts'
import { AUTO_FIX_ATTEMPTS_PER_REPORT, fixBudgetSpent } from './report-auto-budget.ts'
import { textOnly } from './outbound-text.ts'

/**
 * Fix attempts one report may get before Mushi stops trying on its own: the per-report budget
 * shared by every automatic path (report-auto-budget.ts, review r3 P1-2). It was 3 pull requests
 * counted by Decide for me alone until 2026-12-10.
 */
export const MAX_PR_ATTEMPTS_PER_REPORT = AUTO_FIX_ATTEMPTS_PER_REPORT
/** A hold is acted on this long after its review, so a person who is looking can still step in. */
export const HOLD_GRACE_MS = 6 * 3600_000
/** "fix first" and red CI get this long for the follow-up and CI-repair agents. */
export const REPAIR_GRACE_MS = 48 * 3600_000
/** A PR checked recently is not read from GitHub again before this. */
export const RECHECK_MS = 20 * 60_000
/** PRs looked at per tick (each costs two GitHub reads). */
export const PRS_PER_TICK = 30

export type ReviewStatus = 'queued' | 'running' | 'completed' | 'skipped' | 'failed'
export type Verdict = 'merge' | 'fix_first' | 'hold'
export type OwnCi = 'green' | 'red' | 'pending' | 'unknown'

export interface DecideInput {
  /** GitHub now. */
  pr: { open: boolean; merged: boolean; headSha: string | null }
  report: { closed: boolean }
  /** Another open PR of the same report ranks above this one (pickKeeper). */
  superseded: boolean
  /** The latest review row of this PR; null when none was ever queued. */
  review: {
    status: ReviewStatus
    verdict: Verdict | null
    headSha: string | null
    fixesReport: boolean | null
    skipReason: string | null
    completedAt: string | null
    /** Read with the verdict (scope-decision.ts). */
    needs_human_decision?: string | null
    /** The review thinks the bug may already be fixed (fix-review.ts, review r3 P1-3). */
    possiblyAlreadyFixed?: boolean | null
  } | null
  /** CI on the PR's own head. */
  ci: OwnCi
  /** A review follow-up or CI-repair agent is queued or running on this PR. */
  repairActive: boolean
  /** A person's "Ask for changes" is being worked on (person-changes.ts askIsActive): nothing closes or queues the PR. */
  askActive?: boolean
  /** Pull requests this report has had, this one included. */
  prAttempts: number
  /** Fix attempts this report has had on every path, a person's included (report-auto-budget.ts); prAttempts when absent. */
  fixAttempts?: number
  /** Automatic work on the report is stopped (`custom_metadata.auto_paused`): never a redo. */
  paused?: boolean
  now: Date
}

/** fix_attempts.agent of a person's own pull request that Mushi adopted as a fix (outside-fix-pr.ts). */
export const OUTSIDE_FIX_AGENT = 'outside'

/** A person's own pull request is theirs to merge or close: Mushi reviews it and says what it thinks. */
export function leaveToPerson(decision: Decision, agent: string | null): Decision {
  if (agent !== OUTSIDE_FIX_AGENT || decision.do === 'synced' || decision.do === 'wait' || decision.do === 'rereview') return decision
  const thinks = {
    queue: decision.reason,
    hold_quality: decision.reason,
    close_superseded: decision.reason,
    close_redo: 'Mushi Mushi would not merge it as it is: see the AI review.',
    close_park: 'Mushi Mushi would not merge it as it is: see the AI review.',
  }[decision.do]
  return { do: 'wait', reason: `A person opened this pull request, so it is theirs to merge or close. ${thinks}` }
}

export type Decision =
  | { do: 'synced'; reason: string }
  | { do: 'wait'; reason: string }
  | { do: 'rereview'; reason: string }
  | { do: 'queue'; reason: string }
  | { do: 'close_superseded'; reason: string }
  /** `lowRiskOnly`: closed only when the fix is low risk; any other waits for a person (keepForPerson). */
  | { do: 'close_redo'; reason: string; lowRiskOnly?: true }
  | { do: 'close_park'; reason: string; lowRiskOnly?: true }
  /** The AI review says merge, but the quality gate (ADR 0102) holds it or wants a person: neither queued nor closed. */
  | { do: 'hold_quality'; reason: string }

/**
 * A fix that waits for a person's read is never closed on its own (owner, 2026-12-17). High risk, or a
 * risk Mushi Mushi could not tell, turns a close for the review's or CI's sake into a wait. A close
 * because the report is done, or a better pull request for it is open, stays. A close for want of a
 * review (`lowRiskOnly`) is for low-risk fixes alone.
 */
export function keepForPerson(decision: Decision, risk: FixRisk): Decision {
  if (decision.do !== 'close_redo' && decision.do !== 'close_park') return decision
  if (decision.lowRiskOnly && risk === 'medium') {
    return { do: 'wait', reason: 'The automatic reviews of this pull request are used up and its newest commit is not reviewed, so a person decides: press Re-run review, merge it or close it.' }
  }
  if (!keptForPerson(risk)) return decision
  const why = risk === 'high' ? 'This fix is high risk' : 'Mushi Mushi could not tell how risky this fix is'
  return { do: 'wait', reason: `${why}, so it waits for a person to read it. Mushi Mushi neither closes it nor starts another fix.` }
}

function age(at: string | null, now: Date): number {
  const t = at ? Date.parse(at) : NaN
  return Number.isFinite(t) ? now.getTime() - t : 0
}

function closeOrPark(reason: string, input: Pick<DecideInput, 'prAttempts' | 'fixAttempts' | 'paused'>): Decision {
  if (input.paused) {
    return { do: 'close_park', reason: `${reason} Mushi Mushi has stopped working on this report on its own; a person decides what is next.` }
  }
  const fixes = input.fixAttempts ?? input.prAttempts
  if (fixBudgetSpent(fixes)) {
    return { do: 'close_park', reason: `${reason} This report has had ${fixes} fix attempts, so Mushi Mushi stops trying on its own; a person decides what is next.` }
  }
  return { do: 'close_redo', reason: `${reason} Mushi Mushi closes it and puts the report back in line for a new fix, which is told what this review found. A fix lane or a cloud agent starts it when one is on for this app; if none is, the report waits for a person.` }
}

/** The wait when the review thinks the bug may already be fixed: no close, no redo (review r3 P1-3). */
export const MAYBE_FIXED_WAIT = 'The AI review thinks the bug may already be fixed. A person checks it; Mushi Mushi neither closes this pull request nor starts a new fix.'

export function decideFix(input: DecideInput): Decision {
  const { pr, review, now } = input
  if (pr.merged) return { do: 'synced', reason: 'Merged on GitHub.' }
  if (!pr.open) return { do: 'synced', reason: 'Closed on GitHub.' }
  if (input.askActive) return { do: 'wait', reason: 'A person asked for changes, and an agent is making them.' }
  // Scope creep alone is a person's decision: no close, no redo, also when another PR exists or the report closed.
  if (scopeIsOnlyObjection(review) && review!.status === 'completed' && (!review!.headSha || !pr.headSha || review!.headSha === pr.headSha)) {
    return { do: 'wait', reason: PERSON_DECIDES_WHY }
  }
  if (input.report.closed) return { do: 'close_superseded', reason: 'The report is already closed, so this pull request is no longer needed.' }
  if (input.superseded) return { do: 'close_superseded', reason: 'Another open pull request for the same report is further along.' }

  if (!review) return { do: 'wait', reason: 'No review yet.' }
  if (review.status === 'queued' || review.status === 'running') return { do: 'wait', reason: 'The AI review is running.' }
  // No automatic review is left, so nothing would ever move this pull request. A low-risk fix goes back in
  // line (D31: it never lands on the owner's list); keepForPerson leaves any other to a person.
  if (review.status === 'skipped' && review.verdict && (review.skipReason === 'round_cap' || review.skipReason === 'report_review_cap')) {
    if (input.repairActive) return { do: 'wait', reason: 'An agent is making changes to it.' }
    if (age(review.completedAt, now) < HOLD_GRACE_MS) return { do: 'wait', reason: 'Its automatic reviews are used up; Mushi Mushi acts on it a few hours later, so a person can ask for another.' }
    const closed = closeOrPark('The automatic reviews of this pull request are used up, and its newest commit is not reviewed.', input)
    return closed.do === 'close_redo' || closed.do === 'close_park' ? { ...closed, lowRiskOnly: true } : closed
  }
  if (review.status === 'skipped' && (review.skipReason === 'repo_needs_a_person' || review.skipReason === 'agents_paused')) {
    return { do: 'wait', reason: 'No review ran on it. Check it yourself, or open the fix and press Re-run review.' }
  }
  if (review.status === 'skipped') return { do: 'wait', reason: `The review was skipped (${review.skipReason ?? 'no reason'}); it runs again when it can.` }
  if (review.status === 'failed' || !review.verdict) return { do: 'wait', reason: 'The review did not finish.' }
  if (review.headSha && pr.headSha && review.headSha !== pr.headSha) {
    return { do: 'rereview', reason: 'The pull request has new commits since its review.' }
  }

  // Review r3 P1-3: "the change may already be in place" is never a reason to start another fix.
  if (review.possiblyAlreadyFixed === true) return { do: 'wait', reason: MAYBE_FIXED_WAIT }

  const reviewAge = age(review.completedAt, now)
  if (review.verdict === 'merge') {
    if (input.ci !== 'red') return { do: 'queue', reason: 'The AI review says merge on its current commit.' }
    if (input.repairActive || reviewAge < REPAIR_GRACE_MS) return { do: 'wait', reason: 'CI is red; a CI-repair agent gets its turn first.' }
    return closeOrPark('The AI review approved it, but its CI stayed red after the repair window.', input)
  }
  if (review.verdict === 'fix_first') {
    if (input.repairActive || reviewAge < REPAIR_GRACE_MS) return { do: 'wait', reason: 'The AI review asked for changes; an agent making the review changes gets its turn first.' }
    return closeOrPark('The AI review still asks for changes after the window for review changes.', input)
  }
  // hold: a low-risk one goes back to the agent first (review-followup), and no close while it works.
  if (input.repairActive) return { do: 'wait', reason: 'The AI review held it, and an agent is making the changes it asked for.' }
  if (reviewAge < HOLD_GRACE_MS) return { do: 'wait', reason: 'The AI review says do not merge; Mushi Mushi acts on it a few hours after the review.' }
  return closeOrPark(
    review.fixesReport === false ? 'The AI review says this pull request does not fix the report.' : 'The AI review says do not merge this pull request as it is.',
    input,
  )
}

/** The quality gate's row for a PR head (fix_quality_checks, ADR 0102), as gateQueue reads it. */
export interface QualityGateRow {
  verdict: 'ship' | 'hold' | 'needs_you'
  reasons: string[]
  approvedAt: string | null
}

/**
 * The quality gate on a "queue" decision (ADR 0102). Only a ship, or a head a
 * person approved, is queued. No verdict for the head yet means wait: an
 * unchecked change is never queued. Every other decision passes unchanged.
 */
export function gateQueue(decision: Decision, quality: QualityGateRow | null, gateOn: boolean): Decision {
  if (decision.do !== 'queue' || !gateOn) return decision
  if (!quality) return { do: 'wait', reason: 'The AI review says merge; the quality gate has not checked this commit yet.' }
  if (quality.verdict === 'ship' || quality.approvedAt) return decision
  const why = quality.reasons[0] ?? 'no reason recorded'
  return quality.verdict === 'hold'
    ? { do: 'hold_quality', reason: `The AI review says merge, but the quality gate holds it: ${why}` }
    : { do: 'hold_quality', reason: `The AI review says merge, but a person looks first: ${why}` }
}

const VERDICT_RANK: Record<string, number> = { merge: 3, fix_first: 2, none: 1, hold: 0 }

/**
 * Of a report's open PRs, the one to keep: the best latest verdict, then the
 * newest. The others are superseded.
 */
export function pickKeeper<T extends { id: string; verdict: Verdict | null; createdAt: string }>(prs: readonly T[]): T | null {
  if (prs.length === 0) return null
  return [...prs].sort((a, b) => {
    const r = VERDICT_RANK[b.verdict ?? 'none'] - VERDICT_RANK[a.verdict ?? 'none']
    return r !== 0 ? r : Date.parse(b.createdAt) - Date.parse(a.createdAt)
  })[0]
}

/** The comment Mushi leaves on a PR it closes. */
export function closeComment(decision: Decision, reviewUrl: string | null): string {
  const lines = [`Mushi Mushi closed this pull request on its own ("Decide for me" is on for this app).`, '', textOnly(decision.reason)]
  if (reviewUrl) lines.push('', `Review: ${reviewUrl}`)
  lines.push('', 'Reopen it to keep it, or turn "Decide for me" off in the Fixes page.')
  return lines.join('\n')
}

/** CI on a head from the merge queue's check view. */
export function ownCi(checks: { pending: number; failed: string[]; ran?: string[] }): OwnCi {
  if (checks.failed.length > 0) return 'red'
  if (checks.pending > 0) return 'pending'
  if (checks.ran && checks.ran.length > 0) return 'green'
  return 'unknown'
}

/** owner/repo of a GitHub pull request URL; null for anything else. */
export function prRepoRef(prUrl: string | null | undefined): { owner: string; repo: string } | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/\d+/.exec(prUrl ?? '')
  return m ? { owner: m[1], repo: m[2] } : null
}
