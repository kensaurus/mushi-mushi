/**
 * recipe-compose.ts — builds the App Recipe (Plan 019 Phase 1) for one
 * project from data Mushi already has, plus the design plane (Phase 1b)
 * views over app_recipe_snapshots and design_drift gate runs.
 *
 * Every element goes through deriveElementState (_shared/recipe-state.ts),
 * so "never checked" can only ever come out as `unknown` or `not_connected`.
 * The composer takes a project id and returns a self-contained summary, so
 * the portfolio rollup (Phase P1) can loop over it.
 */

import { mapWithConcurrency } from '../../_shared/concurrency.ts'
import type { getServiceClient } from '../../_shared/db.ts'
import { cadenceDays, deriveElementState, ELEMENT_META, guardNeverChecked, isStale, worstState, type ElementInput } from '../../_shared/recipe-state.ts'
import { judgingSet, toSetSummary, type StoredTokens } from '../../_shared/design-sets.ts'
import { effectiveDesignRules, isWritablePath, RECIPE_MANIFEST_PATH, type RecipeManifest } from '../../_shared/recipe-schema.ts'
import { evaluateContrast } from '../../_shared/design-deviance.ts'
import { STUCK_SCAN_MS, type SnapshotRow } from '../../_shared/design-plane.ts'
import { DESIGN_GATE, DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE, GATE_RUN_COLUMNS, loadLatestGateRuns, type GateRunRow } from '../../_shared/latest-gate-runs.ts'
import type { RecipeRepoResolution, RecipeRepo } from '../../_shared/recipe-github.ts'
import type { WorkflowRunSnapshot } from '../../_shared/github.ts'
import type { SdkStack } from '../../_shared/sdk-diagnostics.ts'
import { assetMime } from '../../_shared/design-assets.ts'
import { ciView, declaredTargets as declaredDeployTargets, deployView, envView, MAX_CI_RUNS, presentEnvNames, schemaView, type ObservationRow } from '../../_shared/recipe-detail.ts'
import { capFixRecipeContext, CONTEXT_BUDGET_BYTES } from '../../_shared/fix-recipe-context.ts'
import type {
  DesignDirection,
  DesignDirectionsResponse,
  DirectionAsset,
  DesignExcerpt,
  DesignPlaneResponse,
  DesignRuleId,
  DevianceFinding,
  DevianceRun,
  DevianceRunStatus,
  ElementState,
  FixRecipeContext,
  RecipeElementKey,
  RecipeElementSummary,
  RecipeIssue,
  RecipeLink,
  RecipeResponse,
} from '../../_shared/recipe-types.ts'
import { RECIPE_ELEMENT_KEYS } from '../../_shared/recipe-types.ts'
import { readAllPages } from '../../_shared/paged-read.ts'
import { branchJobsQuery, ciFailingNow, type CiRunJob } from '../../_shared/ci-failing-now.ts'
import { GATE_IDS } from '../../_shared/gate-ids.ts'
import { RECIPE_PROJECT_COLUMNS, RECIPE_SETTINGS_COLUMNS, reportEnvsSince, type RecipePageReads, type RecipeRecent } from './recipe-page-reads.ts'

export { GATE_RUN_READ_CONCURRENCY, loadLatestGateRuns } from '../../_shared/latest-gate-runs.ts'

type Db = ReturnType<typeof getServiceClient>

export interface ComposeDeps {
  resolveRepo: (db: Db, projectId: string) => Promise<RecipeRepoResolution>
  getDefaultHead: (repo: RecipeRepo) => Promise<{ branch: string; sha: string }>
  fetchWorkflowRun: (repo: RecipeRepo, branch: string, sha: string) => Promise<WorkflowRunSnapshot | null>
  listActionsNames: (repo: RecipeRepo) => Promise<string[]>
  /** Mushi env names the app needs. `stack` is the one read from the repo; null/undefined = use the slug. */
  requiredEnvNames: (projectSlug: string | null, stack?: SdkStack | null) => string[]
  /** The app's stack from its package.json files; null when none names a bundler. Optional: absent = slug only. */
  detectStack?: (repo: RecipeRepo) => Promise<SdkStack | null>
  now: () => Date
}

/** Plan 020 hole-check gates; shown in the radar, never counted in the recipe's gates card. */
export const RADAR_GATES = ['portfolio_radar', 'portfolio_radar_ci', 'portfolio_radar_vulns', 'store_review']
const ELEMENT_DRIFT_GATES = ['ci_drift', 'env_drift', 'deploy_drift']

const INVENTORY_GATES = ['dead_handler', 'mock_leak', 'api_contract', 'crawl', 'status_claim', 'spec_drift', 'orphan_endpoint', 'unknown_call']

// Five-minute per-isolate cache for the live GitHub reads (CI + env).
const ghCache = new Map<string, { at: number; value: unknown }>()
const GH_CACHE_MS = 5 * 60 * 1000
// A repo's stack (Expo, Vite, Next.js) rarely changes, so its package.json reads are kept longer.
const stackCache = new Map<string, { at: number; value: SdkStack | null }>()
const STACK_CACHE_MS = 6 * 60 * 60 * 1000

async function cached<T>(key: string, now: number, fn: () => Promise<T>): Promise<T> {
  return (await cachedAt(key, now, fn)).value
}

/** Like cached(), plus when the value was really read: a cache hit keeps the original read time, never "now". */
async function cachedAt<T>(key: string, now: number, fn: () => Promise<T>): Promise<{ value: T; at: string }> {
  const hit = ghCache.get(key)
  if (hit && now - hit.at < GH_CACHE_MS) return { value: hit.value as T, at: new Date(hit.at).toISOString() }
  const value = await fn()
  ghCache.set(key, { at: now, value })
  if (ghCache.size > 500) ghCache.delete(ghCache.keys().next().value as string)
  return { value, at: new Date(now).toISOString() }
}

/**
 * @internal Exported for tests.
 * Live GitHub requests allowed at once across every recipe this isolate composes. The Apps page
 * composes a whole page of apps together (portfolio.ts) and each runs its reads side by side, so
 * a cold 25-app page would open about 75 requests in one burst; GitHub's secondary rate limit
 * punishes bursts. Capping the requests, not the apps, keeps the database reads parallel (4 apps
 * at a time took three waves for 10 apps, 13.9 s). Cache hits take no slot.
 */
export const GITHUB_IN_FLIGHT = 8
let githubActive = 0
const githubWaiting: Array<() => void> = []

async function withGithubSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (githubActive < GITHUB_IN_FLIGHT) githubActive++
  else await new Promise<void>((take) => githubWaiting.push(take))
  try {
    return await fn()
  } finally {
    // Hand the slot straight to the next waiter, so a new caller can never slip past the cap.
    const next = githubWaiting.shift()
    if (next) next()
    else githubActive--
  }
}

function errMessage(err: unknown): string {
  return (err as Error)?.message ?? String(err)
}

type GithubRead<T> = { ok: true; value: T; at: string } | { ok: false; error: string }

interface GithubReads {
  stack: SdkStack | null
  ci: GithubRead<{ head: { branch: string; sha: string }; run: WorkflowRunSnapshot | null }>
  names: GithubRead<string[]>
}

/**
 * The live GitHub reads of one recipe: the repo's stack, the default head's CI
 * run, and the Actions env names. They do not depend on each other, so they
 * run side by side (one after another they were about 3 s of a repo-connected
 * app's 4 s compose, and the Apps page waits for its slowest app). Never
 * rejects: each read's failure is kept for the card that shows it.
 */
async function readGithub(deps: ComposeDeps, projectId: string, repo: RecipeRepo, nowMs: number): Promise<GithubReads> {
  const stack = (async (): Promise<SdkStack | null> => {
    if (!deps.detectStack) return null
    const hit = stackCache.get(projectId)
    if (hit && nowMs - hit.at < STACK_CACHE_MS) return hit.value
    try {
      const detect = deps.detectStack
      const value = await withGithubSlot(() => detect(repo))
      stackCache.set(projectId, { at: nowMs, value })
      if (stackCache.size > 500) stackCache.delete(stackCache.keys().next().value as string)
      return value
    } catch {
      return null
    }
  })()
  const ci = (async (): Promise<GithubReads['ci']> => {
    try {
      const head = await cached(`head:${projectId}`, nowMs, () => withGithubSlot(() => deps.getDefaultHead(repo)))
      const runRead = await cachedAt(`ci:${projectId}:${head.sha}`, nowMs, () => withGithubSlot(() => deps.fetchWorkflowRun(repo, head.branch, head.sha)))
      return { ok: true, value: { head, run: runRead.value }, at: runRead.at }
    } catch (err) {
      return { ok: false, error: errMessage(err) }
    }
  })()
  const names = cachedAt(`env:${projectId}`, nowMs, () => withGithubSlot(() => deps.listActionsNames(repo))).then(
    (r): GithubReads['names'] => ({ ok: true, value: r.value, at: r.at }),
    (err): GithubReads['names'] => ({ ok: false, error: errMessage(err) }),
  )
  const [s, c, n] = await Promise.all([stack, ci, names])
  return { stack: s, ci: c, names: n }
}

/** Rows read before switching to one exact count per run: one page, whose count already says if it was all. */
const MAX_OPEN_FINDING_ROWS = 1_000
/** Runs counted side by side past that. */
const RUN_COUNTS_IN_FLIGHT = 6

/**
 * Open (not allowlisted) error and warn findings per run. A failed read
 * throws: it must not count as "no open findings" (Plan 020 P-1). When there
 * are more than MAX_OPEN_FINDING_ROWS (the server's row cap), each run is counted exactly instead, so a busy
 * project never reads low.
 */
export async function openFindingCounts(db: Db, runIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (runIds.length === 0) return out
  type Row = { id: string; gate_run_id: string }
  const read = await readAllPages<Row>(
    (from, to, count) => db
      .from('gate_findings')
      .select('id, gate_run_id', { count })
      .in('gate_run_id', runIds)
      .eq('allowlisted', false)
      .in('severity', ['error', 'warn'])
      .order('id', { ascending: true })
      .range(from, to),
    { what: 'gate_findings', maxRows: MAX_OPEN_FINDING_ROWS },
  )
  if (!read.truncated) {
    for (const f of read.rows) out.set(f.gate_run_id, (out.get(f.gate_run_id) ?? 0) + 1)
    return out
  }
  await mapWithConcurrency(runIds, RUN_COUNTS_IN_FLIGHT, async (runId) => {
    const { count, error } = await db
      .from('gate_findings')
      .select('id', { count: 'exact', head: true })
      .eq('gate_run_id', runId)
      .eq('allowlisted', false)
      .in('severity', ['error', 'warn'])
    if (error) throw new Error(`gate_findings: ${error.message}`)
    if (typeof count !== 'number') throw new Error('gate_findings: no count returned')
    if (count > 0) out.set(runId, count)
  })
  return out
}

/**
 * Whether a design_drift run is a deviance scan the score and the deviance
 * list may come from: `phase: 'scan'` (a server scan, or a trusted CI push of
 * the default branch). Not a scan: a failed refresh (`refresh`), a push from
 * a CLI older than the shared rule engine (`ci_scan`), a CI push of another
 * branch (`ci_branch_scan`) and a push with a public key (`ci_untrusted_scan`).
 * Every read below filters on the same phase in SQL, so any number of those
 * rows can never push the latest scan out of a read window.
 */
export function isScanRun(r: Pick<GateRunRow, 'summary'>): boolean {
  return (r.summary as { phase?: string } | null)?.phase === DESIGN_SCAN_PHASE
}

/** The gates the recipe reads: every live gate except the radar hole checks (Plan 020), which have their own column. */
export const RECIPE_GATES: readonly string[] = GATE_IDS.filter((g) => !RADAR_GATES.includes(g))

/** A `running` row older than STUCK_SCAN_MS never finished; it reads as `error`, never as running forever. */
export function toDevianceRun(r: GateRunRow, now: Date = new Date()): DevianceRun {
  const s = (r.summary ?? {}) as Record<string, unknown>
  const stuck = r.status === 'running' && now.getTime() - Date.parse(r.started_at) > STUCK_SCAN_MS
  if (stuck) return { ...toDevianceRun({ ...r, status: 'error' }, now), error: 'The scan did not finish (the function stopped before writing a result).' }
  return {
    runId: r.id,
    status: (['running', 'pass', 'warn', 'fail', 'error'].includes(r.status) ? r.status : 'error') as DevianceRunStatus,
    score: typeof s.score === 'number' ? s.score : null,
    scannedFiles: Number(s.scannedFiles ?? 0),
    scannedLines: Number(s.scannedLines ?? 0),
    matchedFiles: Number(s.matchedFiles ?? 0),
    truncated: s.truncated === true,
    commitSha: r.commit_sha,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    breakdown: Array.isArray(s.breakdown) ? (s.breakdown as DevianceRun['breakdown']) : [],
    counts: (s.counts ?? {}) as DevianceRun['counts'],
    storedFindings: Number(s.storedFindings ?? 0),
    error: typeof s.error === 'string' ? s.error : null,
  }
}

/** The newest design_drift deviance scans (running ones included), newest first; filtered to scans in SQL. */
export async function loadDesignScans(db: Db, projectId: string, limit = 30): Promise<GateRunRow[]> {
  const { data, error } = await db
    .from('gate_runs')
    .select(GATE_RUN_COLUMNS)
    .eq('project_id', projectId)
    .eq('gate', DESIGN_GATE)
    .eq(DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE)
    .order('started_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`gate_runs read failed: ${error.message}`)
  return (data ?? []) as GateRunRow[]
}

/** The newest errored design_drift run of any phase (a failed refresh, scan or CI push), or null. */
async function loadLatestDesignError(db: Db, projectId: string): Promise<GateRunRow | null> {
  const { data, error } = await db
    .from('gate_runs')
    .select(GATE_RUN_COLUMNS)
    .eq('project_id', projectId)
    .eq('gate', DESIGN_GATE)
    .eq('status', 'error')
    .order('started_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(`gate_runs read failed: ${error.message}`)
  return ((data ?? []) as GateRunRow[])[0] ?? null
}

/**
 * The latest completed deviance scan of each project (none for a project
 * that never finished one), for readers that merge design_drift with other
 * gates. One query per project, so one busy project never hides another's.
 */
export async function loadLatestDesignScans(db: Db, projectIds: readonly string[]): Promise<Array<GateRunRow & { project_id: string }>> {
  const rows = await Promise.all(projectIds.map(async (projectId) => {
    const { data, error } = await db
      .from('gate_runs')
      .select(`${GATE_RUN_COLUMNS}, project_id`)
      .eq('project_id', projectId)
      .eq('gate', DESIGN_GATE)
      .eq(DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE)
      .not('status', 'in', '(running,queued)')
      .order('started_at', { ascending: false })
      .limit(1)
    if (error) throw new Error(`gate_runs read failed: ${error.message}`)
    return ((data ?? []) as Array<GateRunRow & { project_id: string }>)[0] ?? null
  }))
  return rows.filter((r): r is GateRunRow & { project_id: string } => r !== null)
}

export async function loadRunFindings(db: Db, runId: string, limit: number): Promise<DevianceFinding[]> {
  const { data, error } = await db
    .from('gate_findings')
    .select('id, severity, rule_id, message, file_path, line, col, suggested_fix, allowlisted')
    .eq('gate_run_id', runId)
    .eq('allowlisted', false)
    .limit(limit)
  if (error) throw new Error(`gate_findings read failed: ${error.message}`)
  const order: Record<string, number> = { error: 0, warn: 1, info: 2 }
  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((f) => {
      const fix = (f.suggested_fix ?? {}) as { value?: string; suggestion?: DevianceFinding['suggestion'] }
      return {
        id: f.id as string,
        rule_id: f.rule_id as DesignRuleId,
        severity: f.severity as DevianceFinding['severity'],
        file_path: (f.file_path as string | null) ?? null,
        line: (f.line as number | null) ?? null,
        col: (f.col as number | null) ?? null,
        value: fix.value ?? '',
        message: f.message as string,
        suggestion: fix.suggestion ?? null,
      }
    })
    .sort((a, b) => order[a.severity] - order[b.severity] || (a.file_path ?? '').localeCompare(b.file_path ?? '') || (a.line ?? 0) - (b.line ?? 0))
}

/** The design inputs shared by the recipe card and the design page. `read`: the runs, when the caller has them. */
export async function loadDesignState(db: Db, projectId: string, snapshot: SnapshotRow | null, repo: RecipeRepoResolution | null, now: Date, read?: { scans: GateRunRow[]; latestError: GateRunRow | null } | null) {
  const [scans, latestError] = read
    ? [read.scans, read.latestError]
    : await Promise.all([loadDesignScans(db, projectId), loadLatestDesignError(db, projectId)])
  const latestScan = scans[0] ?? null
  const latestCompleted = scans.find((r) => toDevianceRun(r, now).status !== 'running') ?? null
  const lastError = latestError
    ? { at: latestError.completed_at ?? latestError.started_at, message: String((latestError.summary as { error?: string } | null)?.error ?? 'unknown error') }
    : null
  let openFindings = 0
  if (latestCompleted && toDevianceRun(latestCompleted, now).status !== 'error') {
    const counts = await openFindingCounts(db, [latestCompleted.id])
    openFindings = counts.get(latestCompleted.id) ?? 0
  }
  const set = judgingSet((snapshot?.tokens ?? null) as StoredTokens | null)
  const input: ElementInput = {
    key: 'design',
    repoConnected: repo ? repo.ok || repo.repoConnected : false,
    tokenAvailable: repo ? repo.ok || repo.tokenAvailable : false,
    snapshotAt: snapshot?.captured_at ?? null,
    manifestPresent: snapshot ? snapshot.manifest !== null : null,
    manifestErrors: (snapshot?.validation_errors ?? []).filter((i) => i.severity === 'error').length,
    tokenCount: set?.tokens.length ?? 0,
    lastError,
    runAt: latestScan?.completed_at ?? latestScan?.started_at ?? null,
    runStatus: latestScan ? toDevianceRun(latestScan, now).status : null,
    openFindings,
    score: latestCompleted ? toDevianceRun(latestCompleted, now).score : null,
  }
  return { scans, latestScan, latestCompleted, lastError, openFindings, set, state: deriveElementState(input, now), input }
}

// ── The recipe ───────────────────────────────────────────────────────────────

/** The parts of composing one recipe that are timed. */
type ComposePart = 'base' | 'runs' | 'reads' | 'github'

export interface ComposedRecipe {
  response: RecipeResponse
  details: Record<RecipeElementKey, Record<string, unknown>>
}

/**
 * One element card. `lastCheckedAt` must be the time of the read its state
 * was judged from (never a release date or "now"), and an `ok` with no such
 * time is downgraded to "Not checked yet" (guardNeverChecked).
 */
export function summary(key: RecipeElementKey, st: { state: ElementState; reason: string }, lastCheckedAt: string | null, facts: RecipeElementSummary['facts'], findingsCount: number, links: RecipeLink[]): RecipeElementSummary {
  const judged = guardNeverChecked(st, lastCheckedAt)
  return { key, label: ELEMENT_META[key].label, lane: ELEMENT_META[key].lane, state: judged.state, reason: judged.reason, lastCheckedAt, facts, findingsCount, links }
}

/**
 * When the integrations card was last checked as a whole: the OLDEST check
 * among the configured integrations, and null while any of them has never
 * been checked, so the card can never say "never checked" and "checked 13
 * minutes ago" at once.
 */
export function integrationsCheckedAt(list: ReadonlyArray<{ checkedAt: string | null }>): string | null {
  if (list.length === 0 || list.some((i) => !i.checkedAt)) return null
  return list.map((i) => i.checkedAt as string).sort()[0]
}

/**
 * `detailFor`: also build that element's typed view (schemaView, ciView,
 * deployView, envView). Only GET /recipe/elements/:element asks; GET /recipe
 * and the portfolio rollup never pay for these reads.
 * `page`: the reads the Apps page made for all its apps (recipe-page-reads.ts);
 * what it could not read is read here, so the answer is the same either way.
 * `onPart`: how long a part took, in ms (the Apps page's Server-Timing).
 */
export async function composeRecipe(db: Db, deps: ComposeDeps, projectId: string, opts: { detailFor?: RecipeElementKey; page?: RecipePageReads; onPart?: (part: ComposePart, ms: number) => void } = {}): Promise<ComposedRecipe> {
  const now = deps.now()
  const page = opts.page
  const timed = <T,>(part: ComposePart, p: Promise<T>): Promise<T> => {
    if (!opts.onPart) return p
    const t0 = performance.now()
    return p.finally(() => opts.onPart?.(part, performance.now() - t0))
  }
  const readBase = async () => {
    const shared = await page?.base(projectId)
    if (shared) return [{ data: shared.project }, { data: shared.settings, error: null }, shared.snapshot] as const
    return await Promise.all([
      db.from('projects').select(RECIPE_PROJECT_COLUMNS).eq('id', projectId).maybeSingle(),
      db.from('project_settings').select(RECIPE_SETTINGS_COLUMNS).eq('project_id', projectId).maybeSingle(),
      db.from('app_recipe_snapshots').select('*').eq('project_id', projectId).eq('is_current', true).maybeSingle().then((r) => {
        if (r.error) throw new Error(`app_recipe_snapshots: ${r.error.message}`)
        return (r.data as SnapshotRow | null) ?? null
      }),
    ])
  }
  const [[projectRes, settingsRes, snapshot], repo] = await timed('base', Promise.all([
    readBase(),
    deps.resolveRepo(db, projectId).catch((err): RecipeRepoResolution => ({ ok: false, repoConnected: true, tokenAvailable: true, reason: errMessage(err) })),
  ]))
  // Fail-open rule (Plan 020 P-1): unread settings would make every element
  // read "not connected", and unread gate runs "never checked". Both throw, so
  // the recipe route answers RECIPE_FAILED and the portfolio card reads error.
  if (settingsRes.error) throw new Error(`project_settings: ${settingsRes.error.message}`)
  const project = (projectRes.data ?? null) as { slug?: string | null; organization_id?: string | null } | null
  const settings = (settingsRes.data ?? {}) as Record<string, string | null>
  const manifest = (snapshot?.manifest ?? null) as RecipeManifest | null
  // GitHub (live, cached 5 min) starts now and runs while the database reads below do.
  const github = repo.ok ? timed('github', readGithub(deps, projectId, repo.repo, now.getTime())) : null
  // Every read below that needs only the project starts now, side by side: one after another they were
  // about ten round trips per app, and Apps (/portfolio) spent 4.3-4.7 s composing (Screens check 2026-12-05).
  // Each is awaited where it was read before; a started read that fails is never left unhandled.
  const early = <T,>(p: PromiseLike<T>): Promise<T> => {
    const q = Promise.resolve(p)
    q.catch(() => {})
    return q
  }
  const recentP = page?.recent(projectId)
  /** Rows of one kind: the page's when it has them, else this app's own read. */
  const recent = <T,>(own: () => PromiseLike<T>, from: (r: RecipeRecent) => T): Promise<T> =>
    early(recentP ? recentP.then((r) => (r ? from(r) : own())) : own())
  type Read = { data: unknown }
  const schemaSnapP = recent<Read>(() => db.from('backend_schema_snapshots').select('captured_at, schema_hash').eq('project_id', projectId).order('captured_at', { ascending: false }).limit(1).maybeSingle(), (r) => ({ data: r.schema[0] ?? null }))
  const supaSnapP = recent<Read>(() => db.from('connector_snapshots').select('observed_at, ok').eq('project_id', projectId).eq('kind', 'supabase').eq('is_current', true).eq('ok', true).maybeSingle(), (r) => ({ data: r.supabase.length === 1 ? r.supabase[0] : null }))
  const designP = early((async () => {
    const r = await recentP
    return loadDesignState(db, projectId, snapshot, repo, now, r ? { scans: r.designScans as unknown as GateRunRow[], latestError: (r.designErrors[0] as unknown as GateRunRow | undefined) ?? null } : null)
  })())
  const invP = recent<Read>(() => db.from('inventories').select('commit_sha, validation_errors, ingested_at').eq('project_id', projectId).eq('is_current', true).maybeSingle(), (r) => ({ data: r.inventory[0] ?? null }))
  const nodesP = early(db.from('graph_nodes').select('id', { count: 'exact', head: true }).eq('project_id', projectId))
  const metricP = recent<Read>(() => db.from('metric_series').select('metric_name, dimension, value, ts').eq('project_id', projectId).order('ts', { ascending: false }).limit(200), (r) => ({ data: r.metrics }))
  const releasesP = recent<Read>(() => db.from('releases').select('version, status, published_at, created_at').eq('project_id', projectId).order('created_at', { ascending: false }).limit(10), (r) => ({ data: r.releases }))
  const reportEnvsP = recent<Read>(() => db.from('reports').select('environment, created_at').eq('project_id', projectId).gte('created_at', reportEnvsSince(now)).order('created_at', { ascending: false }).limit(500), (r) => ({ data: r.reportEnvs }))
  const healthP = recent<Read>(() => db.from('integration_health_history').select('kind, status, checked_at').eq('project_id', projectId).order('checked_at', { ascending: false }).limit(100), (r) => ({ data: r.health }))
  const rawTargets = (manifest as { deploy?: { targets?: unknown } } | null)?.deploy?.targets
  const declaredTargets = Array.isArray(rawTargets) ? (rawTargets as Array<{ id?: unknown }>).filter((t) => typeof t?.id === 'string') : []
  const obsP = early(declaredTargets.length
    ? latestDeployObservations(db, projectId, declaredTargets.slice(0, MAX_DECLARED_READS).map((t) => t.id as string))
    : Promise.resolve([]))
  void timed('reads', Promise.allSettled([obsP, schemaSnapP, supaSnapP, designP, invP, nodesP, metricP, releasesP, reportEnvsP, healthP]))

  // Newest finished run per gate, read per gate (P-1). design_drift is read on
  // its own, latest SCAN only, so refreshes, CI pushes of other branches and
  // pushes from older CLIs never bury the shown score.
  const { latest, findingCounts } = await timed('runs', (async () => {
    const runs: GateRunRow[] = page
      ? (await page.latestRuns(projectId)).filter((r) => RECIPE_GATES.includes(r.gate))
      : (await Promise.all([
        loadLatestGateRuns(db, projectId, RECIPE_GATES.filter((g) => g !== DESIGN_GATE)),
        loadLatestDesignScans(db, [projectId]),
      ])).flat()
    return { latest: runs, findingCounts: (await page?.openCounts()) ?? await openFindingCounts(db, runs.map((r) => r.id)) }
  })())
  /** Open findings of an element's own drift gate (Phase 2); undefined when that gate never ran. */
  const driftOf = (gate: string): number | undefined => {
    const r = latest.find((x) => x.gate === gate)
    return r ? findingCounts.get(r.id) ?? 0 : undefined
  }

  // ── schema
  const { data: schemaSnap } = await schemaSnapP
  const schemaRun = latest.find((r) => r.gate === 'schema_drift') ?? null
  // Phase 2: the Supabase connector's snapshot counts as a schema read too.
  const { data: supaSnap } = await supaSnapP
  const schemaReadAt = [(schemaSnap as { captured_at?: string } | null)?.captured_at, (supaSnap as { observed_at?: string } | null)?.observed_at]
    .filter((x): x is string => Boolean(x))
    .sort()
    .pop() ?? null
  const schemaState = deriveElementState({
    key: 'schema',
    linked: Boolean(settings.supabase_project_ref),
    latestSnapshotAt: schemaReadAt,
    openDriftFindings: schemaRun ? findingCounts.get(schemaRun.id) ?? 0 : 0,
    lastRunStatus: schemaRun?.status ?? null,
  }, now)

  // ── design
  const design = await designP

  // ── routes
  const [{ data: inv }, nodesRes] = await Promise.all([invP, nodesP])
  const invRow = inv as { validation_errors?: unknown[]; commit_sha?: string | null; ingested_at?: string } | null
  const graphNodes = (nodesRes as { count?: number | null }).count ?? 0
  const invRuns = latest.filter((r) => INVENTORY_GATES.includes(r.gate))
  const invLast = invRuns.map((r) => r.completed_at).filter(Boolean).sort().pop() ?? null
  const invOpen = invRuns.reduce((n, r) => n + (findingCounts.get(r.id) ?? 0), 0)
  const routesState = deriveElementState({
    key: 'routes',
    hasInventory: Boolean(invRow),
    graphNodes,
    validationErrors: Array.isArray(invRow?.validation_errors) ? invRow!.validation_errors!.length : 0,
    lastGateRunAt: invLast,
    openFindings: invOpen,
  }, now)

  // ── gates
  const cadence = Math.min(...Object.values(manifest?.gates?.cadence ?? {}).map((c) => cadenceDays(c, 7)), 7)
  // ci_drift / env_drift / deploy_drift belong to their own elements, not the gates card.
  const gateInputs = latest.filter((r) => !ELEMENT_DRIFT_GATES.includes(r.gate)).map((r) => ({ gate: r.gate, status: r.status, completedAt: r.completed_at, openFindings: findingCounts.get(r.id) ?? 0 }))
  const gatesState = deriveElementState({ key: 'gates', runs: gateInputs, cadenceDays: cadence }, now)
  const { data: metricRows } = await metricP
  const latestMetrics = new Map<string, { value: number; ts: string; dimension: string | null }>()
  for (const m of (metricRows ?? []) as Array<{ metric_name: string; dimension: string | null; value: number; ts: string }>) {
    const k = `${m.metric_name}${m.dimension ? `:${m.dimension}` : ''}`
    if (!latestMetrics.has(k)) latestMetrics.set(k, { value: m.value, ts: m.ts, dimension: m.dimension })
  }

  // ── ci + env (live GitHub, cached 5 min)
  // The env names follow the repo's real stack (Expo, Vite, Next.js), read
  // from its package.json files. A failed read falls back to the slug and
  // never fails the recipe.
  const gh = github ? await github : null
  // The names the repo's own recipe lists win over the guess, as in the names table (envView).
  // An empty list is what `mushi recipe` writes before anyone filled it in, so it is no answer.
  const listed = ((manifest as { env?: { required?: unknown } } | null)?.env?.required ?? []) as unknown
  const declaredEnv = (Array.isArray(listed) ? listed : []).filter((e): e is { name: string; in?: unknown } => typeof (e as { name?: unknown } | null)?.name === 'string')
  const requiredEnv = declaredEnv.length > 0
    ? declaredEnv.filter((e) => !Array.isArray(e.in) || e.in.includes('github-actions')).map((e) => e.name)
    : deps.requiredEnvNames(project?.slug ?? null, gh?.stack ?? null)
  let ciInput: ElementInput = { key: 'ci', repoConnected: false, tokenAvailable: false, fetchError: null, run: null }
  let envInput: ElementInput = { key: 'env', repoConnected: false, tokenAvailable: false, fetchError: null, required: requiredEnv, missing: null }
  let ciDetail: Record<string, unknown> = {}
  let presentNames: string[] | null = null
  /** When CI runs and env names were really read from GitHub (the cache keeps the first read time). */
  let ciReadAt: string | null = null
  let envReadAt: string | null = null
  if (gh) {
    if (gh.ci.ok) {
      const { head, run } = gh.ci.value
      ciReadAt = gh.ci.at
      // GitHub answers with one workflow's run. Home counts every workflow's newest one, so a green run alone is not
      // "CI passed". A page of apps shows no CI reason, so it skips the read. A failed read keeps GitHub's answer.
      let failing: string[] = []
      if (!page && repo.ok && run?.conclusion === 'success') {
        const { owner, repo: name } = repo.repo.ref
        const { data: jobs } = await branchJobsQuery(db, projectId, `${owner}/${name}`, head.branch)
        failing = ciFailingNow((jobs ?? []) as CiRunJob[], now).failing.map((j) => j.job_name)
      }
      ciInput = { key: 'ci', repoConnected: true, tokenAvailable: true, fetchError: null, run: run ? { status: run.status, conclusion: run.conclusion, updatedAt: run.updatedAt, name: run.name } : null, failing, driftFindings: driftOf('ci_drift') }
      ciDetail = { branch: head.branch, headSha: head.sha, run }
    } else {
      ciInput = { key: 'ci', repoConnected: true, tokenAvailable: true, fetchError: gh.ci.error, run: null }
    }
    if (gh.names.ok) {
      const names = gh.names.value
      presentNames = names
      envReadAt = gh.names.at
      envInput = { key: 'env', repoConnected: true, tokenAvailable: true, fetchError: null, required: requiredEnv, missing: requiredEnv.filter((n) => !names.includes(n)), driftFindings: driftOf('env_drift') }
    } else {
      envInput = { key: 'env', repoConnected: true, tokenAvailable: true, fetchError: gh.names.error, required: requiredEnv, missing: null }
    }
  } else if (!repo.ok) {
    ciInput = { key: 'ci', repoConnected: repo.repoConnected, tokenAvailable: repo.tokenAvailable, fetchError: null, run: null }
    envInput = { key: 'env', repoConnected: repo.repoConnected, tokenAvailable: repo.tokenAvailable, fetchError: null, required: requiredEnv, missing: null }
  }
  const ciState = deriveElementState(ciInput, now)
  const envState = deriveElementState(envInput, now)

  // ── deploy
  const [{ data: releases }, { data: reportEnvs }] = await Promise.all([releasesP, reportEnvsP])
  const versions = new Map<string, number>()
  for (const r of (reportEnvs ?? []) as Array<{ environment: Record<string, unknown> | null }>) {
    const v = r.environment?.app_version
    if (typeof v === 'string' && v.length <= 40) {
      const platform = typeof r.environment?.platform === 'string' ? r.environment.platform : 'unknown'
      const key = `${platform} ${v}`
      versions.set(key, (versions.get(key) ?? 0) + 1)
    }
  }
  const releaseRows = (releases ?? []) as Array<{ version: string; status: string; published_at: string | null }>
  const obsRows = await obsP
  const latestObs = new Map<string, { targetId: string; ok: boolean; observedAt: string; error: string | null; version: string | null; commit: string | null }>()
  for (const o of obsRows) {
    if (!latestObs.has(o.target_id)) latestObs.set(o.target_id, { targetId: o.target_id, ok: o.ok, observedAt: o.observed_at, error: o.error, version: o.observed_version, commit: o.observed_commit })
  }
  const deployState = deriveElementState({
    key: 'deploy', releaseCount: releaseRows.length, appVersions: [...versions.keys()],
    targetsDeclared: declaredTargets.length, observations: [...latestObs.values()], driftFindings: driftOf('deploy_drift'),
  }, now)

  // ── integrations
  const configured: Array<{ kind: string }> = []
  if (settings.sentry_dsn || settings.sentry_org_slug) configured.push({ kind: 'sentry' })
  if (settings.slack_channel_id || settings.slack_bot_token_ref) configured.push({ kind: 'slack' })
  if (settings.linear_api_key_ref || settings.linear_access_token_ref) configured.push({ kind: 'linear' })
  const { data: health } = await healthP
  const latestHealth = new Map<string, { status: string; checked_at: string }>()
  for (const h of (health ?? []) as Array<{ kind: string; status: string; checked_at: string }>) {
    if (!latestHealth.has(h.kind)) latestHealth.set(h.kind, h)
  }
  const integrationsList = configured.map((c) => ({ kind: c.kind, health: latestHealth.get(c.kind)?.status ?? null, checkedAt: latestHealth.get(c.kind)?.checked_at ?? null }))
  const integrationsState = deriveElementState({ key: 'integrations', configured: integrationsList }, now)

  const designRun = design.latestCompleted ? toDevianceRun(design.latestCompleted, now) : null
  const elements: Record<RecipeElementKey, RecipeElementSummary> = {
    schema: summary('schema', schemaState, schemaReadAt,
      { linked: Boolean(settings.supabase_project_ref) }, schemaRun ? findingCounts.get(schemaRun.id) ?? 0 : 0,
      [{ label: 'Database changes', to: '/drift' }]),
    design: summary('design', design.state, design.latestScan?.completed_at ?? snapshot?.captured_at ?? null, {
      set: design.set?.name ?? null,
      tokens: design.set?.tokens.length ?? 0,
      deviance: designRun?.score ?? null,
      manifest: snapshot ? (snapshot.manifest ? 'present' : 'missing') : 'never read',
    }, design.openFindings, [{ label: 'Matching colors and sizes', to: '/design' }]),
    routes: summary('routes', routesState, invLast, { graphNodes, inventory: invRow ? 'present' : 'none', validationErrors: Array.isArray(invRow?.validation_errors) ? invRow!.validation_errors!.length : 0 }, invOpen,
      [{ label: 'What people can do', to: '/inventory' }]),
    gates: summary('gates', gatesState, latest.map((r) => r.completed_at).filter(Boolean).sort().pop() ?? null,
      { gates: latest.length, cadenceDays: cadence, bundleKb: latestMetrics.get('bundle.web.gzip_kb')?.value ?? null },
      // Only checks that ran within their cadence count; older results are named in the reason.
      gateInputs.filter((g) => !isStale(g.completedAt, now, cadence)).reduce((n, g) => n + g.openFindings, 0),
      [{ label: 'Front to back check (every check result)', to: '/fullstack-audit' }, { label: 'App weight', to: '/code-health' }]),
    ci: summary('ci', ciState, ciInput.key === 'ci' && !ciInput.fetchError ? ciReadAt : null,
      { branch: (ciDetail.branch as string | undefined) ?? null, conclusion: ciInput.key === 'ci' ? ciInput.run?.conclusion ?? null : null }, 0,
      // The run itself passed: what fails is on the CI page, as Home links it.
      ciInput.key === 'ci' && ciInput.failing?.length ? [{ label: 'See what failed', to: '/ci' }] : ciInput.key === 'ci' && (ciDetail.run as WorkflowRunSnapshot | null)?.htmlUrl ? [{ label: 'Workflow run', to: (ciDetail.run as WorkflowRunSnapshot).htmlUrl! }] : []),
    // A release date is not a check: only a probe of a declared target is.
    deploy: summary('deploy', deployState, [...latestObs.values()].map((o) => o.observedAt).sort().pop() ?? null,
      { releases: releaseRows.length, latestRelease: releaseRows[0]?.version ?? null, versionsSeen: versions.size }, 0,
      [{ label: 'What went live', to: '/releases' }]),
    env: summary('env', envState, envInput.key === 'env' && envInput.missing != null ? envReadAt : null,
      { required: envInput.key === 'env' ? envInput.required.length : 0, missing: envInput.key === 'env' ? envInput.missing?.length ?? null : null }, envInput.key === 'env' ? envInput.missing?.length ?? 0 : 0,
      [{ label: 'Connect', to: '/connect' }]),
    integrations: summary('integrations', integrationsState, integrationsCheckedAt(integrationsList),
      { connected: integrationsList.length }, integrationsList.filter((i) => i.health === 'down' || i.health === 'degraded').length,
      [{ label: 'Integrations', to: '/integrations' }]),
  }

  const details: Record<RecipeElementKey, Record<string, unknown>> = {
    schema: { latestSnapshot: schemaSnap ?? null, lastRun: schemaRun, supabaseProjectRefSet: Boolean(settings.supabase_project_ref) },
    design: {
      snapshotAt: snapshot?.captured_at ?? null,
      commitSha: snapshot?.commit_sha ?? null,
      set: design.set?.name ?? null,
      tokenCount: design.set?.tokens.length ?? 0,
      latestRun: designRun,
      lastError: design.lastError,
      manifestIssues: snapshot?.validation_errors ?? [],
    },
    routes: { inventory: invRow, graphNodes, gateRuns: invRuns.map((r) => ({ gate: r.gate, status: r.status, completedAt: r.completed_at, openFindings: findingCounts.get(r.id) ?? 0 })) },
    gates: { runs: gateInputs, latestMetrics: Object.fromEntries(latestMetrics), budgets: manifest?.gates?.budgets ?? {} },
    ci: { ...ciDetail, error: ciInput.key === 'ci' ? ciInput.fetchError : null },
    deploy: { releases: releaseRows, appVersions30d: Object.fromEntries(versions), targets: [...latestObs.values()], declaredTargets: declaredTargets.length },
    env: { required: envInput.key === 'env' ? envInput.required : [], missing: envInput.key === 'env' ? envInput.missing : null, presentCount: presentNames?.length ?? null, error: envInput.key === 'env' ? envInput.fetchError : null },
    integrations: { configured: integrationsList },
  }

  if (opts.detailFor) {
    const views = await loadElementViews(db, opts.detailFor, {
      projectId,
      manifest,
      releaseVersion: releaseRows[0]?.version ?? null,
      liveHeadSha: typeof ciDetail.headSha === 'string' ? ciDetail.headSha : null,
      liveActionsNames: presentNames,
      fallbackRequired: requiredEnv,
    })
    Object.assign(details[opts.detailFor], views)
  }

  const manifestIssues = (snapshot?.validation_errors ?? []) as RecipeIssue[]
  const response: RecipeResponse = {
    projectId,
    organizationId: project?.organization_id ?? null,
    generatedAt: now.toISOString(),
    worst: worstState(RECIPE_ELEMENT_KEYS.map((k) => elements[k].state)),
    elements,
    manifest: {
      present: Boolean(snapshot?.manifest),
      path: snapshot?.manifest ? RECIPE_MANIFEST_PATH : null,
      commitSha: snapshot?.commit_sha ?? null,
      capturedAt: snapshot?.captured_at ?? null,
      validationErrors: manifestIssues,
    },
    snapshotHash: snapshot?.tokens_hash ?? null,
  }
  return { response, details }
}

// ── Per-element views (GET /recipe/elements/:element only) ───────────────────

interface ViewContext {
  projectId: string
  manifest: RecipeManifest | null
  releaseVersion: string | null
  /** The default-branch head read live for the CI card, when the repo is connected. */
  liveHeadSha: string | null
  /** Repo-level Actions names read live (null = not read or refused). */
  liveActionsNames: string[] | null
  fallbackRequired: string[]
}

type GithubFacts = { headSha?: string; actionsNames?: string[]; actionsNamesComplete?: boolean; environmentNames?: Record<string, string[]> }

/** The current GitHub connector facts, or null when there is no snapshot. A failed read throws (a 500, not "not checked"). */
async function githubFacts(db: Db, projectId: string): Promise<GithubFacts | null> {
  const { data, error } = await db.from('connector_snapshots').select('snapshot').eq('project_id', projectId).eq('kind', 'github').eq('is_current', true).eq('ok', true).maybeSingle()
  if (error) throw new Error(`connector_snapshots read failed: ${error.message}`)
  const facts = (data as { snapshot?: { facts?: unknown } } | null)?.snapshot?.facts
  return facts && typeof facts === 'object' ? (facts as GithubFacts) : null
}

/** A failed read throws: the route answers 500 instead of an empty view that reads as "nothing there". */
function rows<T>(res: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (res.error) throw new Error(`${what} read failed: ${res.error.message}`)
  return (res.data ?? []) as T[]
}

const OBSERVATION_COLUMNS = 'target_id, ok, error, observed_at, observed_version, observed_commit, source'
/** Declared targets read one by one (declaredTargets() caps the list at 20 too). */
const MAX_DECLARED_READS = 20
/** Rows scanned for targets the manifest does not declare (a hint list, so bounded). */
const UNDECLARED_SCAN_ROWS = 200

/** A PostgREST `in` list with every value double-quoted, so an id holding , ( ) or " stays one value. */
export function postgrestInList(values: readonly string[]): string {
  return `(${values.map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`
}

/**
 * The latest observation of every target. One indexed read per declared
 * target (deploy_observations_project covers project, target, observed_at
 * desc), so a target that reports often can never push another target's rows
 * out of a shared window and make it read "not observed yet". Undeclared ids
 * come from one bounded read of everything else. A failed read throws.
 */
export async function latestDeployObservations(db: Db, projectId: string, declaredIds: readonly string[]): Promise<ObservationRow[]> {
  const ids = [...new Set(declaredIds)]
  const others = db.from('deploy_observations').select(OBSERVATION_COLUMNS).eq('project_id', projectId)
  const reads = await Promise.all([
    ...ids.map((id) => db.from('deploy_observations').select(OBSERVATION_COLUMNS).eq('project_id', projectId).eq('target_id', id).order('observed_at', { ascending: false }).limit(1)),
    (ids.length ? others.not('target_id', 'in', postgrestInList(ids)) : others).order('observed_at', { ascending: false }).limit(UNDECLARED_SCAN_ROWS),
  ])
  const seen = new Set<string>()
  const out: ObservationRow[] = []
  for (const res of reads) {
    for (const row of rows<ObservationRow>(res, 'deploy_observations')) {
      if (seen.has(row.target_id)) continue
      seen.add(row.target_id)
      out.push(row)
    }
  }
  return out
}

export async function loadElementViews(db: Db, element: RecipeElementKey, ctx: ViewContext): Promise<Record<string, unknown>> {
  if (element === 'schema') {
    // Two sources keep a table list per snapshot: the drift scanner and the
    // Supabase connector (older connector rows are kept, just not current).
    // The newer one wins, and the diff compares within that same source, so
    // the panel never shows an old list while a fresher read exists.
    const [scanRes, connRes] = await Promise.all([
      db.from('backend_schema_snapshots').select('captured_at, schema_json').eq('project_id', ctx.projectId).order('captured_at', { ascending: false }).limit(2),
      db.from('connector_snapshots').select('observed_at, snapshot').eq('project_id', ctx.projectId).eq('kind', 'supabase').eq('ok', true).order('observed_at', { ascending: false }).limit(2),
    ])
    const scanned = rows<{ captured_at: string; schema_json: unknown }>(scanRes, 'backend_schema_snapshots')
      .map((r) => ({ capturedAt: r.captured_at, tables: r.schema_json }))
    const connector = rows<{ observed_at: string; snapshot: { facts?: { tables?: unknown } } | null }>(connRes, 'connector_snapshots')
      .map((r) => ({ capturedAt: r.observed_at, tables: r.snapshot?.facts?.tables }))
    const useConnector = connector.length > 0 && (scanned.length === 0 || Date.parse(connector[0].capturedAt) > Date.parse(scanned[0].capturedAt))
    const [latest, previous] = useConnector ? connector : scanned
    return {
      schemaView: schemaView(
        latest ? { ...latest, source: useConnector ? 'supabase_connector' : 'drift_scanner' } : null,
        previous ?? null,
      ),
    }
  }
  if (element === 'ci') {
    const runs = rows<Record<string, unknown>>(
      await db.from('ci_workflow_runs')
        .select('run_id, name, event, head_branch, head_sha, status, conclusion, started_at, completed_at, est_billable_minutes, html_url')
        .eq('project_id', ctx.projectId).order('started_at', { ascending: false, nullsFirst: false }).limit(MAX_CI_RUNS),
      'ci_workflow_runs',
    )
    return { ciView: ciView(runs) }
  }
  if (element === 'deploy') {
    const [observations, facts] = await Promise.all([
      latestDeployObservations(db, ctx.projectId, declaredDeployTargets(ctx.manifest).map((t) => t.id)),
      githubFacts(db, ctx.projectId),
    ])
    return {
      deployView: deployView({
        manifest: ctx.manifest,
        observations,
        expectedCommit: ctx.liveHeadSha ?? (typeof facts?.headSha === 'string' ? facts.headSha : null),
        expectedVersion: ctx.releaseVersion,
      }),
    }
  }
  if (element === 'env') {
    const facts = await githubFacts(db, ctx.projectId)
    const present: Record<string, string[]> = facts ? presentEnvNames(facts) : {}
    // The live read (cached 5 min) is newer than the daily snapshot for the repo-level names.
    if (ctx.liveActionsNames) present['github-actions'] = ctx.liveActionsNames
    return { envView: envView({ manifest: ctx.manifest, fallbackRequired: ctx.fallbackRequired, present }) }
  }
  return {}
}

// ── Design plane ─────────────────────────────────────────────────────────────

export async function composeDesignPlane(db: Db, projectId: string, snapshot: SnapshotRow | null, repo: RecipeRepoResolution, direction: string | null, now: Date): Promise<DesignPlaneResponse> {
  const design = await loadDesignState(db, projectId, snapshot, repo, now)
  const stored = (snapshot?.tokens ?? null) as StoredTokens | null
  const sets = stored?.sets ?? []
  const shown = (direction ? sets.find((s) => s.name === direction) : null) ?? design.set ?? sets[0] ?? null
  const manifest = (snapshot?.manifest ?? null) as RecipeManifest | null
  const rules = effectiveDesignRules(manifest)
  const contrast = evaluateContrast(shown?.tokens ?? [], manifest?.design?.contrast ?? [])
  const latest = design.latestCompleted ? toDevianceRun(design.latestCompleted, now) : null
  const topFindings = latest && latest.status !== 'error' ? await loadRunFindings(db, latest.runId, 50) : []

  // Editability: the shown set's source files that the allowlist lets a PR write.
  let editable: DesignPlaneResponse['editable']
  const sourceFiles = (shown?.files ?? []).filter((f) => f.role === 'source').map((f) => f.path)
  const scope = [...sourceFiles, RECIPE_MANIFEST_PATH]
  const writable = sourceFiles.filter((p) => isWritablePath(p, manifest, scope).ok)
  const manifestWritable = isWritablePath(RECIPE_MANIFEST_PATH, manifest, scope).ok
  if (!snapshot || !manifest) editable = { enabled: false, reason: 'Add a mushi.recipe.json to the repo and refresh.', tokenFiles: [], manifestWritable: false }
  else if (!repo.ok) editable = { enabled: false, reason: repo.reason, tokenFiles: [], manifestWritable: false }
  else if (shown && shown.kind === 'direction' && !shown.active) editable = { enabled: false, reason: `${shown.name} is an inactive direction, kept read-only for comparison. Set it active to edit its tokens.`, tokenFiles: [], manifestWritable }
  else if (shown?.kind === 'export') editable = { enabled: false, reason: `These tokens are a generated export${shown.files[0]?.generator ? ` (${shown.files[0].generator})` : ''}; edit the source files instead.`, tokenFiles: [], manifestWritable }
  else if (writable.length === 0) editable = { enabled: false, reason: 'None of these token files is in change.allowPaths of mushi.recipe.json.', tokenFiles: [], manifestWritable }
  else editable = { enabled: true, reason: null, tokenFiles: writable, manifestWritable }

  const trend = design.scans
    .map((r) => toDevianceRun(r, now))
    .filter((r) => r.status !== 'running')
    .slice(0, 30)
    .reverse()
    .map((r) => ({ at: r.completedAt ?? r.startedAt, score: r.score, status: r.status }))

  const issues = [...((snapshot?.validation_errors ?? []) as RecipeIssue[]), ...(shown?.issues ?? [])]
  return {
    projectId,
    state: design.state.state,
    reason: design.state.reason,
    snapshot: snapshot ? { id: snapshot.id, capturedAt: snapshot.captured_at, commitSha: snapshot.commit_sha, source: snapshot.source, tokensHash: snapshot.tokens_hash } : null,
    manifest: {
      present: Boolean(manifest),
      path: manifest ? RECIPE_MANIFEST_PATH : null,
      commitSha: snapshot?.commit_sha ?? null,
      capturedAt: snapshot?.captured_at ?? null,
      validationErrors: (snapshot?.validation_errors ?? []) as RecipeIssue[],
    },
    sets: sets.map(toSetSummary),
    shownSet: shown?.name ?? null,
    activeSet: stored?.active ?? null,
    tokens: shown?.tokens ?? [],
    issues,
    contrast,
    components: (snapshot?.components ?? []) as DesignPlaneResponse['components'],
    cssScopes: (stored?.css ?? []).flatMap((f) => f.scopes.map((s) => ({ path: f.path, selector: s.selector, kind: s.kind, vars: s.vars }))),
    rules,
    editable,
    deviance: { latest, trend, topFindings },
    lastError: design.lastError && (!snapshot || Date.parse(design.lastError.at) > Date.parse(snapshot.captured_at)) ? design.lastError : null,
  }
}

/**
 * The capped recipe block for get_fix_context (≤ 4 KB of JSON). With a fixer
 * `context` (schema, last fix's deploy state, radar), that context is kept
 * whole within its own ≤ 2 KB share and the tokens fill what is left.
 */
export function buildDesignExcerpt(
  plane: Pick<DesignPlaneResponse, 'state' | 'tokens' | 'shownSet' | 'deviance'>,
  files: string[],
  fileFindings: DevianceFinding[],
  maxBytes = 4096,
  context: FixRecipeContext | null = null,
): DesignExcerpt {
  const rank = (path: string, cssVar: string | null, ts: string | null) => {
    const g = path.split('.')[0]
    const mapped = cssVar || ts ? 0 : 10
    const group = g === 'color' ? 0 : g === 'font' || g === 'typography' ? 1 : g === 'space' || g === 'spacing' ? 2 : g === 'radius' ? 3 : 4
    return mapped + group
  }
  const candidates = plane.tokens
    .filter((t) => !t.path.includes('.palette.') && t.display.length <= 80)
    .map((t) => ({ path: t.path, value: t.display, cssVar: t.cssVar, ts: t.ts }))
    .sort((a, b) => rank(a.path, a.cssVar, a.ts) - rank(b.path, b.cssVar, b.ts) || a.path.localeCompare(b.path))
  const findings = fileFindings
    .filter((f) => f.file_path && files.includes(f.file_path))
    .slice(0, 20)
    .map((f) => ({ file: f.file_path!, line: f.line, rule: f.rule_id, value: f.value, use: f.suggestion?.cssVar ?? f.suggestion?.token ?? null }))
  const out: DesignExcerpt = {
    state: plane.state,
    set: plane.shownSet,
    tokens: [],
    findings,
    score: plane.deviance.latest?.score ?? null,
    note: 'Use these design tokens (CSS var or TS name) instead of literal colours, fonts, spacing or radii.',
    truncated: false,
  }
  if (context) out.context = capFixRecipeContext(context, Math.min(CONTEXT_BUDGET_BYTES, Math.floor(maxBytes / 2)))
  const size = () => new TextEncoder().encode(JSON.stringify(out)).length
  while (out.findings.length > 0 && size() > maxBytes) out.findings.pop()
  for (const t of candidates) {
    out.tokens.push(t)
    if (size() > maxBytes) {
      out.tokens.pop()
      out.truncated = true
      break
    }
  }
  return out
}

// ── Directions board ─────────────────────────────────────────────────────────

const GENERIC_FAMILY = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|emoji|math|fangsong|-apple-system|blinkmacsystemfont|inherit)$/i

const SPECIMENS: Record<DesignDirectionsResponse['specimen']['script'], Omit<DesignDirectionsResponse['specimen'], 'script'>> = {
  thai: { sample: 'ขอน้ำเปล่าหนึ่งขวดครับ', word: 'น้ำ', latin: 'Order water in a shop' },
  japanese: { sample: 'お水を一本ください', word: '水', latin: 'Order water in a shop' },
  korean: { sample: '물 한 병 주세요', word: '물', latin: 'Order water in a shop' },
  chinese: { sample: '请给我一瓶水', word: '水', latin: 'Order water in a shop' },
  arabic: { sample: 'زجاجة ماء من فضلك', word: 'ماء', latin: 'Order water in a shop' },
  devanagari: { sample: 'कृपया एक बोतल पानी दीजिए', word: 'पानी', latin: 'Order water in a shop' },
  latin: { sample: 'The quick brown fox jumps over the lazy dog', word: 'Water', latin: 'Order water in a shop' },
}

/** The project's script, from what its directions say about themselves. */
export function detectScript(text: string): DesignDirectionsResponse['specimen']['script'] {
  if (/[฀-๿]|thai/i.test(text)) return 'thai'
  if (/[぀-ヿ]|japanese|\bjp\b/i.test(text)) return 'japanese'
  if (/[가-힯]|korean|\bkr\b/i.test(text)) return 'korean'
  if (/[一-鿿]|chinese|\b(sc|tc)\b/i.test(text)) return 'chinese'
  if (/[؀-ۿ]|arabic/i.test(text)) return 'arabic'
  if (/[ऀ-ॿ]|devanagari|hindi/i.test(text)) return 'devanagari'
  return 'latin'
}

export function googleFontStylesheet(family: string): string {
  return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}&display=swap`
}

export async function composeDirections(
  db: Db,
  projectId: string,
  snapshot: SnapshotRow | null,
  repo: RecipeRepoResolution,
  now: Date,
  sign: ((path: string) => Promise<string>) | null,
): Promise<DesignDirectionsResponse> {
  const stored = (snapshot?.tokens ?? null) as StoredTokens | null
  const manifest = (snapshot?.manifest ?? null) as RecipeManifest | null
  const sets = stored?.sets ?? []
  const directionSets = sets.some((s) => s.kind === 'direction') ? sets.filter((s) => s.kind === 'direction') : sets.filter((s) => s.active && s.kind !== 'export')
  const pairs = manifest?.design?.contrast ?? []
  const runs = directionSets.some((s) => s.active) ? (await loadDesignScans(db, projectId)).map((r) => toDevianceRun(r, now)) : []
  const lastRun = runs.find((r) => r.status !== 'running') ?? null

  const directions: DesignDirection[] = []
  for (const s of directionSets) {
    const assets: DirectionAsset[] = []
    for (const a of s.assets ?? []) {
      const servable = assetMime(a.path) !== null
      assets.push({ path: a.path, kind: a.kind, size: a.size, url: servable && sign ? await sign(a.path) : null })
    }
    directions.push({
      name: s.name,
      displayName: s.meta?.displayName ?? s.name,
      nativeName: s.meta?.nativeName ?? null,
      concept: s.meta?.concept ?? null,
      active: s.active,
      note: s.note ?? null,
      readOnly: !s.active,
      files: s.files,
      tokenCount: s.tokens.length,
      tokens: s.tokens,
      issues: s.issues,
      contrast: evaluateContrast(s.tokens, pairs),
      fonts: s.tokens
        .filter((t) => t.type === 'fontFamily' && Array.isArray(t.value))
        .map((t) => ({ path: t.path, role: t.path.split('.').pop() ?? t.path, families: (t.value as unknown[]).map(String) })),
      motion: s.tokens.filter((t) => t.group === 'motion').map((t) => ({ path: t.path, display: t.display })),
      line: s.tokens
        .filter((t) => t.group === 'border' || t.group === 'radius' || t.path.startsWith('color.line.'))
        .map((t) => ({ path: t.path, display: t.display })),
      assets,
      deviance: s.active && lastRun ? { score: lastRun.score, status: lastRun.status, at: lastRun.completedAt ?? lastRun.startedAt } : null,
    })
  }

  const families = new Set<string>()
  for (const d of directions) for (const f of d.fonts) for (const fam of f.families) if (!GENERIC_FAMILY.test(fam.trim())) families.add(fam.trim())
  const scriptText = directions.map((d) => [d.nativeName, d.concept, ...d.fonts.flatMap((f) => f.families), ...d.tokens.map((t) => t.path)].join(' ')).join(' ')
  const script = detectScript(scriptText)
  const manifestWritable = isWritablePath(RECIPE_MANIFEST_PATH, manifest, [RECIPE_MANIFEST_PATH]).ok
  const editable = !manifest
    ? { enabled: false, reason: 'Add a mushi.recipe.json to the repo and refresh.' }
    : !repo.ok
      ? { enabled: false, reason: repo.reason }
      : !manifestWritable
        ? { enabled: false, reason: 'mushi.recipe.json is not in change.allowPaths, so the active direction cannot be changed by PR.' }
        : { enabled: true, reason: null }
  return {
    projectId,
    activeDirection: directionSets.find((s) => s.active)?.name ?? null,
    directions,
    fontStylesheets: [...families].sort().map(googleFontStylesheet),
    specimen: { script, ...SPECIMENS[script] },
    editable,
  }
}
