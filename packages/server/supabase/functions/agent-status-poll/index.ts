// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * agent-status-poll — Supabase Edge Function (verify_jwt = false, internal)
 *
 * Cron poller for CLOUD coding agents (cursor_cloud / github_cloud_agent).
 * Cursor v1 has no webhook yet and GitHub Agent Tasks never will, so every
 * `fix_attempts` row the fix-worker handed to a vendor is polled here until
 * it ends:
 *
 *   - candidates: agent ∈ DISPATCHABLE_CLOUD_AGENTS, status still open,
 *     started ≥ 2 min ago (the fix-worker's own bookkeeping and a v0 webhook
 *     get first shot) and < 24 h ago; 20 per tick, oldest first. An open
 *     attempt may already hold a pr_url: the agent opened its PR while still
 *     working (GitHub Copilot opens it before pushing), so the PR was
 *     attached unjudged and the verdict waits for the finished run here;
 *   - each is polled through its adapter (`_shared/agent-adapters.ts`) and
 *     the outcome applied with `applyCloudAgentOutcome` — the same
 *     idempotent path `cursor-webhook` and `webhooks-github-indexer` use, so
 *     a PR is written and announced exactly once;
 *   - a branch name learned while the agent is still working
 *     (GitHub `sessions[].head_ref`, Cursor `git.branches[].branch`) is
 *     copied onto `fix_attempts.branch_name` so the GitHub indexer can match
 *     the PR by head ref even before this poller sees it;
 *   - open attempts older than 24 h are failed ("gave up") so the dispatch
 *     job stops blocking re-dispatch of the report;
 *   - first, every fix still in its plan step (ADR 0140, fix_plan.status
 *     running) is moved on by advancePlanSteps, which starts the writer when
 *     the plan ends; the scan below skips those attempts (no writer yet);
 *   - so is every combined fix with one agent run per bug (ADR 0111 amendment
 *     2026-12-30, fix_plan.status per_bug): advancePerBug starts the next
 *     bug's agent, and opens the one pull request after the last;
 *   - read-only skill-pipeline steps (audits) are started and their answers
 *     kept by advanceAuditSteps (skill-audit-steps-db.ts).
 *
 * Auth: `requireServiceRoleAuth` — invoked by pg_cron `mushi-agent-status-poll`
 * (migration 20260912007000, schedule `5-55/5 * * * *`) via
 * `public.mushi_runtime_supabase_url()` + `public.mushi_internal_auth_header()`.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { logDbFailure } from '../_shared/error-codes.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import {
  DISPATCHABLE_CLOUD_AGENTS,
  applyCloudAgentOutcome,
  getCloudAgentAdapter,
  pollResultToOutcome,
  type CloudAgentAdapter,
  type FixAttemptRow,
} from '../_shared/agent-adapters.ts'
import { advancePlanSteps, type PlanAdvanceSummary } from '../_shared/fix-plan-phase-db.ts'
import { advancePerBug, type PerBugSummary } from '../_shared/fix-per-bug-db.ts'
import { perBugRunning } from '../_shared/fix-per-bug.ts'
import { advanceAuditSteps, type AuditAdvanceSummary } from '../_shared/skill-audit-steps-db.ts'
import { markRouterRunFinished } from '../_shared/model-router-run.ts'

const log = rootLog.child('agent-status-poll')

export const POLL_MIN_AGE_MS = 2 * 60_000
export const POLL_MAX_AGE_MS = 24 * 60 * 60_000
export const POLL_BATCH = 20
const OPEN_STATUSES = ['running', 'queued']
const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, status, pr_url, branch_name, cursor_agent_id, cursor_run_id, github_task_id, github_task_url, external_agent_ref, started_at'

export interface PollSummary {
  scanned: number
  working: number
  prOpened: number
  /** PRs that only added notes: closed as needs-investigation, report left open. */
  needsInvestigation: number
  completedNoPr: number
  failed: number
  expired: number
  errors: number
  skipped: number
  /** ADR 0140 plan steps moved on this tick. */
  plans?: PlanAdvanceSummary
  /** Combined fixes with one agent run per bug, moved on this tick. */
  perBug?: PerBugSummary
  /** Read-only skill-pipeline steps (skill-audit-steps-db.ts). */
  audits?: AuditAdvanceSummary
}

export interface PollOptions {
  now?: Date
  /** Override for tests. */
  adapterFor?: (kind: string) => CloudAgentAdapter
  /** Override for tests (default: advancePlanSteps). */
  advancePlans?: (db: SupabaseClient, now: Date) => Promise<PlanAdvanceSummary>
  /** Override for tests (default: advancePerBug). */
  advancePerBug?: (db: SupabaseClient, now: Date) => Promise<PerBugSummary>
  /** Override for tests (default: advanceAuditSteps). */
  advanceAudits?: (db: SupabaseClient, now: Date) => Promise<AuditAdvanceSummary>
}

/** The open-attempt scan, with fix_plan where migration 20261217130000 added it. */
async function selectOpen(build: (columns: string) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>) {
  const first = await build(`${ATTEMPT_COLUMNS}, fix_plan`)
  if (!first.error || !/fix_plan|42703|PGRST204/.test(`${first.error.code ?? ''} ${first.error.message ?? ''}`)) return first
  return build(ATTEMPT_COLUMNS)
}

/** An attempt still in its plan step has no writer run to poll. */
const inPlanStep = (row: unknown) => ((row as { fix_plan?: { status?: unknown } | null }).fix_plan?.status === 'running')

export async function runAgentStatusPoll(db: SupabaseClient, opts: PollOptions = {}): Promise<PollSummary> {
  const now = opts.now ?? new Date()
  const adapterFor = opts.adapterFor ?? getCloudAgentAdapter
  const minAgeIso = new Date(now.getTime() - POLL_MIN_AGE_MS).toISOString()
  const maxAgeIso = new Date(now.getTime() - POLL_MAX_AGE_MS).toISOString()
  const kinds = [...DISPATCHABLE_CLOUD_AGENTS]
  const summary: PollSummary = {
    scanned: 0,
    working: 0,
    prOpened: 0,
    needsInvestigation: 0,
    completedNoPr: 0,
    failed: 0,
    expired: 0,
    errors: 0,
    skipped: 0,
  }

  // 0. ADR 0140: plan steps first, so a plan that ended starts its writer on this tick.
  try {
    summary.plans = await (opts.advancePlans ?? ((d, n) => advancePlanSteps(d, { now: n })))(db, now)
  } catch (err) {
    log.warn('plan steps not advanced (next tick)', { err: err instanceof Error ? err.message : String(err) })
  }
  // One agent run per bug: read the current run, start the next bug's, or open the pull request.
  try {
    summary.perBug = await (opts.advancePerBug ?? ((d, n) => advancePerBug(d, { now: n })))(db, now)
  } catch (err) {
    log.warn('per-bug runs not advanced (next tick)', { err: err instanceof Error ? err.message : String(err) })
  }
  // Read-only skill-pipeline steps (audits): start the ones whose turn came, keep the answers of those that ended.
  try {
    summary.audits = await (opts.advanceAudits ?? ((d, n) => advanceAuditSteps(d, { now: n })))(db, now)
  } catch (err) {
    log.warn('audit steps not advanced (next tick)', { err: err instanceof Error ? err.message : String(err) })
  }

  // 1. Give up on zombies (> 24 h open) so ALREADY_DISPATCHED stops blocking
  //    the report. Same batch cap as the poll loop.
  const { data: stale, error: staleErr } = await selectOpen((cols) => db
    .from('fix_attempts')
    .select(cols)
    .in('agent', kinds)
    // A combined fix's children have no vendor run of their own (ADR 0111).
    .is('combined_into', null)
    .in('status', OPEN_STATUSES)
    .lt('started_at', maxAgeIso)
    .order('started_at', { ascending: true })
    .limit(POLL_BATCH))
  if (staleErr) {
    log.warn('stale attempt scan failed', { error: staleErr.message })
  }
  for (const row of (stale ?? []) as FixAttemptRow[]) {
    const applied = await applyCloudAgentOutcome(
      db,
      { attemptId: row.id, projectId: row.project_id, reportId: row.report_id, agent: row.agent },
      {
        kind: 'failed',
        error: `Cloud agent (${row.agent}) did not finish within 24 h; Mushi Mushi stopped polling. Check the vendor dashboard and re-dispatch when ready.`,
      },
    )
    if (applied.applied) summary.expired++
    else summary.skipped++
  }

  // 2. Poll the open ones.
  const { data: rows, error: rowsErr } = await selectOpen((cols) => db
    .from('fix_attempts')
    .select(cols)
    .in('agent', kinds)
    // A combined fix's children have no vendor run of their own (ADR 0111).
    .is('combined_into', null)
    .in('status', OPEN_STATUSES)
    .lt('started_at', minAgeIso)
    .gte('started_at', maxAgeIso)
    .order('started_at', { ascending: true })
    .limit(POLL_BATCH))
  if (rowsErr) {
    logDbFailure(log, 'open attempt scan failed', rowsErr, { error: rowsErr.message })
    return summary
  }

  for (const row of (rows ?? []) as FixAttemptRow[]) {
    // ADR 0140: still planning; advancePlanSteps owns it until the writer starts. One run per bug: advancePerBug does.
    if (inPlanStep(row) || perBugRunning((row as { fix_plan?: unknown }).fix_plan)) {
      summary.working++
      continue
    }
    summary.scanned++
    const target = {
      attemptId: row.id,
      projectId: row.project_id,
      reportId: row.report_id,
      agent: row.agent,
      pendingPrUrl: row.pr_url,
    }
    try {
      const adapter = adapterFor(row.agent)
      const poll = await adapter.poll({ db, projectId: row.project_id, attempt: row })

      // Persist anything learned while polling (run id for v0 agents, a head
      // ref for GitHub tasks) so the next tick / the indexer can use it.
      const learned: Record<string, unknown> = {}
      if (poll.ref && typeof poll.ref.cursor_run_id === 'string' && !row.cursor_run_id) {
        learned.cursor_run_id = poll.ref.cursor_run_id
      }
      if (poll.branch && poll.branch !== row.branch_name) learned.branch_name = poll.branch
      if (poll.ref && Object.keys(poll.ref).length > 0) {
        learned.external_agent_ref = {
          ...((row.external_agent_ref ?? {}) as Record<string, unknown>),
          ...poll.ref,
          last_polled_at: now.toISOString(),
          last_poll_status: poll.status,
        }
      }
      if (Object.keys(learned).length > 0) {
        await db.from('fix_attempts').update(learned).eq('id', row.id)
      }

      const outcome = pollResultToOutcome(poll)
      if (!outcome) {
        summary.working++
        continue
      }
      // ADR 0140: the routed writer's run ended, with Cursor's own duration (before the outcome path
      // records it without one).
      if (row.agent === 'cursor_cloud' && poll.status !== 'working') {
        const ms = typeof poll.ref?.durationMs === 'number' ? poll.ref.durationMs : null
        await markRouterRunFinished(db, { attemptId: row.id, role: 'write' }, ms, now).catch(() => null)
      }
      const applied = await applyCloudAgentOutcome(db, target, outcome)
      if (!applied.applied) {
        summary.skipped++
        continue
      }
      if (applied.needsInvestigation) summary.needsInvestigation++
      else if (outcome.kind === 'pr_opened') summary.prOpened++
      else if (outcome.kind === 'completed_no_pr') summary.completedNoPr++
      else summary.failed++
    } catch (err) {
      // Vendor hiccup or missing credentials: leave the row for the next tick.
      summary.errors++
      log.warn('poll failed for attempt (will retry next tick)', {
        fixAttemptId: row.id,
        agent: row.agent,
        err: err instanceof Error ? err.message : String(err),
      })
    }
  }

  log.info('agent-status-poll.done', { ...summary })
  return summary
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response(JSON.stringify({ ok: false, error: { code: 'METHOD_NOT_ALLOWED' } }), { status: 405 })
  }
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const summary = await runAgentStatusPoll(getServiceClient())
  return new Response(JSON.stringify({ ok: true, data: summary }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('agent-status-poll', handler))
}
