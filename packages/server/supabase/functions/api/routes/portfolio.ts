/**
 * portfolio.ts — the portfolio rollup (Plan 019 Phase P1, Plan 020 Phase 1
 * columns): one card per project of an organization, built on the same
 * recipe composer as GET /v1/admin/projects/:id/recipe, plus the "fix once"
 * list (rules open in 2+ projects), Mushi SDK skew and integration holes.
 *
 * Access (Plan 019 §3b, §6): adminOrApiKey(mcp:read), then
 *   - a project-bound API key is refused (403): it must never read siblings;
 *   - a JWT user or an account-level key's owner must be a member of the
 *     organization (403 otherwise), and sees the organization's projects ∩
 *     the projects that user can reach (accessibleProjectIdsInOrganization).
 *
 * Shapes: _shared/portfolio-types.ts. Every response is `{ ok: true, data }`.
 * A column whose read failed or was cut short is listed in `readErrors` and in
 * the card's `unreadable`; it never reads as zero, "no cap" or "none yet".
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import {
  cardProblems,
  groupRepeatedFindings,
  inferKind,
  integrationHoles,
  latestSdkVersions,
  mapBounded,
  sdkSkew,
  type IntegrationKey,
  type OpenFindingRow,
  type SdkObservationRow,
  type SdkVersionRow,
} from '../../_shared/portfolio.ts'
import { freshlyBehind, latestStableSdk } from '../../_shared/sdk-version-compare.ts'
import type {
  CrossProjectFinding,
  PortfolioCard,
  PortfolioFindingsResponse,
  PortfolioRadarColumn,
  PortfolioReadError,
  PortfolioReadPart,
  PortfolioResponse,
  PortfolioSpendColumn,
  SdkSkewEntry,
} from '../../_shared/portfolio-types.ts'
import { readAllPages } from '../../_shared/paged-read.ts'
import { repeatedFailureIds } from '../../_shared/ci-repeats.ts'
import { defaultBranches, testsLiveCode } from '../../_shared/ci-live-code.ts'
import { llmCostByProjectSince } from '../../_shared/billing-usage-counts.ts'
import { iconsDue, isStoreIconUrl, refreshAppIcons } from '../../_shared/app-icon.ts'
import { runInBackground } from '../../_shared/background.ts'
import { publicFetch } from '../../_shared/safe-fetch.ts'
import { filterToGroup } from '../../_shared/project-groups.ts'
import { RECIPE_ELEMENT_KEYS, type ElementState, type RecipeElementKey } from '../../_shared/recipe-types.ts'
import { RADAR_CI_GATE, RADAR_GATE, RADAR_VULN_GATE } from '../../_shared/radar/gates.ts'
import { jsonError } from '../shared.ts'
import { portfolioAccess } from './portfolio-access.ts'
export { portfolioAccess } from './portfolio-access.ts'
import type { Variables } from '../types.ts'
import { composeRecipe, type ComposeDeps } from './recipe-compose.ts'
import { loadLatestRunsByApp, newestPerApp, startRecipePageReads, type AppGateRun } from './recipe-page-reads.ts'
import { defaultRecipeDeps } from './recipe.ts'
import { openBugsQuery } from '../../_shared/open-bugs.ts'
import { isLiveObservation } from '../../_shared/live-observation.ts'
import { cappedSeverity, evidenceTier } from '../../_shared/finding-evidence.ts'

const plog = log.child('portfolio')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const PORTFOLIO_PAGE_SIZE = 25
// Every card of a page at once: each card waits mostly on its own reads, and
// 4 at a time took three waves for 10 apps (13.9 s, 2026-10-31).
const COMPOSE_CONCURRENCY = PORTFOLIO_PAGE_SIZE
const RADAR_COLUMN_GATES = [RADAR_GATE, RADAR_CI_GATE, RADAR_VULN_GATE]

type Db = ReturnType<typeof getServiceClient>

export interface PortfolioRouteDeps {
  getServiceClient: () => Db
  adminOrApiKeyRead: MiddlewareHandler
  compose: ComposeDeps
  composeRecipe: typeof composeRecipe
  /**
   * Look up the store icons of projects whose icon is missing or stale. Runs
   * after the response (never delays the page); the next load shows them.
   * A forced refresh (the Refresh button) waits a little for the result.
   * Optional so tests and callers without network skip it.
   */
  refreshIcons?: (db: Db, projectIds: string[], now: Date) => Promise<Map<string, string | null>> | void
}

/** How long a forced icon refresh may hold the response before the page shows the old icons. */
const ICON_FORCE_WAIT_MS = 6_000

/** The task's result, or null when it fails or takes longer than `ms` (it keeps running). */
async function settleWithin<T>(task: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([task.catch(() => null), late])
  } finally {
    clearTimeout(timer)
  }
}

export const defaultPortfolioDeps: PortfolioRouteDeps = {
  getServiceClient,
  adminOrApiKeyRead: adminOrApiKey({ scope: 'mcp:read' }) as MiddlewareHandler,
  compose: defaultRecipeDeps,
  composeRecipe,
  refreshIcons: (db, projectIds, now) => {
    const task = refreshAppIcons(db as never, projectIds, (url) => publicFetch(url), now)
    runInBackground(task, 'portfolio-app-icons')
    return task
  },
}


interface ProjectRow {
  id: string
  name: string | null
  slug: string | null
  icon_url: string | null
  icon_checked_at: string | null
}

interface RunRow {
  id: string
  project_id: string
  gate: string
  status: string
  summary: Record<string, unknown> | null
  started_at: string
  completed_at: string | null
}

// ── reads ────────────────────────────────────────────────────────────────────
// Fail-open rule (Plan 020 P-1): a read that fails or is cut short is recorded
// in `errs` and its column reads "could not read", never $0 / "no cap" /
// "no release" / "healthy". The project list, gate runs, findings and open
// reports throw instead: without them the page has nothing true to show.

/** Behind only by a release out under a week (console review 2026-12-18 G4): said, not flagged. */
function freshCheck(catalog: ReturnType<typeof latestStableSdk>): (pkg: string, version: string) => boolean {
  const now = Date.now()
  return (pkg, version) => {
    const entry = catalog.get(pkg)
    return !!entry && freshlyBehind(entry, version, now)
  }
}

/** Row ceilings per read; past them the read is reported as truncated. */
const MAX_FINDING_ROWS = 20_000
const MAX_REPORT_ROWS = 50_000
const MAX_RELEASE_ROWS = 5_000
const MAX_SDK_VERSION_ROWS = 20_000
/** Reads with at most a few rows per project (settings, repos, SDK observations, the project list). */
const MAX_PER_PROJECT_ROWS = 20_000

/** Parts whose failure makes a card's own column unknown. */
const CARD_PARTS: readonly PortfolioReadPart[] = ['gate_runs', 'findings', 'reports', 'sdk', 'spend', 'caps', 'releases', 'kind', 'ci']

type ReadErrors = PortfolioReadError[]

function noteFailed(errs: ReadErrors, part: PortfolioReadPart, message: string, detail: string): void {
  plog.warn('portfolio read failed', { part, err: detail })
  errs.push({ part, kind: 'failed', message })
}

function noteTruncated(errs: ReadErrors, part: PortfolioReadPart, message: string): void {
  plog.warn('portfolio read truncated', { part })
  errs.push({ part, kind: 'truncated', message })
}

/** The newest finished run per app and gate (design_drift: the newest scan). Throws when it cannot be read. */
async function loadLatestRuns(db: Db, projectIds: string[]): Promise<Map<string, AppGateRun[]>> {
  return projectIds.length === 0 ? new Map() : await loadLatestRunsByApp(db, projectIds)
}

interface OpenFindings {
  rows: OpenFindingRow[]
  /** Open error and warn findings per run (openFindingCounts' rule); null when the read was cut short. */
  countByRun: Map<string, number> | null
}

async function loadOpenFindings(db: Db, runs: readonly RunRow[], errs: ReadErrors): Promise<OpenFindings> {
  const runIds = runs.map((r) => r.id)
  if (runIds.length === 0) return { rows: [], countByRun: new Map() }
  const gateOf = new Map(runs.map((r) => [r.id, r.gate]))
  type Row = { gate_run_id: string; project_id: string; rule_id: string; severity: string; message: string | null; tier?: string | null }
  const read = await readAllPages<Row>(
    (from, to, count) => db
      .from('gate_findings')
      .select('id, gate_run_id, project_id, rule_id, severity, message, tier:suggested_fix->evidence->>tier', { count })
      .in('gate_run_id', runIds)
      .eq('allowlisted', false)
      .order('id', { ascending: true })
      .range(from, to),
    { what: 'gate_findings', maxRows: MAX_FINDING_ROWS },
  )
  if (read.truncated) {
    noteTruncated(errs, 'findings', `More than ${MAX_FINDING_ROWS.toLocaleString('en-US')} open findings: the counts below are a lower bound.`)
  }
  const countByRun = new Map<string, number>()
  for (const f of read.rows) {
    if (f.severity === 'error' || f.severity === 'warn') countByRun.set(f.gate_run_id, (countByRun.get(f.gate_run_id) ?? 0) + 1)
  }
  const rows = read.rows.map((f) => ({
    project_id: f.project_id,
    gate: gateOf.get(f.gate_run_id) ?? 'unknown',
    rule_id: f.rule_id,
    severity: f.severity,
    message: f.message,
    tier: f.tier ?? null,
  }))
  return { rows, countByRun: read.truncated ? null : countByRun }
}

/** null when the SDK observations or the version catalog could not be read. */
async function loadSdk(db: Db, projectIds: string[], errs: ReadErrors): Promise<{ observations: SdkObservationRow[]; latest: Map<string, string>; catalog: ReturnType<typeof latestStableSdk> } | null> {
  try {
    const [obs, versions] = await Promise.all([
      projectIds.length
        ? readAllPages<SdkObservationRow>(
          (from, to, count) => db
            .from('project_sdk_observations')
            .select('project_id, sdk_package, sdk_version', { count })
            .in('project_id', projectIds)
            .order('project_id', { ascending: true })
            .range(from, to),
          { what: 'project_sdk_observations', maxRows: MAX_PER_PROJECT_ROWS },
        )
        : Promise.resolve({ rows: [] as SdkObservationRow[], truncated: false, total: 0 }),
      // Keyed (package, version): that order is unique, so pages never overlap.
      readAllPages<SdkVersionRow>(
        (from, to, count) => db
          .from('sdk_versions')
          .select('package, version, deprecated, created_at', { count })
          .order('package', { ascending: true })
          .order('version', { ascending: true })
          .range(from, to),
        { what: 'sdk_versions', maxRows: MAX_SDK_VERSION_ROWS },
      ),
    ])
    if (versions.truncated) {
      noteTruncated(errs, 'sdk', `The Mushi Mushi SDK release catalog has more than ${MAX_SDK_VERSION_ROWS.toLocaleString('en-US')} versions; "latest" may be out of date.`)
    }
    if (obs.truncated) {
      noteTruncated(errs, 'sdk', "Not every app's Mushi Mushi SDK version was read; some apps show no SDK.")
    }
    return { observations: obs.rows, latest: latestSdkVersions(versions.rows), catalog: latestStableSdk(versions.rows) }
  } catch (err) {
    noteFailed(errs, 'sdk', 'The Mushi Mushi SDK versions could not be read.', err instanceof Error ? err.message : String(err))
    return null
  }
}

type SettingsPresenceRow = Record<string, string | null> & { project_id: string }

/** null when the integration settings could not be read: holes are then unknown, not "none". */
async function loadPresence(db: Db, projectIds: string[], errs: ReadErrors): Promise<Map<string, Set<IntegrationKey>> | null> {
  const out = new Map<string, Set<IntegrationKey>>(projectIds.map((id) => [id, new Set<IntegrationKey>()]))
  if (projectIds.length === 0) return out
  let settings: SettingsPresenceRow[]
  let repos: Array<{ project_id: string }>
  try {
    const [settingsRead, reposRead] = await Promise.all([
      readAllPages<SettingsPresenceRow>(
        (from, to, count) => db
          .from('project_settings')
          .select('project_id, sentry_dsn, sentry_org_slug, slack_channel_id, slack_bot_token_ref, linear_api_key_ref, linear_access_token_ref, supabase_project_ref', { count })
          .in('project_id', projectIds)
          .order('project_id', { ascending: true })
          .range(from, to),
        { what: 'project_settings', maxRows: MAX_PER_PROJECT_ROWS },
      ),
      readAllPages<{ id: string; project_id: string }>(
        (from, to, count) => db
          .from('project_repos')
          .select('id, project_id', { count })
          .in('project_id', projectIds)
          .order('id', { ascending: true })
          .range(from, to),
        { what: 'project_repos', maxRows: MAX_PER_PROJECT_ROWS },
      ),
    ])
    // A cut-short read would turn an unread app into "no integrations": unknown instead.
    if (settingsRead.truncated || reposRead.truncated) {
      noteTruncated(errs, 'integrations', 'Too many apps to read every integration setting, so missing setups are unknown.')
      return null
    }
    settings = settingsRead.rows
    repos = reposRead.rows
  } catch (err) {
    noteFailed(errs, 'integrations', 'Which integrations each app has could not be read, so missing setups are unknown.', err instanceof Error ? err.message : String(err))
    return null
  }
  for (const s of settings) {
    const set = out.get(s.project_id)
    if (!set) continue
    if (s.sentry_dsn || s.sentry_org_slug) set.add('sentry')
    if (s.slack_channel_id || s.slack_bot_token_ref) set.add('slack')
    if (s.linear_api_key_ref || s.linear_access_token_ref) set.add('linear')
    if (s.supabase_project_ref) set.add('supabase')
  }
  for (const r of repos) out.get(r.project_id)?.add('github')
  return out
}

const STATUS_RANK: Record<string, number> = { error: 4, fail: 3, warn: 2, pass: 1, skipped: 0 }

/**
 * Radar column from the latest scheduled run and the latest host-CI run
 * (`portfolio_radar` + `portfolio_radar_ci` + `portfolio_radar_vulns`). Never-run is `never_run`; a run that found nothing
 * declared to check is `nothing_to_check` — neither reads as green.
 */
export function radarColumn(runs: readonly RunRow[], findings: readonly OpenFindingRow[]): PortfolioRadarColumn {
  if (runs.length === 0) return { checkedAt: null, status: 'never_run', open: { error: 0, warn: 0, info: 0 }, suspected: 0, unchecked: 0, errored: 0 }
  const open = { error: 0, warn: 0, info: 0 }
  let suspected = 0
  for (const f of findings) {
    const tier = evidenceTier(f.rule_id, { gate: f.gate, own: f.tier })
    const severity = cappedSeverity(f.severity, tier)
    if (severity === 'error' || severity === 'warn' || severity === 'info') open[severity]++
    if (tier === 'suspected' && severity === 'warn') suspected++
  }
  const worst = runs.reduce((w, r) => ((STATUS_RANK[r.status] ?? 4) > (STATUS_RANK[w.status] ?? 4) ? r : w))
  const errored = runs.reduce((n, r) => n + Number((r.summary as { errored?: number } | null)?.errored ?? 0), 0)
  // A check that failed to run is never shown as green, whatever the run status says.
  const status: PortfolioRadarColumn['status'] = worst.status === 'fail' ? 'fail'
    : worst.status === 'error' || errored > 0 ? 'error'
    : worst.status === 'skipped' ? 'nothing_to_check'
    : worst.status === 'pass' || worst.status === 'warn' ? worst.status : 'error'
  const unchecked = runs.reduce((n, r) => n + Number((r.summary as { unchecked?: number } | null)?.unchecked ?? 0), 0)
  const checkedAt = runs.map((r) => r.completed_at ?? r.started_at).sort().pop() ?? null
  return { checkedAt, status, open, suspected, unchecked: Number.isFinite(unchecked) ? unchecked : 0, errored: Number.isFinite(errored) ? errored : 0 }
}

const EMPTY_SPEND: PortfolioSpendColumn = { llmUsd30d: 0, llmCalls30d: 0, partial: false, autofixCapUsd: null, monthlyLlmBudgetUsd: null, capsKnown: true }

async function loadSpend(db: Db, projectIds: string[], since: string, errs: ReadErrors): Promise<Map<string, PortfolioSpendColumn>> {
  const out = new Map<string, PortfolioSpendColumn>(projectIds.map((id) => [id, { ...EMPTY_SPEND }]))
  if (projectIds.length === 0) return out
  // 2026-11-18: this was a paged read of every call (18,398 rows in 30 days for one team,
  // 19 sequential pages, about 7 s, the slowest part of the Apps page). Now the cost is one
  // SQL sum (billing_llm_cost_by_project) and the calls one indexed head count per app.
  const [costs, counts, capsRes] = await Promise.all([
    llmCostByProjectSince(db as never, projectIds, since).catch(() => null),
    Promise.all(projectIds.map((id) => db.from('llm_invocations').select('id', { count: 'exact', head: true }).eq('project_id', id).gte('created_at', since))),
    db.from('project_settings').select('project_id, autofix_max_spend_usd, monthly_llm_budget_usd').in('project_id', projectIds),
  ])
  const countErr = counts.find((r) => r.error)?.error
  if (!costs || countErr) {
    noteFailed(errs, 'spend', "Mushi Mushi's AI spend could not be read.", countErr?.message ?? 'cost sum failed')
    for (const s of out.values()) {
      s.llmUsd30d = null
      s.llmCalls30d = null
    }
  } else {
    projectIds.forEach((id, i) => (out.get(id)!.llmCalls30d = counts[i]!.count ?? 0))
    for (const c of costs.data) {
      const s = out.get(c.project_id)
      if (s) s.llmUsd30d = Math.round(c.cost_usd * 100) / 100
    }
  }
  if (capsRes.error) {
    noteFailed(errs, 'caps', 'The spend caps could not be read; they are unknown, not unset.', capsRes.error.message)
    for (const s of out.values()) s.capsKnown = false
    return out
  }
  for (const c of (capsRes.data ?? []) as Array<{ project_id: string; autofix_max_spend_usd: number | string | null; monthly_llm_budget_usd: number | string | null }>) {
    const s = out.get(c.project_id)
    if (!s) continue
    s.autofixCapUsd = c.autofix_max_spend_usd == null ? null : Number(c.autofix_max_spend_usd)
    s.monthlyLlmBudgetUsd = c.monthly_llm_budget_usd == null ? null : Number(c.monthly_llm_budget_usd)
  }
  return out
}

/** An open report that asks for a newer library: one upgrade closes several, and the risk checks count them too. */
const LIBRARY_UPDATE_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'library_modernizer'])
interface OpenReports { all: number; updates: number; urgent: number }

async function loadOpenReports(db: Db, projectIds: string[], errs: ReadErrors): Promise<Map<string, OpenReports>> {
  const out = new Map<string, OpenReports>(projectIds.map((id) => [id, { all: 0, updates: 0, urgent: 0 }]))
  if (projectIds.length === 0) return out
  type ReportRow = { project_id: string; source: string | null; severity: string | null }
  const read = await readAllPages<ReportRow>(
    // THE open bugs (open-bugs.ts), the rows Home and the Bugs badge count:
    // not machine guesses, test reports or the sample bug.
    (from, to, count) =>
      openBugsQuery<{ order: (c: string, o: { ascending: boolean }) => { range: (f: number, t: number) => PromiseLike<{ data: ReportRow[] | null; error: { message: string } | null; count?: number | null }> } }>(
        db as never,
        projectIds,
        { columns: 'id, project_id, source, severity', rowCount: count },
      )
        .order('id', { ascending: true })
        .range(from, to),
    { what: 'reports', maxRows: MAX_REPORT_ROWS },
  )
  if (read.truncated) {
    noteTruncated(errs, 'reports', `More than ${MAX_REPORT_ROWS.toLocaleString('en-US')} open reports: the counts shown are a lower bound.`)
  }
  for (const r of read.rows) {
    const n = out.get(r.project_id)
    if (!n) continue
    n.all++
    if (LIBRARY_UPDATE_SOURCES.has(r.source ?? '')) n.updates++
    else if (r.severity === 'critical' || r.severity === 'high') n.urgent++
  }
  return out
}

/**
 * Checks per project whose newest finished run since UTC midnight (the report
 * list's calendar day) failed: a red run that passed on the next try is settled
 * (2026-12-29: 54 "failed today", 15 of them still failing). Code failures
 * only, so a lost runner or an expired queue is not the app's fault (ADR 0033), and
 * no gate that only sums up a failed job (BL-430), and only on the code people have (ci-live-code.ts). null when the read failed. Kept compact: `api` sits
 * just under its upload budget (scripts/deploy-edge-function.test.mjs).
 */
async function loadCiFailsToday(db: Db, ids: string[], now: Date, errs: ReadErrors): Promise<Map<string, number> | null> {
  const out = new Map<string, number>(ids.map((id) => [id, 0]))
  if (!ids.length) return out
  const day = new Date(now)
  day.setUTCHours(0, 0, 0, 0)
  try {
    const [repos, repeats, read] = await Promise.all([db.from('project_repos').select('project_id, default_branch').in('project_id', ids), repeatedFailureIds(db, ids, new Date(day.getTime() - 86_400_000).toISOString()), readAllPages<{ id: string; project_id: string; repo: string; workflow_name: string | null; job_name: string; head_branch: string | null; event: string | null; ci_kind: string }>(
      (from, to, count) => db.from('ci_jobs').select('id, project_id, repo, workflow_name, job_name, head_branch, event, ci_kind', { count }).in('project_id', ids).in('ci_kind', ['code_failure', 'passed']).gte('completed_at', day.toISOString()).order('completed_at', { ascending: false }).order('id').range(from, to),
      { what: 'ci_jobs', maxRows: 5000 },
    )])
    if (read.truncated) noteTruncated(errs, 'ci', 'Over 5,000 CI jobs today: the counts are a lower bound.')
    const branches = defaultBranches(repos.data ?? [])
    const seen = new Set<string>()
    for (const r of read.rows) {
      if (!testsLiveCode(r, branches.get(r.project_id))) continue
      const check = JSON.stringify([r.project_id, r.repo, r.workflow_name, r.job_name, r.head_branch ?? `run:${r.id}`])
      if (seen.has(check)) continue
      seen.add(check)
      if (r.ci_kind === 'code_failure' && !repeats.has(r.id)) out.set(r.project_id, (out.get(r.project_id) ?? 0) + 1)
    }
    return out
  } catch (err) {
    noteFailed(errs, 'ci', "Today's CI failures could not be read.", String(err))
    return null
  }
}

/**
 * One card's CI column: null without a repo (nothing to fail) or when the
 * read failed; with the repo list unknown, a count above zero still shows.
 */
const ciFailsFor = (id: string, fails: Map<string, number> | null, repos: Map<string, Set<IntegrationKey>> | null): number | null =>
  !fails ? null : repos ? (repos.get(id)?.has('github') ? (fails.get(id) ?? 0) : null) : fails.get(id) || null

/** Declared kind per project from the current recipe snapshot; null when it could not be read. */
async function loadDeclaredKinds(db: Db, projectIds: string[], errs: ReadErrors): Promise<Map<string, unknown> | null> {
  if (projectIds.length === 0) return new Map()
  const { data, error } = await db.from('app_recipe_snapshots').select('project_id, manifest').in('project_id', projectIds).eq('is_current', true)
  if (error) {
    noteFailed(errs, 'kind', 'The app kinds declared in each recipe could not be read.', error.message)
    return null
  }
  return new Map(((data ?? []) as Array<{ project_id: string; manifest: { app?: { kind?: unknown } } | null }>).map((s) => [s.project_id, s.manifest?.app?.kind]))
}

interface LatestReleases {
  byProject: Map<string, { version: string; publishedAt: string | null }>
  /** When the read stopped early, a project with no row found is unknown, not "none yet". */
  truncated: boolean
}

async function loadLatestReleases(db: Db, projectIds: string[], errs: ReadErrors): Promise<LatestReleases | null> {
  const byProject = new Map<string, { version: string; publishedAt: string | null }>()
  if (projectIds.length === 0) return { byProject, truncated: false }
  type ReleaseRow = { project_id: string; version: string; published_at: string | null }
  try {
    const read = await readAllPages<ReleaseRow>(
      (from, to, count) => db
        .from('releases')
        .select('id, project_id, version, published_at, created_at', { count })
        .in('project_id', projectIds)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to),
      { what: 'releases', maxRows: MAX_RELEASE_ROWS },
    )
    for (const r of read.rows) {
      if (!byProject.has(r.project_id)) byProject.set(r.project_id, { version: r.version, publishedAt: r.published_at })
    }
    if (read.truncated) {
      noteTruncated(errs, 'releases', `Only the newest ${MAX_RELEASE_ROWS.toLocaleString('en-US')} releases were read; an app with no release among them reads "could not read".`)
    }
    return { byProject, truncated: read.truncated }
  } catch (err) {
    noteFailed(errs, 'releases', 'The releases could not be read.', err instanceof Error ? err.message : String(err))
    return null
  }
}

/** Each app's newest production deploy, from its own newest five (one busy app must not crowd out the rest). A failed read throws: unknown, never none. */
async function loadLastDeploys(db: Db, ids: string[]): Promise<Map<string, PortfolioCard['lastDeploy']>> {
  const read = await newestPerApp(db, ids, {
    deploys: {
      table: 'deploy_observations',
      columns: 'observed_at, observed_commit, observed_version, source, environment, ok',
      newestBy: 'observed_at',
      limit: 5,
      where: (q, at) => q.eq(`${at}.ok`, true).not(`${at}.observed_commit`, 'is', null),
    },
  })
  return new Map([...read].map(([id, app]) => {
    // deno-lint-ignore no-explicit-any
    const o = (app.deploys as any[]).find(isLiveObservation)
    return [id, o ? { at: o.observed_at, label: o.observed_version ?? o.observed_commit.slice(0, 7) } : null]
  }))
}

/** The card columns a page-level read problem makes unknown for this card. */
function unreadableFor(projectId: string, errs: readonly PortfolioReadError[], releases: LatestReleases | null): PortfolioReadPart[] {
  const parts = new Set<PortfolioReadPart>()
  for (const e of errs) {
    if (!CARD_PARTS.includes(e.part)) continue
    // A truncated release read only hides apps whose latest release was not reached.
    if (e.part === 'releases' && e.kind === 'truncated' && releases?.byProject.has(projectId)) continue
    parts.add(e.part)
  }
  return CARD_PARTS.filter((p) => parts.has(p))
}

/** Build the cards for one page of projects. One project failing never fails the page. */
export async function buildPortfolio(
  db: Db,
  deps: PortfolioRouteDeps,
  orgId: string,
  orgName: string | null,
  projectIds: string[],
  page: number,
  opts: { forceIcons?: boolean; timing?: string[] } = {},
): Promise<PortfolioResponse> {
  // One Server-Timing entry per read part, so a slow part shows in the browser's network tab.
  const timed = <T,>(name: string, p: Promise<T>): Promise<T> => {
    const t0 = performance.now()
    return p.finally(() => opts.timing?.push(`${name};dur=${Math.round(performance.now() - t0)}`))
  }
  const now = deps.compose.now()
  const sorted = [...projectIds].sort()
  let projectRows: ProjectRow[] = []
  if (sorted.length) {
    // Without the whole project list there is nothing true to show: never "no apps yet",
    // and never a total that silently stops at the server's row cap. readAllPages throws on error.
    const read = await readAllPages<ProjectRow>(
      (from, to, count) => db
        .from('projects')
        .select('id, name, slug, icon_url, icon_checked_at', { count })
        .in('id', sorted)
        .order('id', { ascending: true })
        .range(from, to),
      { what: 'projects', maxRows: MAX_PER_PROJECT_ROWS },
    )
    if (read.truncated) throw new Error(`projects: more than ${MAX_PER_PROJECT_ROWS} projects in one organization`)
    projectRows = read.rows
  }
  const projects = projectRows.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id))
  const pageProjects = projects.slice((page - 1) * PORTFOLIO_PAGE_SIZE, page * PORTFOLIO_PAGE_SIZE)
  const pageIds = pageProjects.map((p) => p.id)

  // Icons this page shows that are missing or a day old (ten minutes old on
  // Refresh): looked up beside the reads below, after the response unless forced.
  const due = iconsDue(pageProjects, now, { force: opts.forceIcons })
  const iconTask = due.length > 0 && deps.refreshIcons ? deps.refreshIcons(db, due, now) : undefined

  const errs: ReadErrors = []
  // The runs and their open findings serve the cards' recipes too, so they are read once.
  const runsRead = timed('runs', loadLatestRuns(db, sorted))
  const findingsRead = runsRead.then((r) => timed('findings', loadOpenFindings(db, [...r.values()].flat(), errs)))
  // Awaited below; a card may see the failure first.
  findingsRead.catch(() => {})
  const pageReads = startRecipePageReads(db, pageIds, now, { runs: runsRead, openCounts: findingsRead.then((f) => f.countByRun) })
  // The slowest card's time per part of its recipe (Server-Timing compose_*).
  const slowest = new Map<string, number>()
  const onPart = (part: string, ms: number) => slowest.set(part, Math.max(slowest.get(part) ?? 0, ms))

  // Each card's recipe needs only the app's id, so it composes beside the batch reads
  // below instead of after them. Settled per card here: one app failing never fails the page.
  const composing = timed('compose', mapBounded(pageProjects, COMPOSE_CONCURRENCY, (p) => deps.composeRecipe(db, deps.compose, p.id, { page: pageReads, onPart }).then(
    (r) => ({ ok: true as const, response: r.response }),
    (err: unknown) => ({ ok: false as const, error: (err as Error)?.message ?? String(err) }),
  )))

  const since = new Date(now.getTime() - 30 * 86400_000).toISOString()
  const [runsByApp, sdk, openReports, spend, presence, declaredKind, releases, ciFails, deploys] = await Promise.all([
    runsRead,
    timed('sdk', loadSdk(db, pageIds, errs)),
    timed('reports', loadOpenReports(db, pageIds, errs)),
    timed('spend', loadSpend(db, pageIds, since, errs)),
    timed('presence', loadPresence(db, sorted, errs)),
    timed('kind', loadDeclaredKinds(db, pageIds, errs)),
    timed('releases', loadLatestReleases(db, pageIds, errs)),
    timed('ci', loadCiFailsToday(db, pageIds, now, errs)),
    timed('deploys', loadLastDeploys(db, pageIds).catch(() => null)),
  ])
  const { rows: findings } = await findingsRead
  const skew = sdk ? sdkSkew(pageIds, sdk.observations, sdk.latest, freshCheck(sdk.catalog)) : []
  const freshIcons = opts.forceIcons && iconTask ? await settleWithin(iconTask, ICON_FORCE_WAIT_MS) : null

  const composed = await composing
  for (const [part, ms] of slowest) opts.timing?.push(`compose_${part};dur=${Math.round(ms)}`)
  const cards = pageProjects.map((p, i): PortfolioCard => {
    const sdkEntries: SdkSkewEntry[] = skew.filter((s) => s.projectId === p.id)
    // Without the declared kind or the SDK list the kind is unknown, not guessed from half the inputs.
    const kind = declaredKind && sdk
      ? inferKind(declaredKind.get(p.id), sdk.observations.filter((o) => o.project_id === p.id).map((o) => o.sdk_package))
      : { kind: null, source: 'unknown' as const }
    const radarRuns = (runsByApp.get(p.id) ?? []).filter((r) => RADAR_COLUMN_GATES.includes(r.gate))
    // A forced refresh that finished in time wins over the row read before it.
    const iconUrl = freshIcons?.has(p.id) ? (freshIcons.get(p.id) ?? null) : p.icon_url
    const base = {
      projectId: p.id,
      name: p.name ?? p.slug ?? p.id,
      slug: p.slug,
      iconUrl: isStoreIconUrl(iconUrl) ? iconUrl : null,
      kind: kind.kind,
      kindSource: kind.source,
      openReports: openReports.get(p.id)?.all ?? 0,
      libraryUpdates: openReports.get(p.id)?.updates ?? 0,
      urgentBugs: openReports.get(p.id)?.urgent ?? 0,
      sdk: sdkEntries,
      latestRelease: releases?.byProject.get(p.id) ?? null,
      lastDeploy: deploys?.has(p.id) ? deploys.get(p.id) : undefined,
      radar: radarColumn(radarRuns, findings.filter((f) => f.project_id === p.id && RADAR_COLUMN_GATES.includes(f.gate))),
      spend: spend.get(p.id) ?? { ...EMPTY_SPEND },
      unreadable: unreadableFor(p.id, errs, releases),
      ciFailsToday: ciFailsFor(p.id, ciFails, presence),
    }
    const c = composed[i]!
    if (c.ok) {
      const { response } = c
      const elements: Partial<Record<RecipeElementKey, ElementState>> = {}
      for (const k of RECIPE_ELEMENT_KEYS) elements[k] = response.elements[k].state
      return { ...base, worst: response.worst, elements, error: null, needsLook: cardProblems(response.elements, RECIPE_ELEMENT_KEYS) }
    }
    plog.warn('portfolio card failed', { projectId: p.id, err: c.error })
    return { ...base, worst: 'error', elements: {}, error: 'The recipe for this project could not be composed. Open the page "What it is built from" for detail.', needsLook: [] }
  })

  return {
    organizationId: orgId,
    organizationName: orgName,
    generatedAt: now.toISOString(),
    page,
    pageSize: PORTFOLIO_PAGE_SIZE,
    totalProjects: projects.length,
    cards,
    // The public demo app is kept but hidden (apps/admin lib/publicDemo.ts, the same rule):
    // never part of the header's Fix once count.
    repeatedGroups: groupRepeatedFindings(findings.filter((f) => !projects.some((p) => p.id === f.project_id && (p.slug === 'mushi-demo' || /\(sample data\)\s*$/i.test(p.name ?? ''))))).length,
    holes: presence ? integrationHoles(presence).length : null,
    readErrors: errs,
  }
}

type CrossRow = { id: string; rule_id: string; severity: CrossProjectFinding['severity']; project_ids: string[]; resource_key: string | null; message: string; suggested_fix: { text?: string } | null }

const CROSS_LIMIT = 500

export async function buildPortfolioFindings(db: Db, deps: PortfolioRouteDeps, orgId: string, projectIds: string[]): Promise<PortfolioFindingsResponse> {
  const ids = [...projectIds].sort()
  const errs: ReadErrors = []
  const [runs, sdk, presence] = await Promise.all([loadLatestRuns(db, ids), loadSdk(db, ids, errs), loadPresence(db, ids, errs)])
  const { rows: findings } = await loadOpenFindings(db, [...runs.values()].flat(), errs)
  const { data: cross, error: crossErr } = await db
    .from('portfolio_findings')
    .select('id, rule_id, severity, project_ids, resource_key, message, suggested_fix')
    .eq('organization_id', orgId)
    .eq('status', 'open')
    .order('id', { ascending: true })
    .limit(CROSS_LIMIT)
  if (crossErr) noteFailed(errs, 'cross_project', 'The problems shared across apps could not be read.', crossErr.message)
  else if ((cross ?? []).length >= CROSS_LIMIT) noteTruncated(errs, 'cross_project', `Only the first ${CROSS_LIMIT} problems shared across apps are listed.`)
  return {
    organizationId: orgId,
    generatedAt: deps.compose.now().toISOString(),
    groups: groupRepeatedFindings(findings),
    sdkSkew: sdk ? sdkSkew(ids, sdk.observations, sdk.latest, freshCheck(sdk.catalog)) : [],
    holes: presence ? integrationHoles(presence) : [],
    // A cross-project finding is shown only when the caller can see every project it names.
    crossProject: ((crossErr ? [] : cross ?? []) as CrossRow[])
      .filter((f) => f.project_ids.every((p) => ids.includes(p)))
      .map((f) => ({ id: f.id, ruleId: f.rule_id, severity: f.severity, evidence: evidenceTier(f.rule_id), projectIds: f.project_ids, resourceKey: f.resource_key, message: f.message, suggestedFix: f.suggested_fix?.text ?? null })),
    readErrors: errs,
  }
}

/** `?group=<id|slug>` narrows the portfolio to one project group (Plan 021). */
async function scopeToGroup(c: Context, db: Db, orgId: string, projectIds: string[]): Promise<string[] | Response> {
  const group = c.req.query('group')?.trim()
  if (!group) return projectIds
  const res = await filterToGroup(db, orgId, projectIds, group)
  if (res.ok) return res.projectIds
  if (res.error === 'not_found') return jsonError(c, 'NOT_FOUND', 'No such project group in this organization.', 404)
  return jsonError(c, 'DB_ERROR', 'Could not read the project group.', 500)
}

export function registerPortfolioRoutes(app: Hono<{ Variables: Variables }>, deps: PortfolioRouteDeps = defaultPortfolioDeps): void {
  app.get('/v1/admin/orgs/:orgId/portfolio', deps.adminOrApiKeyRead, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const page = Math.max(1, Math.min(1000, Number.parseInt(c.req.query('page') ?? '1', 10) || 1))
    // The Apps page Refresh button. Cheap by construction: it only re-checks
    // icons older than ten minutes (ICON_FORCE_MIN_MS), so repeat clicks cost nothing.
    const forceIcons = c.req.query('refreshIcons') === '1'
    const scoped = await scopeToGroup(c, db, access.orgId, access.projectIds)
    if (scoped instanceof Response) return scoped
    try {
      const timing: string[] = []
      const t0 = performance.now()
      const data = await buildPortfolio(db, deps, access.orgId, access.orgName, scoped, page, { forceIcons, timing })
      c.header('Server-Timing', [...timing, `total;dur=${Math.round(performance.now() - t0)}`].join(', '))
      c.header('Timing-Allow-Origin', '*')
      return c.json({ ok: true, data })
    } catch (err) {
      plog.error('portfolio failed', { orgId: access.orgId, err: (err as Error)?.message ?? String(err) })
      return jsonError(c, 'PORTFOLIO_FAILED', 'The portfolio could not be read. Try again in a minute.', 500)
    }
  })

  app.get('/v1/admin/orgs/:orgId/portfolio/findings', deps.adminOrApiKeyRead, async (c) => {
    const db = deps.getServiceClient()
    const access = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    if (!access.ok) return access.response
    const scoped = await scopeToGroup(c, db, access.orgId, access.projectIds)
    if (scoped instanceof Response) return scoped
    try {
      const data = await buildPortfolioFindings(db, deps, access.orgId, scoped)
      return c.json({ ok: true, data })
    } catch (err) {
      plog.error('portfolio findings failed', { orgId: access.orgId, err: (err as Error)?.message ?? String(err) })
      return jsonError(c, 'PORTFOLIO_FAILED', 'The portfolio findings could not be read. Try again in a minute.', 500)
    }
  })
}
