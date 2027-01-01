/**
 * FILE: packages/server/supabase/functions/api/routes/report-pipeline.ts
 * PURPOSE: One report's pipeline trail and its triage retry, for the report
 *          page's Pipeline strip (console, 2026-11-19: "when a report is stuck
 *          or failed, show which stage, how long each took, the error in plain
 *          words, and a button that retries that stage").
 *
 *   GET  /v1/admin/reports/:id/pipeline        the trail (_shared/report-pipeline-trail.ts)
 *   POST /v1/admin/reports/:id/pipeline/retry  { stage: 'triage' } re-runs fast-filter → classify-report
 *   POST /v1/admin/reports/:id/promote         a person confirms a machine guess is a bug (ADR 0075 §7):
 *                                              it leaves Signals, joins Bugs and gets its full diagnosis
 *
 *   The retry is for members (viewers are refused), rate-limited per person,
 *   and idempotent: a job the worker already has answers "already running"
 *   and fires nothing, and the job reset is a compare-and-set, so a double
 *   click spends AI budget once. Order: auth → validate → decide → rate limit
 *   → compare-and-set → trigger. A rate-limit backend failure refuses (503);
 *   it never lets the call through.
 *
 *   The other stages' retries already have routes, which the strip calls:
 *   the fix → POST /v1/admin/fixes/dispatch, CI → POST /v1/admin/pipeline/actions
 *   (ci_repair).
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { callerReachableProjectIds, canAccessReportProject, dbError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { triggerClassification } from '../helpers.ts'
import { applyTriageRetry, type TriggerClassification } from '../queue-actions.ts'
import { isHeldByLimit } from '../../_shared/diagnosis-limit.ts'
import { diagnosisLimitReached, releaseHeldReport, type ReleaseOutcome } from '../../_shared/diagnosis-limit-release.ts'
import { reportLane } from '../../_shared/report-signal.ts'
import { promoteSignalReport } from '../../_shared/signal-promote.ts'
import {
  buildReportTrail,
  triageRetryDecision,
  TRAIL_FIX_COLUMNS,
  TRAIL_QUEUE_COLUMNS,
  TRAIL_REPORT_COLUMNS,
  type TrailDeployRow,
  type TrailFixRow,
  type TrailQueueRow,
  type TrailReportRow,
} from '../../_shared/report-pipeline-trail.ts'

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>

/** Retries one person may start per hour, across reports. */
export const TRIAGE_RETRY_PER_HOUR = 30
export const TRIAGE_RETRY_RATE_SCOPE = 'report_pipeline_retry'
/** Promotions one person may start per hour (each one spends a diagnosis). */
const PROMOTE_PER_HOUR = 60
const PROMOTE_RATE_SCOPE = 'report_promote'

/** Stages whose retry this route runs; `diagnosis` re-runs the same chain. */
const TRIAGE_STAGES = new Set(['triage', 'diagnosis'])

export interface ReportPipelineDeps {
  now: () => Date
  trigger: TriggerClassification
  /** Starts the diagnosis of a report that waited for the plan limit. */
  release?: (db: Db, reportId: string) => Promise<ReleaseOutcome>
}

const defaultDeps: ReportPipelineDeps = {
  now: () => new Date(),
  trigger: (reportId, projectId) => triggerClassification(reportId, projectId),
}

/**
 * The report by id, then its app checked (canAccessReportProject), as the
 * other detail routes do: the console's pinned app must not hide a report of
 * another app the caller can open.
 */
async function loadReport(c: Ctx, db: Db, reportId: string): Promise<{ report: TrailReportRow & { project_id: string } } | { response: Response }> {
  const userId = c.get('userId') as string
  const notFound = () => ({ response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404) })
  const { data, error } = await db.from('reports').select(TRAIL_REPORT_COLUMNS).eq('id', reportId).maybeSingle()
  if (error) return { response: dbError(c, error) }
  if (!data) return notFound()
  const report = data as unknown as TrailReportRow & { project_id: string }
  if (!(await canAccessReportProject(c, db, userId, report.project_id))) return notFound()
  return { report }
}

/** For a report that waits for the plan limit: is the limit still reached? Not read for any other report. */
const limitReachedFor = (db: Db, report: TrailReportRow & { project_id: string }): Promise<boolean | null> =>
  isHeldByLimit(report) ? diagnosisLimitReached(db, report.project_id) : Promise.resolve(null)

async function loadQueue(db: Db, reportId: string): Promise<{ rows: TrailQueueRow[] } | { error: { message: string } }> {
  const { data, error } = await db.from('processing_queue').select(TRAIL_QUEUE_COLUMNS).eq('report_id', reportId).order('created_at', { ascending: true }).limit(20)
  if (error) return { error }
  return { rows: (data ?? []) as unknown as TrailQueueRow[] }
}

/** 8 to 31 hex digits: the short id a tab title or a pasted link carries. @internal Exported for unit tests. */
export const SHORT_REPORT_ID = /^[0-9a-f]{8,31}$/i

/**
 * The lowest and highest UUID that start with `prefix`, for a range read.
 * @internal Exported for unit tests.
 */
export function uuidPrefixRange(prefix: string): { lo: string; hi: string } {
  const p = prefix.toLowerCase()
  const fmt = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  return { lo: fmt(p.padEnd(32, '0')), hi: fmt(p.padEnd(32, 'f')) }
}

export function registerReportPipelineRoutes(app: Hono<{ Variables: Variables }>, deps: ReportPipelineDeps = defaultDeps): void {
  // ── A short report id ("2ce67a45", from a tab title) to the report ──
  // Live walk 2026-12-01 (N1): /reports/4fd50db7 showed "404 · REPORT … retention-swept … add
  // ?project=<uuid>". One match in the caller's apps answers its id and app; none or several is a
  // plain not found. Only the caller's own apps are searched.
  app.get('/v1/admin/report-id/:prefix', jwtAuth, async (c: Ctx) => {
    const prefix = (c.req.param('prefix') ?? '').trim()
    const notFound = () => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No report starts with that id.' } }, 404)
    if (!SHORT_REPORT_ID.test(prefix)) return notFound()
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const projectIds = await callerReachableProjectIds(c, db, userId)
    if (projectIds.length === 0) return notFound()
    const { lo, hi } = uuidPrefixRange(prefix)
    const { data, error } = await db
      .from('reports')
      .select('id, project_id')
      .gte('id', lo)
      .lte('id', hi)
      .in('project_id', projectIds)
      .limit(2)
    if (error) return dbError(c, error)
    const rows = (data ?? []) as Array<{ id: string; project_id: string }>
    if (rows.length !== 1) return notFound()
    return c.json({ ok: true, data: { id: rows[0]!.id, project_id: rows[0]!.project_id } })
  })

  app.get('/v1/admin/reports/:id/pipeline', jwtAuth, async (c: Ctx) => {
    const idParsed = parseUuidParam(c)
    if (!idParsed.ok) return idParsed.error
    const db = getServiceClient()
    const loaded = await loadReport(c, db, idParsed.value)
    if ('response' in loaded) return loaded.response
    const { report } = loaded

    const queue = await loadQueue(db, report.id)
    if ('error' in queue) return dbError(c, queue.error)

    const { data: fixData, error: fixErr } = await db
      .from('fix_attempts')
      .select(TRAIL_FIX_COLUMNS)
      .eq('report_id', report.id)
      .eq('project_id', report.project_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (fixErr) return dbError(c, fixErr)
    const fix = (fixData ?? null) as unknown as TrailFixRow | null

    // Deploys only matter once merged; a failed read leaves the Live stage unknown, never the page broken.
    let deploys: TrailDeployRow[] = []
    // Shipped through its own PR or a batch (2026-12-05).
    const shippedAt = fix?.shipped_at ?? fix?.merged_at ?? null
    if (shippedAt) {
      // A new fix needs the app's newest deploys, of any age (the last one may be older than the
      // merge). An old one needs the first after it: newest first would stop before reaching them.
      const recent = deps.now().getTime() - Date.parse(shippedAt) < 14 * 86_400_000
      const rows = db.from('deploy_observations').select('observed_at, observed_version, ok, observed_commit, environment').eq('project_id', report.project_id)
      const { data: d, error: dErr } = await (recent ? rows : rows.gte('observed_at', shippedAt)).order('observed_at', { ascending: !recent }).limit(200)
      if (!dErr) deploys = (d ?? []) as TrailDeployRow[]
    }

    const trail = buildReportTrail({ report, queue: queue.rows, fix, deploys, now: deps.now(), limitReached: await limitReachedFor(db, report) })
    return c.json({ ok: true, data: { reportId: report.id, fixId: fix?.id ?? null, generatedAt: deps.now().toISOString(), ...trail } })
  })

  app.post('/v1/admin/reports/:id/pipeline/retry', jwtAuth, async (c: Ctx) => {
    const idParsed = parseUuidParam(c)
    if (!idParsed.ok) return idParsed.error
    const body = (await c.req.json().catch(() => ({}))) as { stage?: unknown }
    const stage = typeof body.stage === 'string' ? body.stage : ''
    if (!TRIAGE_STAGES.has(stage)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'stage must be "triage" or "diagnosis". A fix is retried with POST /v1/admin/fixes/dispatch, red CI with the pipeline action ci_repair.',
          },
        },
        400,
      )
    }

    const userId = c.get('userId') as string
    const db = getServiceClient()
    const loaded = await loadReport(c, db, idParsed.value)
    if ('response' in loaded) return loaded.response
    const { report } = loaded

    const access = await userCanAccessProject(db, userId, report.project_id)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404)
    const viewerDenied = denyViewerWrite(c, access.role, 're-run triage')
    if (viewerDenied) return viewerDenied

    const queue = await loadQueue(db, report.id)
    if ('error' in queue) return dbError(c, queue.error)

    const now = deps.now()
    const decision = triageRetryDecision(report, queue.rows, now.getTime(), await limitReachedFor(db, report))
    if (decision.kind === 'deny') {
      return c.json({ ok: false, error: { code: 'NOT_RETRYABLE', message: decision.reason } }, 409)
    }
    if (decision.kind === 'already') {
      return c.json({ ok: true, data: { outcome: 'already', message: decision.reason } })
    }

    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: userId,
      p_scope: TRIAGE_RETRY_RATE_SCOPE,
      p_max_per_window: TRIAGE_RETRY_PER_HOUR,
      p_window: '1 hour',
    })
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded')
      if (limited) c.header('Retry-After', '3600')
      return c.json(
        {
          ok: false,
          error: limited
            ? { code: 'RATE_LIMITED', message: `At most ${TRIAGE_RETRY_PER_HOUR} triage retries an hour. Try again later.` }
            : { code: 'RATE_LIMIT_UNAVAILABLE', message: 'The retry did not start. Try again in a moment.' },
        },
        limited ? 429 : 503,
      )
    }

    if (isHeldByLimit(report)) {
      const outcome = await (deps.release ?? releaseHeldReport)(db, report.id)
      if (outcome === 'failed') {
        return c.json({ ok: false, error: { code: 'RETRY_FAILED', message: 'The diagnosis did not start. Try again in a moment.' } }, 500)
      }
      if (outcome === 'started') {
        await logAudit(db, report.project_id, userId, 'settings.updated', 'queue', report.id, { kind: 'retry_triage', stage }).catch(() => {})
      }
      return c.json({ ok: true, data: outcome === 'started'
        ? { outcome: 'queued', message: 'The diagnosis is running. This page updates when it finishes.' }
        : { outcome: 'already', message: 'The diagnosis started a moment ago.' } })
    }

    const result = await applyTriageRetry(db, { report, projectId: report.project_id, job: decision.job }, deps.trigger, now)
    if (result.outcome === 'error') {
      return c.json({ ok: false, error: { code: 'RETRY_FAILED', message: result.message } }, 500)
    }
    if (result.outcome === 'queued') {
      await logAudit(db, report.project_id, userId, 'settings.updated', 'queue', report.id, { kind: 'retry_triage', stage }).catch(() => {})
    }
    return c.json({ ok: true, data: { outcome: result.outcome, message: result.message } })
  })

  // ── Promote a machine guess to a bug (ADR 0075 §7) ──
  // Signals are not diagnosed or counted until a person says they are real.
  // Promoting stamps who and when (the `lane` column then reads 'bug'), puts
  // the report back to New and re-runs triage; fast-filter sends a promoted
  // report on to the full diagnosis, which the plan counts.
  // Order: auth → load → member check → decide → rate limit → compare-and-set → trigger.
  app.post('/v1/admin/reports/:id/promote', jwtAuth, async (c: Ctx) => {
    const idParsed = parseUuidParam(c)
    if (!idParsed.ok) return idParsed.error
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const notFound = () => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404)

    const { data, error } = await db
      .from('reports')
      .select('id, project_id, status, source, description, lane, signal_promoted_at, stage2_analysis')
      .eq('id', idParsed.value)
      .maybeSingle()
    if (error) return dbError(c, error)
    if (!data) return notFound()
    const row = data as {
      id: string
      project_id: string
      status: string | null
      source: string | null
      description: string | null
      lane: string | null
      signal_promoted_at: string | null
      stage2_analysis?: unknown
    }
    if (!(await canAccessReportProject(c, db, userId, row.project_id))) return notFound()
    const access = await userCanAccessProject(db, userId, row.project_id)
    if (!access.allowed) return notFound()
    const viewerDenied = denyViewerWrite(c, access.role, 'promote a signal')
    if (viewerDenied) return viewerDenied

    if (row.signal_promoted_at) {
      return c.json({ ok: true, data: { outcome: 'already', message: 'This is already a bug.' } })
    }
    if (reportLane(row) !== 'signal') {
      return c.json({ ok: false, error: { code: 'NOT_A_SIGNAL', message: 'This is already a bug, not a signal.' } }, 409)
    }
    if (row.status === 'dismissed') {
      return c.json(
        { ok: false, error: { code: 'DISMISSED', message: 'This signal was dismissed. Reopen it before you promote it.' } },
        409,
      )
    }

    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: userId,
      p_scope: PROMOTE_RATE_SCOPE,
      p_max_per_window: PROMOTE_PER_HOUR,
      p_window: '1 hour',
    })
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded')
      if (limited) c.header('Retry-After', '3600')
      return c.json(
        {
          ok: false,
          error: limited
            ? { code: 'RATE_LIMITED', message: `At most ${PROMOTE_PER_HOUR} promotions an hour. Try again later.` }
            : { code: 'RATE_LIMIT_UNAVAILABLE', message: 'The promotion did not start. Try again in a moment.' },
        },
        limited ? 429 : 503,
      )
    }

    // A guess filed before signals existed may already have its full diagnosis
    // (live walk 2026-12-01: one had a diagnosis, three fix attempts and a
    // closed PR, and Promote moved it from Classified back to New). It keeps
    // its diagnosis and becomes a Classified bug; nothing is run again.
    const diagnosed = row.stage2_analysis != null && typeof row.stage2_analysis === 'object'
    // The one promotion (_shared/signal-promote.ts), shared with Sentry
    // intake's threshold promotion (ADR 0076). Compare-and-set: a double click
    // promotes (and spends a diagnosis) once.
    const outcome = await promoteSignalReport(db, {
      reportId: row.id,
      projectId: row.project_id,
      trigger: deps.trigger,
      now: deps.now(),
      promotedBy: userId,
      diagnosed,
    })
    if (outcome === 'error') {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'The promotion did not save. Try again in a moment.' } }, 500)
    }
    if (outcome === 'already') {
      return c.json({ ok: true, data: { outcome: 'already', message: 'Someone promoted this a moment ago.' } })
    }

    if (outcome === 'kept') {
      await logAudit(db, row.project_id, userId, 'report.triaged', 'report', row.id, { kind: 'signal_promoted', source: row.source, kept_diagnosis: true }).catch(() => {})
      return c.json({ ok: true, data: { outcome: 'promoted', diagnosis: 'kept', message: 'It is in Bugs now, with the diagnosis it already had.' } })
    }

    await logAudit(db, row.project_id, userId, 'report.triaged', 'report', row.id, { kind: 'signal_promoted', source: row.source }).catch(() => {})
    if (outcome === 'promoted_not_diagnosed') {
      // The report is a bug now; only its diagnosis did not start. The page's
      // Diagnose again button (pipeline retry) can start it.
      return c.json({ ok: true, data: { outcome: 'promoted', diagnosis: 'not_started', message: 'It is in Bugs now. The diagnosis did not start; run it again from the bug page.' } })
    }
    return c.json({ ok: true, data: { outcome: 'promoted', diagnosis: 'started', message: 'It is in Bugs now. Mushi Mushi is diagnosing it.' } })
  })
}
