/**
 * FILE: packages/server/supabase/functions/api/routes/work-flag-reads.ts
 * PURPOSE: The reads behind the worker flags (flagsFor, readWorkerFlags), shared by GET
 *          /v1/admin/work/lanes and /stats (work.ts, work-status.ts, in `api-work`) and the
 *          per-app Home (project-home.ts, in `api-ext`), so the badge, the Workers tab and
 *          Home count the same flags. In a file of its own: Home needs these reads, not the
 *          worker routes and what they load.
 */

import type { getServiceClient } from '../../_shared/db.ts'
import { ownerUserColumnReady, withOwnerUserColumn } from '../../_shared/byok-scope.ts'
import { creditsEndShown, storedUsage } from '../../_shared/cursor-usage.ts'
import { keyProjectLimit } from '../../_shared/key-project-scope.ts'
import { laneConfigFromRow } from '../../_shared/work-lanes.ts'
import { loadAgentCredits } from '../../_shared/agent-credits-load.ts'
import type { AgentCreditsState } from '../../_shared/agent-credits.ts'
import { readKeyEnds, type KeyEnd } from '../../_shared/worker-key-end.ts'
import { deriveWorkerFlags, type FlagClaim, type FlagCreditExpiry, type FlagHost, type FlagLane, type FlagLocalRun, type WorkerFlag } from '../../_shared/work-flags.ts'

type Db = ReturnType<typeof getServiceClient>

const IN_CHUNK = 100
/** `mushi work` runs (fix_attempts.agent) — the CLI's WORK_AGENT_KIND; only it sets status 'running'. */
const LOCAL_AGENT = 'mcp'
const LOCAL_RUN_LOOKBACK_MS = 2 * 86_400_000
const CREDIT_WINDOW_MS = 7 * 86_400_000

function chunks<T>(xs: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK))
  return out
}

/** A table or column this database does not have yet. */
export const isMissing = (e: unknown) => ['42P01', 'PGRST205', '42703', 'PGRST204'].includes((e as { code?: string } | null)?.code ?? '')

/**
 * `mushi work` runs of these apps still marked running from the last 2 days.
 * A failed read is an empty list: this flag adds to the page, it never breaks it.
 */
async function readLocalRuns(db: Db, projectIds: readonly string[], now: Date): Promise<FlagLocalRun[]> {
  const since = new Date(now.getTime() - LOCAL_RUN_LOOKBACK_MS).toISOString()
  const out: FlagLocalRun[] = []
  for (const part of chunks(projectIds)) {
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, report_id, project_id, created_at')
      .in('project_id', part)
      .eq('agent', LOCAL_AGENT)
      .eq('status', 'running')
      .gte('created_at', since)
      .limit(100)
    if (error) return out
    for (const r of (data ?? []) as Array<{ id: string; report_id: string; project_id: string; created_at: string }>) {
      out.push({ fixId: r.id, reportId: r.report_id, projectId: r.project_id, createdAt: r.created_at })
    }
  }
  return out
}

/**
 * Lane stop dates in the next 7 days: a lane's stop date is how a local
 * account's credit expiry is set (ADR 0048).
 */
function laneStopDates(lanes: readonly FlagLane[], now: Date): FlagCreditExpiry[] {
  const out: FlagCreditExpiry[] = []
  const until = now.getTime() + CREDIT_WINDOW_MS
  for (const l of lanes) {
    if (l.config.stop_at && Date.parse(l.config.stop_at) > now.getTime() && Date.parse(l.config.stop_at) <= until) {
      out.push({ label: `Lane ${l.name}'s stop date`, expiresAt: l.config.stop_at })
    }
  }
  return out
}

/**
 * When the credits the lanes could spend run out: Cursor keys the caller sees
 * (their apps', their apps' organizations', or their own universal keys) whose
 * credits expire within 7 days.
 */
async function readKeyExpiries(db: Db, userId: string, projectIds: readonly string[], now: Date): Promise<FlagCreditExpiry[]> {
  const out: FlagCreditExpiry[] = []
  const until = new Date(now.getTime() + CREDIT_WINDOW_MS)
  if (projectIds.length === 0) return out
  try {
    const [{ data: projects }, { data, error }] = await Promise.all([
      db.from('projects').select('id, organization_id').in('id', [...projectIds].slice(0, 500)),
      ownerUserColumnReady(db).then((ready) => db
        .from('byok_keys')
        .select(withOwnerUserColumn('id, label, project_id, organization_id, credits_expire_at, usage_reading', ready))
        .eq('provider_slug', 'cursor')
        .gt('credits_expire_at', now.toISOString())
        .lte('credits_expire_at', until.toISOString())
        .limit(100)),
    ])
    const orgs = new Set(((projects ?? []) as Array<{ organization_id: string | null }>).map((p) => p.organization_id).filter((x): x is string => !!x))
    const apps = new Set(projectIds)
    if (error) return out
    for (const k of (data ?? []) as unknown as Array<{ label: string | null; project_id: string | null; organization_id: string | null; owner_user_id?: string | null; credits_expire_at: string; usage_reading?: unknown }>) {
      const visible = (k.project_id && apps.has(k.project_id)) || (k.organization_id && orgs.has(k.organization_id)) || (k.owner_user_id && k.owner_user_id === userId)
      const named = k.project_id || !keyProjectLimit(userId)
      if (visible) out.push({ label: named ? `Cursor key "${(k.label ?? 'unnamed').slice(0, 60)}"` : 'A shared Cursor key', expiresAt: creditsEndShown(k.credits_expire_at, storedUsage(k.usage_reading), now) ?? k.credits_expire_at })
    }
  } catch {
    // A failed read leaves out the keys; the lanes' stop dates still count.
  }
  return out
}

/** The flag reads that need only the apps and the caller, so they can start before the lanes are known. */
function readFlagExtras(db: Db, userId: string, projectIds: readonly string[], now: Date, agentCredits?: AgentCreditsState) {
  return Promise.all([
    readLocalRuns(db, projectIds, now),
    readKeyExpiries(db, userId, projectIds, now),
    agentCredits ? Promise.resolve(agentCredits) : loadAgentCredits(db as never, userId, projectIds, now),
  ])
}

/** What GET /v1/admin/work/lanes already read, plus the extra reads (`extras` when they are under way), as flags. */
export async function flagsFor(db: Db, userId: string, projectIds: readonly string[], rows: { hosts: FlagHost[]; lanes: FlagLane[]; claims: FlagClaim[] }, now: Date, agentCredits?: AgentCreditsState, extras?: ReturnType<typeof readFlagExtras>): Promise<WorkerFlag[]> {
  const [localRuns, keyExpiries, outOfCredits] = await (extras ?? readFlagExtras(db, userId, projectIds, now, agentCredits))
  return deriveWorkerFlags({ ...rows, localRuns, credits: [...laneStopDates(rows.lanes, now), ...keyExpiries], agentCredits: outOfCredits, now })
}

interface HostRowLite {
  id: string
  owner_user_id: string
  api_key_id: string
  host_id: string
  hostname: string
  platform: string
  last_heartbeat_at: string
  status: Record<string, unknown> | null
  revoked_at: string | null
}

/** A machine row as the flags read it. */
export function flagHost(h: HostRowLite, keyEnds: ReadonlyMap<string, KeyEnd>): FlagHost {
  return { id: h.id, hostname: h.hostname, platform: h.platform, lastHeartbeatAt: h.last_heartbeat_at, revoked: !!h.revoked_at, status: h.status ?? {}, ownerUserId: h.owner_user_id, machineId: h.host_id, key: keyEnds.get(h.api_key_id) ?? null }
}

/** The rows a claim becomes in a flag (GET /v1/admin/work/lanes maps its own the same way). */
export function flagClaim(x: { id: string; lane_id: string; report_id: string | null; kind: string; status: string; claimed_at: string; lease_until: string; finished_at: string | null; outcome: string | null; failure_kind: string | null; detail: string | null; pr_url: string | null }): FlagClaim {
  return { id: x.id, laneId: x.lane_id, reportId: x.report_id, kind: x.kind, status: x.status, claimedAt: x.claimed_at, leaseUntil: x.lease_until, finishedAt: x.finished_at, outcome: x.outcome, failureKind: x.failure_kind, detail: x.detail, prUrl: x.pr_url }
}

/** What waits on each lane, and the lanes' runs of the last 7 days. */
async function readLaneRuns(db: Db, laneIds: readonly string[], now: Date): Promise<{ queued: Map<string, number>; claims: FlagClaim[] }> {
  const queued = new Map<string, number>()
  const claims: FlagClaim[] = []
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString()
  for (const part of chunks(laneIds)) {
    const [q, cl] = await Promise.all([
      db.from('work_queue').select('lane_id').in('lane_id', part),
      db.from('work_claims').select('id, lane_id, report_id, kind, status, claimed_at, lease_until, finished_at, outcome, failure_kind, detail, pr_url').in('lane_id', part).gte('claimed_at', since).order('claimed_at', { ascending: false }).limit(500),
    ])
    if (q.error || cl.error) throw new Error('Could not read the runs.')
    for (const r of (q.data ?? []) as Array<{ lane_id: string }>) queued.set(r.lane_id, (queued.get(r.lane_id) ?? 0) + 1)
    claims.push(...((cl.data ?? []) as Array<Parameters<typeof flagClaim>[0]>).map(flagClaim))
  }
  return { queued, claims }
}

/**
 * Every flag for these apps and the caller's own machines (the Home card and
 * the sidebar badge). Reads less than the Workers tab: no queues, no titles.
 * Missing tables (the migration not applied) read as no workers.
 *
 * Every read starts as soon as what it needs is known: one after another they were seven round
 * trips, and Home waited 1.4 s for them behind its other reads (2026-12-26).
 */
export async function readWorkerFlags(db: Db, userId: string, projectIds: readonly string[], now: Date, agentCredits?: AgentCreditsState): Promise<{ flags: WorkerFlag[]; lanes: FlagLane[] }> {
  if (projectIds.length === 0) return { flags: [], lanes: [] }
  const hostColumns = 'id, owner_user_id, api_key_id, host_id, hostname, platform, last_heartbeat_at, status, revoked_at'
  // An API key limited to some apps sees the machines of those apps' lanes, not all of its owner's.
  const mineRead = keyProjectLimit(userId)
    ? Promise.resolve({ data: [], error: null })
    : Promise.resolve(db.from('work_hosts').select(hostColumns).eq('owner_user_id', userId))
  const extras = readFlagExtras(db, userId, projectIds, now, agentCredits)
  // Awaited below, unless the lanes cannot be read first.
  Promise.allSettled([mineRead, extras])
  const laneRows: Array<Record<string, unknown>> = []
  for (const part of chunks(projectIds)) {
    const { data, error } = await db.from('work_lanes').select('id, host_id, project_id, name, model, mode, concurrency, paused, stop_at, drain, prune_own, status').in('project_id', part)
    if (error) {
      if (isMissing(error)) return { flags: [], lanes: [] }
      throw new Error('Could not read the lanes.')
    }
    laneRows.push(...((data ?? []) as Array<Record<string, unknown>>))
  }
  const hostIds = [...new Set(laneRows.map((l) => l.host_id as string))]
  const runsRead = readLaneRuns(db, laneRows.map((l) => l.id as string), now)
  // Awaited below, unless the machines cannot be read first.
  runsRead.catch(() => {})
  const [byId, mine] = await Promise.all([
    hostIds.length ? db.from('work_hosts').select(hostColumns).in('id', hostIds) : Promise.resolve({ data: [], error: null }),
    mineRead,
  ])
  if (byId.error || mine.error) throw new Error('Could not read the workers.')
  const hosts = new Map<string, HostRowLite>()
  for (const h of [...((byId.data ?? []) as HostRowLite[]), ...((mine.data ?? []) as HostRowLite[])]) hosts.set(h.id, h)
  const [{ queued, claims }, keyEnds] = await Promise.all([
    runsRead,
    readKeyEnds(db, [...hosts.values()].filter((h) => !h.revoked_at).map((h) => h.api_key_id)),
  ])
  const lanes: FlagLane[] = laneRows.map((l) => ({
    id: l.id as string,
    hostId: l.host_id as string,
    projectId: l.project_id as string,
    name: l.name as string,
    config: laneConfigFromRow(l as never),
    status: (l.status as Record<string, unknown> | null) ?? {},
    queued: queued.get(l.id as string) ?? 0,
  }))
  const flagHosts: FlagHost[] = [...hosts.values()].map((h) => flagHost(h, keyEnds))
  const flags = await flagsFor(db, userId, projectIds, { hosts: flagHosts, lanes, claims }, now, agentCredits, extras)
  return { flags, lanes }
}
