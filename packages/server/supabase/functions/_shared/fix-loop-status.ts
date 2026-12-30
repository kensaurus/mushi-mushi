/**
 * FILE: packages/server/supabase/functions/_shared/fix-loop-status.ts
 * PURPOSE: Pure rules for closing the fix loop when a PR ends WITHOUT a
 *          merge. Shared by ci-sync (poll), the refresh-ci route (via
 *          ci-sync) and webhooks-github-indexer (pull_request.closed), so
 *          the three paths agree on what "closed unmerged" means and where
 *          the report goes next.
 *
 * No env reads and only the pure ci-infra.ts: the Deno CI test runs without
 * permissions and the vitest suite imports this file directly.
 */

import { readFixCiInfra } from './ci-infra.ts'
import { isAutomatedReportSource } from './report-sources.ts'

/** GitHub PR lifecycle as stored in `fix_attempts.pr_state` (CHECK-constrained). */
export type PrLifecycle = 'open' | 'closed' | 'merged' | 'draft'

export function prLifecycleFrom(pr: { merged?: boolean | null; state?: string | null; draft?: boolean | null }): PrLifecycle {
  if (pr.merged) return 'merged'
  if (pr.state === 'closed') return 'closed'
  if (pr.draft) return 'draft'
  return 'open'
}

/**
 * Where a report goes when its only fix PR is closed unmerged. fix-worker
 * overwrites the status with 'fixing' and keeps no history, so this is
 * derived: a report the classifier already scored goes back to the triage
 * queue as 'classified' (the canonical form of triaged); anything else is
 * 'new'.
 */
export function preFixReportStatus(report: {
  category?: string | null
  severity?: string | null
  stage1_classification?: unknown
}): 'classified' | 'new' {
  if (report.category || report.severity || report.stage1_classification) return 'classified'
  return 'new'
}

/** What a report records about its rejected fixes (custom_metadata.fix_rejected, ADR 0063). */
export interface FixRejected {
  count: number
  pr_url: string | null
  at: string
  /** Set by the audit lane's recheck when the problem still reproduced; cleared by the next rejection. */
  rechecked?: unknown
}

/**
 * Where a report goes when its only fix PR is closed unmerged (ADR 0063).
 * It never goes back to `new`: that made 120 rejected code-audit fixes look
 * like fresh reports and sent them straight to a fix agent again.
 *  - A finding Mushi filed itself goes to `triaged`, out of the fix lane's
 *    queue (it claims `classified` and `reopened` only), with the rejection
 *    counted; the audit lane's recheck closes it when the code no longer has
 *    the problem, or queues it again (at most twice) when it still does.
 *  - A person's report goes back to `classified`: a closed PR never decides
 *    that their bug is gone.
 */
export function closedUnmergedReportStatus(
  report: { source?: string | null; custom_metadata?: Record<string, unknown> | null },
  attempt: { pr_url: string | null },
  now: string,
): { status: 'classified' | 'triaged'; fixRejected: FixRejected | null } {
  if (!isAutomatedReportSource(report.source)) return { status: 'classified', fixRejected: null }
  const prev = (report.custom_metadata?.fix_rejected ?? null) as Partial<FixRejected> | null
  return { status: 'triaged', fixRejected: { count: (Number(prev?.count) || 0) + 1, pr_url: attempt.pr_url, at: now } }
}

/**
 * Only a report still parked in 'fixing' is reverted. A human who already
 * moved it (fixed, dismissed, reopened…) wins over a stale PR event, and
 * another live attempt keeps it in 'fixing'.
 */
export function shouldRevertReportOnPrClose(input: {
  reportStatus: string | null | undefined
  otherOpenAttempts: number
}): boolean {
  return input.reportStatus === 'fixing' && input.otherOpenAttempts === 0
}

export const PR_CLOSED_UNMERGED_LABEL = 'PR closed without merge'

/** How long a report may sit in 'fixing' with no live attempt before the sweep acts. */
export const FIXING_GRACE_MS = 30 * 60_000
/**
 * How long a report whose fix PR was folded into a batch PR stays in Fixing
 * with no live attempt of its own (reports.custom_metadata.folded_into).
 */
export const FOLD_HOLD_MS = 14 * 24 * 60 * 60_000

/** reports.custom_metadata.folded_into: the batch PR a closed fix PR was folded into. */
export interface FoldedInto {
  pr_number: number
  pr_url: string
  /** The fix PR that was closed. */
  from_pr_number: number | null
  at: string
  /** The batch merged and Mushi found no proof it carried the fix; a person is asked (R11). */
  merged_at?: string
  /** That PR only says it replaces the fix ("Supersedes #N", fix-replaced.ts): a person always answers. */
  replaces?: true
}

export function foldedIntoOf(meta: unknown): FoldedInto | null {
  const f = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).folded_into : null
  if (!f || typeof f !== 'object') return null
  const o = f as Record<string, unknown>
  if (typeof o.pr_number !== 'number' || typeof o.pr_url !== 'string' || typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at))) return null
  const merged = typeof o.merged_at === 'string' && Number.isFinite(Date.parse(o.merged_at)) ? { merged_at: o.merged_at } : {}
  return { pr_number: o.pr_number, pr_url: o.pr_url, from_pr_number: typeof o.from_pr_number === 'number' ? o.from_pr_number : null, at: o.at, ...merged, ...(o.replaces === true ? { replaces: true as const } : {}) }
}
/** A PR whose state Mushi has never read for this long is reported, not trusted. */
export const PR_UNREAD_LIMIT_MS = 24 * 60 * 60_000

export const FIX_STALLED_NO_LIVE_ATTEMPT =
  'fix_stalled: the last fix attempt ended without an open pull request. Re-dispatch when ready.'
export const FIX_STALLED_PR_UNREADABLE =
  'fix_stalled: Mushi Mushi could not read the fix pull request for 24 hours. Check the GitHub connection, then refresh CI on the fix.'

export interface FixingAttemptView {
  id: string
  status: string | null
  pr_url: string | null
  pr_state: string | null
  merged_at: string | null
  created_at: string
  completed_at: string | null
}

export type FixingReportVerdict =
  | { action: 'keep'; reason: 'not_fixing' | 'no_attempts' | 'attempt_live' | 'pr_open' | 'grace' | 'already_flagged' | 'folded' }
  | { action: 'finalize_merged'; attemptId: string }
  | { action: 'flag_unreadable'; attemptId: string; processingError: string }
  | { action: 'revert'; processingError: string }

/**
 * What the ci-sync sweep does with a report sitting in 'fixing'. fix-worker
 * only writes 'fixing' once a PR is open, so 'fixing' means "a PR waits for
 * review". The report is stuck when nothing behind it is alive any more:
 *   - an attempt merged but the merge bookkeeping never ran → finalize it;
 *   - an attempt is still queued/running (the SQL reaper and agent-status-poll
 *     own those timeouts) or its PR is open/draft (a human decides) → keep;
 *   - a PR whose state was never read for 24 h → say so, but keep 'fixing'
 *     (the PR may well be open);
 *   - otherwise, after a grace period → back to triage with a visible reason.
 * A report with no attempts at all was set to 'fixing' by a human; leave it.
 */
export function decideFixingReport(input: {
  report: { status: string | null; updated_at: string | null; processing_error: string | null; custom_metadata?: unknown }
  attempts: FixingAttemptView[]
  now: Date
}): FixingReportVerdict {
  const { report, attempts, now } = input
  if (report.status !== 'fixing') return { action: 'keep', reason: 'not_fixing' }
  if (attempts.length === 0) return { action: 'keep', reason: 'no_attempts' }

  const merged = attempts.find((a) => a.merged_at || a.pr_state === 'merged')
  if (merged) return { action: 'finalize_merged', attemptId: merged.id }

  const nowMs = now.getTime()
  let unreadable: FixingAttemptView | null = null
  for (const a of attempts) {
    const status = (a.status ?? '').toLowerCase()
    if (status === 'queued' || status === 'running' || status === 'pending') {
      return { action: 'keep', reason: 'attempt_live' }
    }
    if (!a.pr_url) continue
    if (a.pr_state === 'open' || a.pr_state === 'draft') return { action: 'keep', reason: 'pr_open' }
    if (a.pr_state == null) {
      const since = Date.parse(a.completed_at ?? a.created_at)
      if (!Number.isFinite(since) || nowMs - since < PR_UNREAD_LIMIT_MS) {
        return { action: 'keep', reason: 'attempt_live' }
      }
      unreadable ??= a
    }
  }

  if (unreadable) {
    if (report.processing_error === FIX_STALLED_PR_UNREADABLE) return { action: 'keep', reason: 'already_flagged' }
    return { action: 'flag_unreadable', attemptId: unreadable.id, processingError: FIX_STALLED_PR_UNREADABLE }
  }

  const touched = Date.parse(report.updated_at ?? '')
  if (Number.isFinite(touched) && nowMs - touched < FIXING_GRACE_MS) return { action: 'keep', reason: 'grace' }
  // Its PR was folded into a batch PR that lists the report: the batch is the
  // live fix. Held for FOLD_HOLD_MS; the release sweep promotes it once the
  // batch merges.
  const folded = foldedIntoOf(report.custom_metadata)
  if (folded && nowMs - Date.parse(folded.at) < FOLD_HOLD_MS) return { action: 'keep', reason: 'folded' }
  return { action: 'revert', processingError: FIX_STALLED_NO_LIVE_ATTEMPT }
}

const CI_HARD_FAIL = new Set(['failure', 'timed_out', 'cancelled', 'action_required'])

/**
 * One definition of a "failed" fix for every count on /fixes (status banner,
 * tab badge, "Failed / skipped" filter). Before 2026-10-02 the counts only
 * looked at `status === 'failed'`, so an attempt that opened a PR whose CI
 * went red (or that was closed unmerged) showed Check = Failed on its card
 * while every count read 0.
 */
export function isFixCountedFailed(a: {
  status?: string | null
  pr_url?: string | null
  pr_state?: string | null
  merged_at?: string | null
  check_run_conclusion?: string | null
}): boolean {
  const status = (a.status ?? '').toLowerCase()
  if (status === 'failed' || status.startsWith('skipped')) return true
  if (!a.pr_url || a.merged_at || a.pr_state === 'merged') return false
  if (a.pr_state === 'closed') return true
  return CI_HARD_FAIL.has((a.check_run_conclusion ?? '').toLowerCase())
}

/**
 * Breakdown key for a counted failure: the worker's category, else why the
 * PR is blocked. A PR whose CI stopped because the test machine did (runner
 * lost, no runner picked the job up) is `ci_infra`, not `ci_failed`: the fix
 * was never tested, and the next step is to re-run the tests, not to change
 * the code (Plan 022, ADR 0033).
 */
export function fixFailureBucket(a: {
  status?: string | null
  pr_url?: string | null
  pr_state?: string | null
  failure_category?: string | null
  ci_infra?: unknown
}): string {
  if (typeof a.failure_category === 'string' && a.failure_category) return a.failure_category
  if (a.pr_state === 'closed') return 'pr_closed_unmerged'
  if (a.pr_url && a.status === 'completed') return readFixCiInfra(a.ci_infra)?.infra ? 'ci_infra' : 'ci_failed'
  return 'unknown'
}

export const CI_INFRA_STOPPED_LABEL = 'The test machine stopped — your fix was not tested'
export const CI_INFRA_WAITING_LABEL = 'Waiting for a test machine'

/**
 * Plain words for an attempt's CI-machine state, or null when its CI has no
 * infra verdict. Waiting is not a failure (nothing is counted failed while
 * a job waits); the other infra kinds are.
 */
export function fixCiInfraLabel(a: { ci_infra?: unknown }): string | null {
  const ci = readFixCiInfra(a.ci_infra)
  if (!ci?.infra) return null
  return ci.kind === 'waiting_for_runner' ? CI_INFRA_WAITING_LABEL : CI_INFRA_STOPPED_LABEL
}

/**
 * Whether an open PR conflicts with its base, as GitHub said on this read (F4): the two columns
 * to write, or null. GitHub computes `mergeable_state` lazily, so 'unknown' (and none) keeps what
 * was stored; a PR that ended needs no answer.
 */
export function prConflictColumns(
  state: PrLifecycle,
  pr: { mergeableState?: string | null; baseRef?: string | null },
): { pr_mergeable_state: string; pr_base_ref: string | null } | null {
  if (state !== 'open' && state !== 'draft') return null
  const s = typeof pr.mergeableState === 'string' ? pr.mergeableState.trim().toLowerCase() : ''
  if (!s || s === 'unknown') return null
  return { pr_mergeable_state: s, pr_base_ref: pr.baseRef ?? null }
}
