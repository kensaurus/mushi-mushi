/**
 * FILE: packages/server/supabase/functions/api/routes/acceptance-checks.ts
 * PURPOSE: The bug page's acceptance check (delegated decision D20, 2026-12-09):
 *   GET  /v1/admin/projects/:id/reports/:reportId/acceptance-check  the report's criteria, its check
 *        and what the check can prove (acceptance-check.ts acceptanceState)
 *   POST /v1/admin/projects/:id/reports/:reportId/acceptance-check  "Make an acceptance check"
 *        (test-gen-from-report, mode acceptance, origin console)
 *   POST /v1/admin/projects/:id/reports/:reportId/acceptance-check/approve  a person approves the
 *        check (records who and when) and, with no first result yet, runs it now. Only an approved
 *        check counts for E4 (the lead's decision 2026-12-09). Since 2026-12-11 the approval needs
 *        a fresh passkey or authenticator check, and an agent's account or an automated console is
 *        refused (acceptance-approval.ts, the rule of every person decision)
 *   "Make an acceptance check" never approves it: the person approves it here once they see it.
 *   GET|PUT /v1/admin/projects/:id/acceptance-checks/settings        { mode: off | review | auto }:
 *        whether triage makes one for reports with criteria (default off). Settings → Web tools;
 *        an owner or admin changes it
 *
 *   Console session of a project member; viewers read only. Served by api-more (api's and
 *   api-loop's upload budgets); `api` forwards the paths.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { parseUuidParam, userCanAccessProject } from '../shared.ts'
import { acceptanceState, criteriaForCheck, isAcceptanceMode } from '../../_shared/acceptance-check.ts'
import { earliestLiveAt } from '../../_shared/live-proof.ts'
import { logAudit } from '../../_shared/audit.ts'
import { checkAddress } from '../../_shared/check-address.ts'
import { queueAcceptanceRun } from '../../_shared/acceptance-run.ts'
import { acceptanceApprovalGate, stampsAcceptanceApproval } from '../../_shared/acceptance-approval.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const STORY_COLUMNS =
  'id, name, approval_status, enabled, browser_provider, target_url, last_run_status, acceptance_criteria, acceptance_baseline_status, acceptance_baseline_at, acceptance_baseline_run_id, acceptance_approved_at, created_at'
/** Results read since the fix went live; the newest decides. */
const RUNS_AFTER_LIVE_MAX = 50

const err = (c: Ctx, code: string, message: string, status: 400 | 403 | 404 | 409 | 500 | 503) => c.json({ ok: false, error: { code, message } }, status)

type Need = 'read' | 'write' | 'admin'

async function access(c: Ctx, db: Db, need: Need): Promise<{ projectId: string; role: string | null } | Response> {
  const parsed = parseUuidParam(c)
  if (!parsed.ok) return parsed.error
  const a = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
  if (!a.allowed) return err(c, 'NOT_FOUND', 'Project not found.', 404)
  if (need === 'write' && a.role === 'viewer') return err(c, 'FORBIDDEN', 'Viewers cannot change acceptance checks.', 403)
  if (need === 'admin' && a.role !== 'owner' && a.role !== 'admin') return err(c, 'FORBIDDEN', 'Only an owner or admin can change this setting.', 403)
  return { projectId: parsed.value, role: a.role }
}

/** Queue one run now and wake the runner (acceptance-run.ts, shared with the AI review's "may already be fixed"). */
function queueRun(db: Db, projectId: string, storyId: string, provider: string | null): Promise<string | null> {
  return queueAcceptanceRun(db as never, { projectId, storyId, provider }, { supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '', serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '' })
}

export function registerAcceptanceCheckRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/reports/:reportId/acceptance-check', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db, 'read')
    if (a instanceof Response) return a
    const rid = parseUuidParam(c, 'reportId')
    if (!rid.ok) return rid.error
    const reportId = rid.value

    const [report, settings, stories, attempts] = await Promise.all([
      // A restricted report (legal hold, erasure) shows nothing of its words here.
      db.from('reports').select('id, description, stage1_classification').eq('id', reportId).eq('project_id', a.projectId).is('restricted_at', null).maybeSingle(),
      db.from('project_settings').select('acceptance_check_mode, crawler_base_url, synthetic_monitor_target_url').eq('project_id', a.projectId).maybeSingle(),
      db.from('qa_stories').select(STORY_COLUMNS).eq('project_id', a.projectId).eq('origin_report_id', reportId).eq('acceptance_check', true).limit(1),
      db.from('fix_attempts').select('live_at').eq('report_id', reportId).not('live_at', 'is', null),
    ])
    if (report.error) return err(c, 'DB_ERROR', 'Could not read the report.', 500)
    if (!report.data) return err(c, 'NOT_FOUND', 'Report not found.', 404)
    // Migration 20261216123700 not applied yet: say so instead of failing the page.
    const ready = stories.error?.code !== '42703' && settings.error?.code !== '42703'
    const s = (settings.data ?? {}) as { acceptance_check_mode?: unknown; crawler_base_url?: string | null; synthetic_monitor_target_url?: string | null }
    const source = criteriaForCheck(report.data as { description?: string | null; stage1_classification?: unknown }, { allowExpected: true })
    const liveAt = earliestLiveAt((attempts.data ?? []) as Array<{ live_at: string | null }>)
    const story = ready ? ((stories.data ?? []) as Array<Record<string, unknown>>)[0] ?? null : null

    let check: Record<string, unknown> | null = null
    if (story) {
      const runs = liveAt
        ? await db.from('qa_story_runs').select('status, finished_at').eq('story_id', story.id as string).gte('finished_at', liveAt).order('finished_at', { ascending: false }).limit(RUNS_AFTER_LIVE_MAX)
        : { data: [] }
      const runsAfterLive = (runs.data ?? []) as Array<{ status: string | null; finished_at: string | null }>
      check = {
        id: story.id,
        name: story.name,
        approvalStatus: story.approval_status,
        enabled: story.enabled,
        targetUrl: story.target_url,
        criteria: Array.isArray(story.acceptance_criteria) ? story.acceptance_criteria : [],
        firstResult: story.acceptance_baseline_status ? { status: story.acceptance_baseline_status, at: story.acceptance_baseline_at, runId: story.acceptance_baseline_run_id } : null,
        // Only an approved check counts for E4; a check triage made on its own waits for this.
        approvedAt: story.acceptance_approved_at ?? null,
        lastAfterLive: runsAfterLive[0] ?? null,
        state: acceptanceState({
          approval_status: story.approval_status as string | null,
          enabled: story.enabled as boolean | null,
          browser_provider: story.browser_provider as string | null,
          target_url: story.target_url as string | null,
          baseline_status: story.acceptance_baseline_status as string | null,
          baseline_at: story.acceptance_baseline_at as string | null,
          last_run_status: story.last_run_status as string | null,
          liveAt,
          runsAfterLive,
        }),
      }
    }
    return c.json({
      ok: true,
      data: {
        ready,
        mode: isAcceptanceMode(s.acceptance_check_mode) ? s.acceptance_check_mode : 'off',
        canApprove: a.role !== 'viewer',
        // The address the check runs against (check-address.ts), read as the check reads it.
        siteAddressSet: checkAddress(s) !== null,
        criteria: source?.criteria ?? [],
        criteriaFrom: source?.from ?? null,
        liveAt,
        check,
      },
    })
  })

  app.post('/v1/admin/projects/:id/reports/:reportId/acceptance-check', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db, 'write')
    if (a instanceof Response) return a
    const rid = parseUuidParam(c, 'reportId')
    if (!rid.ok) return rid.error
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    if (!supabaseUrl || !serviceKey) return err(c, 'CONFIG_MISSING', 'Service config missing.', 500)
    const resp = await fetch(`${supabaseUrl}/functions/v1/test-gen-from-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ project_id: a.projectId, report_id: rid.value, mode: 'acceptance', origin: 'console', triggered_by: c.get('userId') }),
    })
    // The worker answers with its own { ok, data | error } envelope: pass it through with its status.
    const body = (await resp.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return err(c, 'WORKER_FAILED', 'Making the check failed. Try again in a moment.', 500)
    const status = (resp.status >= 200 && resp.status <= 599 ? resp.status : 502) as 200
    return c.json(body, status)
  })

  app.post('/v1/admin/projects/:id/reports/:reportId/acceptance-check/approve', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db, 'write')
    if (a instanceof Response) return a
    const rid = parseUuidParam(c, 'reportId')
    if (!rid.ok) return rid.error
    const userId = c.get('userId') as string
    const { data: rows, error: readErr } = await db
      .from('qa_stories')
      .select('id, browser_provider, approval_status, enabled, acceptance_baseline_status, acceptance_approved_at')
      .eq('project_id', a.projectId)
      .eq('origin_report_id', rid.value)
      .eq('acceptance_check', true)
      .limit(1)
    if (readErr?.code === '42703') return err(c, 'NOT_READY', 'Acceptance checks are not set up on this server yet.', 503)
    if (readErr) return err(c, 'DB_ERROR', 'Could not read the check.', 500)
    type Row = { id: string; browser_provider: string | null; approval_status: string | null; enabled: boolean | null; acceptance_baseline_status: string | null; acceptance_approved_at: string | null }
    const story = ((rows ?? []) as Row[])[0]
    if (!story) return err(c, 'NOT_FOUND', 'This report has no acceptance check.', 404)
    const wasOn = story.approval_status === 'approved' && story.enabled === true
    // Approved by a person once already, and on: nothing to do. The first person and time stand.
    if (wasOn && story.acceptance_approved_at) return c.json({ ok: true, data: { qaStoryId: story.id, approvedAt: story.acceptance_approved_at, runId: null } })
    // The approval itself: a person, with a fresh check, before anything is written (2026-12-11).
    let proofId: string | null = null
    if (stampsAcceptanceApproval(story, { approve: true })) {
      const gate = await acceptanceApprovalGate(c, db, await c.req.json().catch(() => null), story.id)
      if (!gate.ok) return c.json({ ok: false, error: gate.error }, gate.status)
      proofId = gate.proofId
    }
    const approvedAt = story.acceptance_approved_at ?? new Date().toISOString()
    const { error } = await db
      .from('qa_stories')
      .update({
        approval_status: 'approved',
        enabled: true,
        ...(story.acceptance_approved_at ? {} : { acceptance_approved_by: userId, acceptance_approved_at: approvedAt }),
      })
      .eq('id', story.id)
    if (error) return err(c, 'DB_ERROR', 'Could not approve the check.', 500)
    await logAudit(db, a.projectId, userId, 'inventory.status_changed', 'qa_story', story.id, { report_id: rid.value, acceptance_check: true, approved: true, ...(proofId ? { evidence: 'person_verified', proof_id: proofId } : {}) })
    // It was off and has no first result yet: run it now, so it can fail before the fix goes live.
    const runId = !wasOn && !story.acceptance_baseline_status ? await queueRun(db, a.projectId, story.id, story.browser_provider) : null
    return c.json({ ok: true, data: { qaStoryId: story.id, approvedAt, runId } })
  })

  app.get('/v1/admin/projects/:id/acceptance-checks/settings', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db, 'read')
    if (a instanceof Response) return a
    const { data, error } = await db.from('project_settings').select('acceptance_check_mode').eq('project_id', a.projectId).maybeSingle()
    const ready = error?.code !== '42703'
    // A failed read is an error, never "off".
    if (error && ready) return err(c, 'DB_ERROR', 'Could not read the setting.', 500)
    const mode = (data as { acceptance_check_mode?: unknown } | null)?.acceptance_check_mode
    return c.json({ ok: true, data: { ready, mode: isAcceptanceMode(mode) ? mode : 'off', canChange: a.role === 'owner' || a.role === 'admin' } })
  })

  app.put('/v1/admin/projects/:id/acceptance-checks/settings', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db, 'admin')
    if (a instanceof Response) return a
    const body = (await c.req.json().catch(() => ({}))) as { mode?: unknown }
    if (!isAcceptanceMode(body.mode)) return err(c, 'VALIDATION_ERROR', 'mode must be off, review or auto', 400)
    const { error } = await db.from('project_settings').update({ acceptance_check_mode: body.mode }).eq('project_id', a.projectId)
    if (error?.code === '42703') return err(c, 'NOT_READY', 'Acceptance checks are not set up on this server yet.', 503)
    if (error) return err(c, 'DB_ERROR', 'Could not save the setting.', 500)
    await logAudit(db, a.projectId, c.get('userId') as string, 'settings.updated', 'project_settings', a.projectId, { acceptance_check_mode: body.mode })
    return c.json({ ok: true, data: { mode: body.mode } })
  })
}
