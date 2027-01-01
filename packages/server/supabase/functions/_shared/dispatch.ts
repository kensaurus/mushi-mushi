/**
 * FILE: packages/server/supabase/functions/_shared/dispatch.ts
 * PURPOSE: Shared "dispatch a fix for this report" helper. Extracted so
 *          the admin-API handler, the library-modernizer cron, and the
 *          Slack/Discord interaction endpoints all share one code path
 *          for:
 *              - membership / permission gate
 *              - autofix_enabled gate
 *              - in-flight dedupe (project_id, report_id)
 *              - the local-worker lease (ADR 0048): a report a
 *                `mushi work --daemon` lane holds is not dispatched
 *              - automatic safety stops and kill switches (ADR 0092,
 *                safety-stops.ts): no new fix while one is on
 *              - for a fix Mushi starts on its own, the per-source floor
 *                and the ask cap (ask-cap-db.ts), then the owner's attention
 *                budget (attention-gate.ts, release flag
 *                attention_budget): no job row is written
 *              - inserting the fix_dispatch_jobs row
 *              - fire-and-forget invoke of the fix-worker
 *
 *          The previous duplication across admin-API and
 *          library-modernizer meant three separate bug-fix patches for
 *          the same dedupe logic. One helper now, one place to change.
 */

import { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { notifyTeamFixEvent } from './team-notify.ts'
import { featureRequestDispatchBlock } from './report-category.ts'
import { signalDispatchBlock } from './report-signal.ts'
import { fixDispatchResolvedBlock } from './fix-report-truth.ts'
import type { DispatchTrigger } from './autofix-budget.ts'
import { reportHasActiveWorkClaim } from './work-claims.ts'
import { emitFirstFixDispatched } from './funnel-steps.ts'
import { safetyCheck, safetyStopFromDbError } from './safety-stops.ts'
import { driftConfirmBlocks } from './security-check/drift-confirm.ts'
import { UPKEEP_NO_CHANGES } from './upkeep-link.ts'
import { upkeepReports } from './upkeep-link-db.ts'
import { askBrakeForReport } from './ask-cap-db.ts'
import { attentionWait, clearAttentionWait } from './attention-gate.ts'

export interface DispatchResult {
  ok: boolean
  dispatchId?: string
  status?: string
  createdAt?: string
  code?:
    | 'AUTOFIX_DISABLED'
    | 'ALREADY_DISPATCHED'
    | 'DISPATCH_FAILED'
    | 'FORBIDDEN'
    | 'FEATURE_REQUEST'
    | 'ALREADY_FIXED'
    | 'REPORT_DISMISSED'
    | 'SIGNAL_NOT_PROMOTED'
    | 'SAFETY_STOP'
    | 'PROJECT_PAUSED'
    | 'PLATFORM_PAUSED'
    | 'SAFETY_UNAVAILABLE'
    // A drift finding's saved removals wait for a person on Security (drift-confirm.ts).
    | 'DRIFT_CONFIRM_FIRST'
    // The report of an upkeep run (ADR 0161).
    | 'UPKEEP_FIX'
    // A fix Mushi would start on its own waits: its source rarely ships, or enough of its fixes wait on a person.
    | 'READY_TO_DRAFT'
    // A fix Mushi would start on its own that is likely to need a person waits for the owner's weekly reading time.
    | 'WAITING_FOR_TIME'
  message?: string
  /** READY_TO_DRAFT / WAITING_FOR_TIME: which brake held it (the cap is app-wide; the floor is this report's source). */
  brake?: 'ask_cap' | 'source_floor' | 'attention_budget'
}

interface DispatchInput {
  projectId: string
  reportId: string
  /**
   * Supabase auth.users UUID of the requester, or NULL / undefined for
   * non-user dispatches (Slack interactions, cron, library-modernizer).
   * The `requested_by` column is nullable — the FK was dropped in migration
   * `slack_dispatch_requested_by_nullable` so system actors can dispatch
   * without a matching auth.users row.
   */
  requestedBy?: string | null
  /** When true, bypasses the membership check — used for trusted
   *  server-initiated dispatches (library-modernizer, Slack interactions
   *  after the signing secret has been validated). */
  skipMembershipCheck?: boolean
  /** User identity that triggered the dispatch, when the requester is
   *  not a Supabase user_id. Used for audit. */
  userId?: string
  /** Extra context stored in dispatch_metadata (e.g. { source: 'slack', slackUser: 'U...' }). */
  metadata?: Record<string, unknown>
  /**
   * 'manual' when a person asked for this fix (Slack button, voice
   * confirmation, Linear delegation). The auto-fix caps apply only to
   * 'automatic' dispatches — see _shared/autofix-budget.ts.
   */
  trigger: DispatchTrigger
}

export async function dispatchFixForReport(input: DispatchInput): Promise<DispatchResult> {
  const db = getServiceClient()

  if (!input.skipMembershipCheck && input.userId) {
    // Teams v1: dispatch is allowed for owner / org-member / project-member.
    // Inlined here to avoid pulling the api/shared.ts barrel into _shared.
    const { data: project } = await db
      .from('projects')
      .select('owner_id, organization_id')
      .eq('id', input.projectId)
      .maybeSingle()
    // Review r5: the app's owner, or a team member above viewer. A viewer, and someone with only an
    // app row on a team they are not on (a guest), dispatches nothing.
    let allowed = !!project && (project as { owner_id?: string }).owner_id === input.userId
    const teamApp = Boolean(project && (project as { organization_id?: string | null }).organization_id)
    if (!allowed && teamApp) {
      const { data: orgMember } = await db
        .from('organization_members')
        .select('role')
        .eq('organization_id', (project as { organization_id: string }).organization_id)
        .eq('user_id', input.userId)
        .maybeSingle()
      if (orgMember && (orgMember as { role?: string }).role !== 'viewer') allowed = true
    }
    if (!allowed && project && !teamApp) {
      const { data: projMember } = await db
        .from('project_members')
        .select('role')
        .eq('user_id', input.userId)
        .eq('project_id', input.projectId)
        .maybeSingle()
      if (projMember && (projMember as { role?: string }).role !== 'viewer') allowed = true
    }
    if (!allowed) {
      return { ok: false, code: 'FORBIDDEN', message: 'Not a member of this project' }
    }
  }

  const { data: settings } = await db
    .from('project_settings')
    .select('autofix_enabled')
    .eq('project_id', input.projectId)
    .maybeSingle()
  if (!settings?.autofix_enabled) {
    return {
      ok: false,
      code: 'AUTOFIX_DISABLED',
      message: 'This app is set to "Diagnose only", so Mushi Mushi does not draft fixes. Change it in Settings → General.',
    }
  }

  // Safety stops and kill switches (ADR 0092): checked for every caller, a
  // person's dispatch included. The insert trigger refuses it too.
  const safety = await safetyCheck(db, input.projectId, 'dispatch', { log: { error: (m, meta) => log.error(m, { scope: 'dispatch', ...meta }) } })
  if (!safety.allowed) {
    return { ok: false, code: safety.code, message: safety.reason }
  }
  // "Pause: Coding agents" stops the fix itself (fix_paused): the fix worker
  // would only skip the job, so queue nothing and say why.
  const fixGate = await safetyCheck(db, input.projectId, 'fix', { readOnly: true, log: { error: (m, meta) => log.error(m, { scope: 'dispatch', ...meta }) } })
  if (!fixGate.allowed) {
    return { ok: false, code: fixGate.code, message: fixGate.reason }
  }

  // A reporter's feature request is not a defect to auto-fix until a human
  // re-categorizes it (Slack card, Linear agent, modernizer all land here).
  const { data: report } = await db
    .from('reports')
    .select('status, reopened_at, user_category, user_intent, category, category_confirmed_at, stage1_classification, stage2_analysis, lane')
    .eq('id', input.reportId)
    .eq('project_id', input.projectId)
    .maybeSingle()
  // A machine guess is never sent to a coding agent until a person promotes it (ADR 0075 §7).
  const signalBlock = report ? signalDispatchBlock(report as { lane?: string | null }) : null
  if (signalBlock) {
    return { ok: false, code: 'SIGNAL_NOT_PROMOTED', message: signalBlock }
  }
  const featureBlock = report ? featureRequestDispatchBlock(report) : null
  if (featureBlock) {
    return { ok: false, code: 'FEATURE_REQUEST', message: featureBlock }
  }
  // A drift finding's saved removals start a fix only once a person confirmed them on Security.
  const driftBlock = (await driftConfirmBlocks(db, [input.reportId])).get(input.reportId)
  if (driftBlock) {
    return { ok: false, code: 'DRIFT_CONFIRM_FIRST', message: driftBlock }
  }
  if ((await upkeepReports(db, [input.reportId])).size) {
    return { ok: false, code: 'UPKEEP_FIX', message: UPKEEP_NO_CHANGES }
  }

  // Same guard as POST /v1/admin/fixes/dispatch: a report a merged PR fixed,
  // or a human dismissed, is not dispatched again until it is reopened.
  if (report) {
    const { data: mergedAttempts } = await db
      .from('fix_attempts')
      .select('id, report_id, pr_number, pr_state, merged_at, shipped_at, merged_via_pr_number, regressed_at, created_at')
      .eq('report_id', input.reportId)
      .limit(50)
    const resolvedBlock = fixDispatchResolvedBlock(
      { id: input.reportId, status: (report as { status?: string | null }).status, reopened_at: (report as { reopened_at?: string | null }).reopened_at ?? null },
      mergedAttempts ?? [],
    )
    if (resolvedBlock) return { ok: false, ...resolvedBlock }
  }

  const { data: existing } = await db
    .from('fix_dispatch_jobs')
    .select('id, status')
    .eq('project_id', input.projectId)
    .eq('report_id', input.reportId)
    .in('status', ['queued', 'running'])
    .limit(1)
  if (existing?.length) {
    return {
      ok: false,
      code: 'ALREADY_DISPATCHED',
      message: 'A fix dispatch is already in progress for this report',
      dispatchId: existing[0].id,
    }
  }

  // A local worker's lease (ADR 0048): its agent is on this report now. An
  // unreadable lease is not read as "free".
  const held = await reportHasActiveWorkClaim(db, input.reportId)
  if (held) {
    return { ok: false, code: 'ALREADY_DISPATCHED', message: 'An agent is working on this report right now: a local worker, or changes a person asked for.' }
  }
  if (held === null) {
    return { ok: false, code: 'DISPATCH_FAILED', message: 'Could not check whether a local worker holds this report. Try again in a minute.' }
  }

  // Owner decision (b), 2026-12-05: a fix Mushi starts on its own is held back while its source
  // rarely ships or AI_ASK_CAP of its fixes already wait on a person. A person's dispatch never is.
  if (input.trigger === 'automatic') {
    const asks = await askBrakeForReport(db, input.projectId, input.reportId)
    if (!asks.allowed) return { ok: false, code: 'READY_TO_DRAFT', message: asks.reason, brake: asks.brake === 'source_floor' ? 'source_floor' : 'ask_cap' }
    // The owner's attention budget (operators' feature attention_budget, attention-gate.ts): a fix likely
    // to need a person waits while what already waits for them, plus it, is over their weekly time.
    const wait = await attentionWait(db, input.projectId, input.reportId)
    if (wait) return { ok: false, code: 'WAITING_FOR_TIME', message: wait, brake: 'attention_budget' }
  }

  const { data: job, error: insertErr } = await db
    .from('fix_dispatch_jobs')
    .insert({
      project_id: input.projectId,
      report_id: input.reportId,
      ...(input.requestedBy ? { requested_by: input.requestedBy } : {}),
      status: 'queued',
      dispatch_metadata: { ...(input.metadata ?? {}), trigger: input.trigger },
    })
    .select('id, status, created_at')
    .single()
  if (insertErr || !job) {
    const stopped = safetyStopFromDbError(insertErr)
    if (stopped) return { ok: false, code: stopped.code, message: stopped.reason }
    return {
      ok: false,
      code: 'DISPATCH_FAILED',
      message: insertErr?.message ?? 'Could not enqueue',
    }
  }

  // Its fix started: it no longer waits for the owner's time (Home's "Waiting for your time").
  void clearAttentionWait(db, input.projectId, input.reportId)

  invokeFixWorker(job.id).catch((err) => {
    log.warn('worker invocation failed', {
      scope: 'dispatch',
      dispatchId: job.id,
      err: errorForLog(err),
    })
  })

  // New-user path step (funnel-steps.ts); actor = the requester, else the owner.
  emitFirstFixDispatched(db, {
    projectId: input.projectId,
    reportId: input.reportId,
    dispatchId: job.id,
    actorUserId: input.requestedBy ?? null,
  })

  // Team channels: "auto-fix started" (gated by the 'fix.dispatched' pref).
  // Skip Slack-originated dispatches — slack-interactions already posts its
  // own threaded acknowledgement, and doubling up reads as spam.
  if ((input.metadata as { source?: string } | undefined)?.source !== 'slack') {
    void notifyTeamFixEvent(db, input.projectId, input.reportId, 'fix_dispatched').catch((err) => {
      log.warn('team dispatch notification failed', {
        scope: 'dispatch',
        dispatchId: job.id,
        err: errorForLog(err),
      })
    })
  }

  return {
    ok: true,
    dispatchId: job.id,
    status: job.status,
    createdAt: job.created_at,
  }
}

export async function invokeFixWorker(dispatchId: string): Promise<void> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) return

  await fetch(`${supabaseUrl}/functions/v1/fix-worker`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ dispatchId }),
    signal: AbortSignal.timeout(2_000),
  }).catch(() => {
    /* fire-and-forget */
  })
}
