/**
 * FILE: packages/server/supabase/functions/_shared/local-followup.ts
 * PURPOSE: Review follow-ups for pull requests a LOCAL agent opened through
 *          `mushi work` (fix_attempts.agent = 'mcp'), ADR 0032 amendment
 *          2026-10-24, and for cloud-agent PRs while the team's cloud
 *          follow-ups are off (amendment 2026-10-25). The review-followup worker only starts Cursor Cloud
 *          agents on cloud-agent PRs; a local PR that Opus said "fix first"
 *          about otherwise waits for a person. Here the CLI asks for one round,
 *          the server checks the same rules (the PR's live head is the reviewed
 *          one, at most FOLLOWUP_MAX_PER_PR rounds, once per head, no forks)
 *          and hands back the screened prompt; the local agent changes the
 *          working tree and the CLI pushes, which re-queues the review.
 *
 * Pure: the route reads the rows and GitHub, this decides.
 */

import { PERSON_DECIDES_WHY, scopeIsOnlyObjection } from './scope-decision.ts'
import { FOLLOWUP_MAX_PER_PR } from './review-followup.ts'

/** fix_attempts.agent for a fix made outside Mushi's cloud agents (`mushi work`, `submit_fix_result`). */
export const LOCAL_FIX_AGENT = 'mcp'

/**
 * Cloud-agent PRs a local agent may also follow up, but only while the
 * organization's cloud review follow-ups are off: then nothing else ever
 * works on their "fix first" findings (ADR 0032 amendment 2026-10-25).
 */
export const CLOUD_FIX_AGENTS: readonly string[] = ['cursor_cloud', 'github_cloud_agent']

/** Pure: whether a local follow-up may work on a fix this agent made. */
export function localFollowupAllowedFor(agent: string | null, cloudFollowupsOn: boolean): boolean {
  if (agent === LOCAL_FIX_AGENT) return true
  return !cloudFollowupsOn && agent != null && CLOUD_FIX_AGENTS.includes(agent)
}

/** fix_events.dedupe_key of a claimed local round: one per (fix, reviewed head). */
export function localFollowupDedupe(fixAttemptId: string, headSha: string): string {
  return `local-followup:${fixAttemptId}:${headSha}`
}

/**
 * fix_events.dedupe_key of a person's hand-off of a CI repair to the local
 * lanes (console /pipeline), at the head it was asked for. The list offers a
 * `ci_repair` round only at a head with this request: CI repair on a local
 * lane is asked for, never automatic.
 */
export function localCiRepairRequestDedupe(fixAttemptId: string, headSha: string): string {
  return `local-ci-repair-request:${fixAttemptId}:${headSha}`
}

/** fix_events.dedupe_key of a head whose findings the safety screen dropped entirely (not a round). */
export function localFollowupSkipDedupe(fixAttemptId: string, headSha: string): string {
  return `local-followup-skip:${fixAttemptId}:${headSha}`
}

export interface LocalFollowupInput {
  attempt: { agent: string | null; pr_url: string | null; merged_at: string | null; pr_state: string | null } | null
  review: { status: string; verdict: string | null; head_sha: string | null; needs_human_decision?: string | null } | null
  livePr: { open: boolean; headSha: string | null; headRef: string | null; headRepoId: number | null; baseRepoId: number | null } | null
  /** Heads a follow-up round (local, or a cloud agent that started) already ran for on this fix. */
  roundHeads: readonly string[]
  /** The organization's cloud review follow-ups (`organizations.review_followup_enabled`). */
  cloudFollowupsOn: boolean
  /** A person handed a CI repair at the live head to the local lanes (localCiRepairRequestDedupe). */
  ciRepairRequested?: boolean
  /** CI on the live head fails on the code (ciHeadState: code_failure). */
  ciCodeRed?: boolean
}

/** What a local round does: fix the AI review findings, or make CI green (ADR 0032 amendment 2026-10-22). */
export type LocalFollowupKind = 'findings' | 'ci_repair'

export type LocalFollowupGate =
  | { ok: true; headSha: string; branch: string; round: number; kind: LocalFollowupKind }
  | { ok: false; status: 404 | 409 | 503; code: string; message: string }

/** Whether one local follow-up round may start now, and if not, exactly why. */
export function localFollowupGate(input: LocalFollowupInput): LocalFollowupGate {
  const { attempt, review, livePr } = input
  if (!attempt) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Fix not found.' }
  if (!localFollowupAllowedFor(attempt.agent, input.cloudFollowupsOn)) {
    return {
      ok: false,
      status: 409,
      code: 'NOT_LOCAL',
      message: input.cloudFollowupsOn && attempt.agent != null && CLOUD_FIX_AGENTS.includes(attempt.agent)
        ? `This fix was made by ${attempt.agent}, and review changes are on for this team: Mushi Mushi's review worker handles it.`
        : `This fix was made by ${attempt.agent ?? 'an unknown agent'}; review changes on your computer only work on local and cloud-agent pull requests.`,
    }
  }
  if (!attempt.pr_url) return { ok: false, status: 409, code: 'NO_PR', message: 'This fix has no pull request.' }
  if (attempt.merged_at || attempt.pr_state === 'merged' || attempt.pr_state === 'closed') {
    return { ok: false, status: 409, code: 'PR_NOT_OPEN', message: 'The pull request is already merged or closed.' }
  }
  if (!review || review.status === 'queued' || review.status === 'running') {
    return {
      ok: false,
      status: 409,
      code: 'REVIEW_PENDING',
      message: review ? 'The AI review of this pull request is still running; try again when it finishes.' : 'This pull request has no AI review yet.',
    }
  }
  // A CI repair: The AI review said merge, CI fails on the code, and a person asked for it.
  const ciRepair = review.status === 'completed' && review.verdict === 'merge' && input.ciRepairRequested === true
  if (ciRepair && input.ciCodeRed === false) {
    return { ok: false, status: 409, code: 'CI_NOT_FAILING', message: 'CI on the reviewed commit is not failing on the code any more: nothing to repair.' }
  }
  if (!ciRepair && (review.status !== 'completed' || review.verdict !== 'fix_first')) {
    return {
      ok: false,
      status: 409,
      code: 'NOT_FIX_FIRST',
      message: review.status === 'completed'
        ? `The latest AI review says "${review.verdict ?? 'no verdict'}", not "fix first": nothing to follow up.`
        : `The latest AI review did not finish (${review.status}): nothing to follow up.`,
    }
  }
  if (!ciRepair && scopeIsOnlyObjection(review)) return { ok: false, status: 409, code: 'PERSON_DECIDES', message: PERSON_DECIDES_WHY }
  if (!livePr) return { ok: false, status: 503, code: 'PR_UNREADABLE', message: 'GitHub could not be read for this pull request; try again in a minute.' }
  if (!livePr.open) return { ok: false, status: 409, code: 'PR_NOT_OPEN', message: 'The pull request is already merged or closed.' }
  if (!livePr.headSha || !livePr.headRef) return { ok: false, status: 503, code: 'PR_UNREADABLE', message: "GitHub did not return the pull request's head." }
  if (livePr.headRepoId == null || livePr.baseRepoId == null || livePr.headRepoId !== livePr.baseRepoId) {
    return { ok: false, status: 409, code: 'FORK', message: 'The pull request comes from a fork; review changes only push to branches in the base repository.' }
  }
  if (review.head_sha !== livePr.headSha) {
    return {
      ok: false,
      status: 409,
      code: 'REVIEW_STALE',
      message: `The review is about ${String(review.head_sha ?? 'an unknown commit').slice(0, 7)}, but the pull request is now at ${livePr.headSha.slice(0, 7)}; wait for the review of the new commit.`,
    }
  }
  if (input.roundHeads.includes(livePr.headSha)) {
    return { ok: false, status: 409, code: 'ALREADY_FOLLOWED_UP', message: `Review changes already ran for ${livePr.headSha.slice(0, 7)}; the next one waits for a review of a new commit.` }
  }
  if (input.roundHeads.length >= FOLLOWUP_MAX_PER_PR) {
    return {
      ok: false,
      status: 409,
      code: 'ROUNDS_USED',
      message: `${input.roundHeads.length} rounds of review changes already ran on this pull request (the limit is ${FOLLOWUP_MAX_PER_PR}); a person decides what happens next.`,
    }
  }
  return { ok: true, headSha: livePr.headSha, branch: livePr.headRef, round: input.roundHeads.length + 1, kind: ciRepair ? 'ci_repair' : 'findings' }
}

export interface LocalHandoffInput {
  kind: LocalFollowupKind
  attempt: { agent: string | null; pr_url: string | null; merged_at: string | null; pr_state: string | null; commit_sha: string | null }
  review: { status: string; verdict: string | null; head_sha: string | null; findings: number; needs_human_decision?: string | null } | null
  roundHeads: readonly string[]
  cloudFollowupsOn: boolean
  /** For ci_repair: CI on the head fails on the code. */
  ciCodeRed?: boolean
}

/**
 * Pure: whether the local `mushi work --followups` lanes can take this PR now,
 * from stored rows (the lane's claim re-checks GitHub live). The console's
 * hand-off answers with this instead of a cloud refusal.
 */
export function localHandoff(input: LocalHandoffInput): { ok: true; headSha: string } | { ok: false; message: string } {
  const { attempt, review } = input
  if (!localFollowupAllowedFor(attempt.agent, input.cloudFollowupsOn)) {
    return { ok: false, message: `Made by ${attempt.agent ?? 'an unknown agent'}: the local lanes only follow up their own and cloud-agent pull requests.` }
  }
  if (!attempt.pr_url || attempt.merged_at || attempt.pr_state === 'merged' || attempt.pr_state === 'closed') {
    return { ok: false, message: 'The pull request is not open.' }
  }
  if (!review || review.status !== 'completed' || !review.head_sha) return { ok: false, message: 'Its AI review has not finished yet.' }
  if (attempt.commit_sha && attempt.commit_sha !== review.head_sha) {
    return { ok: false, message: 'The pull request has a newer commit than its review; wait for that review.' }
  }
  if (input.kind === 'findings') {
    if (review.verdict !== 'fix_first') return { ok: false, message: `The latest AI review says "${review.verdict ?? 'no verdict'}", not "fix first".` }
    if (scopeIsOnlyObjection(review)) return { ok: false, message: PERSON_DECIDES_WHY }
    if (review.findings === 0) return { ok: false, message: 'The "fix first" review lists no findings to fix.' }
  } else {
    if (review.verdict !== 'merge') return { ok: false, message: `CI repair follows a "merge" review; this one says "${review.verdict ?? 'no verdict'}".` }
    if (input.ciCodeRed === false) return { ok: false, message: 'CI on its commit is not failing on the code (green, running, or stopped on the test machine).' }
  }
  if (input.roundHeads.includes(review.head_sha)) return { ok: false, message: `Review changes already ran for ${review.head_sha.slice(0, 7)}.` }
  if (input.roundHeads.length >= FOLLOWUP_MAX_PER_PR) {
    return { ok: false, message: `Both rounds of review changes were used on this pull request; a person decides what happens next.` }
  }
  return { ok: true, headSha: review.head_sha }
}
