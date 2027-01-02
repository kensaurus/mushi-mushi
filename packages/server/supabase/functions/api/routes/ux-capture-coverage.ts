/**
 * FILE: packages/server/supabase/functions/api/routes/ux-capture-coverage.ts
 * PURPOSE: Screens' coverage map (ADR 0137). Served by `api-loop` beside the
 *          other Screens capture routes (api-more was over its upload budget
 *          on 2026-12-09); `api` forwards both paths.
 *
 *   POST /v1/ux/captures/:runId/coverage { coverage: <coverage.json> }
 *        The coverage.json an explore capture wrote (mushi-ux upload sends it
 *        after the pictures). A worker key (worker:run) writes only into the
 *        capture its own machine claimed (ADR 0079); an mcp:write key or a
 *        console session writes into a running scorecard run of its app.
 *        The server reconciles it with the routes real visitors opened in the
 *        last 7 days and replaces the run's rows: 200 { rows, summary }.
 *        At most 600 KB, 600 routes and 600 states.
 *
 *   GET  /v1/admin/projects/:pid/ux-captures/coverage?run=<run id>
 *        Any member. The newest run with a coverage map (or the one named):
 *        { available, run: { runId, persona, at, signedIn } | null, summary,
 *        rows }. `signedIn` is whether the claim made a test account (a run
 *        with none explored signed out). The summary line never names the
 *        persona: the console says it once, before the line.
 *        `available` is the operators' feature screens_explore for this app; the
 *        console shows nothing while it is false.
 *
 * Rows are written by the service role only (screen_coverage RLS); the
 * reconciliation rules are in _shared/screen-coverage.ts.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { workerCaptureRun } from '../../_shared/screens-capture-io.ts'
import { readWorkerCaptureProgress, SCREENS_EXPLORE_FLAG } from '../../_shared/screens-capture-queue.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { coverageRunSignedIn, coverageSummary, parseCoverageUpload, reconcileCoverage, type CoverageRow } from '../../_shared/screen-coverage.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'
import { canonicalRoute } from '../../_shared/app-sessions.ts'
import { readRows } from '../../_shared/paged-read.ts'

const RUN_ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_BODY_BYTES = 600 * 1024
const VISITS_WINDOW_MS = 7 * 86_400_000
const VISITS_READ = 2000
const ROW_COLUMNS = 'route_key, sources, status, reason, final_path, reached_via, surface_key, persona_id'

const clog = log.child('ux-capture-coverage')

type Db = ReturnType<typeof getServiceClient>

/** Routes the app's visitors opened in the last 7 days, each once. Best effort: none on an error. */
async function visitorRoutes(db: Db, projectId: string, now: Date): Promise<string[]> {
  const { data, error } = await readRows('session_page_views', (count) => db
    .from('session_page_views')
    .select('route', { count })
    .eq('project_id', projectId)
    .gte('ts', new Date(now.getTime() - VISITS_WINDOW_MS).toISOString())
    .order('ts', { ascending: false }), { atMost: VISITS_READ })
  if (error) return []
  // One page, one path: the console's old base path folds into its page (review r8 #30).
  return [...new Set(((data ?? []) as Array<{ route: string | null }>).map((r) => r.route).filter((r): r is string => typeof r === 'string' && r.startsWith('/')).map(canonicalRoute))]
}

const basePathOf = (startUrl: string | null | undefined): string | null => {
  try {
    const p = new URL(startUrl ?? '').pathname.replace(/\/+$/, '')
    return p || null
  } catch {
    return null
  }
}

export function registerUxCaptureCoverageRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/ux/captures/:runId/coverage', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), limitBody('coverage'), async (c) => {
    const userId = c.get('userId') as string
    const localRunId = c.req.param('runId')!
    if (!RUN_ID_RE.test(localRunId)) return jsonError(c, 'VALIDATION_ERROR', 'Bad run id.')
    const raw = await c.req.text().catch(() => '')
    if (raw.length > MAX_BODY_BYTES) return jsonError(c, 'TOO_LARGE', `A coverage map is at most ${MAX_BODY_BYTES / 1024} KB.`, 413)
    let body: { coverage?: unknown } | null = null
    try {
      body = JSON.parse(raw) as { coverage?: unknown }
    } catch {
      return jsonError(c, 'VALIDATION_ERROR', 'Send JSON: { "coverage": <coverage.json> }.')
    }
    const parsed = parseCoverageUpload(body?.coverage)
    if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message)

    // The app: the key's own, else the one named, as POST /v1/ux/captures decides it.
    const bound = c.get('authMethod') === 'apiKey' ? ((c.get('projectId') as string | undefined) ?? null) : null
    const named = c.req.header('x-mushi-project-id') ?? null
    if (named && !UUID_RE.test(named)) return jsonError(c, 'VALIDATION_ERROR', 'X-Mushi-Project-Id must be a UUID.')
    if (bound && named && bound.toLowerCase() !== named.toLowerCase()) return jsonError(c, 'FORBIDDEN', 'This key belongs to another app.', 403)
    const projectId = (bound ?? named)?.toLowerCase() ?? null
    if (!projectId) return jsonError(c, 'VALIDATION_ERROR', 'Name the app with the X-Mushi-Project-Id header.')
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot upload a coverage map.', 403)

    // A worker key: only the capture its own machine claimed (ADR 0079).
    const worker = await workerCaptureRun(c, db, projectId, localRunId)
    if (worker.worker && 'denied' in worker) return jsonError(c, 'NO_WORK_CLAIM', worker.denied.message, worker.denied.status)
    const { data: run, error: runErr } = await db.from('ux_runs').select('id, kind, status, start_url, current_progress').eq('project_id', projectId).eq('local_run_id', localRunId).maybeSingle()
    if (runErr) return dbError(c, runErr)
    const r = run as { id: string; kind: string; status: string; start_url: string | null; current_progress: unknown } | null
    if (!r || r.kind !== 'scorecard') return jsonError(c, 'NOT_FOUND', 'No scorecard run with that id in this app.', 404)
    if (worker.worker && 'run' in worker && worker.run.id !== r.id) return jsonError(c, 'NO_WORK_CLAIM', 'A worker key uploads only the capture it claimed.', 403)
    if (r.status !== 'running') return jsonError(c, 'RUN_ENDED', 'That run has ended. Send the coverage map before the run closes.', 409)

    // The persona is the one the run was queued with, never the upload's word for it.
    const progress = readWorkerCaptureProgress(r.current_progress)
    const personaId = progress?.explore?.persona?.id ?? null
    const now = new Date()
    const rows = reconcileCoverage(parsed.value, { visitorRoutes: await visitorRoutes(db, projectId, now), basePath: basePathOf(r.start_url) })
    const { error: delErr } = await db.from('screen_coverage').delete().eq('run_id', r.id)
    if (delErr) return dbError(c, delErr)
    if (rows.length) {
      const at = now.toISOString()
      const insert = rows.map((x) => ({ run_id: r.id, project_id: projectId, persona_id: personaId, ...x, created_at: at }))
      for (let i = 0; i < insert.length; i += 250) {
        const { error } = await db.from('screen_coverage').insert(insert.slice(i, i + 250))
        if (error) {
          clog.warn('coverage rows not saved', { runId: localRunId, err: errorForLog(error) })
          return dbError(c, error)
        }
      }
    }
    const summary = coverageSummary(rows, null)
    return c.json({ ok: true, data: { rows: rows.length, summary } })
  })

  app.get('/v1/admin/projects/:pid/ux-captures/coverage', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const available = await releaseFlagOn(db, projectId, SCREENS_EXPLORE_FLAG).catch(() => false)
    if (!available) return c.json({ ok: true, data: { available: false, run: null, summary: null, rows: [] } })
    const wanted = c.req.query('run')
    if (wanted !== undefined && !RUN_ID_RE.test(wanted)) return jsonError(c, 'VALIDATION_ERROR', 'Bad run id.')

    let runRowId: string | null = null
    if (wanted) {
      const { data } = await db.from('ux_runs').select('id').eq('project_id', projectId).eq('local_run_id', wanted).maybeSingle()
      runRowId = (data as { id?: string } | null)?.id ?? null
    } else {
      const { data, error } = await db.from('screen_coverage').select('run_id, created_at').eq('project_id', projectId).order('created_at', { ascending: false }).limit(1)
      if (error) return dbError(c, error)
      runRowId = ((data ?? []) as Array<{ run_id: string }>)[0]?.run_id ?? null
    }
    if (!runRowId) return c.json({ ok: true, data: { available: true, run: null, summary: null, rows: [] } })
    const [{ data: run }, { data: rows, error }] = await Promise.all([
      db.from('ux_runs').select('local_run_id, started_at, current_progress, has_account').eq('id', runRowId).maybeSingle(),
      db.from('screen_coverage').select(ROW_COLUMNS).eq('run_id', runRowId).order('route_key', { ascending: true }).limit(1000),
    ])
    if (error) return dbError(c, error)
    const rr = run as { local_run_id: string; started_at: string; current_progress: unknown; has_account?: boolean | null } | null
    const persona = readWorkerCaptureProgress(rr?.current_progress)?.explore?.persona?.label ?? null
    const list = (rows ?? []) as Array<CoverageRow & { persona_id: string | null }>
    return c.json({
      ok: true,
      data: {
        available: true,
        // null: the run did not record whether it signed in (older runs, local uploads), never "signed out".
        run: rr ? { runId: rr.local_run_id, persona, at: rr.started_at, signedIn: coverageRunSignedIn(rr.has_account) } : null,
        summary: coverageSummary(list, null),
        rows: list.map(({ persona_id: _p, ...x }) => x),
      },
    })
  })
}
