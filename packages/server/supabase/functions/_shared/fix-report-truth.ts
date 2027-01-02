/**
 * FILE: packages/server/supabase/functions/_shared/fix-report-truth.ts
 * PURPOSE: One answer to "what is the fix state of this REPORT right now?"
 *          for every fix count in the console (dashboard, /fixes, /inbox,
 *          nav badges, project rows) and for the dispatch guard.
 *
 * REGRESSION (2026-10-04, glot.it): every count was built from fix attempts.
 * Four reports had been fixed by merged PRs #138–#141, but their eight
 * earlier failed attempts and three closed PRs still read "8 auto-fixes
 * failed", "OPEN PRS 7" and "Retry 8 failed". Retry would have re-dispatched
 * bugs that were already fixed. Counts are now grouped by report and taken
 * from the report's current state:
 *
 *   resolved  — report is fixed / verified / resolved / dismissed, or one of
 *               its attempts merged (unless the report was reopened)
 *   in_flight — an attempt is queued / running / pending
 *   pr_open   — an attempt has an open (or draft) PR that is not blocked
 *   failed    — the latest attempt failed, was skipped, or its PR closed
 *               unmerged / went red (isFixCountedFailed)
 *   none      — nothing to act on
 *
 * Only `fix-loop-status.ts` and `agent-out-of-usage.ts` (both pure) are
 * imported, so the Deno CI test runs without permissions and the vitest suite
 * imports this file directly.
 */

import { fixFailureBucket, isFixCountedFailed } from './fix-loop-status.ts'
import { AGENT_OUT_OF_USAGE_BUCKET, isAgentOutOfUsageError } from './agent-out-of-usage.ts'

export const RESOLVED_REPORT_STATUSES: ReadonlySet<string> = new Set([
  'fixed',
  'verified',
  'resolved',
  'dismissed',
])
const FIXED_REPORT_STATUSES: ReadonlySet<string> = new Set(['fixed', 'verified', 'resolved'])
const LIVE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'pending', 'dispatched'])

export type ReportFixState = 'resolved' | 'in_flight' | 'pr_open' | 'failed' | 'none'

export interface TruthAttempt {
  id: string
  report_id: string
  status?: string | null
  pr_url?: string | null
  pr_number?: number | null
  pr_state?: string | null
  merged_at?: string | null
  /** When its change reached the default branch: its own merge or a batch (2026-12-05). */
  shipped_at?: string | null
  /** The merged PR the fix shipped in when its own PR closed unmerged (a batch, F1). */
  merged_via_pr_number?: number | null
  check_run_conclusion?: string | null
  /** CI verdict for the PR head (Plan 022): an infra stop buckets as `ci_infra`. */
  ci_infra?: unknown
  failure_category?: string | null
  error?: string | null
  created_at?: string | null
  started_at?: string | null
  /** When a production deploy containing the merged fix was first seen (fix-live.ts); null until proven. */
  live_at?: string | null
  /** When fix-live.ts last looked for that deploy; null: never (live-observation.ts noGoLiveReason). */
  live_checked_at?: string | null
  /** Its app has no live site (projects.no_live_site), so nothing ever deploys. */
  no_live_site?: boolean
  /** The files it changed, where the read asks for them (the bug page): what its line says of a server fix. */
  files_changed?: unknown
  /** When the run ended, not when its PR was closed. */
  completed_at?: string | null
  /**
   * The row's last write: a PR that closes stamps it, so the bug page can tell one that closed a
   * moment ago (bug-state.ts, P-SBC5). Not proof alone: a job rewrites closed attempts about once a
   * day (seen 2027-01-01).
   */
  updated_at?: string | null
  /**
   * "Decide for me" last looked at the PR while it was open, or closed it: every 20 minutes until it
   * closes and never after, so on a closed PR it is the time it closed. Null where the switch is off.
   */
  auto_decide_checked_at?: string | null
  /** A combined fix (ADR 0111): the lead attempt that owns the pull request; null on the lead. */
  combined_into?: string | null
  /** The shipped fix regressed (fix-verify-db.ts): it is history, not the report's fix. */
  regressed_at?: string | null
}

export interface TruthReport {
  id: string
  status?: string | null
  /**
   * When the report was last reopened. A fix that shipped before it is history: the bug came
   * back. Read from the timestamp, never from `status = 'reopened'` alone, because the status
   * moves on (a new fix sets `fixing`, Decide for me hands it back as `classified`).
   */
  reopened_at?: string | null
}

/**
 * The earlier fix a reopen undid (review r3 P1-1, report 156e1414): the header said "Live since
 * 7 Dec" while the bug had come back and a new fix was running, because only `status = 'reopened'`
 * hid the old merge, and the status had moved on.
 */
export interface UndoneFix {
  /** The PR the change shipped in: a batch it was folded into, else its own. */
  prNumber: number | null
  /** When it reached the default branch (ISO), when known. */
  shippedAt: string | null
  /** When the report was reopened (ISO), or when the fix regressed. */
  reopenedAt: string | null
}

/** A provider whose key the failed attempt says was rejected. */
export type CredentialProvider = 'openai' | 'anthropic' | 'cursor' | 'github'

export interface CredentialBlock {
  provider: CredentialProvider
  /** true = a working key is on file now; false = known bad; null = not checked yet. */
  keyHealthy: boolean | null
}

export interface ReportFixTruth {
  reportId: string
  state: ReportFixState
  /** Newest attempt for the report (by created_at). */
  latestAttemptId: string | null
  /** PR number of the merged attempt that fixed the report, if any. */
  mergedPrNumber: number | null
  /** The report is fixed (not merely dismissed). */
  fixed: boolean
  /** Retrying makes sense now: the latest attempt failed for a reason a new run can clear. */
  retryable: boolean
  /** Set when the latest attempt failed on a rejected key. */
  credential: CredentialBlock | null
  /** Failure breakdown key for a `failed` report, else null. */
  failureBucket: string | null
  /** The newest shipped fix a reopen or a regression undid, when the report has no current fix. */
  undoneFix?: UndoneFix | null
}

/**
 * A cloud agent's no-PR verdicts (`NO_PR_CATEGORIES` in cloud-agent-no-pr.ts,
 * kept here so this file imports nothing else): the agent's answer, not a
 * failure a new run clears.
 */
export const AGENT_VERDICT_CATEGORIES: ReadonlySet<string> = new Set(['already_fixed', 'wrong_repo', 'not_actionable', 'needs_human'])

function ts(a: TruthAttempt): number {
  const t = Date.parse(a.created_at ?? a.started_at ?? '')
  return Number.isFinite(t) ? t : 0
}

export function isAttemptMerged(a: TruthAttempt): boolean {
  // What the report got: its own PR merged, or a batch PR shipped its change (shipped_at).
  return Boolean(a.merged_at) || Boolean(a.shipped_at) || a.pr_state === 'merged'
}

function parseMs(iso: string | null | undefined): number {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) ? t : NaN
}

/**
 * A merged or shipped attempt whose fix no longer stands: it regressed, or the report was reopened
 * after it shipped (or, with no reopen time, the report reads `reopened` now). One rule for the
 * bug state, the fix counts, the dispatch guard and the reporter's view.
 */
export function isFixUndone(a: TruthAttempt, report: Pick<TruthReport, 'status' | 'reopened_at'> | null | undefined): boolean {
  if (a.regressed_at) return true
  const reopenedAt = parseMs(report?.reopened_at)
  if (Number.isFinite(reopenedAt)) {
    const shipped = parseMs(a.shipped_at ?? a.merged_at)
    const at = Number.isFinite(shipped) ? shipped : ts(a)
    return at <= reopenedAt
  }
  return (report?.status ?? '').toLowerCase() === 'reopened'
}

/** Merged or shipped, and still the report's fix (not undone by a reopen or a regression). */
export function isAttemptCurrentFix(a: TruthAttempt, report: Pick<TruthReport, 'status' | 'reopened_at'> | null | undefined): boolean {
  return isAttemptMerged(a) && !isFixUndone(a, report)
}

/** The newest shipped fix a reopen or regression undid; null when none (or a current fix exists). */
export function undoneFixOf(attempts: readonly TruthAttempt[], report: Pick<TruthReport, 'status' | 'reopened_at'> | null | undefined): UndoneFix | null {
  const sorted = [...attempts].sort((a, b) => ts(b) - ts(a))
  if (sorted.some((a) => isAttemptCurrentFix(a, report))) return null
  const undone = sorted.find((a) => isAttemptMerged(a) && isFixUndone(a, report))
  if (!undone) return null
  return {
    prNumber: undone.merged_via_pr_number ?? undone.pr_number ?? null,
    shippedAt: undone.shipped_at ?? undone.merged_at ?? null,
    reopenedAt: report?.reopened_at ?? undone.regressed_at ?? null,
  }
}

function isAttemptLive(a: TruthAttempt): boolean {
  return LIVE_ATTEMPT_STATUSES.has((a.status ?? '').toLowerCase())
}

function isAttemptPrOpen(a: TruthAttempt): boolean {
  if (!a.pr_url || isAttemptMerged(a) || isFixCountedFailed(a)) return false
  if (a.pr_state === 'open' || a.pr_state === 'draft') return true
  // PR state not read yet: a completed attempt with a PR is waiting on review.
  return a.pr_state == null && (a.status ?? '').toLowerCase() === 'completed'
}

/**
 * Which provider's key a failure blames, read from the error text first
 * (fix-worker files a 401 embedding failure under `no_relevant_code`), then
 * from the category. Null when the failure is not about a credential.
 */
export function credentialFailureProvider(
  error: string | null | undefined,
  category?: string | null,
): CredentialProvider | null {
  const m = (error ?? '').toLowerCase()
  const authWords =
    /\b401\b|\b403\b|incorrect api key|invalid api key|invalid x-api-key|authentication_error|unauthorized|api key (?:not set|missing|vault lookup failed)|requires an? \w+ api key/
  if (m) {
    if (m.includes('openai') && authWords.test(m)) return 'openai'
    if ((m.includes('anthropic') || m.includes('claude')) && authWords.test(m)) return 'anthropic'
    if (m.includes('cursor') && (authWords.test(m) || m.includes('cursor_api_key_ref not set'))) return 'cursor'
    if (m.includes('github') && /\b401\b|bad credentials/.test(m)) return 'github'
  }
  if (category === 'claude_api_error' && /key/.test(m)) return 'anthropic'
  return null
}

/**
 * Derive one report's fix state from its report row and ALL of its attempts.
 * `healthyKeyProviders` lists the providers with a working key on file now
 * (byok_keys active + test_status ok); a provider absent from
 * `checkedKeyProviders` is "not checked yet", never assumed healthy.
 */
export function deriveReportFixTruth(input: {
  reportId: string
  report: TruthReport | null | undefined
  attempts: TruthAttempt[]
  healthyKeyProviders?: ReadonlySet<string>
  checkedKeyProviders?: ReadonlySet<string>
}): ReportFixTruth {
  const attempts = [...input.attempts].sort((a, b) => ts(b) - ts(a))
  const latest = attempts[0] ?? null
  const status = (input.report?.status ?? '').toLowerCase()
  // A fix the report's reopen (or a regression) undid is history, whatever the status says now.
  const merged = attempts.find((a) => isAttemptCurrentFix(a, input.report)) ?? null
  const undoneFix = merged ? null : undoneFixOf(attempts, input.report)
  const base = {
    reportId: input.reportId,
    latestAttemptId: latest?.id ?? null,
    // The PR that shipped it: a batch it was folded into, else its own (F1).
    mergedPrNumber: merged?.merged_via_pr_number ?? merged?.pr_number ?? null,
    fixed: FIXED_REPORT_STATUSES.has(status) || merged != null,
    retryable: false,
    credential: null,
    failureBucket: null,
    ...(undoneFix ? { undoneFix } : {}),
  }

  if (RESOLVED_REPORT_STATUSES.has(status) || merged) return { ...base, state: 'resolved' }
  if (attempts.some(isAttemptLive)) return { ...base, state: 'in_flight' }
  if (attempts.some(isAttemptPrOpen)) return { ...base, state: 'pr_open' }
  if (!latest || !isFixCountedFailed(latest)) return { ...base, state: 'none' }

  const provider = credentialFailureProvider(latest.error, latest.failure_category)
  let credential: CredentialBlock | null = null
  if (provider) {
    const checked = input.checkedKeyProviders?.has(provider) ?? false
    credential = {
      provider,
      keyHealthy: input.healthyKeyProviders?.has(provider) ? true : checked ? false : null,
    }
  }
  // A rejected key is cleared by a working key, not by retrying the same
  // run. Any other hard failure (status = failed) can be retried, except an
  // agent's own verdict (it read the code and said it needs a person, was
  // fixed already, is in another repo, or is not code): the same run gives
  // the same answer, so a retry only spends credits. Skipped runs, closed
  // PRs and red CI need a person to decide first.
  //
  // A run the agent's account refused for lack of credits (2026-11-07: 274
  // local runs, "You're out of usage") gets its own bucket, so the console
  // names it. It stays retryable here: whether a retry can work depends on
  // whether the credits are back now, which the console reads live
  // (GET /v1/admin/work/stats `agentCredits`) and hides Retry while they are not.
  const latestStatus = (latest.status ?? '').toLowerCase()
  const agentVerdict = AGENT_VERDICT_CATEGORIES.has((latest.failure_category ?? '').toLowerCase())
  const outOfUsage = !credential && !agentVerdict && isAgentOutOfUsageError(latest.error)
  const retryable = credential ? credential.keyHealthy === true : latestStatus === 'failed' && !agentVerdict

  return {
    ...base,
    state: 'failed',
    retryable,
    credential,
    failureBucket: credential
      ? `${credential.provider}_key_rejected`
      : outOfUsage
        ? AGENT_OUT_OF_USAGE_BUCKET
        : fixFailureBucket(latest),
  }
}

/** Group attempts by report and derive every report's truth. */
export function deriveReportFixTruths(input: {
  attempts: TruthAttempt[]
  reportsById: ReadonlyMap<string, TruthReport>
  healthyKeyProviders?: ReadonlySet<string>
  checkedKeyProviders?: ReadonlySet<string>
}): Map<string, ReportFixTruth> {
  const byReport = new Map<string, TruthAttempt[]>()
  for (const a of input.attempts) {
    const list = byReport.get(a.report_id)
    if (list) list.push(a)
    else byReport.set(a.report_id, [a])
  }
  const out = new Map<string, ReportFixTruth>()
  for (const [reportId, attempts] of byReport) {
    out.set(
      reportId,
      deriveReportFixTruth({
        reportId,
        report: input.reportsById.get(reportId),
        attempts,
        healthyKeyProviders: input.healthyKeyProviders,
        checkedKeyProviders: input.checkedKeyProviders,
      }),
    )
  }
  return out
}

export interface FixTruthSummary {
  /** Reports with at least one attempt. */
  reports: number
  /** Unfixed reports whose latest attempt failed, was skipped, or whose PR closed / went red. */
  failed: number
  /** Subset of `failed` that a retry can clear right now. */
  retryable: number
  /** Unfixed reports with a PR waiting on review or merge. */
  prOpen: number
  /** Unfixed reports with a fix running now. */
  inFlight: number
  /** Reports fixed (merged PR or a fixed status). */
  fixed: number
  /** Failed reports by cause, most common first. */
  failureBreakdown: Array<{ category: string; count: number }>
}

/**
 * Drafted and merged fixes for one product area (a report's `component`).
 *
 * Drafted is a report in that area whose current state is an open or draft
 * PR. Merged is a report in that area with a merged PR. Failed and in-flight
 * attempts are not drafted: counting every project attempt made the reports
 * banner say "N more drafted" for the inbox's report total.
 */
export function countFixesForArea(
  component: string,
  rows: ReadonlyArray<{
    component?: string | null
    state: ReportFixState
    mergedPrNumber: number | null
  }>,
): { drafted: number; merged: number } {
  const want = component.trim()
  let drafted = 0
  let merged = 0
  if (!want) return { drafted, merged }
  for (const row of rows) {
    if ((row.component ?? '').trim() !== want) continue
    if (row.mergedPrNumber != null) merged += 1
    else if (row.state === 'pr_open') drafted += 1
  }
  return { drafted, merged }
}

export function summarizeFixTruths(truths: Iterable<ReportFixTruth>): FixTruthSummary {
  const s: FixTruthSummary = {
    reports: 0,
    failed: 0,
    retryable: 0,
    prOpen: 0,
    inFlight: 0,
    fixed: 0,
    failureBreakdown: [],
  }
  const buckets = new Map<string, number>()
  for (const t of truths) {
    s.reports += 1
    if (t.fixed) s.fixed += 1
    if (t.state === 'in_flight') s.inFlight += 1
    else if (t.state === 'pr_open') s.prOpen += 1
    else if (t.state === 'failed') {
      s.failed += 1
      if (t.retryable) s.retryable += 1
      const key = t.failureBucket ?? 'unknown'
      buckets.set(key, (buckets.get(key) ?? 0) + 1)
    }
  }
  s.failureBreakdown = [...buckets.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count)
  return s
}

export interface DispatchResolvedBlock {
  code: 'ALREADY_FIXED' | 'REPORT_DISMISSED'
  message: string
}

/**
 * Refuse to dispatch a fix for a report that is already fixed or dismissed.
 * Re-dispatching spends LLM budget and opens a second PR for a bug a merged
 * PR already closed. A reopened report may be dispatched again.
 */
export function fixDispatchResolvedBlock(
  report: TruthReport,
  attempts: TruthAttempt[],
): DispatchResolvedBlock | null {
  const status = (report.status ?? '').toLowerCase()
  if (status === 'reopened') return null
  if (status === 'dismissed') {
    return {
      code: 'REPORT_DISMISSED',
      message: 'This report was dismissed — reopen it to dispatch a fix.',
    }
  }
  // A fix a reopen undid does not block a new one (156e1414: reopened, then `classified`).
  const merged = [...attempts].sort((a, b) => ts(b) - ts(a)).find((a) => isAttemptCurrentFix(a, report))
  if (merged || FIXED_REPORT_STATUSES.has(status)) {
    const shippedBy = merged?.merged_via_pr_number ?? merged?.pr_number
    const by = shippedBy != null ? `by PR #${shippedBy}` : ''
    return {
      code: 'ALREADY_FIXED',
      message: `Already fixed${by ? ` ${by}` : ''} — reopen the report to dispatch again.`,
    }
  }
  return null
}
