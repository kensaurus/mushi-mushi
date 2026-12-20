/**
 * FILE: packages/server/supabase/functions/_shared/recipe-collector-queue.ts
 * PURPOSE: Durable per-project queue helpers for recipe-collector, failed job
 *          alerting, and stale connector snapshot alerting (report 186662b9).
 */

import type { OpsEventInput } from './ops-format.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }
// deno-lint-ignore no-explicit-any
type DbFrom = { from: (table: string) => any }

export const STALE_CONNECTOR_SNAPSHOT_HOURS = 30
export const STALE_CONNECTOR_SNAPSHOT_MS = STALE_CONNECTOR_SNAPSHOT_HOURS * 3600_000
export const DEFAULT_LEASE_SECONDS = 300
export const RETRY_BACKOFF_MS = 5 * 60_000

const CONNECTOR_LABELS: Record<string, string> = {
  supabase: 'Supabase',
  github: 'GitHub',
  sentry: 'Sentry',
  llm_usage: 'AI provider spend',
  revenuecat: 'RevenueCat',
  app_store_connect: 'App Store Connect',
  play_console: 'Google Play',
  stripe: 'Stripe',
}

export interface RecipeCollectionJob {
  id: string
  run_date: string
  kind: 'project' | 'finalize'
  project_id: string | null
  status: 'queued' | 'running' | 'done' | 'failed'
  attempts: number
  max_attempts: number
  run_after: string
  claimed_at: string | null
  lease_until: string | null
  started_at: string | null
  finished_at: string | null
  last_error: string | null
  result: unknown
  created_at: string
}

export function isMissingQueueTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  const code = String(err.code ?? '')
  const msg = String(err.message ?? '')
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    /Could not find the function.*claim_next_recipe_collection_job/i.test(msg) ||
    (/recipe_collection_jobs|claim_next_recipe_collection_job/i.test(msg) && /does not exist|not find/i.test(msg))
  )
}

export function utcDayOf(now: Date): string {
  return now.toISOString().slice(0, 10)
}

/** Projects with a primary repo or bound/owned connector, least-recently collected first. */
export async function discoverCollectableProjects(db: DbFrom): Promise<{ ok: true; projectIds: string[] } | { ok: false; error: string }> {
  const [{ data: repos, error: repoErr }, { data: binds }, { data: owned }] = await Promise.all([
    db.from('project_repos').select('project_id').eq('is_primary', true),
    db.from('connector_bindings').select('project_id').limit(1000),
    db.from('connector_instances').select('project_id').not('project_id', 'is', null).limit(1000),
  ])
  if (repoErr) return { ok: false, error: repoErr.message }
  const raw = [
    ...((repos ?? []) as Array<{ project_id: string | null }>),
    ...((binds ?? []) as Array<{ project_id: string | null }>),
    ...((owned ?? []) as Array<{ project_id: string | null }>),
  ].map((r) => r.project_id).filter((id): id is string => Boolean(id))
  const ids = [...new Set(raw)]
  if (!ids.length) return { ok: true, projectIds: [] }

  const [{ data: recipeSnaps }, { data: connSnaps }] = await Promise.all([
    db.from('app_recipe_snapshots').select('project_id, captured_at').eq('is_current', true).in('project_id', ids),
    db.from('connector_snapshots').select('project_id, observed_at').eq('is_current', true).in('project_id', ids),
  ])
  const oldest = new Map<string, number>()
  const record = (pid: string, iso: string | null | undefined) => {
    const t = iso ? Date.parse(iso) : 0
    if (!Number.isFinite(t)) return
    const prev = oldest.get(pid)
    if (prev === undefined || t < prev) oldest.set(pid, t)
  }
  for (const s of (recipeSnaps ?? []) as Array<{ project_id: string; captured_at: string }>) record(s.project_id, s.captured_at)
  for (const s of (connSnaps ?? []) as Array<{ project_id: string | null; observed_at: string }>) if (s.project_id) record(s.project_id, s.observed_at)

  ids.sort((a, b) => (oldest.get(a) ?? 0) - (oldest.get(b) ?? 0) || a.localeCompare(b))
  return { ok: true, projectIds: ids }
}

/** Idempotently enqueue today's per-project jobs (oldest snapshot first) plus one finalize job. */
export async function enqueueDailyJobs(
  db: DbFrom,
  now: Date,
): Promise<{ ok: true; enqueued: number; runDate: string } | { ok: false; missingTable?: boolean; error: string }> {
  const runDate = utcDayOf(now)
  const discovered = await discoverCollectableProjects(db)
  if (!discovered.ok) return discovered

  const { data: existing, error: readErr } = await db
    .from('recipe_collection_jobs')
    .select('kind, project_id')
    .eq('run_date', runDate)
  if (readErr) return { ok: false, missingTable: isMissingQueueTableError(readErr), error: readErr.message }

  const seenProjects = new Set(
    ((existing ?? []) as Array<{ kind: string; project_id: string | null }>)
      .filter((r) => r.kind === 'project' && r.project_id)
      .map((r) => r.project_id!),
  )
  const hasFinalize = ((existing ?? []) as Array<{ kind: string }>).some((r) => r.kind === 'finalize')

  let enqueued = 0
  let ord = 0
  for (const projectId of discovered.projectIds) {
    if (seenProjects.has(projectId)) continue
    const createdAt = new Date(now.getTime() + ord).toISOString()
    ord++
    const { error } = await db.from('recipe_collection_jobs').insert({
      run_date: runDate,
      kind: 'project',
      project_id: projectId,
      status: 'queued',
      attempts: 0,
      max_attempts: 2,
      run_after: now.toISOString(),
      created_at: createdAt,
    })
    if (error && !/duplicate|unique/i.test(String(error.message ?? ''))) {
      return { ok: false, missingTable: isMissingQueueTableError(error), error: error.message }
    }
    if (!error) enqueued++
  }

  if (!hasFinalize) {
    await db.from('recipe_collection_jobs').insert({
      run_date: runDate,
      kind: 'finalize',
      project_id: null,
      status: 'queued',
      attempts: 0,
      max_attempts: 2,
      run_after: now.toISOString(),
      created_at: now.toISOString(),
    })
  }
  return { ok: true, enqueued, runDate }
}

/** Claim at most one due job. Uses the atomic SQL RPC in production; table fallback only when `useRpc` is false (tests). */
export async function claimNextJob(
  db: Db,
  now: Date,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  opts: { useRpc?: boolean } = {},
): Promise<{ ok: true; job: RecipeCollectionJob | null } | { ok: false; missingTable?: boolean; error: string }> {
  if (opts.useRpc === false) return claimNextJobFromTable(db, now, leaseSeconds)

  const rpcRes = await db.rpc('claim_next_recipe_collection_job', { p_lease_seconds: leaseSeconds })
  if (rpcRes?.error) {
    if (isMissingQueueTableError(rpcRes.error)) return { ok: false, missingTable: true, error: rpcRes.error.message }
    return { ok: false, error: rpcRes.error.message }
  }
  if (!Array.isArray(rpcRes?.data)) {
    return { ok: false, error: 'claim_next_recipe_collection_job returned a non-array' }
  }
  return { ok: true, job: (rpcRes.data[0] as RecipeCollectionJob | undefined) ?? null }
}

async function claimNextJobFromTable(
  db: DbFrom,
  now: Date,
  leaseSeconds: number,
): Promise<{ ok: true; job: RecipeCollectionJob | null } | { ok: false; missingTable?: boolean; error: string }> {
  const { data: rows, error } = await db
    .from('recipe_collection_jobs')
    .select('*')
    .in('status', ['queued', 'running'])
  if (error) return { ok: false, missingTable: isMissingQueueTableError(error), error: error.message }

  const list = (rows ?? []) as RecipeCollectionJob[]
  const nowMs = now.getTime()

  for (const r of list) {
    if (r.status !== 'running') continue
    if (r.lease_until && Date.parse(r.lease_until) > nowMs) {
      return { ok: true, job: null }
    }
    const exhausted = r.attempts >= r.max_attempts
    const patch = exhausted
      ? { status: 'failed', finished_at: now.toISOString(), lease_until: null, last_error: r.last_error ?? 'Worker timed out or hit resource limit before finishing' }
      : { status: 'queued', run_after: new Date(nowMs + RETRY_BACKOFF_MS).toISOString(), lease_until: null, last_error: r.last_error ?? 'Worker timed out or hit resource limit before finishing' }
    await db.from('recipe_collection_jobs').update(patch).eq('id', r.id)
    Object.assign(r, patch)
  }

  const byOrder = (a: RecipeCollectionJob, b: RecipeCollectionJob) =>
    a.run_date.localeCompare(b.run_date) || Date.parse(a.run_after) - Date.parse(b.run_after) || Date.parse(a.created_at) - Date.parse(b.created_at)

  const dueProjects = list
    .filter((r) => r.status === 'queued' && r.kind === 'project' && Date.parse(r.run_after) <= nowMs)
    .sort(byOrder)
  let pick: RecipeCollectionJob | undefined = dueProjects[0]

  if (!pick) {
    const dueFinalize = list
      .filter((r) => r.status === 'queued' && r.kind === 'finalize' && Date.parse(r.run_after) <= nowMs)
      .filter((f) => !list.some((p) => p.run_date === f.run_date && p.kind === 'project' && (p.status === 'queued' || p.status === 'running')))
      .sort(byOrder)
    pick = dueFinalize[0]
  }
  if (!pick) return { ok: true, job: null }

  const patch = {
    status: 'running' as const,
    attempts: pick.attempts + 1,
    claimed_at: now.toISOString(),
    started_at: pick.started_at ?? now.toISOString(),
    lease_until: new Date(nowMs + Math.max(30, leaseSeconds) * 1000).toISOString(),
  }
  await db.from('recipe_collection_jobs').update(patch).eq('id', pick.id)
  return { ok: true, job: { ...pick, ...patch } }
}

/** Mark a claimed job done, or schedule a per-project retry if attempts remain. */
export async function completeJob(
  db: DbFrom,
  job: Pick<RecipeCollectionJob, 'id' | 'attempts' | 'max_attempts'>,
  outcome: { ok: true; result: unknown } | { ok: false; error: string; result?: unknown },
  now: Date,
): Promise<{ status: 'done' | 'queued' | 'failed' }> {
  if (outcome.ok) {
    await db
      .from('recipe_collection_jobs')
      .update({ status: 'done', finished_at: now.toISOString(), lease_until: null, last_error: null, result: outcome.result })
      .eq('id', job.id)
    return { status: 'done' }
  }
  const exhausted = job.attempts >= job.max_attempts
  const status = exhausted ? 'failed' : 'queued'
  await db
    .from('recipe_collection_jobs')
    .update({
      status,
      run_after: exhausted ? now.toISOString() : new Date(now.getTime() + RETRY_BACKOFF_MS).toISOString(),
      finished_at: exhausted ? now.toISOString() : null,
      lease_until: null,
      last_error: outcome.error.slice(0, 500),
      result: outcome.result ?? null,
    })
    .eq('id', job.id)
  return { status }
}

/** Emit a deduped ops alert when a project's daily recipe collection job exhausts retries. */
export async function emitRecipeJobFailed(
  emit: (projectId: string, input: OpsEventInput) => Promise<unknown>,
  projectId: string,
  runDate: string,
  error: string | null | undefined,
): Promise<void> {
  const reason = (error || 'Collection failed after retries').slice(0, 200)
  await emit(projectId, {
    category: 'alerts',
    severity: 'warn',
    kind: 'recipe_collector.failed',
    title: `Daily connector snapshot collection failed on ${runDate}`,
    facts: [
      { label: 'Run date', value: runDate },
      { label: 'Reason', value: reason },
    ],
    threadKey: `recipe-collector-failed:${projectId}`,
    dedupeKey: `recipe-collector-failed:${projectId}:${runDate}`,
    source: 'mushi',
  })
}

type StaleSnapRow = {
  project_id: string | null
  connector_instance_id?: string | null
  kind: string
  observed_at: string
}

/**
 * Alert once per (project, connector kind, UTC day) when an active connector's
 * current snapshot is older than 30 h (oldest first). Removed or disconnected
 * connectors are skipped so deleted bindings do not alert forever.
 */
const STALE_SNAPSHOT_PAGE = 100

async function liveStaleSnapshots(
  db: DbFrom,
  rows: Array<StaleSnapRow & { project_id: string }>,
): Promise<Array<StaleSnapRow & { project_id: string }>> {
  if (!rows.length) return []

  const instanceIds = [...new Set(rows.map((r) => r.connector_instance_id).filter((id): id is string => Boolean(id)))]
  const legacyProjectIds = [...new Set(rows.filter((r) => !r.connector_instance_id).map((r) => r.project_id))]

  const [instRes, bindRes, repoRes, settingsRes] = await Promise.all([
    instanceIds.length ? db.from('connector_instances').select('id, project_id, status').in('id', instanceIds) : Promise.resolve({ data: [] }),
    instanceIds.length ? db.from('connector_bindings').select('connector_instance_id, project_id').in('connector_instance_id', instanceIds) : Promise.resolve({ data: [] }),
    legacyProjectIds.length ? db.from('project_repos').select('project_id').eq('is_primary', true).in('project_id', legacyProjectIds) : Promise.resolve({ data: [] }),
    legacyProjectIds.length ? db.from('project_settings').select('project_id, supabase_project_ref, sentry_org_slug, sentry_auth_token_ref').in('project_id', legacyProjectIds) : Promise.resolve({ data: [] }),
  ])

  const instById = new Map(((instRes.data ?? []) as Array<{ id: string; project_id: string | null; status: string | null }>).map((i) => [i.id, i]))
  const boundKeys = new Set(((bindRes.data ?? []) as Array<{ connector_instance_id: string; project_id: string }>).map((b) => `${b.connector_instance_id}:${b.project_id}`))
  const repoProjects = new Set(((repoRes.data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id))
  const settingsByProject = new Map(
    ((settingsRes.data ?? []) as Array<{ project_id: string; supabase_project_ref?: string | null; sentry_org_slug?: string | null; sentry_auth_token_ref?: string | null }>).map((s) => [s.project_id, s]),
  )

  return rows.filter((row) => {
    if (row.connector_instance_id) {
      const inst = instById.get(row.connector_instance_id)
      if (!inst || inst.status === 'not_connected') return false
      return inst.project_id === row.project_id || boundKeys.has(`${row.connector_instance_id}:${row.project_id}`)
    }
    if (row.kind === 'github') return repoProjects.has(row.project_id)
    if (row.kind === 'supabase') return Boolean(settingsByProject.get(row.project_id)?.supabase_project_ref)
    if (row.kind === 'sentry') {
      const s = settingsByProject.get(row.project_id)
      return Boolean(s?.sentry_org_slug || s?.sentry_auth_token_ref)
    }
    return true
  })
}

export async function alertStaleConnectorSnapshots(
  db: DbFrom,
  now: Date,
  emit: (projectId: string, input: OpsEventInput) => Promise<unknown>,
): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_CONNECTOR_SNAPSHOT_MS).toISOString()
  const live: Array<StaleSnapRow & { project_id: string }> = []
  let from = 0
  while (live.length < STALE_SNAPSHOT_PAGE) {
    const { data, error } = await db
      .from('connector_snapshots')
      .select('id, project_id, connector_instance_id, kind, observed_at, is_current')
      .eq('is_current', true)
      .lt('observed_at', cutoff)
      .order('observed_at', { ascending: true })
      .range(from, from + STALE_SNAPSHOT_PAGE - 1)
    if (error) return 0
    const page = ((data ?? []) as StaleSnapRow[]).filter((r): r is StaleSnapRow & { project_id: string } => Boolean(r.project_id))
    if (!page.length) break
    for (const row of await liveStaleSnapshots(db, page)) {
      live.push(row)
      if (live.length >= STALE_SNAPSHOT_PAGE) break
    }
    if (((data ?? []) as unknown[]).length < STALE_SNAPSHOT_PAGE) break
    from += STALE_SNAPSHOT_PAGE
  }
  if (!live.length) return 0

  const day = utcDayOf(now)
  const seen = new Set<string>()
  let n = 0
  for (const row of live) {
    const key = `${row.project_id}:${row.kind}`
    if (seen.has(key)) continue
    seen.add(key)
    const hours = Math.max(1, Math.round((now.getTime() - Date.parse(row.observed_at)) / 3600_000))
    const label = CONNECTOR_LABELS[row.kind] ?? row.kind
    const observedDate = row.observed_at.slice(0, 10)
    await emit(row.project_id, {
      category: 'alerts',
      severity: 'warn',
      kind: 'connector.stale',
      title: `${label} connector snapshot is ${hours} h old (last read ${observedDate})`,
      facts: [
        { label: 'Connector', value: label },
        { label: 'Last snapshot', value: row.observed_at.slice(0, 16).replace('T', ' ') + ' UTC' },
        { label: 'Age', value: `${hours} h (threshold ${STALE_CONNECTOR_SNAPSHOT_HOURS} h)` },
      ],
      threadKey: `connector-stale:${row.project_id}:${row.kind}`,
      dedupeKey: `connector-stale:${row.project_id}:${row.kind}:${day}`,
      source: 'mushi',
    })
    n++
  }
  return n
}
