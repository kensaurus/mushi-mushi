/**
 * FILE: packages/server/supabase/functions/api/routes/recipe-page-reads.ts
 * PURPOSE: The database reads of many recipes at once, for the Apps page (portfolio.ts).
 *
 * Composing 10 apps one by one sent about 330 database requests, 170 of them "the newest run of
 * one gate of one app". Each takes a few milliseconds alone, but a burst that size waits in line
 * at the API (20 ms became 200 to 1,000 ms, 2026-12-26). Here each kind of read goes out once for
 * the whole page: `projects` with one embedded list per kind, so every app and every gate keeps
 * its own newest rows and a busy one can never hide another's (what one query per gate was for).
 *
 * A failed batch is never an empty answer: the gate runs reject (or, when only the combined request
 * was refused, are read per app), and the others answer null, which makes composeRecipe read that
 * app on its own as GET /recipe does.
 */

import { mapWithConcurrency } from '../../_shared/concurrency.ts'
import type { getServiceClient } from '../../_shared/db.ts'
import type { SnapshotRow } from '../../_shared/design-plane.ts'
import { GATE_IDS } from '../../_shared/gate-ids.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { DESIGN_GATE, DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE, GATE_RUN_COLUMNS, loadLatestGateRuns, type GateRunRow } from '../../_shared/latest-gate-runs.ts'

type Db = ReturnType<typeof getServiceClient>
type Row = Record<string, unknown>

/** Apps per request: the ids travel in the URL (about 7 KB with every gate at 50 apps). */
const APPS_PER_READ = 50

/** Apps read side by side when the combined read is refused (each has up to 4 requests in flight). */
const APPS_ALONE = 4

/** The API would not run the combined request itself; the database may be fine. */
class ReadRefusedError extends Error {}

/** A request the API cannot take (400), a URL it finds too long (414), or a relationship it cannot find or choose. */
function isRefused(status: number | undefined, code: string | undefined): boolean {
  return status === 400 || status === 414 || code === 'PGRST200' || code === 'PGRST201'
}

interface NewestRows {
  table: string
  columns: string
  /** The time column to sort by, newest first. */
  newestBy: string
  /** Settles rows of the same time (ascending), where the answer must not change from read to read. */
  thenBy?: string
  limit: number
  /** Extra filters; `at` is the list's name in the request (`${at}.column`). */
  // deno-lint-ignore no-explicit-any
  where?: (q: any, at: string) => any
}

/**
 * The newest rows of each list for each app, in one request per 50 apps. An app that no longer
 * exists has no entry. A failed read, or an answer without one of the lists, throws.
 */
export async function newestPerApp(db: Db, projectIds: readonly string[], lists: Record<string, NewestRows>): Promise<Map<string, Record<string, Row[]>>> {
  const names = Object.keys(lists)
  // The relationship is named: `projects` reaches some of these tables by a second way (reports,
  // through a table that has both ids), and PostgREST refuses to choose.
  const select = ['id', ...names.map((n) => {
    const { table, columns } = lists[n]!
    return `${n}:${table}!${table}_project_id_fkey(${columns})`
  })].join(', ')
  const out = new Map<string, Record<string, Row[]>>()
  const parts: string[][] = []
  for (let i = 0; i < projectIds.length; i += APPS_PER_READ) parts.push(projectIds.slice(i, i + APPS_PER_READ))
  await Promise.all(parts.map(async (ids) => {
    // deno-lint-ignore no-explicit-any
    let q: any = db.from('projects').select(select).in('id', ids)
    for (const n of names) {
      const list = lists[n]!
      if (list.where) q = list.where(q, n)
      q = q.order(list.newestBy, { referencedTable: n, ascending: false })
      if (list.thenBy) q = q.order(list.thenBy, { referencedTable: n, ascending: true })
      q = q.limit(list.limit, { referencedTable: n })
    }
    const { data, error, status } = await q
    if (error) {
      const message = `newest rows per app: ${error.message}`
      throw isRefused(status, error.code) ? new ReadRefusedError(message) : new Error(message)
    }
    for (const app of (data ?? []) as Row[]) {
      for (const n of names) if (!Array.isArray(app[n])) throw new Error(`newest rows per app: no ${n} in the answer`)
      out.set(app.id as string, app as unknown as Record<string, Row[]>)
    }
  }))
  return out
}

export type AppGateRun = GateRunRow & { project_id: string }

/**
 * The newest finished run of every live gate of each app; for design_drift the newest finished
 * scan (loadLatestDesignScans' rule). Upkeep and post-quantum readiness are not in GATE_IDS: they
 * have their own views (ADR 0136, 0161). A refused combined request is read per app instead; a
 * database that fails still throws.
 */
export async function loadLatestRunsByApp(db: Db, projectIds: readonly string[]): Promise<Map<string, AppGateRun[]>> {
  // design_drift last, the order composeRecipe lists the gates in.
  const gates = [...GATE_IDS.filter((g) => g !== DESIGN_GATE), DESIGN_GATE]
  const lists = Object.fromEntries(gates.map((gate, i): [string, NewestRows] => [`g${i}`, {
    table: 'gate_runs',
    columns: `${GATE_RUN_COLUMNS}, project_id`,
    newestBy: 'started_at',
    thenBy: 'id',
    limit: 1,
    where: (q, at) => {
      const finished = q.eq(`${at}.gate`, gate).not(`${at}.status`, 'in', '(running,queued)')
      return gate === DESIGN_GATE ? finished.eq(`${at}.${DESIGN_PHASE_PATH}`, DESIGN_SCAN_PHASE) : finished
    },
  }]))
  let read: Map<string, Record<string, Row[]>>
  try {
    read = await newestPerApp(db, projectIds, lists)
  } catch (err) {
    if (!(err instanceof ReadRefusedError)) throw err
    log.warn('combined check-run read refused, each app reads its own', { apps: projectIds.length, err: errorForLog(err) })
    return new Map(await mapWithConcurrency(projectIds, APPS_ALONE, async (id): Promise<[string, AppGateRun[]]> =>
      [id, (await loadLatestGateRuns(db, id, gates)).map((r) => ({ ...r, project_id: id }))]))
  }
  return new Map([...read].map(([id, app]) => [id, Object.keys(lists).flatMap((n) => app[n] as unknown as AppGateRun[])]))
}

/** The rows composeRecipe reads first. */
interface RecipeBase {
  project: Row | null
  settings: Row | null
  snapshot: SnapshotRow | null
}

/** The columns of the recipe's first reads, one definition for one app and for a page of apps. */
export const RECIPE_PROJECT_COLUMNS = 'id, slug, organization_id'
export const RECIPE_SETTINGS_COLUMNS = 'supabase_project_ref, sentry_dsn, sentry_org_slug, sentry_project_slug, slack_channel_id, slack_bot_token_ref, linear_api_key_ref, linear_access_token_ref'

/** Null when one of the three could not be read. */
async function loadBase(db: Db, ids: string[]): Promise<Map<string, RecipeBase> | null> {
  if (ids.length === 0) return new Map()
  const [projects, settings, snapshots] = await Promise.all([
    db.from('projects').select(RECIPE_PROJECT_COLUMNS).in('id', ids),
    db.from('project_settings').select(`project_id, ${RECIPE_SETTINGS_COLUMNS}`).in('project_id', ids),
    db.from('app_recipe_snapshots').select('*').in('project_id', ids).eq('is_current', true),
  ])
  if (projects.error || settings.error || snapshots.error) return null
  const by = (rows: unknown, key: string) => new Map(((rows ?? []) as Row[]).map((r) => [r[key] as string, r]))
  const p = by(projects.data, 'id')
  const s = by(settings.data, 'project_id')
  const n = by(snapshots.data, 'project_id')
  return new Map(ids.map((id) => [id, { project: p.get(id) ?? null, settings: s.get(id) ?? null, snapshot: (n.get(id) as unknown as SnapshotRow | undefined) ?? null }]))
}

const RECENT_LISTS = (since: string) => ({
  schema: { table: 'backend_schema_snapshots', columns: 'captured_at, schema_hash', newestBy: 'captured_at', limit: 1 },
  // Two rows, not one: an app with two current ones has no single answer (composeRecipe's maybeSingle).
  supabase: { table: 'connector_snapshots', columns: 'observed_at, ok', newestBy: 'observed_at', limit: 2, where: (q, at) => q.eq(`${at}.kind`, 'supabase').eq(`${at}.is_current`, true).eq(`${at}.ok`, true) },
  inventory: { table: 'inventories', columns: 'commit_sha, validation_errors, ingested_at', newestBy: 'ingested_at', limit: 1, where: (q, at) => q.eq(`${at}.is_current`, true) },
  metrics: { table: 'metric_series', columns: 'metric_name, dimension, value, ts', newestBy: 'ts', limit: 200 },
  releases: { table: 'releases', columns: 'version, status, published_at, created_at', newestBy: 'created_at', limit: 10 },
  reportEnvs: { table: 'reports', columns: 'environment, created_at', newestBy: 'created_at', limit: 500, where: (q, at) => q.gte(`${at}.created_at`, since) },
  health: { table: 'integration_health_history', columns: 'kind, status, checked_at', newestBy: 'checked_at', limit: 100 },
  designScans: { table: 'gate_runs', columns: GATE_RUN_COLUMNS, newestBy: 'started_at', limit: 30, where: (q, at) => q.eq(`${at}.gate`, DESIGN_GATE).eq(`${at}.${DESIGN_PHASE_PATH}`, DESIGN_SCAN_PHASE) },
  designErrors: { table: 'gate_runs', columns: GATE_RUN_COLUMNS, newestBy: 'started_at', limit: 1, where: (q, at) => q.eq(`${at}.gate`, DESIGN_GATE).eq(`${at}.status`, 'error') },
} satisfies Record<string, NewestRows>)

/** The recent rows of one app, each list newest first and as long as composeRecipe's own read. */
export type RecipeRecent = Record<keyof ReturnType<typeof RECENT_LISTS>, Row[]>

/** What composeRecipe takes from the page instead of reading it itself; null = read it yourself. */
export interface RecipePageReads {
  base(projectId: string): Promise<RecipeBase | null>
  recent(projectId: string): Promise<RecipeRecent | null>
  /** Rejects when the runs could not be read. */
  latestRuns(projectId: string): Promise<GateRunRow[]>
  /** Open error and warn findings per run id. */
  openCounts(): Promise<ReadonlyMap<string, number> | null>
}

/** How far back the recipe looks at reports for the app versions in use. */
export function reportEnvsSince(now: Date): string {
  return new Date(now.getTime() - 30 * 86400_000).toISOString()
}

/** Start the page's shared reads. `runs` and `openCounts` are the page's own, so nothing is read twice. */
export function startRecipePageReads(
  db: Db,
  projectIds: string[],
  now: Date,
  own: { runs: Promise<Map<string, AppGateRun[]>>; openCounts: Promise<ReadonlyMap<string, number> | null> },
): RecipePageReads {
  // Awaited by the cards; never an unhandled rejection when no card gets that far.
  own.openCounts.catch(() => {})
  // Said in the log: the answer stays right without the batch, only slower, so nobody would notice.
  const alone = (batch: string, err?: unknown) => {
    log.warn('recipe page read failed, each app reads its own', { batch, err: err ? errorForLog(err) : undefined })
    return null
  }
  const base = loadBase(db, projectIds).then((b) => b ?? alone('base'), (err) => alone('base', err))
  const recent = newestPerApp(db, projectIds, RECENT_LISTS(reportEnvsSince(now))).catch((err) => alone('recent', err))
  return {
    base: async (id) => (await base)?.get(id) ?? null,
    recent: async (id) => ((await recent)?.get(id) as unknown as RecipeRecent | undefined) ?? null,
    latestRuns: async (id) => (await own.runs).get(id) ?? [],
    openCounts: () => own.openCounts,
  }
}
