/**
 * FILE: packages/server/supabase/functions/_shared/merge-queue.ts
 * PURPOSE: "Merge when ready" (ADR 0041): what the queue does next with one
 *          pull request a person queued, from GitHub's view of it and of the
 *          checks on its head.
 *
 *          On 2026-10-23 a console bulk merge of 4 Opus-approved PRs merged
 *          1: the repos require branches to be up to date, so every merge
 *          left the others BEHIND ("Required status check is expected"), and
 *          agent PRs that touch the same files conflicted. Merging 79 such
 *          PRs by hand is update branch → wait for CI → merge, one at a time
 *          per repo. The queue does exactly that, and asks a Cursor agent to
 *          resolve a conflict.
 *
 * Pure: no Deno globals, no npm: specifiers, so vitest imports it directly.
 */

import { scopeIsOnlyObjection } from './scope-decision.ts'
import { UPKEEP_FINDINGS, upkeepRedText } from './upkeep-link.ts'

export const MERGE_QUEUE_STATES = ['queued', 'waiting', 'resolving', 'blocked', 'merged', 'removed'] as const
export type MergeQueueState = (typeof MERGE_QUEUE_STATES)[number]

/** A conflict gets at most this many agent runs; then a person decides. */
export const MAX_CONFLICT_AGENTS = 2
/** An agent that has not pushed after this long is given up. */
export const CONFLICT_AGENT_TIMEOUT_MS = 90 * 60_000

export interface PullView {
  state: string | null
  merged: boolean
  draft: boolean
  mergeable: boolean | null
  mergeableState: string | null
  headSha: string | null
}

export interface ChecksView {
  /** Check runs not finished on the head. */
  pending: number
  /** Names of check runs that failed on the head. */
  failed: string[]
  /**
   * Names of check runs that finished and were not skipped, and of commit
   * statuses that reported a result. Absent: not read (no head). Empty: read,
   * and nothing tested this commit.
   */
  ran?: string[]
  /**
   * Holding checks whose newest run ended without a result: cancelled or
   * stale, or a check the base branch requires that was skipped. Each is
   * also counted in `pending`: it never reads as green (2026-12-05).
   */
  stopped?: string[]
}

/**
 * Whether the checks were read and nothing ran on the head: no check run
 * finished unskipped, none is running, no commit status reported. A repo
 * with no CI used to merge on the AI review alone; now it merges only when
 * the app allows it (`project_settings.merge_without_ci`, ADR 0083). `ran`
 * absent means the checks were not read, which is not "none ran".
 */
export function nothingTested(checks: ChecksView): boolean {
  return Array.isArray(checks.ran) && checks.ran.length === 0 && checks.pending === 0 && checks.failed.length === 0
}

/** Why a queued PR or a train waits when nothing tested it. */
export const NO_CI_DETAIL =
  'No CI check ran on this commit, so nothing tested the fix. Merge it yourself, or turn on "Merge without CI" for this app on the Fixes page.'

/**
 * Checks that report on a repo and never on a PR. They stay visible on GitHub
 * but do not hold a PR or a train: "Compare @mushi-mushi/* to npm latest" stays
 * red until the host's SDK upgrade lands, whatever the PR changes, so on
 * 2026-11-01 it held fix PRs in the queue on a check none of them could pass.
 * "Mushi verify" and its job say whether a test proves the fix: a note for the
 * reader, so a red, running or stopped one holds nothing, even when the branch
 * lists it as required. The verified-merge gate reads its result on its own.
 */
export const ADVISORY_CHECKS: ReadonlySet<string> = new Set(['Compare @mushi-mushi/* to npm latest', 'Mushi verify', 'Mushi verify run'])

/**
 * Whether a check holds a PR or a train. When the base branch's rules name
 * required checks, only those do: the repo has said what blocks a merge, and
 * every other check is advisory. glot.it requires only "gate"; its advisory
 * "v3 mobile visual regression (PR)" ran on trains alone, failed on stale
 * baselines, and Mushi bisected 2026-11-25's trains down to single fixes and
 * held each one for a check none of them broke. With no required checks
 * declared, every check holds, except ADVISORY_CHECKS.
 */
export function checkHolds(name: string, required: ReadonlySet<string> = new Set()): boolean {
  if (ADVISORY_CHECKS.has(name)) return false
  return required.size === 0 || required.has(name)
}

/**
 * Whether a head's failed checks are the base branch's, not its own: at
 * least one also fails on the base, and every other one fails there too or
 * did not run there. The second rule sees through aggregator jobs: glot.it's
 * `gate` fails whenever a job it needs fails, but on main it is skipped, so
 * comparing names alone blamed the members for main's red npm audit
 * (2026-10-26).
 */
export function failuresOnBase(failed: string[], base: ChecksView): boolean {
  const baseFailed = new Set(base.failed)
  if (!failed.some((n) => baseFailed.has(n))) return false
  const ran = base.ran ? new Set(base.ran) : null
  return failed.every((n) => baseFailed.has(n) || (ran !== null && !ran.has(n)))
}

/**
 * A draft is the agent saying "not done yet" (a local worker opens every PR as
 * a draft). Mushi marks one ready only when a person queued it; one that
 * "Decide for me" queued waits for a person to mark it ready on GitHub.
 * Before 2026-12-03 the queue and the train marked any queued draft ready,
 * so "Decide for me" queued and merged agents' drafts.
 */
export const DRAFT_WAITS_FOR_PERSON = 'A draft: Mushi Mushi marks it ready only when a person queued it. Mark it ready for review on GitHub and it merges once its CI is green.'

export type QueueStep =
  | { do: 'done' }
  | { do: 'drop'; reason: string }
  | { do: 'merge' }
  | { do: 'ready' }
  | { do: 'update' }
  | { do: 'wait'; reason: string }
  | { do: 'resolve' }
  | { do: 'blocked'; reason: string }

/**
 * The next step. Order matters: a conflict is resolved before anything else
 * (CI on a conflicting head says nothing about the merge); a branch behind
 * its base is updated even while its old checks run, since those will be
 * superseded; failed checks block (a CI-repair follow-up may fix them, and
 * the queue looks again on every tick).
 */
export function nextQueueStep(pr: PullView, checks: ChecksView, opts: { mergeWithoutCi?: boolean; queuedByPerson?: boolean; upkeep?: boolean } = {}): QueueStep {
  if (pr.merged) return { do: 'done' }
  if (pr.state && pr.state !== 'open') return { do: 'drop', reason: 'The pull request was closed without merging.' }
  if (pr.draft) return opts.queuedByPerson === false ? { do: 'wait', reason: DRAFT_WAITS_FOR_PERSON } : { do: 'ready' }
  const s = (pr.mergeableState ?? 'unknown').toLowerCase()
  if (s === 'dirty' || pr.mergeable === false) return { do: 'resolve' }
  if (s === 'behind') return { do: 'update' }
  if (pr.mergeable == null || s === 'unknown') return { do: 'wait', reason: 'GitHub is still working out whether it can merge.' }
  if (checks.failed.length) {
    if (opts.upkeep) return { do: 'blocked', reason: upkeepRedText(checkNameList(checks.failed)) }
    return { do: 'blocked', reason: `CI failed: ${checkNameList(checks.failed)}. A CI-repair agent may fix it (review changes); the queue looks again after each push.` }
  }
  if (checks.stopped?.length) return { do: 'wait', reason: `CI did not finish on this commit: ${checks.stopped.slice(0, 3).join(', ')} stopped without a result. Re-run it on GitHub; it merges once it passes.` }
  if (checks.pending > 0) return { do: 'wait', reason: `CI is running (${checks.pending} check${checks.pending === 1 ? '' : 's'} left).` }
  if (!opts.mergeWithoutCi && nothingTested(checks)) return { do: 'blocked', reason: NO_CI_DETAIL }
  if (s === 'clean' || s === 'unstable' || s === 'has_hooks') return { do: 'merge' }
  if (s === 'blocked') return { do: 'blocked', reason: 'Branch protection blocks it (a required review or check is missing).' }
  return { do: 'wait', reason: `GitHub says "${s}".` }
}

/**
 * What a refused gated merge means for the queue row, in words the console
 * shows (2026-10-23: "Mushi merges on its own only when the AI review of this
 * exact commit says merge" told nobody what to do). A held row does not hold
 * its repo; it is looked at again whenever nothing else there moves.
 */
export function reviewRefusal(
  code: string,
  message: string,
  review: { verdict?: string | null; stale?: boolean; rerunning?: boolean; needsHumanDecision?: string | null; skipReason?: string | null } | null,
  upkeep = false,
): { state: 'waiting' | 'blocked'; detail: string; requeueReview: boolean } {
  if (code === 'OWNER_MERGES' || code === 'AGENT_NEEDS_SHIP') return { state: 'blocked', detail: message, requeueReview: false }
  if (code === 'HEAD_MOVED' || code === 'REVIEW_PENDING') return { state: 'waiting', detail: message, requeueReview: false }
  if (code === 'GITHUB_READ_FAILED' || code === 'OWNER_RULE_UNAVAILABLE') return { state: 'waiting', detail: message, requeueReview: false }
  // The automatic reviews of this PR are used up (ADR 0030 amendment 2026-12-09): nothing is
  // coming on its own, so the row says a person asks instead of "the review is checking".
  if (review?.skipReason === 'round_cap' && !review.rerunning) {
    return {
      state: 'blocked',
      detail: 'Mushi Mushi used the reviews it runs on its own for this pull request (two, or three for a low-risk fix), and the newest commits are not reviewed. Open the fix and press Re-run review; it merges once the review says merge.',
      requeueReview: false,
    }
  }
  // No agent may start here and there is no AI key: another automatic review would be skipped again.
  if ((review?.skipReason === 'repo_needs_a_person' || review?.skipReason === 'agents_paused') && !review.rerunning) {
    const why = review.skipReason === 'agents_paused' ? 'coding agents are paused or stopped for this app (Mushi Mushi health, Safety stops)' : 'no agent may open this repo right now ("Is it safe to ship?", AI and agents)'
    return {
      state: 'blocked',
      detail: `The newest commits are not reviewed: ${why}. Once that is cleared, open the fix and press Re-run review; it merges once the review says merge.`,
      requeueReview: false,
    }
  }
  // The report's review budget (review r3 P1-2): a person asks for the next review.
  if (review?.skipReason === 'report_review_cap' && !review.rerunning) {
    return {
      state: 'blocked',
      detail: 'Mushi Mushi ran 6 AI reviews on this bug, which is the limit for one bug, and this pull request is not reviewed. Open the fix and press Re-run review; it merges once the review says merge.',
      requeueReview: false,
    }
  }
  if (code === 'NO_CI' || code === 'TESTS_WEAKENED') return { state: 'blocked', detail: message, requeueReview: false }
  const verdict = review?.verdict ?? null
  if (verdict === 'merge' && (review?.stale || review?.rerunning)) {
    return { state: 'waiting', detail: 'The AI review is checking the updated commit; it merges once the review says merge.', requeueReview: !review?.rerunning }
  }
  if (scopeIsOnlyObjection(review)) return { state: 'blocked', detail: 'A person decides: ' + review!.needsHumanDecision, requeueReview: false }
  if (verdict === 'fix_first' && upkeep) return { state: 'blocked', detail: UPKEEP_FINDINGS, requeueReview: false }
  if (verdict === 'fix_first') {
    return {
      state: 'blocked',
      detail: 'The AI review asked for changes on this commit. With review follow-ups on, an agent makes them and the review checks the push again; the queue merges it once the verdict is merge.',
      requeueReview: false,
    }
  }
  if (verdict === 'hold' || code === 'REVIEW_HOLD') {
    return { state: 'blocked', detail: 'The AI review says do not merge this commit. Open the fix to read why; only you can override it.', requeueReview: false }
  }
  if (!verdict) {
    return { state: 'blocked', detail: 'This pull request has no AI review yet. Start one from the fix (Review), or merge it yourself.', requeueReview: false }
  }
  return { state: 'blocked', detail: message, requeueReview: false }
}

/**
 * The check runs of a head, reduced to what `nextQueueStep` reads. A name
 * that ran more than once counts by its newest run: a draft's CI stops on
 * purpose ("Draft PRs run no CI") and runs again on the same commit once
 * the PR is marked ready, so the old stop must not read as a failure.
 * Checks that do not hold (`checkHolds`) never wait or fail, but still count
 * as having run. A required check with no run yet is pending: an aggregate
 * like "gate" needs every other job, so it appears last, and its absence must
 * not read as green. Nor may a holding check that ended without a result
 * (cancelled, stale), nor a required one that was skipped: it counts as
 * pending and is named in `stopped` (2026-12-05: a cancelled required check
 * read as green). Without declared required checks a skip stays a skip, since
 * conditional jobs skip on purpose.
 */
export function checksView(
  runs: Array<{ id?: number; name?: string; status?: string; conclusion?: string | null; started_at?: string | null }>,
  required: ReadonlySet<string> = new Set(),
  statuses: ReadonlyArray<{ context?: string | null; state?: string | null }> = [],
): ChecksView {
  const newest = new Map<string, (typeof runs)[number]>()
  runs.forEach((r, i) => {
    const key = r.name ?? `#${i}`
    const prev = newest.get(key)
    const later = !prev || (r.started_at ?? '') > (prev.started_at ?? '') || ((r.started_at ?? '') === (prev.started_at ?? '') && (r.id ?? 0) > (prev.id ?? 0))
    if (later) newest.set(key, r)
  })
  let pending = 0
  const failed: string[] = []
  const ran: string[] = []
  const stopped: string[] = []
  for (const name of required) if (!ADVISORY_CHECKS.has(name) && !newest.has(name)) pending++
  for (const r of newest.values()) {
    const advisory = !checkHolds(r.name ?? '', required)
    if (r.status !== 'completed') {
      if (!advisory) pending++
    } else {
      if (!advisory && r.conclusion && ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(r.conclusion)) failed.push(r.name ?? 'a check')
      const noResult = r.conclusion === 'cancelled' || r.conclusion === 'stale' || (r.conclusion === 'skipped' && required.has(r.name ?? ''))
      if (!advisory && noResult) {
        pending++
        stopped.push(r.name ?? 'a check')
      }
      // "Mushi verify" shows that something was tested only when it is green. Its job is
      // always green, also for a pull request with no test.
      const noProof = r.name === 'Mushi verify run' || (r.name === 'Mushi verify' && r.conclusion !== 'success')
      if (r.conclusion !== 'skipped' && !noProof) ran.push(r.name ?? 'a check')
    }
  }
  // A commit status (Vercel, Netlify, an old CI) that reported a result is
  // evidence that something tested the commit. Its result is left to branch
  // protection, as before: a status never waits or fails a PR here.
  for (const st of statuses) {
    const state = (st.state ?? '').toLowerCase()
    if ((state === 'success' || state === 'failure' || state === 'error') && !ran.includes(st.context ?? 'a status')) ran.push(st.context ?? 'a status')
  }
  return stopped.length ? { pending, failed, ran, stopped } : { pending, failed, ran }
}

/**
 * Check names for a queue or train `detail`, each in double quotes:
 * `"Lint, typecheck, build, doctor", "pgTAP RLS suite"`. Names contain
 * commas, so a bare ", " list could not be read back (report 7426815e).
 */
export function checkNameList(names: string[], max = 4): string {
  return names.slice(0, max).map((n) => `"${n.replace(/"/g, "'")}"`).join(', ')
}

/**
 * The names in a list `checkNameList` wrote. Rows written before 2026-10-27
 * joined bare names with ", "; those are split there and pieces put back
 * together while a parenthesis is open, or when a lower-case piece follows a
 * capitalised one ("Lint, typecheck, build, doctor" is one check).
 */
export function parseCheckNameList(list: string): string[] {
  const quoted = [...list.matchAll(/"([^"]*)"/g)].map((m) => m[1].trim()).filter(Boolean)
  if (quoted.length > 0) return quoted
  const out: string[] = []
  let depth = 0
  for (const raw of list.split(',')) {
    const piece = raw.trim()
    if (!piece) continue
    const prev = out[out.length - 1]
    const continues = prev !== undefined && (depth > 0 || (/^[a-z]/.test(piece) && /^[A-Z]/.test(prev)))
    if (continues) out[out.length - 1] = `${prev}, ${piece}`
    else out.push(piece)
    depth = Math.max(0, depth + (piece.match(/\(/g)?.length ?? 0) - (piece.match(/\)/g)?.length ?? 0))
  }
  return out
}

/** The task a Cursor agent gets for a conflicting PR. Pure text; no report content goes in. */
export function conflictPrompt(args: { prUrl: string; baseRef: string; headRef: string }): string {
  return [
    `This pull request has merge conflicts with \`${args.baseRef}\`: ${args.prUrl}`,
    '',
    `1. On branch \`${args.headRef}\`, merge the latest \`${args.baseRef}\` (\`git fetch origin ${args.baseRef} && git merge origin/${args.baseRef}\`).`,
    `2. Resolve every conflict so both this pull request's change and what \`${args.baseRef}\` added since are kept. Do not drop either side to make the merge easy.`,
    '3. Run the project\'s type check, lint and the tests for the files you touched; fix what the merge broke.',
    '4. Push the merge commit to the same branch. Do not open a new pull request, change anything unrelated, or weaken a test.',
    '',
    'If a conflict needs a product decision (both sides change the same behaviour in incompatible ways), push nothing and make the first line of your final message `Mushi verdict: needs_human`, then say which files and why.',
  ].join('\n')
}

/** One line for the console about a row. */
export function queueLine(row: { state: MergeQueueState; detail: string | null }): string {
  switch (row.state) {
    case 'queued':
      return 'Queued to merge.'
    case 'waiting':
      return row.detail ?? 'Waiting.'
    case 'resolving':
      return row.detail ?? 'A Cursor agent is resolving the merge conflict.'
    case 'blocked':
      return row.detail ?? 'Needs you.'
    case 'merged':
      return 'Merged.'
    case 'removed':
      return 'Taken out of the queue.'
  }
}

/**
 * A refused train's members (ADR 0083): those refused for weakening tests are
 * held with the reason; the rest go back to the queue for the next train.
 */
export function splitRefusedMembers(
  members: ReadonlyArray<{ rowId: string; prNumber: number }>,
  refused: ReadonlyArray<{ prNumber: number; reason: string; blocked?: boolean }>,
): { requeue: string[]; blocked: Array<{ rowId: string; detail: string }> } {
  const held = new Map(refused.filter((r) => r.blocked).map((r) => [r.prNumber, r.reason]))
  return {
    requeue: members.filter((m) => !held.has(m.prNumber)).map((m) => m.rowId),
    blocked: members.filter((m) => held.has(m.prNumber)).map((m) => ({ rowId: m.rowId, detail: held.get(m.prNumber)! })),
  }
}
