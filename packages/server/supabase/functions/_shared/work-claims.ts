/**
 * FILE: packages/server/supabase/functions/_shared/work-claims.ts
 * PURPOSE: The local-worker lease (ADR 0048), as every dispatcher reads it.
 *
 *          `mushi work --daemon` claims a report through POST /v1/worker/claim:
 *          a `work_claims` row, at most one active per report
 *          (uq_work_claims_active_report), 45 min, renewed by the heartbeat.
 *          Until it ends, nothing else may start an agent on that report:
 *          dispatchFixForReport (spend-down, skill-run rounds, Slack, Linear),
 *          spend-down's candidate list, fix-worker just before it starts an
 *          agent, and skill-runs. Before this, only the CLI checked
 *          (`hasLiveAttempt`), so a cloud dispatch and a local lane could both
 *          take one report.
 *
 *          A claim counts while `status = 'active' AND lease_until > now`: a
 *          dead daemon blocks nobody once its lease runs out, even before
 *          anything marks it expired.
 *
 *          Failing the right way: a missing table (42P01, or PostgREST's
 *          PGRST205 when its schema cache has no such table; the migration is
 *          not applied yet) means no claim can exist, so callers go on; it is
 *          logged once. Any other read error comes back as an error, and the
 *          caller skips the reports this tick rather than dispatching blind.
 *
 *          Also the claim check for a `worker:run` key on the fix routes in
 *          `api` (POST /v1/admin/fixes, PATCH /v1/admin/fixes/:id, POST
 *          /v1/admin/fixes/:id/review): such a key records fixes only on a
 *          report its own host holds an active claim on. Kept small: `api` is
 *          at Supabase's 5 MB deploy limit.
 */

import { reportsWithActiveAsk } from './person-changes-db.ts'
import type { Context } from 'npm:hono@4'
import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { CAPTURES_ONLY_QUEUE_REFUSAL, takesCapturesOnly } from './work-lanes.ts'
import { driftConfirmBlocks } from './security-check/drift-confirm.ts'
import { UPKEEP_NO_CHANGES } from './upkeep-link.ts'
import { upkeepReports } from './upkeep-link-db.ts'

type Db = ReturnType<typeof getServiceClient>

/** How long a claim holds without a renewal (the heartbeat renews it every 60 s). */
export const WORK_LEASE_MS = 45 * 60_000

const TABLE_MISSING = new Set(['42P01', 'PGRST205'])
const IN_CHUNK = 100
let warnedMissing = false

function missingTable(error: { code?: string } | null | undefined): boolean {
  if (!error?.code || !TABLE_MISSING.has(error.code)) return false
  if (!warnedMissing) {
    warnedMissing = true
    log.child('work-claims').error('work_claims is missing: apply migration 20261027150000_local_workers; until then no local claim is checked')
  }
  return true
}

/**
 * Report ids among `reportIds` that a local worker holds an active, unexpired
 * claim on. `{ error }` on a failed read: skip those reports this tick.
 */
export async function localWorkClaims(db: Db, reportIds: readonly string[], now: Date = new Date()): Promise<{ ids: Set<string> } | { error: string }> {
  const ids = new Set<string>()
  const unique = [...new Set(reportIds)]
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const { data, error } = await db
      .from('work_claims')
      .select('report_id')
      .in('report_id', unique.slice(i, i + IN_CHUNK))
      .eq('status', 'active')
      .gt('lease_until', now.toISOString())
    if (error) {
      if (missingTable(error)) return { ids }
      return { error: error.message }
    }
    for (const row of (data ?? []) as Array<{ report_id: string }>) ids.add(row.report_id)
  }
  return { ids }
}

/**
 * Report ids among `reportIds` an agent already works on: a local worker's
 * claim, or a person's ask for changes to the report's open pull request
 * (MB-007). Two agents never push to one branch. `{ error }` on a failed
 * read: skip those reports this tick.
 */
export async function activeWorkClaims(db: Db, reportIds: readonly string[], now: Date = new Date()): Promise<{ ids: Set<string> } | { error: string }> {
  const held = await localWorkClaims(db, reportIds, now)
  if ('error' in held) return held
  const unique = [...new Set(reportIds)]
  try {
    for (let i = 0; i < unique.length; i += IN_CHUNK) {
      for (const id of await reportsWithActiveAsk(db as never, unique.slice(i, i + IN_CHUNK), now)) held.ids.add(id)
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  return held
}

/** dispatch_metadata.together.report_ids (fix-together.ts), read here without that module's weight. */
function togetherIds(meta: unknown): string[] {
  const t = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).together : null
  const ids = t && typeof t === 'object' ? (t as Record<string, unknown>).report_ids : null
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
}

/**
 * Every report of the app a cloud fix job is queued or running for: the job's
 * own report, and the other reports of a combined fix (ADR 0111), which are
 * only in its metadata. `{ error }` on a failed read.
 */
export async function cloudFixesInFlight(db: Db, projectId: string): Promise<{ ids: Set<string> } | { error: string }> {
  const { data, error } = await db.from('fix_dispatch_jobs').select('report_id, dispatch_metadata').eq('project_id', projectId).in('status', ['queued', 'running'])
  if (error) return { error: error.message }
  const ids = new Set<string>()
  for (const j of (data ?? []) as Array<{ report_id: string | null; dispatch_metadata: unknown }>) {
    for (const id of [j.report_id, ...togetherIds(j.dispatch_metadata)]) if (id) ids.add(id)
  }
  return { ids }
}

/**
 * The second look that closes the race of ADR 0048, right after a report's
 * claim is stored: did a cloud fix start on it since the candidates were read?
 * fix-worker marks its job running before it reads the lease, so whichever
 * side writes last sees the other. When one did, the claim ends as `stopped`:
 * that frees the report at once (`skipped` would keep it from every lane for
 * hours) and writes the run's end in the audit trail (ADR 0090). A combined
 * fix's child also leaves its lead, so nothing that later happens to the lead
 * is written on it. A failed read gives the claim back too, and throws.
 */
export async function claimYieldsToCloudFix(db: Db, claim: { id: string; reportId: string; projectId: string; child?: boolean }, now: Date): Promise<boolean> {
  const jobs = await cloudFixesInFlight(db, claim.projectId)
  if ('ids' in jobs && !jobs.ids.has(claim.reportId)) return false
  const at = now.toISOString()
  const detail = 'error' in jobs ? 'Not started: could not read whether a cloud fix works on this report.' : 'Not started: a cloud fix already works on this report.'
  const { error } = await db
    .from('work_claims')
    .update({ status: 'done', outcome: 'stopped', finished_at: at, updated_at: at, detail, ...(claim.child ? { combined_into: null } : {}) })
    .eq('id', claim.id)
  if (error) throw new Error(`claim not given back: ${error.message}`)
  if ('error' in jobs) throw new Error(`dispatch jobs read failed: ${jobs.error}`)
  return true
}

/** A queue holds its reports for its lane only while the lane's machine has sent a heartbeat this recently. */
export const QUEUE_HOLD_MS = 24 * 3_600_000

/**
 * True when a queue row reserves its report for its lane: the lane will take
 * it (a `fix` lane takes any report, a `skill` lane only a skill-run round),
 * and its machine is alive (not revoked, a heartbeat within QUEUE_HOLD_MS).
 * A dead or revoked machine, or a lane in another mode, reserves nothing, so
 * a queue row never strands a report (ADR 0048: a dead daemon blocks nobody).
 */
export function queueRowReserves(
  lane: { mode: string } | undefined,
  host: { revoked_at: string | null; last_heartbeat_at: string | null } | undefined,
  reportSource: string | null | undefined,
  now: Date,
): boolean {
  if (!lane || !host || host.revoked_at || !host.last_heartbeat_at) return false
  if (now.getTime() - Date.parse(host.last_heartbeat_at) > QUEUE_HOLD_MS) return false
  if (lane.mode === 'fix') return true
  return lane.mode === 'skill' && reportSource === 'skill_run'
}

/**
 * Report ids among `reportIds` that a local worker lane's queue reserves
 * (other than `exceptLaneId`; queueRowReserves). A person (or a skill run,
 * ADR 0042 amendment) chose that machine, so spend-down and other lanes leave
 * the report while the machine is alive. `{ error }` on a failed read, as
 * activeWorkClaims.
 */
export async function queuedForLocalLanes(db: Db, reportIds: readonly string[], exceptLaneId?: string, now: Date = new Date()): Promise<{ ids: Set<string> } | { error: string }> {
  const ids = new Set<string>()
  const unique = [...new Set(reportIds)]
  const rows: Array<{ report_id: string; lane_id: string }> = []
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const { data, error } = await db.from('work_queue').select('report_id, lane_id').in('report_id', unique.slice(i, i + IN_CHUNK))
    if (error) {
      if (missingTable(error)) return { ids }
      return { error: error.message }
    }
    rows.push(...((data ?? []) as Array<{ report_id: string; lane_id: string }>).filter((r) => r.lane_id !== exceptLaneId))
    // A report inside a combined fix queued in a lane (ADR 0111) is reserved like a queued one.
    const part = new Set(unique.slice(i, i + IN_CHUNK))
    const { data: combinedRows, error: combinedErr } = await db
      .from('work_queue')
      .select('lane_id, combined_report_ids')
      .overlaps('combined_report_ids', [...part])
    if (combinedErr && combinedErr.code !== '42703' && !missingTable(combinedErr)) return { error: combinedErr.message }
    for (const r of (combinedRows ?? []) as Array<{ lane_id: string; combined_report_ids: string[] | null }>) {
      if (r.lane_id === exceptLaneId) continue
      for (const id of r.combined_report_ids ?? []) if (part.has(id)) rows.push({ report_id: id, lane_id: r.lane_id })
    }
  }
  if (rows.length === 0) return { ids }
  const laneIds = [...new Set(rows.map((r) => r.lane_id))]
  const { data: lanes, error: laneErr } = await db.from('work_lanes').select('id, mode, host_id').in('id', laneIds)
  if (laneErr) return { error: laneErr.message }
  const laneById = new Map(((lanes ?? []) as Array<{ id: string; mode: string; host_id: string }>).map((l) => [l.id, l]))
  const hostIds = [...new Set([...laneById.values()].map((l) => l.host_id))]
  const { data: hosts, error: hostErr } = hostIds.length ? await db.from('work_hosts').select('id, revoked_at, last_heartbeat_at').in('id', hostIds) : { data: [], error: null }
  if (hostErr) return { error: hostErr.message }
  const hostById = new Map(((hosts ?? []) as Array<{ id: string; revoked_at: string | null; last_heartbeat_at: string | null }>).map((h) => [h.id, h]))
  const skillReports = [...new Set(rows.filter((r) => laneById.get(r.lane_id)?.mode === 'skill').map((r) => r.report_id))]
  const sourceById = new Map<string, string | null>()
  if (skillReports.length) {
    const { data: reps, error: repErr } = await db.from('reports').select('id, source').in('id', skillReports)
    if (repErr) return { error: repErr.message }
    for (const r of (reps ?? []) as Array<{ id: string; source: string | null }>) sourceById.set(r.id, r.source)
  }
  for (const r of rows) {
    const lane = laneById.get(r.lane_id)
    if (queueRowReserves(lane, lane ? hostById.get(lane.host_id) : undefined, sourceById.get(r.report_id), now)) ids.add(r.report_id)
  }
  return { ids }
}

/** Lane modes whose lanes take reports from a queue. A conflicts or audit lane never reads one. */
export const QUEUE_MODES: readonly string[] = ['fix', 'followups', 'skill']

/** One report: held by a local worker right now? `null` on a failed read (treat as held). */
export async function reportHasActiveWorkClaim(db: Db, reportId: string, now: Date = new Date()): Promise<boolean | null> {
  const res = await activeWorkClaims(db, [reportId], now)
  if ('error' in res) return null
  return res.ids.has(reportId)
}

/**
 * True when the request comes with a `worker:run` key that is not also an
 * mcp:write key: such a caller may record fixes only on its own claims.
 */
export function isWorkerOnlyKey(c: Context): boolean {
  if (c.get('authMethod') !== 'apiKey') return false
  const scopes = (c.get('apiKeyScopes') as string[] | undefined) ?? []
  return scopes.includes('worker:run') && !scopes.includes('mcp:write')
}

/**
 * For a worker-only key: a 403 unless one of its own hosts (work_hosts with
 * this api_key_id, not revoked) holds an active, unexpired claim on the
 * report. Null for every other caller, and when the claim is there.
 */
export async function workerClaimDenial(c: Context, db: Db, reportId: string | null | undefined, now: Date = new Date()): Promise<Response | null> {
  if (!isWorkerOnlyKey(c)) return null
  const deny = (message: string, status: 403 | 503 = 403) => c.json({ ok: false, error: { code: 'NO_WORK_CLAIM', message } }, status)
  const keyId = c.get('apiKeyId') as string | undefined
  if (!reportId || !keyId) return deny('A worker key records fixes only on a report it claimed.')
  const { data: claims, error } = await db
    .from('work_claims')
    .select('id, host_id')
    .eq('report_id', reportId)
    .eq('status', 'active')
    .gt('lease_until', now.toISOString())
    .limit(1)
  if (error) return deny('Could not read the worker claim. Try again in a minute.', 503)
  const claim = ((claims ?? []) as Array<{ id: string; host_id: string }>)[0]
  if (!claim) return deny('This worker holds no active claim on that report (claim it with POST /v1/worker/claim first, or the lease ran out).')
  const { data: host, error: hostErr } = await db
    .from('work_hosts')
    .select('id')
    .eq('id', claim.host_id)
    .eq('api_key_id', keyId)
    .is('revoked_at', null)
    .maybeSingle()
  if (hostErr) return deny('Could not read the worker claim. Try again in a minute.', 503)
  if (!host) return deny('Another worker holds the claim on that report.')
  return null
}

/** A lane a caller may put reports into, or why not. */
export type QueueLane = { id: string; projectId: string; hostId: string }

/**
 * The lane `laneId`, when it serves `projectId` and belongs to the caller: its
 * host's owner is `userId`, and for a worker key its host sends that key.
 */
export async function laneForQueue(
  db: Db,
  laneId: string,
  who: { projectId: string; userId: string; apiKeyId?: string | null },
): Promise<{ lane: QueueLane } | { error: string; status: 404 | 409 | 503 }> {
  const { data: lane, error } = await db.from('work_lanes').select('id, project_id, host_id, mode, min_severity').eq('id', laneId).maybeSingle()
  if (error) return missingTable(error) ? { error: 'No local worker is registered yet.', status: 404 } : { error: 'Could not read the lane. Try again in a minute.', status: 503 }
  const row = lane as { id: string; project_id: string; host_id: string; mode?: string; min_severity?: string | null } | null
  if (!row || row.project_id !== who.projectId) return { error: 'That lane does not serve this app.', status: 404 }
  if (row.mode && !QUEUE_MODES.includes(row.mode)) return { error: `That lane is in ${row.mode} mode and takes no reports from a queue.`, status: 409 }
  if (takesCapturesOnly(row.min_severity)) return { error: CAPTURES_ONLY_QUEUE_REFUSAL, status: 409 }
  let q = db.from('work_hosts').select('id').eq('id', row.host_id).eq('owner_user_id', who.userId).is('revoked_at', null)
  if (who.apiKeyId) q = q.eq('api_key_id', who.apiKeyId)
  const { data: host, error: hostErr } = await q.maybeSingle()
  if (hostErr) return { error: 'Could not read the lane. Try again in a minute.', status: 503 }
  if (!host) return { error: 'That lane is not on one of your workers.', status: 404 }
  return { lane: { id: row.id, projectId: row.project_id, hostId: row.host_id } }
}

/**
 * Queue position: appends take the time in seconds, so a later append runs
 * later without reading the queue; a requeue to the front takes it negated.
 * A console reorder rewrites positions 0..n, which stay before any append.
 */
export function queuePosition(now: Date, front = false): number {
  const s = Math.floor(now.getTime() / 1000)
  return front ? -s : s
}

/** Put reports at the end (or the front) of a lane's queue; one already queued keeps its place. */
export async function enqueueReports(
  db: Db,
  lane: QueueLane,
  reportIds: readonly string[],
  opts: {
    source: 'console' | 'report_file' | 'requeue' | 'lease_expired' | 'skill_run'
    addedBy?: string | null
    front?: boolean
    now?: Date
    /** Fix selected together (ADR 0111): the other reports the (one) queued report is fixed with, in one PR. */
    combined?: readonly string[]
    /** Ask for changes (person-answer.ts): what the person wrote, handed to the daemon with the claim. */
    personAnswer?: Record<string, unknown>
  },
): Promise<{ queued: number } | { error: string }> {
  const now = opts.now ?? new Date()
  const base = queuePosition(now, opts.front)
  const rows = [...new Set(reportIds)].map((reportId, i) => ({
    lane_id: lane.id,
    project_id: lane.projectId,
    report_id: reportId,
    position: base + i,
    source: opts.source,
    added_by: opts.addedBy ?? null,
    ...(opts.combined?.length ? { combined_report_ids: [...opts.combined] } : {}),
    ...(opts.personAnswer ? { person_answer: opts.personAnswer } : {}),
  }))
  if (rows.length === 0) return { queued: 0 }
  // A drift finding's saved removals go to a worker only once a person confirmed them on Security.
  const blocked = await driftConfirmBlocks(db, rows.map((r) => r.report_id))
  if (blocked.size) return { error: [...blocked.values()][0]! }
  if ((await upkeepReports(db, rows.map((r) => r.report_id))).size) return { error: UPKEEP_NO_CHANGES }
  const { data, error } = await db.from('work_queue').upsert(rows, { onConflict: 'lane_id,report_id', ignoreDuplicates: true }).select('id')
  if (error) return { error: error.message }
  return { queued: ((data ?? []) as unknown[]).length }
}
