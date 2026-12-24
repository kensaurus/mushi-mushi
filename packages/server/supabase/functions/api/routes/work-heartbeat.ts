/**
 * FILE: packages/server/supabase/functions/api/routes/work-heartbeat.ts
 * PURPOSE: POST /v1/worker/heartbeat on its own (local workers, ADR 0048), so
 *          both `api` and `api-ext` serve it from one handler.
 *
 *   POST /v1/worker/heartbeat            register the host and its lanes, renew leases;
 *                                        answers each lane's closed settings and the host guards
 *
 * Why its own file: every `mushi work --daemon` sends this once a minute. When
 * `api` forwarded /v1/worker/* to `api-ext` (_shared/edge-proxy.ts), each
 * heartbeat cost two edge invocations. `api` is at Supabase's deploy size
 * limit, so it imports this module instead of the whole work route group
 * (work.ts); the rest of /v1/worker/* is still forwarded. work.ts registers
 * the same route for clients that call `api-ext` directly, and shares the row
 * types and helpers below.
 */

import { NEWER_TAKES, type HostTake } from '../../_shared/work-lanes.ts'
import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { WORK_LEASE_MS } from '../../_shared/work-claims.ts'
import { lanesToWake } from './work-fresh-eyes-wake.ts'
import { accountRoutingFrom, codeWorkRefusal, hostGuardsFrom, laneConfigFromRow, laneWriteNeeded, parseHeartbeat, type AccountRouting, type LaneConfig } from '../../_shared/work-lanes.ts'
import { callerCanAccessProjects } from '../shared.ts'
import { mergeCursorLoginReport, parseStoredCursorLogin, pendingCursorLogin, type CursorLoginReport } from '../../_shared/cursor-login.ts'
import { retryAfter } from '../../_shared/retry-after.ts'

type Db = ReturnType<typeof getServiceClient>
type Ctx = Context<{ Variables: Variables }>
type Role = 'owner' | 'admin' | 'member' | 'viewer' | null

const HEARTBEATS_PER_MINUTE = 10
/**
 * A known host's heartbeat this long after its last one skips the rate-limit
 * RPC (BL-257): `mushi work --daemon` beats once a minute, so nearly every
 * beat claimed a counter that sat at 1 (~1.3k RPCs a day). The skip is decided
 * by the host update itself (`last_heartbeat_at < now - gap`), so of any
 * number of concurrent beats only one can win it; every other beat claims the
 * counter as before. Upper bound per key: HEARTBEATS_PER_MINUTE plus one per
 * known host per gap (2 a minute each). A new host always claims.
 */
const UNCOUNTED_HEARTBEAT_GAP_MS = 30_000

/** A new lane's settings until the console changes them (the machine may propose some on first registration). */
const NEW_LANE_DEFAULTS: LaneConfig = { paused: false, concurrency: 1, model: null, mode: 'fix', stop_at: null, drain: false, prune_own: false }

export function err(c: Ctx, code: string, message: string, status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503) {
  return c.json({ ok: false, error: { code, message } }, status)
}

/** /v1/worker/* take only a worker:run API key: a console session or an mcp key never drives a lane. */
export function workerOnly(c: Ctx): Response | null {
  const scopes = (c.get('apiKeyScopes') as string[] | undefined) ?? []
  if (c.get('authMethod') !== 'apiKey' || !scopes.includes('worker:run')) {
    return err(c, 'WORKER_KEY_REQUIRED', 'Only a local worker key (scope worker:run) reaches this route. Create one with `mushi worker install`.', 403)
  }
  return null
}

export interface HostRow {
  id: string
  owner_user_id: string
  api_key_id: string
  host_id: string
  hostname: string
  platform: string
  mushi_version: string | null
  last_heartbeat_at: string
  status: Record<string, unknown> | null
  guards: Record<string, unknown> | null
  revoked_at: string | null
  /** Claim kinds beyond its lanes' modes the daemon runs (fresh_eyes). */
  takes: string[] | null
  /** The owner's audited decision on code work without a sandbox (migration 20261207150000). */
  unsandboxed_decision?: string | null
  unsandboxed_reason?: string | null
  unsandboxed_decided_at?: string | null
}

export interface LaneRow {
  id: string
  host_id: string
  project_id: string
  name: string
  model: string | null
  mode: string
  concurrency: number
  paused: boolean
  stop_at: string | null
  drain: boolean
  prune_own: boolean
  review_model: string | null
  /** The drain floor (MinSeverity); server-only, never in the heartbeat answer (only codeWorkRefusal's capturesOnly). */
  min_severity: string | null
  repo: string | null
  status: Record<string, unknown> | null
  last_seen_at: string
  /** The coding agent the console set (ADR 0080); undefined before migration 20261201210000. */
  agent?: string | null
}

type HostWrite = { data: unknown; error: { code?: string; message: string } | null }

/**
 * Store a heartbeat's host row. A database from before one of NEWER_TAKES
 * refuses the whole row (23514): store it again without them, so the machine
 * keeps working and is only not offered that work.
 * @internal Exported for tests.
 */
export async function storeHost<F extends { takes: HostTake[] }>(fields: F, write: (f: F) => PromiseLike<HostWrite>): Promise<HostWrite> {
  const res = await write(fields)
  if (res.error?.code !== '23514' || !fields.takes.some((t) => NEWER_TAKES.includes(t))) return res
  return await write({ ...fields, takes: fields.takes.filter((t) => !NEWER_TAKES.includes(t)) })
}

export const HOST_COLUMNS = 'id, owner_user_id, api_key_id, host_id, hostname, platform, mushi_version, last_heartbeat_at, status, guards, revoked_at, takes, unsandboxed_decision, unsandboxed_reason, unsandboxed_decided_at'
export const LANE_COLUMNS = 'id, host_id, project_id, name, model, mode, concurrency, paused, stop_at, drain, prune_own, review_model, min_severity, repo, status, last_seen_at'
/** LANE_COLUMNS with the lane's agent (ADR 0080, migration 20261201210000_lane_agent). */
export const LANE_COLUMNS_WITH_AGENT = `${LANE_COLUMNS}, agent`

/**
 * Read lanes with their agent, and without it while the column does not exist
 * yet (42703): code deployed before the migration must never fail a heartbeat,
 * or every worker would stop. `query` runs the same read with the columns given.
 */
export async function readLanesWithAgent(query: (columns: string) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<{ data: unknown; error: { code?: string; message?: string } | null }> {
  const first = await query(LANE_COLUMNS_WITH_AGENT)
  if (first.error && (first.error.code === '42703' || first.error.code === 'PGRST204' || /\bagent\b.*does not exist/i.test(first.error.message ?? ''))) return query(LANE_COLUMNS)
  return first
}

/** A stored agent as the wire value: 'claude' | 'cursor', else null (the machine's default). */
export function laneAgentOf(row: { agent?: string | null } | null | undefined): 'claude' | 'cursor' | null {
  return row?.agent === 'claude' || row?.agent === 'cursor' ? row.agent : null
}

/**
 * The host row the heartbeat reads back from its own update, with the console's
 * requests for this machine (re-check, Cursor account and sign-in). Those used
 * to be two more work_hosts reads per beat (~1.3k a day, 2026-11-30); the
 * columns exist since the 2026-10-28 migrations.
 */
const BEAT_HOST_COLUMNS = `${HOST_COLUMNS}, recheck_requested_at, cursor_account, cursor_login`
type BeatHostRow = HostRow & { recheck_requested_at?: string | null; cursor_account?: string | null; cursor_login?: unknown }

/** What the heartbeat needs; WorkRouteDeps (work.ts) is a superset. */
export interface WorkerHeartbeatDeps {
  getServiceClient: () => Db
  /** A worker:run key (JWTs fall through and are refused in workerOnly). */
  workerAuth: MiddlewareHandler
  /** Access to each app the beat names, in one read (callerCanAccessProjects). */
  accessMany: (c: Ctx, db: Db, userId: string, projectIds: string[]) => Promise<Map<string, { allowed: boolean; role: Role }>>
  claimRateLimit: (db: Db, key: string, limit: number, windowSec: number) => Promise<{ allowed: boolean; retryAfterSec?: number }>
  logAudit: typeof logAudit
  now: () => Date
}

export const defaultWorkerHeartbeatDeps: WorkerHeartbeatDeps = {
  getServiceClient,
  workerAuth: adminOrApiKey({ scope: 'worker:run' }) as MiddlewareHandler,
  accessMany: (c, db, userId, projectIds) => callerCanAccessProjects(c, db, userId, projectIds),
  claimRateLimit: (db, key, limit, windowSec) => claimTenantRateLimit(db, key, limit, windowSec),
  logAudit,
  now: () => new Date(),
}

export function registerWorkerHeartbeatRoute(app: Hono<{ Variables: Variables }>, deps: WorkerHeartbeatDeps = defaultWorkerHeartbeatDeps): void {
  app.post('/v1/worker/heartbeat', deps.workerAuth, (c) => heartbeat(c as Ctx, deps))
}

async function heartbeat(c: Ctx, deps: WorkerHeartbeatDeps): Promise<Response> {
  const denied = workerOnly(c)
  if (denied) return denied
  const db = deps.getServiceClient()
  const now = deps.now()
  const keyId = c.get('apiKeyId') as string
  const userId = c.get('userId') as string
  const claimRate = async (): Promise<Response | null> => {
    const rate = await deps.claimRateLimit(db, `work:${keyId}:heartbeat`, HEARTBEATS_PER_MINUTE, 60)
    return rate.allowed ? null : retryAfter(rate.retryAfterSec ?? 60, err(c, 'RATE_LIMITED', 'Too many heartbeats; one a minute is enough.', 429))
  }
  const raw = await c.req.json().catch(() => null)
  const parsed = parseHeartbeat(raw)
  if (!parsed.ok) {
    // Count a malformed beat too, so garbage cannot skip the limit.
    const limited = await claimRate()
    if (limited) return limited
    return err(c, 'VALIDATION_ERROR', parsed.message, 400)
  }
  const hb = parsed.value

  const hostFields = {
    owner_user_id: userId,
    hostname: hb.host.hostname,
    platform: hb.host.platform,
    mushi_version: hb.host.version,
    takes: hb.host.takes,
    status: hb.status,
    // Server time: a machine with a wrong clock must not look fresh or stale.
    last_heartbeat_at: now.toISOString(),
    updated_at: now.toISOString(),
  }
  let host: BeatHostRow
  // A known, unrevoked host's on-time beat: one guarded update stores it and
  // proves it is the only beat in the gap, so it needs neither the host read
  // nor a counter claim (2026-11-29: the read was ~110 GETs an hour). A
  // revoked host never matches (`revoked_at is null`) and is refused below.
  const gapStart = new Date(now.getTime() - UNCOUNTED_HEARTBEAT_GAP_MS).toISOString()
  const { data: wonRow, error: wonErr } = await storeHost(hostFields, (f) =>
    db
      .from('work_hosts')
      .update(f)
      .eq('api_key_id', keyId)
      .eq('host_id', hb.host.hostId)
      .is('revoked_at', null)
      .lt('last_heartbeat_at', gapStart)
      .select(BEAT_HOST_COLUMNS)
      .maybeSingle())
  if (wonErr) return err(c, 'DB_ERROR', 'The heartbeat could not be stored.', 500)
  const won = (wonRow as BeatHostRow | null) ?? null

  if (won) {
    host = won
  } else {
    const readOwn = () => db.from('work_hosts').select(BEAT_HOST_COLUMNS).eq('api_key_id', keyId).eq('host_id', hb.host.hostId).maybeSingle()
    const revoked = () => err(c, 'HOST_REVOKED', 'This worker was revoked in the console. Stop, and set it up again with `mushi worker install`.', 403)
    let { data: existing, error: readErr } = await readOwn()
    if (readErr) return err(c, 'DB_ERROR', 'Could not read this worker.', 500)
    if ((existing as HostRow | null)?.revoked_at) return revoked()
    const limited = await claimRate()
    if (limited) return limited
    let taken: BeatHostRow | null = null
    if (!existing) {
      const res = await takeOverHost(deps, db, { userId, keyId, machineId: hb.host.hostId }, hostFields)
      // Never go on to a new row here: this key would then have one, and the machine's settings stay behind for good.
      if (res === 'failed') return err(c, 'DB_ERROR', 'Could not read this worker.', 500)
      if (res === 'raced') {
        // Another beat of this key was first: its row is this machine's row.
        ;({ data: existing, error: readErr } = await readOwn())
        if (readErr) return err(c, 'DB_ERROR', 'Could not read this worker.', 500)
        if ((existing as HostRow | null)?.revoked_at) return revoked()
      } else taken = res
    }
    if (taken) {
      host = taken
    } else if (existing) {
      const { data, error } = await storeHost(hostFields, (f) => db.from('work_hosts').update(f).eq('id', (existing as HostRow).id).select(BEAT_HOST_COLUMNS).single())
      if (error || !data) return err(c, 'DB_ERROR', 'The heartbeat could not be stored.', 500)
      host = data as BeatHostRow
    } else {
      const { data, error } = await storeHost(hostFields, (f) => db.from('work_hosts').insert({ ...f, api_key_id: keyId, host_id: hb.host.hostId }).select(BEAT_HOST_COLUMNS).single())
      if (error || !data) return err(c, 'DB_ERROR', 'This worker could not be registered.', 500)
      host = data as BeatHostRow
    }
  }

  const { data: laneRows, error: lanesErr } = await readLanesWithAgent((cols) => db.from('work_lanes').select(cols).eq('host_id', host.id))
  if (lanesErr) return err(c, 'DB_ERROR', 'Could not read the lanes.', 500)
  const known = new Map(((laneRows ?? []) as LaneRow[]).map((l) => [l.name, l]))
  // `agent` sits beside `config`, never inside it: a daemon that predates it refuses an unknown setting and would drop the lane (ADR 0080).
  // `capturesOnly` sits there too (2026-12-05): codeWorkRefusal says the lane runs no code (Takes "Captures only", or
  // this machine has no sandbox), so the daemon starts no review follow-up on it. Absent (an older server) = false.
  const lanes: Array<{ id: string; name: string; projectId: string; config: LaneConfig; agent: 'claude' | 'cursor' | null; capturesOnly: boolean }> = []
  const refused: Array<{ name: string; reason: string }> = []
  // Every app the beat names, checked in one read (not one per app, and not
  // one per lane: a machine runs many lanes on a few apps).
  const accessByProject = await deps.accessMany(c, db, userId, [...new Set(hb.lanes.map((l) => l.projectId))])
  for (const l of hb.lanes) {
    const access = accessByProject.get(l.projectId) ?? { allowed: false, role: null }
    if (!access.allowed || access.role === 'viewer') {
      refused.push({ name: l.name, reason: access.allowed ? 'A viewer cannot run fixes for this app.' : 'This key cannot reach that app.' })
      continue
    }
    const prev = known.get(l.name)
    if (prev && prev.project_id !== l.projectId) {
      refused.push({ name: l.name, reason: 'This lane name is registered for another app on this machine. Give the lane a new name.' })
      continue
    }
    let row: LaneRow | null = prev ?? null
    if (prev && !laneWriteNeeded(prev, { status: l.status as Record<string, unknown> | null, repo: l.repo ?? null }, now)) {
      // Idle and unchanged: the stored row is still true.
      row = prev
    } else if (prev) {
      const { data } = await db
        .from('work_lanes')
        .update({ status: l.status, last_seen_at: now.toISOString(), ...(l.repo ? { repo: l.repo } : {}) })
        .eq('id', prev.id)
        .select(LANE_COLUMNS)
        .single()
      row = (data as LaneRow | null) ?? prev
    } else {
      const { data, error } = await db
        .from('work_lanes')
        .insert({ ...NEW_LANE_DEFAULTS, ...l.initial, host_id: host.id, project_id: l.projectId, name: l.name, repo: l.repo, status: l.status, last_seen_at: now.toISOString() })
        .select(LANE_COLUMNS)
        .single()
      if (error || !data) {
        refused.push({ name: l.name, reason: 'The lane could not be registered. Try again in a minute.' })
        continue
      }
      row = data as LaneRow
    }
    lanes.push({ id: row.id, name: row.name, projectId: row.project_id, config: laneConfigFromRow(row), agent: laneAgentOf(prev ?? row), capturesOnly: codeWorkRefusal(row, host) !== null })
  }

  // The heartbeat renews the leases the worker is still working on.
  let renewed: string[] = []
  if (hb.claims.length) {
    const { data } = await db
      .from('work_claims')
      .update({ lease_until: new Date(now.getTime() + WORK_LEASE_MS).toISOString(), updated_at: now.toISOString() })
      .in('id', hb.claims)
      .eq('host_id', host.id)
      .eq('status', 'active')
      .gt('lease_until', now.toISOString())
      .select('id')
    renewed = ((data ?? []) as Array<{ id: string }>).map((r) => r.id)
  }
  const lost = hb.claims.filter((id) => !renewed.includes(id))
  // Lanes whose app has a first-time user test or a ready Screens capture waiting ask for work now
  // instead of after their idle wait. Lane ids only: never a command.
  // The re-check and the Cursor account come from the host row read above.
  const recheckAccount = recheckAsked(host.recheck_requested_at ?? null, hb.status, now)
  // ADR 0109: only a machine that reports Cursor accounts reads their routing settings (one small read).
  const reportsAccounts = Array.isArray(hb.status.accounts) && (hb.status.accounts as unknown[]).length > 0
  const [wake, account, accountRouting] = await Promise.all([
    lanesToWake(db, lanes, hb.host.takes, now),
    syncCursorLogin(db, host, hb.cursorLogin, now),
    reportsAccounts ? readAccountRouting(db, host.id) : Promise.resolve(null),
  ])
  return c.json({
    ok: true,
    // recheckAccount, cursorAccount, cursorLogin and accountRouting are new top-level fields: daemons that predate them ignore them (worker/protocol.ts).
    data: { hostId: host.id, heartbeatSeconds: 60, guards: hostGuardsFrom(host.guards), lanes, refused, renewed, lost, wake, recheckAccount, ...account, accountRouting },
  })
}

/**
 * A machine that comes back with another worker key keeps its row, and with it its lanes, limits
 * and models: the row's key is changed, nothing else a person set. Runs only when the key has no
 * row for this machine yet. Null = register the machine as a new one, which is also the answer
 * whenever the two keys are not surely the same person's: the same owner AND the same maker (an
 * app's key acts as the app's owner, whoever made it), both worker keys. A row that was revoked is
 * never taken, and neither is an older one behind it: someone stopped this machine since.
 * 'raced' = another beat changed the row first; 'failed' = a read or the write failed.
 */
async function takeOverHost<F extends { takes: HostTake[] }>(
  deps: WorkerHeartbeatDeps,
  db: Db,
  who: { userId: string; keyId: string; machineId: string },
  fields: F,
): Promise<BeatHostRow | null | 'raced' | 'failed'> {
  const hosts = await db
    .from('work_hosts')
    .select('id, api_key_id, revoked_at')
    .eq('host_id', who.machineId)
    .eq('owner_user_id', who.userId)
    .order('last_heartbeat_at', { ascending: false })
    .limit(20)
  if (hosts.error) return 'failed'
  const rows = (hosts.data ?? []) as Array<{ id: string; api_key_id: string; revoked_at: string | null }>
  if (rows.some((r) => r.api_key_id === who.keyId)) return 'raced'
  const stopped = rows.findIndex((r) => r.revoked_at)
  const open = stopped === -1 ? rows : rows.slice(0, stopped)
  if (open.length === 0) return null
  const keyRead = await db
    .from('project_api_keys')
    .select('id, key_prefix, owner_user_id, created_by, scopes, allowed_project_ids')
    .in('id', [who.keyId, ...open.map((r) => r.api_key_id)])
  if (keyRead.error) return 'failed'
  const keys = new Map(
    ((keyRead.data ?? []) as Array<{ id: string; key_prefix: string | null; owner_user_id: string | null; created_by: string | null; scopes: string[] | null; allowed_project_ids: string[] | null }>).map((k) => [k.id, k]),
  )
  const mine = keys.get(who.keyId)
  if (!mine?.created_by) return null
  const from = open.find((r) => {
    const k = keys.get(r.api_key_id)
    return !!k && k.owner_user_id === who.userId && k.created_by === mine.created_by && (k.scopes ?? []).includes('worker:run')
  })
  if (!from) return null
  const oldKey = keys.get(from.api_key_id)!
  // One guarded write: only while the row still has the key read above, so of two beats one wins.
  const { data, error } = await storeHost(fields, (f) =>
    db
      .from('work_hosts')
      .update({ ...f, api_key_id: who.keyId })
      .eq('id', from.id)
      .eq('api_key_id', oldKey.id)
      .is('revoked_at', null)
      .select(BEAT_HOST_COLUMNS)
      .maybeSingle())
  // 23505: this key registered the machine in the meantime.
  if (error) return error.code === '23505' ? 'raced' : 'failed'
  if (!data) return 'raced'
  const host = data as BeatHostRow
  const { data: lane } = await db.from('work_lanes').select('project_id').eq('host_id', host.id).limit(1).maybeSingle()
  const projectId = (lane as { project_id: string } | null)?.project_id ?? mine.allowed_project_ids?.[0]
  if (projectId) {
    await deps
      .logAudit(db, projectId, mine.created_by, 'worker.key_changed', 'work_host', host.id, { host: host.hostname, from_key: oldKey.key_prefix, to_key: mine.key_prefix }, { actorType: 'api_key' })
      .catch(() => {})
  }
  return host
}

/**
 * The Cursor account the console set for this machine, and the sign-in it
 * asked for (ADR 0048 amendment 2026-10-28): stores what the machine reports
 * about that sign-in, then answers with the open request, if any. The columns
 * come with the host row (BEAT_HOST_COLUMNS, migration
 * 20261028150000_worker_cursor_account).
 */
async function syncCursorLogin(db: Db, host: BeatHostRow, report: CursorLoginReport | null, now: Date): Promise<{ cursorAccount: string | null; cursorLogin: { requestId: string } | null }> {
  const stored = parseStoredCursorLogin(host.cursor_login)
  const merged = mergeCursorLoginReport(stored, report, now)
  if (merged && JSON.stringify(merged) !== JSON.stringify(stored)) {
    await db.from('work_hosts').update({ cursor_login: merged }).eq('id', host.id)
  }
  return { cursorAccount: host.cursor_account ?? null, cursorLogin: pendingCursorLogin(merged, now) }
}

/**
 * The console's order, caps and stops for this machine's Cursor accounts
 * (ADR 0109, `work_hosts.account_routing`). Null when none is set, when the
 * column is not there yet, or when the stored value is off-shape: the worker
 * then keeps its defaults (config order, caps at 98%).
 */
async function readAccountRouting(db: Db, hostId: string): Promise<AccountRouting | null> {
  const { data, error } = await db.from('work_hosts').select('account_routing').eq('id', hostId).maybeSingle()
  if (error) return null
  return accountRoutingFrom((data as { account_routing?: unknown } | null)?.account_routing ?? null)
}

/** How long a "Re-check the account" request stays open for a machine that has not run the check yet. */
const RECHECK_OPEN_MS = 30 * 60_000

/**
 * True when someone asked for a new Cursor account check (POST
 * /v1/admin/work/hosts/:id/recheck) after the machine's last one. `at` is the
 * host row's recheck_requested_at (migration 20261028120000_worker_recheck).
 */
function recheckAsked(at: string | null, status: Record<string, unknown>, now: Date): boolean {
  const asked = at ? Date.parse(at) : NaN
  if (!Number.isFinite(asked) || now.getTime() - asked > RECHECK_OPEN_MS) return false
  const age = (status.checks as { cursor?: { ageSec?: number } } | undefined)?.cursor?.ageSec
  return typeof age !== 'number' || now.getTime() - age * 1000 < asked
}
