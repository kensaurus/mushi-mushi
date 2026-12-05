/**
 * FILE: packages/server/supabase/functions/api/routes/fix-together.ts
 * PURPOSE: "Fix selected together" (ADR 0111). A person ticks several
 *          findings on Bugs or Security and gets ONE pull request: on their
 *          own worker lane (queued as one combined fix) or on Mushi's cloud
 *          fix-worker (one dispatch whose metadata names the other reports).
 *
 *   POST /v1/admin/projects/:id/fixes/together
 *     { reportIds: string[], via?: 'auto' | 'worker' | 'cloud', laneId?: string }
 *   → { via, lane, groups: [{ leadReportId, reportIds, dispatchId? }],
 *       skipped: [{ reportId, code, reason }], splitReason, notStarted? }
 *
 * The answer is the console's result panel: what went in (one line per pull
 * request), what was skipped and why, and the split when it did not fit in
 * one. One audit row per report. Console session only: a key asks through
 * approvals (ADR 0088) for one report at a time.
 *
 * Served by `api-more` (upload budgets); `api` forwards the path.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { invokeFixWorker } from '../../_shared/dispatch.ts'
import { safetyCheck } from '../../_shared/safety-stops.ts'
import { activeWorkClaims, enqueueReports } from '../../_shared/work-claims.ts'
import { takesCapturesOnly } from '../../_shared/work-lanes.ts'
import { FIX_TOGETHER_TAKE, planTogether, TOGETHER_MAX_SELECTED, type TogetherAttempt, type TogetherReport } from '../../_shared/fix-together.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import type { Variables } from '../types.ts'
import { driftConfirmBlocks } from '../../_shared/security-check/drift-confirm.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('fix-together')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REPORT_COLUMNS = 'id, project_id, status, summary, lane, category, user_category, user_intent, category_confirmed_at, stage1_classification, stage2_analysis'
const ATTEMPT_COLUMNS = 'id, report_id, status, agent, pr_url, pr_number, pr_state, merged_at, shipped_at, error, created_at, repo_id, combined_into'

export interface FixTogetherDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  logAudit: typeof logAudit
  invokeFixWorker: (dispatchId: string) => Promise<void>
  /** 'dispatch' holds every combined fix; 'fix' ("Pause: Coding agents", read-only) holds Mushi cloud's. */
  safety: (db: Db, projectId: string, gate: 'dispatch' | 'fix') => Promise<{ allowed: boolean; reason?: string; code?: string }>
  now: () => Date
}

export const defaultFixTogetherDeps: FixTogetherDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  callerCanAccessProject,
  logAudit,
  invokeFixWorker,
  safety: (db, projectId, gate) => (gate === 'fix' ? safetyCheck(db as never, projectId, 'fix', { log, readOnly: true }) : safetyCheck(db as never, projectId, 'dispatch', { log })),
  now: () => new Date(),
}

export function registerFixTogetherRoutes(app: Hono<{ Variables: Variables }>, deps: FixTogetherDeps = defaultFixTogetherDeps): void {
  app.post('/v1/admin/projects/:id/fixes/together', deps.jwtAuth, (c) => fixTogether(c, deps))
}

interface LaneRow {
  id: string
  name: string
  project_id: string
  host_id: string
  mode: string
  min_severity?: string | null
}

/** The caller's own fix lanes for the app, with whether their machine takes combined fixes. */
async function myFixLanes(db: Db, projectId: string, userId: string): Promise<Array<LaneRow & { together: boolean }>> {
  const { data: hosts, error } = await db.from('work_hosts').select('id, takes').eq('owner_user_id', userId).is('revoked_at', null)
  if (error || !hosts?.length) return []
  const takes = new Map((hosts as Array<{ id: string; takes: string[] | null }>).map((h) => [h.id, Array.isArray(h.takes) && h.takes.includes(FIX_TOGETHER_TAKE)]))
  const { data: lanes } = await db.from('work_lanes').select('id, name, project_id, host_id, mode, min_severity').eq('project_id', projectId).in('host_id', [...takes.keys()])
  // A "Captures only" lane never fixes code: it is not a lane to fix with.
  return ((lanes ?? []) as LaneRow[]).filter((l) => l.mode === 'fix' && !takesCapturesOnly(l.min_severity)).map((l) => ({ ...l, together: takes.get(l.host_id) === true }))
}

async function fixTogether(c: Context, deps: FixTogetherDeps): Promise<Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const a = await deps.callerCanAccessProject(c, db, userId, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const viewer = denyViewerWrite(c, (a.role as string | null | undefined) ?? null, 'start fixes')
  if (viewer) return viewer

  const body = (await c.req.json().catch(() => ({}))) as { reportIds?: unknown; via?: unknown; laneId?: unknown }
  const ids = Array.isArray(body.reportIds) ? [...new Set(body.reportIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : []
  if (ids.length < 2) return jsonError(c, 'VALIDATION_ERROR', 'Pick at least two findings to fix together.', 400)
  if (ids.length > TOGETHER_MAX_SELECTED) return jsonError(c, 'VALIDATION_ERROR', `Pick at most ${TOGETHER_MAX_SELECTED} findings at a time (you picked ${ids.length}).`, 400)
  const wanted = body.via === 'worker' || body.via === 'cloud' ? body.via : 'auto'

  // Who fixes them: the person's own worker lane when it takes combined fixes, else Mushi's cloud fix.
  const lanes = await myFixLanes(db, projectId, userId)
  const askedLane = typeof body.laneId === 'string' ? lanes.find((l) => l.id === body.laneId) : undefined
  if (typeof body.laneId === 'string' && !askedLane) return jsonError(c, 'NOT_FOUND', 'That worker lane is not one of yours for this app.', 404)
  const lane = askedLane ?? lanes.find((l) => l.together) ?? null
  const via: 'worker' | 'cloud' = wanted === 'cloud' ? 'cloud' : wanted === 'worker' || lane?.together ? 'worker' : 'cloud'
  if (via === 'worker') {
    if (!lane) return jsonError(c, 'NO_LANE', 'You have no worker lane for this app. Use Mushi cloud, or add a lane on your machine.', 409)
    if (!lane.together) {
      return jsonError(c, 'WORKER_TOO_OLD', `The machine behind lane ${lane.name} runs a Mushi CLI that fixes one report at a time. Update it (npm i -g @mushi-mushi/cli@latest), or use Mushi cloud.`, 409)
    }
  }

  const [settingsRes, reposRes, reportsRes] = await Promise.all([
    db.from('project_settings').select('autofix_enabled, github_repo_url').eq('project_id', projectId).maybeSingle(),
    db.from('project_repos').select('id, repo_url, is_primary').eq('project_id', projectId),
    db.from('reports').select(REPORT_COLUMNS).in('id', ids),
  ])
  if (settingsRes.error || reportsRes.error) return jsonError(c, 'DB_ERROR', 'Could not read the findings. Try again.', 500)
  const settings = settingsRes.data as { autofix_enabled?: boolean | null; github_repo_url?: string | null } | null
  if (via === 'cloud' && !settings?.autofix_enabled) {
    return jsonError(c, 'AUTOFIX_DISABLED', 'This app is set to "Diagnose only", so Mushi does not draft fixes. Change it in Settings → General.', 400)
  }
  const safety = await deps.safety(db, projectId, 'dispatch')
  if (!safety.allowed) return jsonError(c, safety.code ?? 'SAFETY_STOP', safety.reason ?? 'A safety stop holds fixes for this app.', safety.code === 'SAFETY_UNAVAILABLE' ? 503 : 423)
  // "Pause: Coding agents" stops the cloud fix itself: the fix worker would skip the job while the
  // console said it started (as Fix it, 2026-12-05). A person's own worker lane has its own stops.
  if (via === 'cloud') {
    const fixGate = await deps.safety(db, projectId, 'fix')
    if (!fixGate.allowed) return jsonError(c, fixGate.code ?? 'SAFETY_STOP', fixGate.reason ?? 'Coding agents are paused for this app.', fixGate.code === 'SAFETY_UNAVAILABLE' ? 503 : 423)
  }

  const repos = (reposRes.data ?? []) as Array<{ id: string; repo_url: string; is_primary?: boolean | null }>
  const primary = repos.find((r) => r.is_primary) ?? repos[0] ?? null
  const reports = new Map(((reportsRes.data ?? []) as TogetherReport[]).map((r) => [r.id, r]))

  const [attRes, jobsRes, claimed, confirmFirst] = await Promise.all([
    db.from('fix_attempts').select(ATTEMPT_COLUMNS).in('report_id', ids),
    db.from('fix_dispatch_jobs').select('report_id, dispatch_metadata').eq('project_id', projectId).in('status', ['queued', 'running']),
    activeWorkClaims(db as never, ids, deps.now()),
    driftConfirmBlocks(db as never, ids),
  ])
  if (attRes.error || jobsRes.error || 'error' in claimed) return jsonError(c, 'DB_ERROR', 'Could not read what is already being fixed. Try again.', 500)
  const attempts = new Map<string, TogetherAttempt[]>()
  for (const r of (attRes.data ?? []) as TogetherAttempt[]) attempts.set(r.report_id, [...(attempts.get(r.report_id) ?? []), r])
  const inFlight = new Set<string>()
  for (const j of (jobsRes.data ?? []) as Array<{ report_id: string; dispatch_metadata: Record<string, unknown> | null }>) {
    inFlight.add(j.report_id)
    const t = (j.dispatch_metadata?.together as { report_ids?: unknown } | undefined)?.report_ids
    if (Array.isArray(t)) for (const id of t) if (typeof id === 'string') inFlight.add(id)
  }

  const plan = planTogether(ids, reports, {
    projectId,
    attempts,
    inFlight,
    claimed: claimed.ids,
    hasRepo: !!primary || !!settings?.github_repo_url,
    confirmFirst,
    repoId: primary?.id ?? null,
    repoName: primary?.repo_url?.replace(/^https?:\/\/github\.com\//i, '') ?? null,
  })

  const groups: Array<{ leadReportId: string; reportIds: string[]; dispatchId?: string }> = []
  const notStarted: Array<{ reportIds: string[]; reason: string }> = []
  for (const group of plan.groups) {
    const [lead, ...rest] = group
    if (via === 'worker') {
      const q = await enqueueReports(db as never, { id: lane!.id, projectId, hostId: lane!.host_id }, [lead!], {
        source: 'console',
        addedBy: userId,
        front: true,
        now: deps.now(),
        ...(rest.length ? { combined: rest } : {}),
      })
      if ('error' in q) {
        log.warn('combined fix not queued', { projectId, lead, err: q.error })
        notStarted.push({ reportIds: group, reason: 'It could not be queued. Try again.' })
        continue
      }
      groups.push({ leadReportId: lead!, reportIds: group })
    } else {
      const { data: job, error } = await db
        .from('fix_dispatch_jobs')
        .insert({
          project_id: projectId,
          report_id: lead,
          requested_by: userId,
          status: 'queued',
          dispatch_metadata: { trigger: 'manual', source: 'fix_together', ...(rest.length ? { together: { report_ids: group } } : {}) },
        })
        .select('id')
        .single()
      if (error || !job) {
        log.warn('combined fix not dispatched', { projectId, lead, err: error?.message })
        notStarted.push({ reportIds: group, reason: 'Mushi could not start the fix. Try again.' })
        continue
      }
      const dispatchId = (job as { id: string }).id
      deps.invokeFixWorker(dispatchId).catch(() => undefined)
      groups.push({ leadReportId: lead!, reportIds: group, dispatchId })
    }
  }

  // One audit row per report that went in, naming its pull request's group.
  for (const g of groups) {
    for (const reportId of g.reportIds) {
      await deps.logAudit(db as never, projectId, userId, 'fix.together_requested', 'report', reportId, {
        via,
        lane: via === 'worker' ? lane!.name : null,
        lead_report_id: g.leadReportId,
        report_ids: g.reportIds,
        dispatch_id: g.dispatchId ?? null,
      }).catch((e) => log.error('combined fix started without an audit row', { projectId, reportId, err: String((e as Error)?.message ?? e).slice(0, 200) }))
    }
  }

  return c.json({
    ok: true,
    data: {
      via,
      lane: via === 'worker' ? { id: lane!.id, name: lane!.name } : null,
      groups,
      skipped: plan.skipped,
      splitReason: plan.splitReason,
      notStarted,
    },
  })
}
