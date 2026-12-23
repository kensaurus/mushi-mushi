// pdca.ts — PDCA run admin endpoints
//
// Admin (JWT, org-scoped):
//   GET  /v1/admin/pdca/stats              — aggregate counts for KPI strip
//   GET  /v1/admin/pdca                    — list PDCA runs for a project
//   POST /v1/admin/pdca                    — queue a new PDCA run
//   GET  /v1/admin/pdca/:id               — run detail + all iterations
//   DELETE /v1/admin/pdca/:id             — abort a queued/running run
//   POST /v1/admin/pdca/:id/trigger       — manually trigger the runner for a queued run
//
// Admin or an mcp:write key (`mushi tdd improve`, MCP improve_qa_story):
//   POST /v1/admin/pdca/improve-qa-stories — rewrite the tests that failed in the last day
//
// Phase 3b — Mushi closed-loop evolution

import { Hono } from 'npm:hono@4'
import type { Context } from 'npm:hono@4'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { claimTenantRateLimitStrict } from '../../_shared/tenant-observability.ts'
import { requireAuth } from '../middleware/auth.ts'
import { checkProjectAccessIfNamed } from '../middleware/project.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { accessibleProjectIds } from '../../_shared/project-access.ts'
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts'
import {
  assertCallerProjectScope,
  assertTargetProjectAccess,
  callerProjectIds,
  dbError,
  resolveOwnedProject,
  userCanAccessProject,
} from '../shared.ts'
import type { Variables } from '../types.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { PDCA_DEFAULT_MODEL, pdcaModelError } from '../../_shared/pdca-models.ts'
import { loadKnownModelIds } from '../../_shared/known-models.ts'
// A project persona id (ADR 0073); checked here with a regex so `api` does not bundle _shared/personas.ts.
const PERSONA_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isPersonaId = (raw: unknown): raw is string => typeof raw === 'string' && PERSONA_ID_RE.test(raw)
import { unwrapUpstreamError } from '../../_shared/upstream-error.ts'
import { typicalScoreOfFractions } from '../../_shared/typical-score.ts'
import { secondsToUtcMidnight } from '../../_shared/retry-after.ts'

const app = new Hono<{ Variables: Variables }>()

function db() {
  return getServiceClient()
}

function projectIdFromRequest(c: Context<{ Variables: Variables }>): string | null {
  return (
    c.req.query('project_id') ??
    c.req.header('x-mushi-project-id') ??
    c.req.header('X-Mushi-Project-Id') ??
    null
  )
}

async function assertRunAccess(
  c: Context<{ Variables: Variables }>,
  runId: string,
): Promise<{ ok: true; projectId: string } | { ok: false; response: Response }> {
  const authMethod = c.get('authMethod') as string | undefined
  const userId = c.get('userId') as string | undefined

  const { data: run, error } = await db()
    .from('pdca_runs')
    .select('id, project_id')
    .eq('id', runId)
    .maybeSingle()

  if (error || !run) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Run not found' } }, 404),
    }
  }

  if (authMethod === 'apiKey') {
    const scopeErr = assertCallerProjectScope(c, run.project_id as string)
    if (scopeErr) return { ok: false, response: scopeErr }
  } else if (!userId) {
    return {
      ok: false,
      response: c.json({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } }, 401),
    }
  } else {
    const allowed = await accessibleProjectIds(db(), userId)
    if (!allowed.includes(run.project_id as string)) {
      return {
        ok: false,
        response: c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Access denied' } }, 403),
      }
    }
  }

  return { ok: true, projectId: run.project_id as string }
}

/** Runs one project may start in a day. Each asks a paid model about up to five tests, also when no rewrite is kept. */
const IMPROVE_RUNS_PER_DAY = 6

/** Rewrites the project's tests that failed in the last day. The new tests keep the original's approval gate. */
async function improveQaStories(c: Context<{ Variables: Variables }>) {
  const body = await c.req.json().catch(() => ({})) as { project_id?: unknown }
  // The runner improves every project when it gets no project_id, so a
  // caller must always name one it can reach: the body, the named project,
  // or a bound key's own project.
  const projectId =
    (typeof body.project_id === 'string' && body.project_id) ||
    projectIdFromRequest(c) ||
    (c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined) ||
    null
  if (!projectId) {
    return c.json(
      { ok: false, error: { code: 'PROJECT_REQUIRED', message: 'Choose a project first: send project_id.' } },
      400,
    )
  }
  const userId = c.get('userId') as string
  const target = await assertTargetProjectAccess(c, db(), userId, projectId)
  if (!target.ok) return target.response
  // The write check inventory.ts makes before it generates a test.
  const access = await userCanAccessProject(db(), userId, projectId)
  const denied = !access.allowed || access.role === 'viewer' ? denyViewerWrite(c, 'viewer', 'improve tests') : null
  if (denied) return denied

  // The day's limit for generated tests, as test-gen-from-story counts it (inventory.ts).
  const [settings, generated] = await Promise.all([
    db().from('project_settings').select('tdd_max_gens_per_day').eq('project_id', projectId).maybeSingle(),
    db()
      .from('qa_stories')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .in('source', ['test_gen_from_story', 'pdca'])
      .gte('created_at', `${new Date().toISOString().slice(0, 10)}T00:00:00Z`),
  ])
  const readError = settings.error ?? generated.error
  if (readError) return dbError(c, readError)
  const maxPerDay = (settings.data?.tdd_max_gens_per_day as number | null | undefined) ?? 20
  if ((generated.count ?? 0) >= maxPerDay) {
    c.header('Retry-After', String(secondsToUtcMidnight()))
    return c.json(
      { ok: false, error: { code: 'QUOTA_EXCEEDED', message: `Daily limit for generated tests reached (${generated.count}/${maxPerDay}). Resets at 00:00 UTC, or raise it in Settings.` } },
      429,
    )
  }

  const runs = await claimTenantRateLimitStrict(db(), `project:${projectId}:pdca_improve`, IMPROVE_RUNS_PER_DAY, 86_400)
  if (!runs.allowed) {
    c.header('Retry-After', String(runs.retryAfterSec ?? 30))
    return runs.unavailable
      ? c.json({ ok: false, error: { code: 'LIMIT_UNAVAILABLE', message: 'Could not check the daily limit, so nothing was started. Try again in a minute.' } }, 503)
      : c.json({ ok: false, error: { code: 'RATE_LIMITED', message: `This project already ran the improver ${IMPROVE_RUNS_PER_DAY} times in a day. Try again later.` } }, 429)
  }

  try {
    const res = await fetch(`${Deno.env.get('SUPABASE_URL')!}/functions/v1/pdca-runner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!}` },
      body: JSON.stringify({ mode: 'qa_story_improve', project_id: projectId }),
    })
    const json = await res.json().catch(() => null) as { improved?: number; failed?: number; message?: string } | null
    if (!res.ok || !json) {
      const error = unwrapUpstreamError(json, { code: 'IMPROVE_FAILED', message: `The improver failed (HTTP ${res.status}).` })
      return c.json({ ok: false, error }, 502)
    }
    const improved = json.improved ?? 0
    if (improved === 0 && json.failed) {
      return c.json({ ok: false, error: { code: 'IMPROVE_FAILED', message: `The AI calls failed for ${json.failed} failing test(s), so nothing was improved. Check the AI keys in Settings.` } }, 502)
    }
    return c.json({ ok: true, data: { improved, message: json.message ?? null } })
  } catch (err) {
    return c.json({ ok: false, error: { code: 'IMPROVE_UNREACHABLE', message: `Couldn't reach the improver: ${String(err)}` } }, 502)
  }
}

export function registerPdcaRoutes(parent: Hono<{ Variables: Variables }>) {
  // The one route here a key may call, so it is registered before the console-only router.
  parent.post('/v1/admin/pdca/improve-qa-stories', adminOrApiKey({ scope: 'mcp:write' }), improveQaStories)
  parent.route('/v1/admin/pdca', pdcaRoutes())
}

function pdcaRoutes() {
  const r = new Hono<{ Variables: Variables }>()
  r.use('*', requireAuth, checkProjectAccessIfNamed)

  // Stats for KPI strip + posture banner — must be registered before /:id
  r.get('/stats', async (c) => {
    const userId = c.get('userId') as string

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      total: 0,
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      aborted: 0,
      avgFinalScore: null as number | null,
      avgFinalScorePct: null as number | null,
      typicalScore: null as number | null,
      totalIterations: 0,
      runsMeetingTarget: 0,
      lastRunAt: null as string | null,
      daysSinceLastRun: null as number | null,
      lastFailedUrl: null as string | null,
      lastFailedAt: null as string | null,
      topPriority: 'no_project' as
        | 'no_project'
        | 'active_runs'
        | 'queued_waiting'
        | 'last_failed'
        | 'no_runs'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    const projectIds = await callerProjectIds(c, db(), userId)
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty })
    }

    const resolvedProject = await resolveOwnedProject(c, db(), userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    })
    if ('response' in resolvedProject) return resolvedProject.response
    const projectId = resolvedProject.project.id
    const projectName = resolvedProject.project.name ?? null

    const { data: runs, error } = await db()
      .from('pdca_runs')
      .select('id, status, final_score, target_score, target_url, created_at, finished_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })

    if (error) {
      return dbError(c, error)
    }

    const rows = runs ?? []
    const runIds = rows.map((r) => r.id as string)
    const iterationsRes =
      runIds.length > 0
        ? await db()
            .from('pdca_iterations')
            .select('id', { count: 'exact', head: true })
            .in('run_id', runIds)
        : { count: 0 }

    const queued = rows.filter((r) => r.status === 'queued').length
    const running = rows.filter((r) => r.status === 'running').length
    const succeeded = rows.filter((r) => r.status === 'succeeded').length
    const failed = rows.filter((r) => r.status === 'failed').length
    const aborted = rows.filter((r) => r.status === 'aborted').length
    const scored = rows.filter((r) => r.final_score != null)
    const avgFinalScore =
      scored.length > 0
        ? scored.reduce((sum, r) => sum + (r.final_score as number), 0) / scored.length
        : null
    const avgFinalScorePct = avgFinalScore != null ? Math.round(avgFinalScore * 1000) / 10 : null
    // THE typical score (typical-score.ts): the median, whole points out of 10, as Screens shows.
    // "average score 55%" sat beside Screens' "typical score 6/10" (live walk 2026-12-01, U4).
    const typicalScore = typicalScoreOfFractions(scored.map((r) => r.final_score as number))
    const runsMeetingTarget = rows.filter(
      (r) =>
        r.final_score != null &&
        r.target_score != null &&
        (r.final_score as number) >= (r.target_score as number),
    ).length
    const lastRunAt = (rows[0]?.created_at as string | null) ?? null
    const daysSinceLastRun = lastRunAt
      ? Math.floor((Date.now() - new Date(lastRunAt).getTime()) / (24 * 60 * 60 * 1000))
      : null
    const lastFailed = rows.find((r) => r.status === 'failed') ?? null

    let topPriority = empty.topPriority
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (running > 0) {
      topPriority = 'active_runs'
      topPriorityLabel = `${running} run${running === 1 ? '' : 's'} executing producer → critic loop — page auto-refreshes every 4s.`
      topPriorityTo = '/iterate?tab=runs'
    } else if (queued > 0) {
      topPriority = 'queued_waiting'
      topPriorityLabel = `${queued} run${queued === 1 ? '' : 's'} queued — click Trigger on each row to start the pdca-runner (or wait for cron).`
      topPriorityTo = '/iterate?tab=runs'
    } else if (lastFailed) {
      topPriority = 'last_failed'
      topPriorityLabel = `Latest failure on ${lastFailed.target_url as string} — open the run to inspect iterations, then queue a new run.`
      topPriorityTo = '/iterate?tab=runs'
    } else if (rows.length === 0) {
      topPriority = 'no_runs'
      topPriorityLabel = 'No improvement runs yet. Start one for a page of your app on the New run tab.'
      topPriorityTo = '/iterate?tab=new'
    } else {
      topPriority = 'healthy'
      topPriorityLabel = `${succeeded} succeeded · ${runsMeetingTarget} met target${typicalScore != null ? ` · typical score ${typicalScore}/10` : ''}.`
      topPriorityTo = '/iterate?tab=runs'
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId,
        projectName,
        projectCount: projectIds.length,
        total: rows.length,
        queued,
        running,
        succeeded,
        failed,
        aborted,
        avgFinalScore,
        avgFinalScorePct,
        typicalScore,
        totalIterations: iterationsRes.count ?? 0,
        runsMeetingTarget,
        lastRunAt,
        daysSinceLastRun,
        lastFailedUrl: (lastFailed?.target_url as string | null) ?? null,
        lastFailedAt: (lastFailed?.finished_at as string | null) ?? (lastFailed?.created_at as string | null) ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // List runs for a project
  r.get('/', async (c) => {
    const projectId = projectIdFromRequest(c)
    if (!projectId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'project_id required' } },
        400,
      )
    }

    const status = c.req.query('status')
    const page = parseInt(c.req.query('page') ?? '1', 10)
    const limit = Math.min(parseInt(c.req.query('limit') ?? '20', 10), 100)

    let q = db()
      .from('pdca_runs')
      .select('*', { count: 'exact' })
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .range((page - 1) * limit, page * limit - 1)

    if (status) q = q.eq('status', status)

    const { data, error, count } = await q
    if (error) {
      return dbError(c, error)
    }
    return c.json({ ok: true, data: data ?? [], total: count, page, limit })
  })

  // Queue a new run
  r.post('/', async (c) => {
    const body = await c.req.json()
    const userId = c.get('userId') as string
    const projectId =
      (typeof body.project_id === 'string' ? body.project_id : null) ?? projectIdFromRequest(c)
    const { target_url, goal, iterations_target, primary_model, judge_model, persona, target_score } =
      body

    if (!projectId || !target_url || !goal) {
      return c.json(
        {
          ok: false,
          error: { code: 'BAD_REQUEST', message: 'project_id, target_url and goal are required' },
        },
        400,
      )
    }

    const targetUrl = String(target_url).trim()
    const safe = assertSafeOutboundUrl(targetUrl)
    if (!safe.ok) {
      return c.json({ ok: false, error: { code: 'UNSAFE_URL', message: `This page can't be read (${safe.reason}). Use its public https:// address.` } }, 400)
    }

    const known = await loadKnownModelIds(db())
    const modelError =
      pdcaModelError('primary_model', primary_model, known) ?? pdcaModelError('judge_model', judge_model, known)
    if (modelError) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: modelError } }, 400)
    }

    const access = await assertTargetProjectAccess(c, db(), userId, projectId)
    if (!access.ok) return access.response

    // The runner looks the persona up in agent_personas and silently falls
    // back to a generic critic when it is missing, so an unknown slug is
    // refused here instead (console QA #100).
    const personaSlug = typeof persona === 'string' && persona.trim() ? persona.trim() : 'nng-heuristic'
    const { data: personaRow, error: personaErr } = await db()
      .from('agent_personas')
      .select('slug')
      .eq('slug', personaSlug)
      .maybeSingle()
    if (personaErr) {
      return dbError(c, personaErr)
    }
    if (!personaRow) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'BAD_REQUEST',
            message: `There is no critic persona called "${personaSlug.slice(0, 64)}". Pick one from the list.`,
          },
        },
        400,
      )
    }

    // The user the critic judges for (a project persona, ADR 0073), on top of its rubric persona.
    const userPersona = (body as { user_persona_id?: unknown }).user_persona_id
    let projectPersonaId: string | null = null
    if (userPersona != null && userPersona !== '') {
      if (!isPersonaId(userPersona)) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: "user_persona_id must be the id of one of this app's personas." } }, 400)
      }
      const { data: up, error: upErr } = await db()
        .from('project_personas')
        .select('id')
        .eq('id', userPersona)
        .eq('project_id', projectId)
        .is('archived_at', null)
        .maybeSingle()
      if (upErr) return dbError(c, upErr)
      if (!up) return c.json({ ok: false, error: { code: 'PERSONA_NOT_FOUND', message: 'That persona is not one of this app’s. Pick another.' } }, 404)
      projectPersonaId = (up as { id: string }).id
    }

    const { data, error } = await db()
      .from('pdca_runs')
      .insert({
        project_id: projectId,
        target_url: targetUrl,
        goal,
        iterations_target: iterations_target ?? 5,
        primary_model: typeof primary_model === 'string' && primary_model.trim() ? primary_model.trim() : PDCA_DEFAULT_MODEL,
        judge_model: typeof judge_model === 'string' && judge_model.trim() ? judge_model.trim() : PDCA_DEFAULT_MODEL,
        persona: personaSlug,
        ...(projectPersonaId ? { project_persona_id: projectPersonaId } : {}),
        target_score: target_score ?? 0.7,
      })
      .select()
      .single()

    if (error) {
      return dbError(c, error)
    }
    return c.json({ ok: true, data }, 201)
  })

  // Run detail + iterations
  r.get('/:id', async (c) => {
    const runId = c.req.param('id')!
    const access = await assertRunAccess(c, runId)
    if (!access.ok) return access.response

    const { data: run, error } = await db().from('pdca_runs').select('*').eq('id', runId).single()
    if (error) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)
    }

    const { data: iterations } = await db()
      .from('pdca_iterations')
      .select('*')
      .eq('run_id', runId)
      .order('iteration_n', { ascending: true })

    return c.json({ ok: true, data: { ...run, iterations: iterations ?? [] } })
  })

  // Abort a run
  r.delete('/:id', async (c) => {
    const runId = c.req.param('id')!
    const access = await assertRunAccess(c, runId)
    if (!access.ok) return access.response

    const { error } = await db()
      .from('pdca_runs')
      .update({ status: 'aborted', finished_at: new Date().toISOString() })
      .eq('id', runId)
      .in('status', ['queued', 'running'])
    if (error) {
      return dbError(c, error)
    }
    return c.json({ ok: true })
  })

  // Manually trigger the runner for a queued run (invokes pdca-runner edge function)
  r.post('/:id/trigger', async (c) => {
    const runId = c.req.param('id')!
    const access = await assertRunAccess(c, runId)
    if (!access.ok) return access.response

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    try {
      const res = await fetch(`${supabaseUrl}/functions/v1/pdca-runner`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ run_id: runId }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        // pdca-runner answers `{ ok:false, error:'Run not found or already taken' }`
        // or `{ error:{code,message} }`; keep its reason (console QA #101).
        const error = unwrapUpstreamError(json, {
          code: 'TRIGGER_FAILED',
          message: `The PDCA runner could not start this run (HTTP ${res.status}). Try again in a minute.`,
        })
        return c.json({ ok: false, error }, (res.status >= 400 ? res.status : 502) as 502)
      }
      return c.json({ ok: true, ...(json ?? {}) })
    } catch (err) {
      return c.json(
        { ok: false, error: { code: 'TRIGGER_UNREACHABLE', message: `Couldn't reach the PDCA runner: ${String(err)}` } },
        502,
      )
    }
  })

  return r
}

export { pdcaRoutes }
