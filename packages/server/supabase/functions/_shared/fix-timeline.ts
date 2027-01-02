/**
 * FILE: packages/server/supabase/functions/_shared/fix-timeline.ts
 * PURPOSE: Build the per-attempt event list behind GET /v1/admin/fixes/:id/timeline
 *          (the console's FixGitGraph).
 *
 * REGRESSION HISTORY (2026-10-02, report 469f6962): the synthesised stream
 * pushed both "Worker started" (dispatch job) and "Agent started" (attempt),
 * which the graph labels identically, so "Agent started" showed twice; and
 * the dispatch row stayed `pending` forever, so a finished fix still read
 * "Dispatched · status: pending".
 *
 * Pure (only the pure ci-infra.ts, no env) so vitest and the permission-less
 * Deno CI run can import it directly.
 */

import { describeCiInfra, readFixCiInfra } from './ci-infra.ts'
import type { MergeOverride } from './merge-override.ts'

export type FixTimelineKind =
  | 'dispatched'
  | 'started'
  | 'branch'
  | 'commit'
  | 'pr_opened'
  | 'ci_started'
  | 'ci_resolved'
  | 'pr_state_changed'
  /** The independent AI review of a cloud agent's PR (ADR 0030). */
  | 'reviewed'
  /** A review follow-up: a new Cursor agent sent to the PR with the AI review findings (ADR 0032). */
  | 'followup'
  /** Verified fixes (ADR 0035): every gate passed, merged on proof, a regression after a merge, a revert PR opened. */
  | 'verified'
  | 'auto_merged'
  | 'regressed'
  | 'revert_opened'
  | 'completed'
  | 'failed'

export type FixTimelineStatus = 'ok' | 'fail' | 'pending'

export interface FixTimelineEvent {
  kind: FixTimelineKind
  at: string
  label: string
  detail?: string | null
  status?: FixTimelineStatus | null
}

export interface TimelineDispatchRow {
  status: string
  created_at: string
  started_at: string | null
  finished_at: string | null
  error?: string | null
}

export interface TimelineFixRow {
  status: string
  created_at: string
  started_at: string | null
  completed_at: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
  pr_state?: string | null
  merged_at?: string | null
  files_changed: string[] | null
  lines_changed: number | null
  llm_model: string | null
  check_run_status: string | null
  check_run_conclusion: string | null
  check_run_updated_at: string | null
  /** CI verdict for the PR head (Plan 022). An infra stop is not a code failure. */
  ci_infra?: unknown
  error: string | null
}

const TERMINAL_FIX = new Set(['completed', 'failed', 'merged'])

/**
 * A GitHub check conclusion as a timeline status. Skipped and neutral
 * finished without failing (GitHub counts them as passing a required check);
 * storing them as `fail` made the graph's accessible label say "status: fail"
 * beside a visible "CI skipped" (report ea4e16cd).
 */
export function ciConclusionStatus(conclusion: string | null | undefined): FixTimelineStatus {
  const c = (conclusion ?? '').toLowerCase()
  if (c === 'success' || c === 'skipped' || c === 'neutral') return 'ok'
  if (c === 'failure' || c === 'cancelled' || c === 'timed_out' || c === 'startup_failure') return 'fail'
  return 'pending'
}

/**
 * The timeline event for one check state. Synthesis, the repo activity route
 * and the check_run webhook all use it, so a conclusion such as
 * `action_required` (still waiting on a person) is `ci_started` / pending on
 * every path instead of `ci_resolved` / fail on some.
 */
export function ciCheckEvent(
  conclusion: string | null | undefined,
  runStatus?: string | null,
): { kind: 'ci_started' | 'ci_resolved'; status: FixTimelineStatus; label: string } {
  const c = (conclusion ?? '').toLowerCase()
  const status = ciConclusionStatus(c)
  const label = c
    ? `CI ${c.replace(/_/g, ' ')}`
    : `CI ${runStatus ? runStatus.toLowerCase().replace(/_/g, ' ') : 'running'}`
  return { kind: status === 'pending' ? 'ci_started' : 'ci_resolved', status, label }
}

/** A dispatch is only "pending" until a worker picks it up. */
export function dispatchEventStatus(
  dispatch: TimelineDispatchRow,
  fix: Pick<TimelineFixRow, 'status'> | null,
): FixTimelineStatus {
  if (dispatch.status === 'failed' && !fix) return 'fail'
  if (dispatch.started_at || dispatch.finished_at || fix) return 'ok'
  return 'pending'
}

/**
 * The timeline for a dispatch job whose fix_attempt row does not exist yet
 * (`dispatch_fix` hands out the job id; the worker creates the attempt
 * seconds later). It used to know only `failed` and "queued", so a job the
 * worker had already picked up still read "worker not started yet", and a
 * cancelled or skipped job read as pending forever.
 */
export function pendingDispatchEvents(job: TimelineDispatchRow): FixTimelineEvent[] {
  const detail = job.error ?? undefined
  switch (job.status) {
    case 'queued':
      return [{ kind: 'dispatched', at: job.created_at, label: 'Fix queued: the worker has not started yet', status: 'pending' }]
    case 'running':
      return [
        { kind: 'dispatched', at: job.created_at, label: 'Fix requested', status: 'ok' },
        {
          kind: 'started',
          at: job.started_at ?? job.created_at,
          label: 'Worker started — fix attempt not created yet',
          status: 'pending',
        },
      ]
    case 'failed':
      return [{ kind: 'dispatched', at: job.created_at, label: 'The fix did not start', detail, status: 'fail' }]
    case 'cancelled':
      return [{ kind: 'dispatched', at: job.created_at, label: 'Fix cancelled', detail, status: 'fail' }]
    case 'skipped':
    case 'skipped_no_sandbox':
      return [{ kind: 'dispatched', at: job.created_at, label: 'Fix skipped: no attempt was made', detail, status: 'ok' }]
    case 'completed':
    case 'completed_no_pr':
      return [{ kind: 'dispatched', at: job.created_at, label: 'Fix finished without an attempt', detail, status: 'ok' }]
    default:
      return [{ kind: 'dispatched', at: job.created_at, label: `Fix ${job.status}`, detail, status: 'pending' }]
  }
}

/**
 * The "how we got here" head of every timeline: one dispatch event and at
 * most ONE start event. The attempt's own start (with the model) wins over
 * the job's worker start because it is the more specific of the two.
 */
export function leadingFixEvents(
  dispatch: TimelineDispatchRow | null,
  fix: TimelineFixRow,
): FixTimelineEvent[] {
  const out: FixTimelineEvent[] = []
  if (dispatch) {
    out.push({
      kind: 'dispatched',
      at: dispatch.created_at,
      label: 'Fix requested',
      status: dispatchEventStatus(dispatch, fix),
    })
  } else if (fix.created_at) {
    out.push({ kind: 'dispatched', at: fix.created_at, label: 'Fix attempt created', status: 'ok' })
  }

  const startedAt = fix.started_at ?? dispatch?.started_at ?? null
  if (startedAt) {
    out.push({
      kind: 'started',
      at: startedAt,
      label: 'Agent started',
      detail: fix.llm_model,
      status: TERMINAL_FIX.has(fix.status) ? 'ok' : 'pending',
    })
  }
  return out
}

/** Fallback stream for attempts with no webhook-written `fix_events` rows. */
export function synthesizeFixTimeline(
  dispatch: TimelineDispatchRow | null,
  fix: TimelineFixRow,
  now: () => string = () => new Date().toISOString(),
): FixTimelineEvent[] {
  const events = leadingFixEvents(dispatch, fix)

  if (fix.branch) {
    events.push({
      kind: 'branch',
      at: fix.started_at ?? fix.created_at,
      label: 'Branch created',
      detail: fix.branch,
      status: 'ok',
    })
  }
  if (fix.commit_sha) {
    events.push({
      kind: 'commit',
      at: fix.completed_at ?? fix.started_at ?? fix.created_at,
      label: `Commit ${fix.commit_sha.slice(0, 7)}`,
      detail: `${fix.files_changed?.length ?? 0} files · ${fix.lines_changed ?? 0} lines`,
      status: 'ok',
    })
  }
  if (fix.pr_url) {
    events.push({
      kind: 'pr_opened',
      at: fix.completed_at ?? fix.started_at ?? fix.created_at,
      label: `PR opened${fix.pr_number ? ` #${fix.pr_number}` : ''}`,
      detail: fix.pr_url,
      status: 'ok',
    })
  }
  const infraEvent = ciInfraEvent(fix)
  if (infraEvent) {
    events.push(infraEvent)
  } else if (fix.check_run_status || fix.check_run_conclusion) {
    events.push({
      ...ciCheckEvent(fix.check_run_conclusion, fix.check_run_status),
      at: fix.check_run_updated_at ?? fix.completed_at ?? fix.started_at ?? fix.created_at,
    })
  }
  if (fix.status === 'completed') {
    events.push({
      kind: 'completed',
      at: fix.completed_at ?? now(),
      label: 'Fix completed',
      status: 'ok',
    })
  } else if (fix.status === 'failed') {
    events.push({
      kind: 'failed',
      at: fix.completed_at ?? now(),
      label: 'Fix failed',
      detail: fix.error,
      status: 'fail',
    })
  }
  if (fix.merged_at || fix.pr_state === 'merged') {
    events.push({
      kind: 'pr_state_changed',
      at: fix.merged_at ?? fix.check_run_updated_at ?? fix.completed_at ?? now(),
      label: 'PR merged',
      status: 'ok',
    })
  } else if (fix.pr_state === 'closed') {
    events.push({
      kind: 'pr_state_changed',
      at: fix.check_run_updated_at ?? fix.completed_at ?? now(),
      label: 'PR closed without merge',
      status: 'fail',
    })
  }

  return sortTimeline(events)
}

/**
 * Webhook-backed stream: the stored rows verbatim, with any stage they lack
 * filled from the attempt's columns. A stored row of a kind always wins, so
 * nothing appears twice; and an attempt whose only stored row is a late
 * "PR closed" (written by ci-sync) still shows its branch, commit and PR.
 */
export function mergeStoredFixTimeline(
  dispatch: TimelineDispatchRow | null,
  fix: TimelineFixRow,
  stored: FixTimelineEvent[],
  now: () => string = () => new Date().toISOString(),
): FixTimelineEvent[] {
  // The check_run webhook stored "CI cancelled" (fail) before Mushi knew the
  // runner died; the attempt's ci_infra verdict corrects it.
  // Older rows stored "CI skipped" / "CI neutral" as fail.
  const infra = ciInfraEvent(fix)
  const corrected = stored.map((e) => {
    if (e.kind !== 'ci_resolved' || e.status !== 'fail') return e
    if (infra && /\b(?:cancel|fail)/i.test(e.label)) {
      return { ...e, label: infra.label, detail: infra.detail ?? e.detail, status: infra.status }
    }
    const conclusion = /^CI (\w+)$/.exec(e.label)?.[1]
    return conclusion && ciConclusionStatus(conclusion) === 'ok' ? { ...e, status: 'ok' as const } : e
  })
  const storedKinds = new Set(corrected.map((e) => e.kind))
  const fill = synthesizeFixTimeline(dispatch, fix, now).filter((e) => !storedKinds.has(e.kind))
  return sortTimeline([...fill, ...corrected])
}

/**
 * The CI event for an attempt whose tests stopped on the machine (Plan 022):
 * "Tests did not run — runner lost on X", pending (the fix is untested, not
 * failed). Null when the attempt has no infra verdict.
 */
function ciInfraEvent(fix: TimelineFixRow): FixTimelineEvent | null {
  const ci = readFixCiInfra(fix.ci_infra)
  if (!ci?.infra) return null
  const waiting = ci.kind === 'waiting_for_runner'
  return {
    kind: waiting ? 'ci_started' : 'ci_resolved',
    at: ci.at || fix.check_run_updated_at || fix.completed_at || fix.started_at || fix.created_at,
    label: waiting ? 'Waiting for a test machine' : `Tests did not run — ${describeCiInfra(ci)}`,
    detail: ci.detail,
    status: 'pending',
  }
}

/** The merge event says what it went past, who did it and why. Added when the stored rows have no merge. */
export function withMergeOverride(events: FixTimelineEvent[], override: MergeOverride | null): FixTimelineEvent[] {
  if (!override) return events
  const detail = override.reason ?? 'No reason was stored.'
  const i = events.findIndex((e) => e.kind === 'pr_state_changed' && /^PR merged/.test(e.label))
  if (i < 0) return sortTimeline([...events, { kind: 'pr_state_changed', at: override.at, label: override.said, detail, status: 'ok' }])
  return events.map((e, n) => (n === i ? { ...e, label: override.said, detail } : e))
}

function sortTimeline(events: FixTimelineEvent[]): FixTimelineEvent[] {
  return events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
}
