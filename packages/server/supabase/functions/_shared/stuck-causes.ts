/**
 * FILE: packages/server/supabase/functions/_shared/stuck-causes.ts
 * PURPOSE: Why an open bug with no fix in flight is still waiting, from its
 *          own fix history (console /pipeline, "What's stuck").
 *
 * REGRESSION (live walk 2026-12-01): every app's Pipeline read "Stuck 506,
 * 350 over 30 days" and almost all of it was one group, "diagnosed over 3
 * days ago, no fix started", with no button. Measured on the live data:
 *   - 180 of those reports HAD fixes: "Decide for me" closed 3 PRs each
 *     (merge-queue/auto-decide.ts close_park) and handed the report back;
 *   - 45 had a run that stopped for a reason outside the code (the coding
 *     agent's account out of usage, a check in the app's own repo stopping
 *     the commit, the machine) and nothing ever ran them again;
 *   - only about 20 were never tried.
 * Each cause now has its own group, its own words and the one action that
 * clears it.
 *
 * Pure (no Deno globals, no npm: specifiers): vitest imports it directly.
 */

import { isAgentOutOfUsageError } from './agent-out-of-usage.ts'
import { MAX_PR_ATTEMPTS_PER_REPORT } from './auto-decide.ts'
import { isEndUserReport, reporterInputOf } from './close-notice.ts'
import { isAttemptCurrentFix, type TruthAttempt, type TruthReport } from './fix-report-truth.ts'
import { hookCheckNames, isHookFailure } from './repo-hook-check.ts'
import { countFixAttempts, fixBudgetSpent } from './report-auto-budget.ts'
import { isFeatureRequest } from './report-category.ts'

// The hook regex and its check-name parser live in repo-hook-check.ts (one copy, ADR 0131 N3/N4).
export { hookCheckNames }

/** The agent's own no-PR verdicts (fix-report-truth.ts AGENT_VERDICT_CATEGORIES). */
const VERDICTS: ReadonlySet<string> = new Set(['needs_human', 'already_fixed', 'not_actionable', 'wrong_repo'])

/** A report's newest fix attempt, any age, and how many fix PRs it has had. */
export interface ReportHistory {
  prs: number
  /** One of its fixes shipped and still stands (fix-report-truth.ts, the rule the Bugs page's status uses). */
  fixed?: boolean
  /** Tries since the bug last came back, as the automatic limit counts them (report-auto-budget.ts). */
  tries?: number
  /** When the newest try's pull request was closed, where that is stored. */
  closed_at?: string | null
  newest: {
    id: string
    status: string
    pr_url: string | null
    pr_state: string | null
    merged_at: string | null
    failure_category?: string | null
    error: string | null
    created_at: string
    completed_at: string | null
  }
}

/**
 * One report's history from all its fix attempts; undefined when it had none. `fixed` reads every
 * attempt, not only the newest: a fix may ship in another pull request while its own is closed, and a
 * later try may be closed because it was no longer needed.
 */
export function reportHistoryOf(
  attempts: readonly TruthAttempt[],
  report: Pick<TruthReport, 'status' | 'reopened_at'> | null | undefined,
): ReportHistory | undefined {
  const started = (a: TruthAttempt) => a.created_at ?? ''
  let a = attempts[0]
  if (!a) return undefined
  for (const x of attempts) if (started(x) > started(a)) a = x
  return {
    prs: attempts.filter((x) => x.pr_url).length,
    fixed: attempts.some((x) => isAttemptCurrentFix(x, report)),
    tries: countFixAttempts(attempts, report?.reopened_at),
    closed_at: a.auto_decide_checked_at ?? null,
    newest: {
      id: a.id,
      status: a.status ?? '',
      pr_url: a.pr_url ?? null,
      pr_state: a.pr_state ?? null,
      merged_at: a.merged_at ?? null,
      failure_category: a.failure_category ?? null,
      error: a.error ? a.error.slice(0, 600) : null,
      created_at: started(a),
      completed_at: a.completed_at ?? null,
    },
  }
}

export type WaitingCause =
  /** No fix was ever tried. */
  | 'never_tried'
  /** Mushi opened MAX_PR_ATTEMPTS_PER_REPORT PRs, closed each one and stopped. */
  | 'parked'
  /** Its fix PR was closed without merging and no new fix started. */
  | 'pr_closed'
  /** A check in the app's own repo (a git hook) stopped the agent's commit or push. */
  | 'repo_check'
  /** The coding agent's account was out of usage. */
  | 'agent_usage'
  /** The run stopped on the machine before it finished (reaped, timeout, killed, disk). */
  | 'run_stopped'
  /** The agent's own answer (it decided, it did not fail). */
  | 'verdict'
  /** Any other failed run, nothing retried it. */
  | 'run_failed'
  /** Merged, shipped in another pull request, or still running: not waiting at all (the caller skips it). */
  | 'none'

const REAPED_RE = /^Reaped:/i
const STOPPED_RE = /timed out|SIGTERM|SIGKILL|stopped by|index file open failed|Input\/output error|mushi work infra:|could not run/i

/** Why a report with no fix in flight is waiting, from its newest attempt. */
export function waitingCause(h: ReportHistory | null | undefined): WaitingCause {
  if (!h) return 'never_tried'
  if (h.fixed) return 'none'
  const a = h.newest
  if (a.merged_at || a.pr_state === 'merged') return 'none'
  if (a.pr_state === 'open' || a.pr_state === 'draft') return 'none'
  if (a.status === 'running' || a.status === 'pending' || a.status === 'queued') return 'none'
  if (a.pr_url && a.pr_state === 'closed') return h.prs >= MAX_PR_ATTEMPTS_PER_REPORT ? 'parked' : 'pr_closed'
  if (a.status !== 'failed') return a.pr_url ? 'pr_closed' : 'run_failed'
  if (VERDICTS.has((a.failure_category ?? '').toLowerCase())) return 'verdict'
  const err = a.error ?? ''
  if (isAgentOutOfUsageError(err)) return 'agent_usage'
  if (isHookFailure(err)) return 'repo_check'
  if (REAPED_RE.test(err) || STOPPED_RE.test(err)) return 'run_stopped'
  return 'run_failed'
}

/** When the report last moved: its newest attempt's end (or start). */
function lastProgressAt(h: ReportHistory): string {
  return h.newest.completed_at ?? h.newest.created_at
}

/** A closed fix gets this long for a new try: nine of ten new tries started within five days, half within eight hours (60 days to 2027-01-01). */
const RETRY_WAIT_MS = 3 * 86_400_000

/**
 * Mushi Mushi has stopped trying on this bug, so the next step is a person's ("Needs you", fix-queue.ts):
 * its newest fix was closed, and its automatic tries are used up or no new one started in RETRY_WAIT_MS.
 * Not while it waits in a worker's queue, and not when it came back after that try: nobody has tried it since.
 */
export function stoppedTrying(h: ReportHistory | null | undefined, opts: { now: Date; reopenedAt?: string | null; queued?: boolean }): boolean {
  const cause = waitingCause(h)
  if (!h || opts.queued || (cause !== 'parked' && cause !== 'pr_closed')) return false
  const closedAt = Math.max(Date.parse(lastProgressAt(h)), Date.parse(h.closed_at ?? '') || 0)
  if (opts.reopenedAt && Date.parse(opts.reopenedAt) > closedAt) return false
  return fixBudgetSpent(h.tries ?? 0) || opts.now.getTime() - closedAt >= RETRY_WAIT_MS
}

// ── Expiry ──────────────────────────────────────────────────────────────────

/** Days with no fix activity after which waiting work may be set aside. */
export const STALE_EXPIRE_DAYS = 30
/** The close reason an expiry stores (reports_closed_reason_check); "Undo" puts it back. */
export const EXPIRED_CLOSED_REASON = 'expired_no_progress'
/** Causes Mushi itself gave up on: these expire on their own after STALE_EXPIRE_DAYS (merge-queue tick). */
const AUTO_EXPIRE_CAUSES: ReadonlySet<WaitingCause> = new Set(['parked', 'pr_closed'])
/** Causes a person may expire by hand ("Expire them"). A verdict waits for a decision; it is closed, not expired. */
const EXPIRABLE_CAUSES: ReadonlySet<WaitingCause> = new Set(['parked', 'pr_closed', 'repo_check', 'agent_usage', 'run_stopped', 'run_failed', 'never_tried'])
/** Open statuses an expiry may move from (WAITING_FOR_FIX in pipeline-view). */
export const EXPIRABLE_STATUSES: readonly string[] = ['classified', 'triaged', 'grouped', 'reopened']

/** What custom_metadata.expired holds, so Undo restores the status it had. */
export interface ExpiredMeta {
  at: string
  from_status: string
  cause: WaitingCause
  /** 'auto' for the merge-queue tick, else the user id. */
  by: string
}

/**
 * True when the report saw no fix activity for STALE_EXPIRE_DAYS.
 * @internal Exported for unit tests only.
 */
export function isStale(h: ReportHistory | null | undefined, reportCreatedAt: string, now: Date, ...movedAt: ReadonlyArray<string | null | undefined>): boolean {
  // A reopen is progress, and so is taking a closed report back: it is new work, however old its last fix
  // attempt (live 2026-12-19: three reports reopened after a code review were set aside 29 minutes later).
  const times = [h ? lastProgressAt(h) : reportCreatedAt, ...movedAt].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite)
  if (times.length === 0) return false
  return now.getTime() - Math.max(...times) >= STALE_EXPIRE_DAYS * 86_400_000
}

/**
 * `custom_metadata` with the time a closed report was taken back (any move out of `dismissed`), for
 * isStale; undefined for any other change. Not `reopened_at`: that starts a new automatic-fix budget
 * (report-auto-budget.ts) and says that a fix did not hold (attention-rank.ts, model-router-harm.ts).
 */
export function withTakenBack(meta: unknown, before: string | null | undefined, after: unknown, now: Date): Record<string, unknown> | undefined {
  if (before !== 'dismissed' || typeof after !== 'string' || after === 'dismissed') return undefined
  const base = meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {}
  return { ...base, taken_back_at: now.toISOString() }
}

/** A report row an expiry or its Undo reads. */
export interface ExpiryReportRow {
  id: string
  project_id: string
  status: string
  created_at: string
  /** When it was last reopened; a reopen counts as progress (isStale). */
  reopened_at?: string | null
  closed_reason?: string | null
  /** What the reporter called it; an idea is never expired (planExpiry). */
  user_category?: string | null
  user_intent?: string | null
  /** Who wrote it: a person's report is never expired (planExpiry). */
  reporter_kind?: string | null
  source?: string | null
  custom_metadata?: Record<string, unknown> | null
}

/** Why an expiry leaves a report alone that an end user wrote; the console shows it on the row. */
export const PERSON_WROTE_IT = 'A person wrote this: answer it, or close it with a reason.'

export type ExpiryPlan = {
  expire: Array<{ id: string; projectId: string; fromStatus: string; meta: Record<string, unknown> }>
  refused: Array<{ id: string; message: string }>
}

/**
 * Which reports an expiry may set aside, and why not for the rest. `auto`:
 * the merge-queue tick, which only takes what Mushi itself gave up on and
 * only after STALE_EXPIRE_DAYS without a fix run; a person may expire any
 * waiting cause but a verdict (that one is closed, with its reason).
 *
 * An idea is never expired, on its own or by hand: someone asked for it, and "we couldn't get to
 * it" is no answer (five end users got exactly that by 2026-12-22). A person says yes or no.
 *
 * Neither is anything else an end user wrote (2026-12-30): the one who wrote deserves work or an
 * answer, and one press had closed theirs along with our own checks' reports. close-notice.ts says
 * who counts as an end user.
 */
export function planExpiry(
  rows: readonly ExpiryReportRow[],
  history: ReadonlyMap<string, ReportHistory>,
  opts: { now: Date; by: string; auto: boolean; queued?: ReadonlySet<string> },
): ExpiryPlan {
  const out: ExpiryPlan = { expire: [], refused: [] }
  for (const r of rows) {
    if (!EXPIRABLE_STATUSES.includes(r.status)) {
      out.refused.push({ id: r.id, message: 'It is not waiting for a fix any more.' })
      continue
    }
    if (isFeatureRequest(r)) {
      out.refused.push({ id: r.id, message: 'It is an idea: say yes with a fix, or close it with a reason.' })
      continue
    }
    if (isEndUserReport(reporterInputOf(r))) {
      out.refused.push({ id: r.id, message: PERSON_WROTE_IT })
      continue
    }
    if (opts.queued?.has(r.id)) {
      out.refused.push({ id: r.id, message: 'It is in a worker lane, waiting to be fixed.' })
      continue
    }
    const h = history.get(r.id)
    const cause = waitingCause(h)
    if (cause === 'none') {
      out.refused.push({ id: r.id, message: 'A fix is in flight or merged.' })
      continue
    }
    if (!(opts.auto ? AUTO_EXPIRE_CAUSES : EXPIRABLE_CAUSES).has(cause)) {
      out.refused.push({ id: r.id, message: cause === 'verdict' ? 'The coding agent answered this one: close it with that answer instead.' : 'Only work Mushi Mushi gave up on expires on its own.' })
      continue
    }
    const takenBack = r.custom_metadata?.taken_back_at
    if (opts.auto && !isStale(h, r.created_at, opts.now, r.reopened_at, typeof takenBack === 'string' ? takenBack : null)) {
      out.refused.push({ id: r.id, message: `It moved in the last ${STALE_EXPIRE_DAYS} days.` })
      continue
    }
    const expired: ExpiredMeta = { at: opts.now.toISOString(), from_status: r.status, cause, by: opts.by }
    out.expire.push({ id: r.id, projectId: r.project_id, fromStatus: r.status, meta: { ...(r.custom_metadata ?? {}), expired } })
  }
  return out
}

/** The status an Undo restores, or why it cannot: only a report an expiry set aside, still set aside. */
export function unexpireTarget(r: ExpiryReportRow, now: Date): { ok: true; status: string; meta: Record<string, unknown> } | { ok: false; message: string } {
  if (r.status !== 'dismissed' || r.closed_reason !== EXPIRED_CLOSED_REASON) return { ok: false, message: 'It is not set aside any more.' }
  const meta = withTakenBack(r.custom_metadata, r.status, 'triaged', now)!
  const e = meta.expired as Partial<ExpiredMeta> | undefined
  const status = typeof e?.from_status === 'string' && EXPIRABLE_STATUSES.includes(e.from_status) ? e.from_status : 'classified'
  delete meta.expired
  meta.expired_undone = { at: typeof e?.at === 'string' ? e.at : null, cause: e?.cause ?? null }
  return { ok: true, status, meta }
}
