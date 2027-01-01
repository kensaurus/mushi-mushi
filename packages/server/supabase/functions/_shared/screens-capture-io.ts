/**
 * FILE: packages/server/supabase/functions/_shared/screens-capture-io.ts
 * PURPOSE: The database side of Screens captures a local worker runs (ADR
 *          0079), shared by `api-loop` (Capture now, build ready, the card)
 *          and `api-ext` (the worker's claim and its end):
 *
 *            - whether a computer of the person's can capture this app now;
 *            - (queueing one capture is screens-capture-plan.ts, api-loop only);
 *            - stopping a capture that waited too long or whose computer
 *              stopped answering, with its reason and its budget given back;
 *            - the run a worker key may upload into: only the one its own
 *              machine holds an active capture claim on.
 *
 *          The rules are in screens-capture-queue.ts.
 */

import type { Context } from 'npm:hono@4'
import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { freshEyesRunner, type Runner, type RunnerHost, type RunnerLane } from './fresh-eyes-queue.ts'
import { releaseRunBudget } from './llm-reservations.ts'
import { isWorkerOnlyKey } from './work-claims.ts'
import { CAPTURE_CLAIM_KIND, CAPTURE_TAKE, queuedCaptureExpiry, readWorkerCaptureProgress, uxRunAfterCaptureClaim } from './screens-capture-queue.ts'

type Db = ReturnType<typeof getServiceClient>

const clog = log.child('screens-capture')

export const CAPTURE_RUN_COLUMNS = 'id, local_run_id, project_id, status, started_at, error, claim_id, current_progress'

export interface CaptureRunRow {
  id: string
  local_run_id: string
  project_id: string
  status: string
  started_at: string
  error: string | null
  claim_id: string | null
  current_progress: unknown
}

/**
 * Whether a computer of the person's can capture this app now, and the CLI
 * version on it (for the card's line). `take`: 'screens_capture' for a phone
 * app (ADR 0079), 'screens_web' for a website's signed-in pages (ADR 0110).
 */
export async function readCaptureRunner(db: Db, projectId: string, now: Date, take: string = CAPTURE_TAKE): Promise<{ runner: Runner; version: string | null } | { error: { message: string } }> {
  const none = { runner: freshEyesRunner([], [], new Map(), now, take), version: null }
  const { data: lanes, error } = await db.from('work_lanes').select('host_id, mode, paused, drain, stop_at, concurrency').eq('project_id', projectId)
  if (error) return ['42P01', 'PGRST205'].includes((error as { code?: string }).code ?? '') ? none : { error }
  const laneRows = (lanes ?? []) as RunnerLane[]
  const hostIds = [...new Set(laneRows.map((l) => l.host_id))]
  if (hostIds.length === 0) return none
  const [hosts, claims] = await Promise.all([
    db.from('work_hosts').select('id, hostname, platform, last_heartbeat_at, revoked_at, takes, mushi_version').in('id', hostIds),
    db.from('work_claims').select('host_id').in('host_id', hostIds).eq('status', 'active').gt('lease_until', now.toISOString()),
  ])
  if (hosts.error) return { error: hosts.error }
  if (claims.error) return { error: claims.error }
  const active = new Map<string, number>()
  for (const c of (claims.data ?? []) as Array<{ host_id: string }>) active.set(c.host_id, (active.get(c.host_id) ?? 0) + 1)
  const hostRows = (hosts.data ?? []) as Array<RunnerHost & { mushi_version?: string | null }>
  const runner = freshEyesRunner(laneRows, hostRows, active, now, take)
  const version = hostRows.find((h) => h.hostname === runner.hostname && !h.revoked_at)?.mushi_version ?? null
  return { runner, version }
}

/**
 * The app's newest worker captures (any status), newest first. `platforms`:
 * the phone card reads android only, the signed-in card web only; one open
 * capture per app holds across both (the unique index), so the open one is
 * looked up in both.
 */
export async function workerCaptureRuns(db: Db, projectId: string, limit = 10, platforms: ReadonlyArray<'android' | 'web'> = ['android']): Promise<CaptureRunRow[]> {
  const { data, error } = await db
    .from('ux_runs')
    .select(CAPTURE_RUN_COLUMNS)
    .eq('project_id', projectId)
    .eq('kind', 'scorecard')
    .in('platform', [...platforms])
    .order('started_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`worker captures unreadable: ${error.message}`)
  return ((data ?? []) as CaptureRunRow[]).filter((r) => {
    const p = readWorkerCaptureProgress(r.current_progress)
    return !!p && platforms.includes(p.platform)
  })
}

/** The app's open worker capture (queued or running, phone or web), or null. */
export async function openWorkerCapture(db: Db, projectId: string): Promise<CaptureRunRow | null> {
  return (await workerCaptureRuns(db, projectId, 10, ['android', 'web'])).find((r) => r.status === 'queued' || r.status === 'running') ?? null
}

/** End a capture run that has not ended: its status and reason, its budget given back. */
async function failRun(db: Db, run: Pick<CaptureRunRow, 'id'>, patch: Record<string, unknown>, now: Date): Promise<boolean> {
  const at = now.toISOString()
  const { data, error } = await db.from('ux_runs').update({ ...patch, finished_at: at, updated_at: at }).eq('id', run.id).in('status', ['queued', 'running']).select('id')
  if (error) {
    clog.warn('capture run not ended', { runId: run.id, err: errorForLog(error) })
    return false
  }
  if (!data || (data as unknown[]).length === 0) return false
  if ((await releaseRunBudget(db, run.id)) === null) clog.warn('capture reservation not released', { runId: run.id })
  return true
}

/** Stop the app's queued captures that waited too long (no build, or no computer took it). */
export async function expireQueuedCaptures(db: Db, projectId: string, now: Date): Promise<number> {
  const { data, error } = await db.from('ux_runs').select(CAPTURE_RUN_COLUMNS).eq('project_id', projectId).eq('kind', 'scorecard').eq('status', 'queued').limit(20)
  if (error) {
    clog.warn('queued captures unreadable', { projectId, err: errorForLog(error) })
    return 0
  }
  let n = 0
  for (const run of (data ?? []) as CaptureRunRow[]) {
    const p = readWorkerCaptureProgress(run.current_progress)
    if (!p) continue
    const why = queuedCaptureExpiry(p, run.started_at, now)
    if (why && (await failRun(db, run, { status: 'failed', error: why }, now))) n++
  }
  return n
}

/** The run row after its capture claim ended (done, or the lease ran out). Leaves a run the upload already closed alone. */
export async function endCaptureRun(db: Db, uxRunId: string | null, outcome: string, detail: string | null, now: Date): Promise<void> {
  if (!uxRunId) return
  const { data, error } = await db.from('ux_runs').select('id, status').eq('id', uxRunId).maybeSingle()
  if (error || !data) return
  const patch = uxRunAfterCaptureClaim(outcome, detail, (data as { status: string }).status)
  if (patch) await failRun(db, { id: uxRunId }, patch, now)
}

/**
 * A running capture whose claim's lease ran out while nobody claimed for the
 * app (the worker sweep runs on claims only): expire the claim and end the
 * run, so the card never says "taking the screens" for a computer that left.
 */
export async function settleStaleCapture(db: Db, run: CaptureRunRow, now: Date): Promise<boolean> {
  if (run.status !== 'running' || !run.claim_id) return false
  const { data } = await db
    .from('work_claims')
    .update({ status: 'expired', outcome: 'lease_expired', failure_kind: 'infra', finished_at: now.toISOString(), updated_at: now.toISOString(), detail: 'The worker stopped renewing its lease (it was stopped, lost its network or crashed).' })
    .eq('id', run.claim_id)
    .eq('status', 'active')
    .lt('lease_until', now.toISOString())
    .select('id')
  if (!data || (data as unknown[]).length === 0) return false
  await endCaptureRun(db, run.id, 'lease_expired', null, now)
  return true
}

/** Mark a queued capture failed with its reason (the dispatch or the build could not start). */
export async function failQueuedCapture(db: Db, runId: string, why: string, now: Date): Promise<void> {
  await failRun(db, { id: runId }, { status: 'failed', error: why.slice(0, 1000) }, now)
}

// ── A worker key's uploads ──────────────────────────────────────────────────

/**
 * For a local worker's key (worker:run without mcp:write): the capture run
 * its own machine (work_hosts with this key, not revoked) holds an active,
 * unexpired capture claim on in this app, or the refusal. Null `run` for
 * every other caller. `localRunId`, when named, must be that run.
 */
export async function workerCaptureRun(
  c: Context,
  db: Db,
  projectId: string,
  localRunId: string | null,
): Promise<{ worker: false } | { worker: true; run: { id: string; local_run_id: string; status: string } } | { worker: true; denied: { message: string; status: 403 | 503 } }> {
  if (!isWorkerOnlyKey(c)) return { worker: false }
  const deny = (message: string, status: 403 | 503 = 403) => ({ worker: true as const, denied: { message, status } })
  const keyId = c.get('apiKeyId') as string | undefined
  if (!keyId) return deny('A worker key uploads only the capture it claimed.')
  const { data: hosts, error: hostErr } = await db.from('work_hosts').select('id').eq('api_key_id', keyId).is('revoked_at', null)
  if (hostErr) return deny('Could not read the worker. Try again in a minute.', 503)
  const hostIds = ((hosts ?? []) as Array<{ id: string }>).map((h) => h.id)
  if (!hostIds.length) return deny('This worker was revoked in the console.')
  const { data: claims, error } = await db
    .from('work_claims')
    .select('ux_run_id')
    .in('host_id', hostIds)
    .eq('project_id', projectId)
    .eq('kind', CAPTURE_CLAIM_KIND)
    .eq('status', 'active')
    .gt('lease_until', new Date().toISOString())
    .limit(5)
  if (error) return deny('Could not read the worker claim. Try again in a minute.', 503)
  const runIds = ((claims ?? []) as Array<{ ux_run_id: string | null }>).map((x) => x.ux_run_id).filter((x): x is string => !!x)
  if (!runIds.length) return deny('This worker holds no active capture of this app (the lease ran out, or it ended).')
  const { data: runs, error: runErr } = await db.from('ux_runs').select('id, local_run_id, status, kind').in('id', runIds).eq('project_id', projectId)
  if (runErr) return deny('Could not read the capture. Try again in a minute.', 503)
  const own = ((runs ?? []) as Array<{ id: string; local_run_id: string; status: string; kind: string }>).filter((r) => r.kind === 'scorecard')
  const run = localRunId ? own.find((r) => r.local_run_id === localRunId) : own[0]
  if (!run) return deny('A worker key uploads only the capture it claimed.')
  return { worker: true, run }
}
