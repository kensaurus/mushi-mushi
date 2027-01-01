/**
 * FILE: packages/server/supabase/functions/api/routes/project-home.ts
 * PURPOSE: The per-app Home in one call, served by `api-ext` (deploy size
 *          limit; `api` forwards these paths).
 *
 *   GET  /v1/admin/projects/:id/home             every Home section (members)
 *   GET  /v1/admin/projects/:id/home?view=needs  only what needs you and where the bugs are, for the menu and the
 *        step line on every other page: the same reads and the same rules, without the sections nobody draws there.
 *        It never captures a screenshot.
 *   POST /v1/admin/projects/:id/home/thumbnail   capture a fresh screenshot (non-viewers)
 *
 * The decisions live in `_shared/project-home.ts`; this file does the reads.
 * Each section reads on its own with a deadline, so one slow or failing read
 * makes that section `error` and the rest still render. Every section starts
 * at once and waits only for the shared reads it uses, so the call takes about
 * as long as its slowest read (the pipeline), not the sum of them. Per-section
 * times go out as a `Server-Timing` header and a warning when Home is slow.
 * Counts are exact (`count: 'exact', head: true`), never the length of a
 * capped row list.
 *
 * The thumbnail (`_shared/home-thumbnail.ts`) bills the project's own
 * Firecrawl key, never the platform's. Opening Home captures one in the
 * background only while the app's live-site watch is on (the owner already
 * spends that key on the site daily) and the last capture is over 7 days
 * old; otherwise the console's Refresh button asks for one.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { logAudit } from '../../_shared/audit.ts'
import { runInBackground } from '../../_shared/background.ts'
import { resolveFirecrawl } from '../../_shared/firecrawl.ts'
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts'
import { parseGithubRepoUrl } from '../../_shared/github.ts'
import { isSdkKey } from '../../_shared/setup-signals.ts'
import { latestRevokedSeen } from '../../_shared/revoked-key.ts'
import { VERSION_REPORT_COLUMNS, type VersionReport } from '../../_shared/seen-version.ts'
import { freshlyBehind, isSdkVersionDeprecated, latestStableSdk, resolveSdkFreshnessStatus, type SdkCatalogRow } from '../../_shared/sdk-version-compare.ts'
import { fetchLatestStampedSdkReports, fetchProjectSdkObservations, resolveProjectSdkIdentity } from '../../_shared/sdk-observation.ts'
import {
  buildActivity,
  buildFixFirst,
  buildNeedsYou,
  withoutLiveAutofixCause,
  appAddresses,
  buildSitemap,
  buildStations,
  latestSeenVersion,
  liveDeployFrom,
  buildWeek,
  dailyCounts,
  dailyOriginCounts,
  reportOrigin,
  ciSignal,
  setupSignal,
  type SetupInput,
  type SiteInput,
  currentTrain,
  detectPlatforms,
  errorSection,
  errorSignal,
  errorsSignal,
  keyKind,
  median,
  notConnected,
  okSection,
  pickLiveUrl,
  sdkSignal,
  shouldAutoCapture,
  siteSignal,
  edgeCanarySummary,
  SITE_WATCH_CONNECT,
  SITE_WATCH_HREF,
  THUMBNAIL_AUTO_GAP_MS,
  THUMBNAIL_MANUAL_GAP_MS,
  waitingBySeverity,
  type CiJobRow,
  type HealthSignal,
  type HomeSection,
  type KeyKind,
  type Platform,
  type SeverityKey,
} from '../../_shared/project-home.ts'
import {
  captureThumbnail,
  claimCapture,
  THUMBNAIL_BUCKET,
  THUMBNAIL_TABLE,
  THUMBNAIL_URL_TTL_SEC,
  type ThumbnailRow,
} from '../../_shared/home-thumbnail.ts'
import { readPipeline, type DispatcherProject } from './pipeline.ts'
import { loadFixQueue } from '../../_shared/fix-queue-load.ts'
import { canApprove } from '../../_shared/approvals.ts'
import { personFactors } from '../../_shared/person-proof-db.ts'
import { agentUserIds, isAgentAccount } from '../../_shared/fix-decisions.ts'
import { authenticatorGate } from '../../_shared/owner-gates.ts'
import { isLocalDevUrl } from '../../_shared/report-origin.ts'
import { HOUSEKEEPING_ACTIONS } from '../../_shared/repo-housekeeping-acts.ts'
import { PLACEMENT_ACTIONS } from '../../_shared/ci-placement.ts'
import type { FixQueue } from '../../_shared/fix-queue.ts'
import { homeHealthChecks } from './health-checks.ts'
import { attachAffects, problemsByProject, type HealthCheck } from '../../_shared/health-checks.ts'
import { tagRootCauses } from '../../_shared/pipeline-view.ts'
import { readFixerOnRequest } from '../../_shared/fix-availability-db.ts'
import { readWorkerFlags } from './work-flag-reads.ts'
import { flagsForProject, type WorkerFlag } from '../../_shared/work-flags.ts'
import { readEndingProviderKeys } from '../../_shared/provider-key-end.ts'
import { accessibleProjectIds } from '../../_shared/project-access.ts'
import { projectCapabilities } from '../../_shared/project-capabilities.ts'
import { combineOrGroups, reportWindowStartIso } from '../../_shared/report-list-filters.ts'
import { reportSourceKindFilter } from '../../_shared/report-source-kind.ts'
import { NON_REAL_REPORT_SOURCES } from '../../_shared/first-report.ts'
import { NO_UPKEEP_FIXES } from '../../_shared/upkeep-link.ts'
import { loadActivationSteps } from '../../_shared/activation-steps-load.ts'
import { computeGoalSteps, parseGoal, type GoalId } from '../../_shared/goal-steps.ts'
import { loadGoalSignals } from '../../_shared/goal-steps-load.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import { dbError, memberTeams, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { viewerOnly } from '../viewer-gate.ts'
import { fixingBugsQuery, isLibraryUpdate, LIBRARY_UPDATE_SOURCES, openAndFixingBugsQuery, openBugsAndUpdatesQuery, splitFixing } from '../../_shared/open-bugs.ts'
import { readShipped, shippedInWindow } from '../../_shared/shipped-bugs.ts'
import { createTtlCache } from '../../_shared/ttl-cache.ts'
import { onConsoleWrite } from '../../_shared/console-write-hooks.ts'
import { diagnosisAgreement, JUDGE_AGREEMENT_DAYS, type JudgeGradeRow } from '../../_shared/judge-agreement.ts'
import { readLiveUrl } from '../../_shared/live-url.ts'
import { isMissingVisitsColumn } from '../../_shared/count-visits.ts'

const hlog = log.child('project-home')

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const HOUR = 3600_000
const DAY = 24 * HOUR
/** Each section's read budget; a slower section reads `error`. */
const SECTION_MS = 12_000
/** A Home call slower than this logs which section held it up. */
const SLOW_HOME_MS = 3000

/**
 * One Home answer per (user, role, app, query), kept 10 s on this worker (MB-089). Home is ~40 reads;
 * Realtime reloads it every 5-15 s while a pipeline writes and a second tab asks the same. GET
 * only, never shared across users (the answer depends on the role). Access is still checked on
 * every call (projectFor). A console write on this worker drops every kept answer
 * (console-write-hooks.ts); another worker's answer is at most 10 s old.
 */
const HOME_MEMO_MS = 10_000
const homeMemo = createTtlCache<unknown>(HOME_MEMO_MS, 500)
onConsoleWrite(() => homeMemo.clear())

/** The query string of a Home call (its part of the memo key); empty when there is none. */
function homeQuery(url: string | undefined): string {
  try {
    return url ? new URL(url).search : ''
  } catch {
    return ''
  }
}
const PAGE_VIEW_SAMPLE = 5000
/**
 * Rows read for one week-row sparkline. At or above it the series is left
 * out (a lower bound would draw a wrong shape). Kept at PostgREST's default
 * page size, so a server-side row cap can never pass for a complete read.
 */
const WEEK_SERIES_ROW_CAP = 1000
const MEMBER_LOOKUPS = 8

export interface ProjectHomeDeps {
  now: () => Date
  readPipeline: typeof readPipeline
  resolveFirecrawl: typeof resolveFirecrawl
  captureThumbnail: typeof captureThumbnail
  lookupUser: (db: Db, userId: string) => Promise<{ name: string | null; avatarUrl: string | null }>
  /** Local worker flags that touch this app (work-flags.ts); the default reads them like the Workers tab. */
  workerFlags?: (db: Db, userId: string, projectId: string, now: Date) => Promise<WorkerFlag[]>
  /**
   * The app's Health checks for "Fix these first" (stored answers only, never
   * a live probe). Absent: Home shows no "Fix these first" and Needs you as before.
   */
  healthChecks?: (db: Db, project: DispatcherProject) => Promise<HealthCheck[]>
  /**
   * The Fixes queue's counts (ADR 0075 batch 2, _shared/fix-queue.ts). When
   * given, Needs you shows one "N bugs need you" row from it instead of the
   * pipeline's stuck groups, so Home, Fixes and the sidebar give one number.
   */
  fixQueueCounts?: (db: Db, projectId: string, now: Date) => Promise<FixQueue['counts']>
  /** The deadline for the reads behind a dependency (pipeline, Firecrawl key, workers, health checks). Default 12 s. */
  sectionMs?: number
  /** Rows a 14-day series or open-bugs read may return before Home falls back to head counts (tests). */
  seriesRowCap?: number
  /** The account's A1-A3 activation steps (activation-steps.ts); the default reads them for the app's organization. */
  activationSteps?: typeof loadActivationSteps
  /** Is ring flag `starting_point` on for this app (ADR 0128)? The default reads rollout.ts. */
  startingPointOn?: (db: Db, projectId: string) => Promise<boolean>
  /** The signals one goal's First steps read (goal-steps-load.ts by default). */
  goalSignals?: typeof loadGoalSignals
  /** The caller's passkeys and authenticator apps (person-proof-db.ts personFactors by default; never alerts). */
  personFactors?: typeof personFactors
}

async function workerFlags(db: Db, userId: string, projectId: string, now: Date): Promise<WorkerFlag[]> {
  const { flags, lanes } = await readWorkerFlags(db, userId, [projectId], now)
  return flagsForProject(flags, lanes, projectId)
}

async function lookupUser(db: Db, userId: string): Promise<{ name: string | null; avatarUrl: string | null }> {
  const { data } = await db.auth.admin.getUserById(userId)
  const user = data?.user
  if (!user) return { name: null, avatarUrl: null }
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const pick = (k: string) => (typeof meta[k] === 'string' && (meta[k] as string).trim() ? (meta[k] as string).trim() : null)
  const name = pick('full_name') ?? pick('name') ?? pick('user_name') ?? user.email?.split('@')[0] ?? null
  const avatar = pick('avatar_url') ?? pick('picture')
  return { name, avatarUrl: avatar && /^https:\/\//.test(avatar) ? avatar : null }
}

export const defaultProjectHomeDeps: ProjectHomeDeps = {
  now: () => new Date(),
  readPipeline,
  resolveFirecrawl,
  captureThumbnail,
  lookupUser,
  workerFlags,
  healthChecks: (db, project) => homeHealthChecks(db, project),
  fixQueueCounts: async (db, projectId, now) => (await loadFixQueue(db, projectId, { limit: 1, now, countsOnly: true })).counts,
}

function within<T>(p: PromiseLike<T>, what: string, ms = SECTION_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s`)), ms)
  })
  return Promise.race([Promise.resolve(p), deadline]).finally(() => clearTimeout(timer))
}

/** A read's rows, or a thrown error naming the table. */
async function rows<T>(what: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await within(q, what)
  if (error) throw new Error(`${what}: ${error.message}`)
  return (data ?? []) as T[]
}

async function one<T>(what: string, q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T | null> {
  const { data, error } = await within(q, what)
  if (error) throw new Error(`${what}: ${error.message}`)
  return (data ?? null) as T | null
}

interface HomeSettings {
  crawler_base_url: string | null
  /** "Count visits" (count-visits.ts); absent before its migration, which is on. */
  visits_enabled?: boolean | null
}

/** The app's settings Home needs, in one read (the HOME_READS budget). */
async function homeSettings(db: Db, id: string): Promise<HomeSettings | null> {
  const read = (columns: string) => within(db.from('project_settings').select(columns).eq('project_id', id).maybeSingle(), 'project_settings')
  let res = await read('crawler_base_url, visits_enabled')
  if (isMissingVisitsColumn(res.error)) res = await read('crawler_base_url')
  if (res.error) throw new Error(`project_settings: ${res.error.message}`)
  return (res.data ?? null) as unknown as HomeSettings | null
}

async function count(what: string, q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count: n, error } = await within(q, what)
  if (error) throw new Error(`${what}: ${error.message}`)
  return n ?? 0
}

/** Settle a read so one failure stays in its section. */
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }
function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  )
}

interface KeyRow {
  id: string
  label: string | null
  scopes: string[] | null
  is_active: boolean
  created_at: string
  last_seen_at: string | null
  last_seen_origin: string | null
  last_seen_user_agent: string | null
}

interface ProjectRow {
  id: string
  name: string
  slug: string | null
  created_at: string
  organization_id: string | null
  owner_id: string | null
  icon_url: string | null
  icon_source: string | null
  /** J7; absent on a database before 20261207200000 (then Home reads it alone). */
  no_live_site?: boolean | null
  /** The app's team even where `organization_id` is hidden from a guest: to work out a role, never sent. */
  roleTeamId?: string | null
}

const latestSeen = (keys: KeyRow[]) =>
  keys.map((k) => k.last_seen_at).filter((x): x is string => !!x).sort().at(-1) ?? null

/** What the menu and the step line read: Home's list and its two counts of bugs. */
type HomeNeeds = Awaited<ReturnType<typeof readHome>> & { view: 'needs' }
type HomeAll = Exclude<Awaited<ReturnType<typeof readHome>>, { view: 'needs' }>

/** Every section. */
export async function readProjectHome(
  db: Db,
  project: ProjectRow,
  deps: ProjectHomeDeps,
  userId: string | null = null,
  timings: Record<string, number> = {},
  role: string | null = null,
  goal: GoalId | null = null,
): Promise<HomeAll> {
  return (await readHome(db, project, deps, userId, timings, role, goal, 'all')) as HomeAll
}

/** Home's list alone (`?view=needs`). */
async function readHomeNeeds(db: Db, project: ProjectRow, deps: ProjectHomeDeps, userId: string | null, timings: Record<string, number>, role: string | null): Promise<HomeNeeds> {
  return (await readHome(db, project, deps, userId, timings, role, null, 'needs')) as HomeNeeds
}

async function readHome(
  db: Db,
  project: ProjectRow,
  deps: ProjectHomeDeps,
  userId: string | null = null,
  /** Filled with each section's milliseconds since the call began (Server-Timing and the slow-call log). */
  timings: Record<string, number> = {},
  /** The caller's role on this project; owners and admins see lessons waiting for their approval. */
  role: string | null = null,
  /** The starting point the caller picked (ADR 0128), validated by the route; null shows no goal steps. */
  goal: GoalId | null = null,
  /** `needs` starts only the reads behind Needs you, and the bug counts. */
  view: 'all' | 'needs' = 'all',
) {
  const all = view === 'all'
  const id = project.id
  const now = deps.now()
  const depMs = deps.sectionMs ?? SECTION_MS
  const rowCap = deps.seriesRowCap ?? WEEK_SERIES_ROW_CAP
  const iso = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString()
  // The report list's calendar windows (UTC midnight), so `/reports?days=N` shows the same count.
  const todayStart = reportWindowStartIso(1, now)
  const yesterdayStart = reportWindowStartIso(2, now)
  const weekStart = reportWindowStartIso(7, now)
  const priorStart = reportWindowStartIso(14, now)
  const sdkHref = `/connect?project=${encodeURIComponent(id)}#connect-sdk-health`
  // The sample from "Send a test report", the demo seed and the labelled
  // sample bug a new project starts with are not the app's bugs: they never
  // count as waiting, new today or a page of the app.
  // Bugs only (ADR 0075 §7): machine guesses (code audit, rage clicks) have the Bugs page's Signals tab.
  const NOT_SAMPLE = `custom_metadata->>source.is.null,custom_metadata->>source.not.in.(${[...NON_REAL_REPORT_SOURCES].join(',')})`
  const reportCount = () => db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('lane', 'bug').or(NOT_SAMPLE)
  // Home counts what reached the app: shipped through its own PR or a batch (2026-12-05).
  const mergedCount = () => db.from('fix_attempts').select('id', { count: 'exact', head: true }).eq('project_id', id).or(NO_UPKEEP_FIXES)
  const started = performance.now()
  // When each section settled, in ms since the call began (it never throws: every section settles).
  const timed = <T,>(name: string, p: Promise<T>): Promise<T> =>
    p.finally(() => {
      timings[name] = Math.round(performance.now() - started)
    })

  /** A read only the whole Home draws: `?view=needs` never starts it. */
  const whole = <T,>(start: () => Promise<Settled<T>>): Promise<Settled<T>> =>
    all ? start() : Promise.resolve({ ok: false as const, error: new Error('not asked for in this view') })

  // Every read below starts now. A section awaits only the shared reads it
  // uses, so no section waits behind another section's slow read.

  // Reads several sections share.
  // MB-089: the last 14 days of bug reports, shipped fixes and visits, read once. The week's
  // sparklines draw from these rows, and every count inside the window (today, yesterday, this
  // week, the week before, critical) is counted from them when the read was not capped, so it
  // stays exact. A capped or failed read falls back to the head count it replaces.
  const seriesP = !all ? Promise.resolve([null, null, null] as const) : Promise.all([
    // Who filed each (console review 2026-12-18 G2): the week's chart splits people, team and audits.
    rows<{ created_at: string; severity: string | null; reporter_kind: string | null; source: string | null; metadata_source: string | null; filed_via: string | null; filed_by: string | null; proactive_trigger: string | null }>(
      'reports series',
      db.from('reports').select('created_at, severity, reporter_kind, source, proactive_trigger, metadata_source:custom_metadata->>source, filed_via:custom_metadata->>filed_via, filed_by:custom_metadata->>filed_by').eq('project_id', id).eq('lane', 'bug').or(NOT_SAMPLE).gte('created_at', priorStart).order('created_at', { ascending: true }).limit(rowCap),
    ).catch(() => null),
    rows<{ merged_at: string | null }>(
      'merged series',
      db.from('fix_attempts').select('merged_at:shipped_at').eq('project_id', id).or(NO_UPKEEP_FIXES).gte('shipped_at', priorStart).order('shipped_at', { ascending: true }).limit(rowCap),
    ).catch(() => null),
    rows<{ started_at: string | null }>(
      'sessions series',
      db.from('end_user_sessions').select('started_at').eq('project_id', id).eq('is_bot', false).gte('started_at', priorStart).order('started_at', { ascending: true }).limit(rowCap),
    ).catch(() => null),
  ])
  const uncapped = <T,>(list: T[] | null) => (list && list.length < rowCap ? list : null)
  const inWindow = (at: string | null | undefined, start: string, end?: string) => {
    const t = at ? Date.parse(at) : NaN
    return Number.isFinite(t) && t >= Date.parse(start) && (end === undefined || t < Date.parse(end))
  }
  /** Bug reports in [start, end), critical only when asked: from the series rows, else a head count. */
  const reportsIn = async (what: string, start: string, end?: string, critical = false): Promise<number> => {
    const list = uncapped((await seriesP)[0])
    if (list) return list.filter((r) => inWindow(r.created_at, start, end) && (!critical || r.severity === 'critical')).length
    let q = reportCount().gte('created_at', start)
    if (end !== undefined) q = q.lt('created_at', end)
    if (critical) q = q.eq('severity', 'critical')
    return count(what, q)
  }
  /** Fixes shipped in [start, end): from the series rows, else a head count. */
  const mergedIn = async (what: string, start: string, end?: string): Promise<number> => {
    const list = uncapped((await seriesP)[1])
    if (list) return list.filter((r) => inWindow(r.merged_at, start, end)).length
    let q = mergedCount().gte('shipped_at', start)
    if (end !== undefined) q = q.lt('shipped_at', end)
    return count(what, q)
  }
  // J7: read with the project row (projectFor); a database before that column reads it alone, and
  // a failed read is "has a live site", so Home still loads (MB-089: one read, not two).
  const noLiveSiteP = project.no_live_site !== undefined
    ? Promise.resolve(project.no_live_site === true)
    : db.from('projects').select('no_live_site').eq('id', id).maybeSingle().then(
      (r) => !r.error && (r.data as { no_live_site?: boolean } | null)?.no_live_site === true,
      () => false,
    )
  // UW-KEY: the keys and, in the same read, when a revoked one was last sent (MB-089). A database
  // before 20261208120000 has no revoked_seen_at: the keys are read again without it, and only the
  // revoked-key line is lost, never the SDK tile.
  const KEY_COLUMNS = 'id, label, scopes, is_active, created_at, last_seen_at, last_seen_origin, last_seen_user_agent'
  type SeenKeyRow = KeyRow & { revoked_seen_at?: string | null }
  const keyReadP = (async (): Promise<{ keys: SeenKeyRow[]; revokedKnown: boolean }> => {
    const { data, error } = await within(db.from('project_api_keys').select(`${KEY_COLUMNS}, revoked_seen_at`).eq('project_id', id), 'project_api_keys')
    if (!error) return { keys: (data ?? []) as SeenKeyRow[], revokedKnown: true }
    if (!/42703|PGRST204/.test((error as { code?: string }).code ?? '')) throw new Error(`project_api_keys: ${error.message}`)
    return { keys: await rows<KeyRow>('project_api_keys', db.from('project_api_keys').select(KEY_COLUMNS).eq('project_id', id)), revokedKnown: false }
  })()
  const keysP = timed('keys', settle(keyReadP.then(({ keys }) => keys.map(({ revoked_seen_at: _seen, ...k }) => k as KeyRow))))
  const revokedP = settle(keyReadP.then(({ keys, revokedKnown }) => {
    if (!revokedKnown) throw new Error('revoked keys: this database has no revoked_seen_at yet')
    return keys.filter((k) => !k.is_active && k.revoked_seen_at != null).map((k) => ({ scopes: k.scopes, revoked_seen_at: k.revoked_seen_at ?? null }))
  }))
  const watchP = settle(
    one<{ base_url: string; status: string; last_checked_at: string | null; last_error: string | null; last_summary: NonNullable<SiteInput['watch']>['last_summary'] }>(
      'site_watches',
      db.from('site_watches').select('base_url, status, last_checked_at, last_error, last_summary').eq('project_id', id).maybeSingle(),
    ),
  )
  // The pages the site-watch page lists: filed findings only (ADR 0029).
  const brokenP = settle(
    rows<{ url: string }>(
      'site_watch_pages',
      db.from('site_watch_pages').select('url').eq('project_id', id).is('resolved_at', null).or('confirmed_at.not.is.null,report_id.not.is.null').limit(200),
    ),
  )
  const settingsP = all ? homeSettings(db, id) : Promise.resolve(null)
  // "Count visits" off: the week row and the page list say so in place of a zero (or visits from
  // before). Unread is not off: Home never claims a switch it has not read.
  const visitsOffP = settingsP.then((s) => s?.visits_enabled === false, () => false)
  const liveUrlP = whole(() => settle(
    Promise.all([
      one<{ base_url: string; enabled: boolean }>('site_audits', db.from('site_audits').select('base_url, enabled').eq('project_id', id).maybeSingle()),
      settingsP,
    ]),
  ))
  const repoP = settle(
    one<{ repo_url: string; default_branch: string | null }>(
      'project_repos',
      db.from('project_repos').select('repo_url, default_branch').eq('project_id', id).order('is_primary', { ascending: false }).order('created_at', { ascending: true }).limit(1).maybeSingle(),
    ),
  )
  const pipelineP = timed('pipeline', settle(within(deps.readPipeline(db, [id], now), 'pipeline', depMs)))
  // The newest deploy checks: the newest one is "last deploy"; the newest that worked in production is
  // what is live (seen-version.ts liveDeployFrom, the Releases timeline's rule too).
  const deployP = whole(() => settle(
    rows<{ observed_at: string; observed_version: string | null; observed_commit: string | null; environment: string | null; source: string | null; ok: boolean }>(
      'deploy_observations',
      db.from('deploy_observations').select('observed_at, observed_version, observed_commit, environment, source, ok').eq('project_id', id).order('observed_at', { ascending: false }).limit(20),
    ),
  ))
  // The newest reports that carried the app's version (latestSeenVersion takes the highest): a deploy check can be months old.
  const versionReportP = whole(() => settle(
    rows<VersionReport>(
      'versioned reports',
      db.from('reports').select(VERSION_REPORT_COLUMNS).eq('project_id', id).or('app_version.not.is.null,sentry_release.not.is.null').order('created_at', { ascending: false }).limit(20),
    ),
  ))
  const thumbP = whole(() => settle(
    one<ThumbnailRow>(THUMBNAIL_TABLE, db.from(THUMBNAIL_TABLE).select('project_id, storage_path, page_url, captured_at, last_attempt_at, last_error').eq('project_id', id).maybeSingle()),
  ))
  const firecrawlP = whole(() => settle(within(deps.resolveFirecrawl(db, id), 'firecrawl key', depMs)))
  // Local workers that stopped doing useful work for this app (ADR 0048 amendment 2026-10-28).
  const workersP = timed('workers', settle(userId ? within((deps.workerFlags ?? workerFlags)(db, userId, id, now), 'local workers', depMs) : Promise.resolve([] as WorkerFlag[])))
  // Saved provider keys near their end date, for the owners and admins who can replace them.
  const providerKeysP = timed('provider_keys', settle(userId ? within(readEndingProviderKeys(db, project, { id: userId, role }, now, () => accessibleProjectIds(db, userId)), 'provider keys') : Promise.resolve([])))
  // Root causes for "Fix these first" (plan-simplicity-2026-10 Phase 1): stored answers only.
  const healthP = deps.healthChecks ? timed('checks', settle(within(deps.healthChecks(db, project), 'health checks', depMs))) : null
  // The account's three first steps (ADR 0075 §10): Home lists them until all are done.
  const activationP = all && project.organization_id
    ? timed('activation', settle(within((deps.activationSteps ?? loadActivationSteps)(db, project.organization_id), 'activation steps', depMs)))
    : null
  // ADR 0128: the starting point's First steps, only for an app in the flag's ring and a goal the
  // client sent (the token's metadata lags a pick, so the client's copy is the one read). The goal
  // only picks which steps to show: it is a preference, never access or plan.
  const startingPointP = whole(() => settle(
    within((deps.startingPointOn ?? ((d: Db, pid: string) => releaseFlagOn(d as never, pid, 'starting_point')))(db, id), 'starting point flag', depMs),
  ))
  const firstStepsP = goal
    ? timed('firstSteps', settle(within((async () => {
        const on = await startingPointP
        if (!on.ok || !on.value) return null
        const [keys, act] = await Promise.all([keysP, activationP ?? Promise.resolve(null)])
        const keyRows = keys.ok ? keys.value : []
        const signals = await (deps.goalSignals ?? loadGoalSignals)(db as never, {
          projectId: id,
          organizationId: project.organization_id,
          userId,
          keyIds: keyRows.map((k) => k.id).filter(Boolean),
          sdkInstalled: !!latestSeen(keyRows.filter((k) => isSdkKey(k.scopes))),
          activation: act && act.ok ? act.value : null,
        }, goal)
        return computeGoalSteps(goal, signals)
      })(), 'first steps', depMs)))
    : null
  // J5: a fix still runs when someone presses Fix it (the rule Spend credits uses too).
  const fixerOnRequestP = settle(within(readFixerOnRequest(db, id), 'fix availability', depMs))
  // Open automatic safety stops (ADR 0092): Needs you's first row.
  const safetyStopsP = settle(
    rows<{ id: string; scope: string; message: string }>(
      'safety_stops',
      db.from('safety_stops').select('id, scope, message').eq('project_id', id).is('reset_at', null).order('tripped_at', { ascending: true }).limit(20),
    ),
  )
  const fixQueueP = deps.fixQueueCounts ? timed('fixQueue', settle(within(deps.fixQueueCounts(db, id, now), 'fixes queue', depMs))) : null
  // Lessons no owner or admin has approved yet reach no agent (ADR 0089 §11).
  // Only the people who can approve them are told.
  // ADR 0088: a key's merge or fix request waits for a member's OK. Home's Needs you says so
  // (P1.9); it had nowhere to land but /approvals. Expired ones never run, so they are not counted.
  const approvalsWaitingP = canApprove(role)
    ? settle(count('approvals', db.from('approvals').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('status', 'pending').gt('expires_at', new Date().toISOString())))
    : null
  // F7: the other queues where a key asked and a person decides (connector actions, ADR 0051):
  // repo clean-ups (Pull requests) and CI runner changes (CI). Owners and admins approve them.
  const ownerOrAdmin = role === 'owner' || role === 'admin'
  const pendingActions = (actions: readonly string[]) =>
    settle(count('connector_actions', db.from('connector_actions').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('status', 'pending_approval').in('action', [...actions])))
  const cleanupWaitingP = ownerOrAdmin ? pendingActions(HOUSEKEEPING_ACTIONS) : null
  const placementWaitingP = ownerOrAdmin ? pendingActions(PLACEMENT_ACTIONS) : null
  // Review r7 S5: the person's own gates lead Needs you, for members who can act (owner-gates.ts).
  // An agent's own account never proves a decision, so it is never asked to add an authenticator.
  // The fixes shipped past a hold are the console's own read (GET …/held-fixes?view=counts, in
  // api-more): their risk classifier does not fit api-ext's upload budget.
  const actor = userId && canApprove(role) ? userId : null
  const factorsP = actor && !isAgentAccount(actor)
    ? settle(within((deps.personFactors ?? personFactors)(db, actor).then((f) => {
        if (!f) throw new Error('person factors: read failed')
        return f
      }), 'person factors', depMs))
    : null
  const lessonsWaitingP = role === 'owner' || role === 'admin'
    ? settle(count('lessons', db.from('lessons').select('id', { count: 'exact', head: true }).eq('project_id', id).is('retired_at', null).is('approved_at', null)))
    : null
  // Promise N7 (owner's review 2026-12-09): the Judge page's header agreement over its 14 days
  // (judge-agreement.ts), one narrow read, so Home says when the grader disagrees with most
  // diagnoses. Past 1,000 grades in 14 days the share is over the newest 1,000.
  const judgeAgreementP = settle(
    rows<JudgeGradeRow>(
      'judge grades',
      db.from('classification_evaluations').select('created_at, classification_agreed, report_id').eq('project_id', id).gte('created_at', iso(JUDGE_AGREEMENT_DAYS * DAY)).order('created_at', { ascending: false }).limit(1000),
    ).then(diagnosisAgreement),
  )
  // The site light's latency, read beside the watch rather than after it.
  const latenciesP = !all ? Promise.resolve([]) : rows<{ latency_ms: number | null }>(
    'synthetic_runs',
    db.from('synthetic_runs').select('latency_ms').eq('project_id', id).gte('ran_at', iso(DAY)).not('latency_ms', 'is', null).limit(500),
  ).catch(() => [] as Array<{ latency_ms: number | null }>)

  // ── Health ──
  const healthSignalsP = timed('health', Promise.all<HealthSignal>([
    (async () => {
      const [watch, broken, latencies, keyRows, noLiveSite] = await Promise.all([watchP, brokenP, latenciesP, keysP, noLiveSiteP])
      if (!watch.ok) return errorSignal('site', 'Site up', SITE_WATCH_HREF, watch.error)
      if (!broken.ok) return errorSignal('site', 'Site up', SITE_WATCH_HREF, broken.error)
      // Edge canaries only when there is no watch (r8 walk #50): one read, and none for an app with a watch.
      const canaries = watch.value
        ? null
        : await rows<{ fail_streak: number | null; last_checked_at: string | null }>(
            'edge_canaries',
            db.from('edge_canaries').select('fail_streak, last_checked_at').eq('project_id', id).eq('enabled', true).limit(200),
          ).then(edgeCanarySummary).catch(() => null)
      return siteSignal({
        watch: watch.value,
        canaries,
        brokenPages: broken.value.length,
        medianLatencyMs: median(latencies.map((r) => r.latency_ms).filter((x): x is number => typeof x === 'number')),
        now,
        noLiveSite,
        looksLocal: keyRows.ok && looksLocalApp(keyRows.value.map((k) => k.last_seen_origin)),
      })
    })().catch((e) => errorSignal('site', 'Site up', SITE_WATCH_HREF, e)),
    !all ? Promise.resolve(errorSignal('errors', 'Errors today', '/reports?days=1', null)) : (async () => {
      // From a person, not Sentry, an alarm, a setup task or a check.
      const userOnly = reportSourceKindFilter('user')
      const userReportsToday = () =>
        db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('lane', 'bug')
          .or(combineOrGroups([NOT_SAMPLE, ...(userOnly.kind === 'or' ? userOnly.groups : [])]) ?? NOT_SAMPLE)
          .gte('created_at', todayStart)
      const [todayCount, yesterdayCount, criticalToday, ever, latest, fromUsersToday, keys] = await Promise.all([
        reportsIn('reports today', todayStart),
        reportsIn('reports yesterday', yesterdayStart, todayStart),
        reportsIn('critical today', todayStart, undefined, true),
        count('reports ever', reportCount()),
        one<{ created_at: string }>('latest report', db.from('reports').select('created_at').eq('project_id', id).or(NOT_SAMPLE).order('created_at', { ascending: false }).limit(1).maybeSingle()),
        // A failed count only drops the "where from" note, never the tile
        // (also when building the query throws).
        Promise.resolve()
          .then(() => count('user reports today', userReportsToday()))
          .catch(() => undefined),
        keysP,
      ])
      const sdkSeen = keys.ok && !!latestSeen(keys.value.filter((k) => isSdkKey(k.scopes)))
      return errorsSignal({
        today: todayCount,
        yesterday: yesterdayCount,
        criticalToday,
        everConnected: ever > 0 || sdkSeen,
        latestAt: latest?.created_at ?? null,
        sdkHref,
        fromUsersToday,
        sdkSeen,
        historyDays: Number.isFinite(Date.parse(project.created_at)) ? Math.max(0, (now.getTime() - Date.parse(project.created_at)) / DAY) : undefined,
      })
    })().catch((e) => errorSignal('errors', 'Errors today', '/reports?days=1', e)),
    (async () => {
      const keys = await keysP
      if (!keys.ok) return errorSignal('sdk', 'SDK sending', sdkHref, keys.error)
      const sdk = keys.value.filter((k) => k.is_active && isSdkKey(k.scopes))
      const revoked = await revokedP
      const revokedSeenAt = revoked.ok ? latestRevokedSeen(revoked.value.filter((k) => isSdkKey(k.scopes))) : null
      return sdkSignal({ sdkKeys: sdk.length, lastSeenAt: latestSeen(sdk), revokedSeenAt, now, sdkHref })
    })(),
    (async () => {
      const repo = await repoP
      if (!repo.ok) return errorSignal('ci', 'CI on main', '/ci', repo.error)
      const ref = parseGithubRepoUrl(repo.value?.repo_url)
      const slug = ref ? `${ref.owner}/${ref.repo}` : null
      const branch = repo.value?.default_branch ?? 'main'
      const jobs = slug
        ? await rows<CiJobRow>(
            'ci_jobs',
            db
              .from('ci_jobs')
              .select('run_id, run_attempt, workflow_name, event, job_name, status, conclusion, infra, gh_created_at, completed_at')
              .eq('project_id', id)
              .eq('repo', slug)
              .eq('head_branch', branch)
              .order('gh_created_at', { ascending: false })
              .limit(500),
          )
        : []
      return ciSignal({ repo: slug, branch, jobs, now })
    })().catch((e) => errorSignal('ci', 'CI on main', '/ci', e)),
  ]))
  // First-time setup, only for apps with a finished fresh-eyes run (ADR 0053).
  const setupRunP = !all ? Promise.resolve(null) : one<SetupInput['run']>(
    'fresh-eyes run',
    db.from('ux_runs').select('ttfv_seconds, steps, reached, stalled_at, finished_at, counts').eq('project_id', id).eq('kind', 'fresh_eyes').eq('status', 'done').eq('dry_run', false).order('finished_at', { ascending: false }).limit(1).maybeSingle(),
  ).catch((e) => {
    // Display only: the light is left out, the rest of Home renders.
    log.warn('home: fresh-eyes run unreadable', { projectId: id, err: e instanceof Error ? e.message : String(e) })
    return null
  })

  // ── Release ──
  // THE open bugs (_shared/open-bugs.ts), read once: the severity bar tallies them and Pages places
  // them, so the two cannot disagree (Pages said "5 bugs", all fixed, beside "0 open bugs").
  // The ones being fixed come in the same read (the /home read budget), for the Fixing tab's number.
  const bugRowsP = settle(rows<{ status: string | null; severity: string | null; source: string | null; url: string | null }>(
    'open bugs',
    openAndFixingBugsQuery<ReturnType<typeof reportCount>>(db, [id], 'severity, source, url:environment->>url').limit(WEEK_SERIES_ROW_CAP),
  ))
  const openBugsP = bugRowsP.then((r) => (r.ok ? { ok: true as const, value: splitFixing(r.value).open.filter((b) => !isLibraryUpdate(b.source)) } : r))
  /** Bugs with a fix under way, as the Bugs page's Fixing tab counts them; null when it could not be counted, never 0. */
  const fixingP: Promise<number | null> = (async () => {
    const r = await bugRowsP
    if (!r.ok) return null
    if (r.value.length < rowCap) return splitFixing(r.value).fixing
    const { count: n, error } = await within(fixingBugsQuery<ReturnType<typeof reportCount>>(db, [id]), 'bugs being fixed')
    return error ? null : n
  })().catch(() => null)
  // Live and confirmed for the line with the four steps (ADR 0176): Home's own, from promise health's reads. Home
  // itself asks promise health for them, so only this view reads them here. Unread: null, and the line says so.
  const shippedP = all ? null : timed('shipped', settle(within((async () => {
    const read = await readShipped(db, id, now)
    const bugs = shippedInWindow(read, now.getTime())
    return bugs ? { windowDays: read.repairWindowDays, detail: bugs.detail } : null
  })(), 'shipped bugs')))
  const waitingP = timed('waiting', settle(
    (async () => {
      // The Bugs page's Open chip, its severity chips and the sidebar badge count the same rows.
      // MB-089: one read of the open bugs' severities, tallied exactly as the five head counts did
      // (an exact severity match; unrated = no severity). Over the cap, the head counts run instead.
      const read = await bugRowsP
      if (read.ok && read.value.length < rowCap) {
        const openRows = splitFixing(read.value).open
        const tally = (list: typeof openRows) => {
          const n = (s: string | null) => list.filter((r) => r.severity === s).length
          return { critical: n('critical'), high: n('high'), medium: n('medium'), low: n('low'), unrated: n(null) } satisfies Record<SeverityKey, number>
        }
        return waitingBySeverity(tally(openRows), tally(openRows.filter((r) => isLibraryUpdate(r.source))))
      }
      const open = () => openBugsAndUpdatesQuery<ReturnType<typeof reportCount>>(db, [id], { count: true })
      const headCounts = async (what: string, of: typeof open) => {
        const sev = (s: string) => count(`${what} ${s}`, of().eq('severity', s))
        const [critical, high, medium, low, unrated] = await Promise.all([
          sev('critical'),
          sev('high'),
          sev('medium'),
          sev('low'),
          count(`${what} unrated`, of().is('severity', null)),
        ])
        return { critical, high, medium, low, unrated } satisfies Record<SeverityKey, number>
      }
      return waitingBySeverity(...await Promise.all([
        headCounts('open', open),
        headCounts('open library updates', () => open().in('source', LIBRARY_UPDATE_SOURCES)),
      ]))
    })(),
  ))

  // ── Week, activity ──
  const weekP = whole(() => timed('week', settle(
    (async () => {
      // App sessions (_shared/app-sessions.ts): not bots, the same rows Signals, Judge and Overview count.
      const sessions = () => db.from('end_user_sessions').select('id', { count: 'exact', head: true }).eq('project_id', id).eq('is_bot', false)
      // Visits in [start, end) from the shared series rows (MB-089), else a head count; a missing
      // table (the SDK session tracker is optional) reads as null and hides the row.
      const sessionsIn = async (what: string, start: string, end?: string): Promise<number | null> => {
        const list = uncapped((await seriesP)[2])
        if (list) return list.filter((r) => inWindow(r.started_at, start, end)).length
        let q = sessions().gte('started_at', start)
        if (end !== undefined) q = q.lt('started_at', end)
        return count(what, q).catch(() => null)
      }
      // The sparkline beside each row: the same rows per UTC day (the shared series read above).
      // A failed or capped read only drops that row's sparkline, never the section.
      const [r0, r1, c0, c1, m0, m1, s0, s1] = await Promise.all([
        reportsIn('reports 7d', weekStart),
        reportsIn('reports prior 7d', priorStart, weekStart),
        reportsIn('critical 7d', weekStart, undefined, true),
        reportsIn('critical prior 7d', priorStart, weekStart, true),
        mergedIn('merged 7d', weekStart),
        mergedIn('merged prior 7d', priorStart, weekStart),
        // Visits are optional (the SDK session tracker); no table or no rows hides the row.
        sessionsIn('sessions 7d', weekStart),
        sessionsIn('sessions prior 7d', priorStart, weekStart),
      ])
      const [reportRows, mergedRows, sessionRows] = await seriesP
      const reportSeries = uncapped(reportRows)
      const mergedSeries = uncapped(mergedRows)
      const sessionSeries = uncapped(sessionRows)
      return buildWeek({
        reports: [r0, r1],
        critical: [c0, c1],
        merged: [m0, m1],
        sessions: s0 != null && s1 != null && s0 + s1 > 0 && !(await visitsOffP) ? [s0, s1] : null,
        daily: {
          reports: reportSeries ? dailyCounts(reportSeries.map((r) => r.created_at), priorStart) : null,
          critical: reportSeries ? dailyCounts(reportSeries.filter((r) => r.severity === 'critical').map((r) => r.created_at), priorStart) : null,
          merged: mergedSeries ? dailyCounts(mergedSeries.map((r) => r.merged_at), priorStart) : null,
          sessions: sessionSeries ? dailyCounts(sessionSeries.map((r) => r.started_at), priorStart) : null,
        },
        reportParts: reportSeries ? dailyOriginCounts(reportSeries.map((r) => ({ at: r.created_at, origin: reportOrigin(r, agentUserIds()) })), priorStart) : null,
      })
    })(),
  )))
  const activityP = whole(() => timed('activity', settle(
    (async () => {
      const [reportsToday, reportsWeek, mergedToday, mergedWeek, prsOpenedWeek, versionsWeek, deploy] = await Promise.all([
        reportsIn('reports today', todayStart),
        reportsIn('reports week', weekStart),
        mergedIn('merged today', todayStart),
        mergedIn('merged week', weekStart),
        // One per pull request: a combined fix's children share its PR (ADR 0111).
        count('prs week', mergedCount().not('pr_url', 'is', null).is('combined_into', null).gte('created_at', weekStart)),
        // A row is one deploy check, not one deploy: count the versions the checks saw.
        within(db.from('deploy_observations').select('observed_version').eq('project_id', id).eq('ok', true).not('observed_version', 'is', null).gte('observed_at', weekStart).limit(1000), 'versions week').then(({ data, error }) => {
          if (error) throw new Error(`versions week: ${error.message}`)
          return new Set(((data ?? []) as Array<{ observed_version: string }>).map((r) => r.observed_version)).size
        }),
        deployP,
      ])
      const newest = deploy.ok ? deploy.value[0] : undefined
      const last = newest ? { at: newest.observed_at, version: newest.observed_version } : null
      return buildActivity({ reportsToday, reportsWeek, mergedToday, mergedWeek, prsOpenedWeek, versionsWeek, lastDeploy: last })
    })(),
  )))

  // ── Sitemap ──
  const sitemapP = whole(() => timed('sitemap', settle(
    (async () => {
      const [views, bugs, sdkOrigins, keyRows, watchRow, sites, broken] = await Promise.all([
        rows<{ route: string }>('session_page_views', db.from('session_page_views').select('route').eq('project_id', id).gte('ts', weekStart).order('ts', { ascending: false }).limit(PAGE_VIEW_SAMPLE)),
        openBugsP.then((r) => {
          if (!r.ok) throw r.error
          return r.value
        }),
        // Where the SDK ran (preview deploys too). Optional: an older self-host without the table keeps every URL.
        rows<{ origin_sample: string | null }>('key origins', db.from('project_api_key_origins').select('origin_sample').eq('project_id', id).order('last_seen_at', { ascending: false }).limit(100)).catch(() => []),
        keysP,
        watchP,
        liveUrlP,
        brokenP,
      ])
      const addresses = appAddresses([
        watchRow.ok ? watchRow.value?.base_url : null,
        sites.ok ? sites.value[0]?.base_url : null,
        sites.ok ? sites.value[1]?.crawler_base_url : null,
        ...(keyRows.ok ? keyRows.value.map((k) => k.last_seen_origin) : []),
        ...sdkOrigins.map((o) => o.origin_sample),
      ])
      return buildSitemap({
        views: (await visitsOffP) ? [] : views.map((v) => v.route),
        viewsCapped: views.length >= PAGE_VIEW_SAMPLE,
        bugUrls: bugs.map((b) => b.url).filter((u): u is string => !!u),
        brokenUrls: broken.ok ? broken.value.map((b) => b.url) : [],
        addresses,
      })
    })(),
  )))

  // ── Access ──
  const accessP = timed('access', settle(
    (async () => {
      const roleTeamId = project.roleTeamId ?? project.organization_id
      const [orgMembers, projectMembers, observations, stamped, keys, repo] = await Promise.all([
        all && roleTeamId
          ? rows<{ user_id: string; role: string }>('organization_members', db.from('organization_members').select('user_id, role').eq('organization_id', roleTeamId).limit(200))
          : Promise.resolve([]),
        all
          ? rows<{ user_id: string; role: string }>('project_members', db.from('project_members').select('user_id, role').eq('project_id', id).limit(200))
          : Promise.resolve([]),
        fetchProjectSdkObservations(db, [id]),
        fetchLatestStampedSdkReports(db, [id]),
        keysP,
        repoP,
      ])
      // What each person may do here, by the rule the pages and the access check go by: a guest on a
      // team's app only reads, whatever role their app row stores (BL-403). A guest who looks sees the
      // people of the app, not the rest of its team.
      const orgRole = new Map(orgMembers.map((m) => [m.user_id, m.role]))
      const appRole = new Map(projectMembers.map((m) => [m.user_id, m.role]))
      const roles = new Map<string, string>()
      const team = project.organization_id ? orgRole.keys() : []
      // The menu names nobody: no person is looked up for it.
      for (const userId of !all ? [] : new Set([...(project.owner_id ? [project.owner_id] : []), ...team, ...appRole.keys()])) {
        const { my_role } = projectCapabilities({
          userId,
          ownerId: project.owner_id,
          organizationId: roleTeamId,
          orgRole: orgRole.get(userId) ?? null,
          projectRole: appRole.get(userId) ?? null,
        })
        if (my_role) roles.set(userId, my_role)
      }
      const order = ['owner', 'admin', 'member', 'viewer']
      const people = [...roles.entries()].sort((a, b) => order.indexOf(a[1]) - order.indexOf(b[1])).slice(0, MEMBER_LOOKUPS)
      const shown = await Promise.all(
        people.map(async ([userId, role]) => {
          const who = await within(deps.lookupUser(db, userId), 'member lookup', 4000).catch(() => ({ name: null, avatarUrl: null }))
          return { name: who.name, avatarUrl: who.avatarUrl, role }
        }),
      )
      const identity = resolveProjectSdkIdentity(observations[0], stamped[0])
      // Only this app's package: one package's history is tens of rows, far under any row cap.
      const catalog = identity.sdk_package
        ? await rows<SdkCatalogRow>('sdk_versions', db.from('sdk_versions').select('package, version, deprecated, created_at').eq('package', identity.sdk_package).limit(1000))
        : []
      // "Latest" as All apps and the projects list read it: the newest stable release (console review
      // 2026-12-18). Deprecated is the app's own version, as the catalog marks versions.
      const stable = identity.sdk_package ? latestStableSdk(catalog).get(identity.sdk_package) : undefined
      const latest = stable?.latest ?? null
      const status = resolveSdkFreshnessStatus({ sdkPackage: identity.sdk_package, sdkVersion: identity.sdk_version, catalogVersion: latest?.version ?? null, catalogDeprecated: isSdkVersionDeprecated(catalog, identity.sdk_package, identity.sdk_version) })
      const keyList: Array<{ label: string; kind: KeyKind; lastUsedAt: string | null; createdAt: string }> = keys.ok
        ? keys.value
            .filter((k) => k.is_active)
            .map((k) => ({ label: k.label ?? 'Unnamed key', kind: keyKind(k.scopes), lastUsedAt: k.last_seen_at, createdAt: k.created_at }))
            .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
        : []
      return {
        projectId: id,
        createdAt: project.created_at,
        repo: repo.ok && repo.value ? { url: repo.value.repo_url, branch: repo.value.default_branch ?? null } : null,
        members: { total: roles.size, people: shown },
        sdk: { package: identity.sdk_package, version: identity.sdk_version, latest: latest?.version ?? null, status, fresh: !!stable && !!identity.sdk_version && freshlyBehind(stable, identity.sdk_version, now.getTime()) },
        keys: keyList.slice(0, 6),
        keysTotal: keyList.length,
        keysReadable: keys.ok,
      }
    })(),
  ))

  // The stored screenshot for the app card, signed as soon as its row is read.
  const thumbnailP = timed('thumbnail', (async (): Promise<{ url: string; capturedAt: string | null; pageUrl: string | null } | null> => {
    const thumb = await thumbP
    if (!thumb.ok || !thumb.value?.storage_path) return null
    const { data } = await within(db.storage.from(THUMBNAIL_BUCKET).createSignedUrl(thumb.value.storage_path, THUMBNAIL_URL_TTL_SEC), 'thumbnail url')
    return data?.signedUrl ? { url: toPublicSupabaseUrl(data.signedUrl), capturedAt: thumb.value.captured_at, pageUrl: thumb.value.page_url } : null
  })().catch(() => null))

  const [keys, watch, liveUrls, repo, pipeline, deploy, thumb, firecrawl, health, setupRun, waiting, week, activity, sitemap, access, workers, thumbnail, healthRead, fixQueue, versionReport, lessonsWaiting, approvalsWaiting, cleanupWaiting, placementWaiting, fixing] =
    await Promise.all([
      keysP, watchP, liveUrlP, repoP, pipelineP, deployP, thumbP, firecrawlP, healthSignalsP, setupRunP,
      waitingP, weekP, activityP, sitemapP, accessP, workersP, thumbnailP, healthP, fixQueueP, versionReportP, lessonsWaitingP, approvalsWaitingP, cleanupWaitingP, placementWaitingP, fixingP,
    ])
  const setup = setupSignal({ run: setupRun })
  if (setup) health.push(setup)

  // ── Fix these first, then Needs you ──
  const checks = healthRead?.ok ? healthRead.value : null
  // Each stuck group a problem explains carries it (rootCause), so the cause shows once.
  const stages = pipeline.ok ? (checks ? tagRootCauses(pipeline.value.stages, problemsByProject(checks)) : pipeline.value.stages) : null
  const fixFirstItems = checks ? buildFixFirst(attachAffects(checks, (stages ?? []).flatMap((s) => s.groups))) : []
  const sdkFreshness = access.ok ? access.value.sdk : null
  const safetyStops = await safetyStopsP
  const fixerOnRequest = await fixerOnRequestP
  const judgeAgreement = await judgeAgreementP
  const providerKeys = await providerKeysP
  const needsYouItems = buildNeedsYou({
    projectId: id,
    health,
    // Bugs alone, as the list it opens: a library update is counted beside them.
    criticalWaiting: waiting.ok ? waiting.value.counts.critical - (waiting.value.updates?.critical ?? 0) : null,
    pipeline: stages,
    sdk: sdkFreshness,
    workers: workers.ok ? workers.value : null,
    providerKeys: providerKeys.ok ? providerKeys.value : null,
    fixFirst: fixFirstItems,
    fixQueue: fixQueue?.ok ? fixQueue.value : null,
    lessonsWaiting: lessonsWaiting?.ok ? lessonsWaiting.value : null,
    approvalsWaiting: approvalsWaiting?.ok ? approvalsWaiting.value : null,
    cleanupWaiting: cleanupWaiting?.ok ? cleanupWaiting.value : null,
    placementWaiting: placementWaiting?.ok ? placementWaiting.value : null,
    safetyStops: safetyStops.ok ? safetyStops.value : null,
    fixerOnRequest: fixerOnRequest.ok ? fixerOnRequest.value : undefined,
    noLiveSite: await noLiveSiteP,
    judgeAgreement: judgeAgreement.ok ? judgeAgreement.value : null,
  })
  // The live row names each key and its repair. The stored check would repeat it.
  const fixFirstShown = withoutLiveAutofixCause(fixFirstItems, needsYouItems)
  const fixFirst = healthRead && !healthRead.ok ? errorSection<typeof fixFirstItems>(healthRead.error) : okSection(fixFirstShown)
  const needsYou = okSection(needsYouItems)
  const factors = await factorsP
  const authenticator = factors?.ok ? authenticatorGate(factors.value) : null
  const ownerGates = authenticator ? [authenticator] : []
  // Reads Needs you could not use, so the console can say the list may be incomplete.
  const partial = [!pipeline.ok && 'pipeline', !waiting.ok && 'waiting', !workers.ok && 'workers', !providerKeys.ok && 'provider_keys', healthRead && !healthRead.ok && 'health', fixQueue && !fixQueue.ok && 'fixes', factors && !factors.ok && 'factors'].filter(Boolean) as string[]
  if (!all) {
    const shipped = await shippedP
    return {
      view: 'needs' as const,
      generatedAt: now.toISOString(),
      projectId: id,
      fixFirst,
      needsYou,
      ownerGates: actor ? ownerGates : null,
      partial,
      bugs: { waiting: waiting.ok ? waiting.value : null, fixing, shipped: shipped?.ok ? shipped.value : null },
    }
  }

  const origins = keys.ok ? keys.value.map((k) => k.last_seen_origin) : []
  const liveUrl = pickLiveUrl({
    watch: watch.ok ? watch.value?.base_url ?? null : null,
    audit: liveUrls.ok ? liveUrls.value[0]?.base_url ?? null : null,
    crawler: liveUrls.ok ? liveUrls.value[1]?.crawler_base_url ?? null : null,
    origins,
  })

  // ── App card ──
  const ownKey = firecrawl.ok && firecrawl.value?.source === 'byok'
  const thumbnailState = {
    // The table is created by this feature's migration; before it lands the card falls back to the icon.
    available: thumb.ok,
    canRefresh: thumb.ok && ownKey && !!liveUrl,
    reason: !thumb.ok
      ? 'Screenshots are not set up on this server yet.'
      : !liveUrl && (await noLiveSiteP)
        ? 'No live site, so no screenshot.'
        : !liveUrl
        ? 'Add your live site address to take a screenshot.'
        : !ownKey
          ? 'Add a Firecrawl key in Settings to take a screenshot.'
          : null,
    lastError: thumb.ok ? thumb.value?.last_error ?? null : null,
    lastAttemptAt: thumb.ok ? thumb.value?.last_attempt_at ?? null : null,
  }
  if (
    thumb.ok &&
    firecrawl.ok &&
    firecrawl.value &&
    liveUrl &&
    shouldAutoCapture({
      watchActive: watch.ok && watch.value?.status === 'active',
      ownKey,
      pageUrl: liveUrl,
      capturedAt: thumb.value?.captured_at ?? null,
      lastAttemptAt: thumb.value?.last_attempt_at ?? null,
      now,
    }) &&
    assertSafeOutboundUrl(liveUrl).ok &&
    // It spends the app's credits and is stored: someone who may change the app sets it off.
    !(userId && (await viewerOnly(db, userId, [id])))
  ) {
    const key = firecrawl.value.key
    // The key goes only to its own provider (the cloud, or the server saved with it).
    const provider = firecrawl.value.provider
    runInBackground(
      (async () => {
        if (await claimCapture(db, id, now, THUMBNAIL_AUTO_GAP_MS)) await deps.captureThumbnail(db, id, liveUrl, key, { provider })
      })(),
      'home-thumbnail-auto',
    )
  }
  const newestDeploy = deploy.ok ? deploy.value[0] : undefined
  const lastDeploy = newestDeploy ? { at: newestDeploy.observed_at, version: newestDeploy.observed_version, ok: newestDeploy.ok } : null
  // What is live: the newest production deploy that worked, by time (never the highest version: a sha
  // is not one). The app card and the Release line both say it; Releases' timeline uses the same rule.
  const live = deploy.ok ? liveDeployFrom(deploy.value) : null
  // What users' apps reported, labelled as such: never "the version", because it can be days old.
  const seenInApp = latestSeenVersion(null, versionReport.ok ? versionReport.value : [])
  // Kept for an older console: the highest version a deploy check or a report saw.
  const lastSeen = latestSeenVersion(lastDeploy, versionReport.ok ? versionReport.value : [])
  const app = okSection({
    name: project.name,
    slug: project.slug,
    iconUrl: project.icon_url,
    liveUrl,
    platforms: detectPlatforms({
      liveUrl,
      iconSource: project.icon_source,
      agents: keys.ok ? keys.value.map((k) => k.last_seen_user_agent) : [],
      origins,
    }) as Platform[],
    // An older console reads `version`: a deploy's own version when it has one, else what the app reported.
    version: live?.version ? { value: live.version, at: live.at } : lastSeen ? { value: lastSeen.version, at: lastSeen.at } : null,
    live,
    seenInApp,
    sdkOrigin: origins.find((o) => !!o) ?? null,
    repoUrl: repo.ok ? repo.value?.repo_url ?? null : null,
    thumbnail,
    thumbnailState,
  })

  // ── Release section ──
  let release: HomeSection<unknown>
  if (!pipeline.ok) release = errorSection(pipeline.error)
  else {
    const p = pipeline.value
    const trains = p.trains.flatMap((t) => t.trains.map((x) => ({ state: x.state, prNumber: x.prNumber, members: x.members, createdAt: x.createdAt, repo: t.repo })))
    const data = {
      stations: buildStations(p.stages, { noLiveSite: await noLiveSiteP }),
      train: currentTrain(trains),
      lastDeploy,
      lastSeen,
      live,
      seenInApp,
      waiting: waiting.ok ? waiting.value : null,
      waitingError: waiting.ok ? null : String(waiting.error instanceof Error ? waiting.error.message : waiting.error),
      fixing,
    }
    const hasAnything = data.stations.some((s) => s.count > 0) || !!data.train || !!lastDeploy || (waiting.ok && waiting.value.total > 0)
    release = hasAnything || (repo.ok && repo.value) ? okSection(data) : notConnected({ label: 'Connect GitHub', to: '/connect' }, data)
  }

  const sitemapSection = !sitemap.ok
    ? errorSection(sitemap.error)
    : sitemap.value.pages.length === 0
      ? notConnected({ label: liveUrl ? 'Turn on the live-site watch' : 'Install the SDK', to: liveUrl ? SITE_WATCH_CONNECT.to : sdkHref }, sitemap.value)
      : okSection(sitemap.value)

  return {
    generatedAt: now.toISOString(),
    projectId: id,
    app,
    health: okSection(health),
    fixFirst,
    needsYou,
    // Review r7 S5: the caller's own gates, shown above Needs you (owner-gates.ts); null for viewers.
    ownerGates: actor ? ownerGates : null,
    release,
    sitemap: sitemapSection,
    week: week.ok ? okSection(week.value) : errorSection(week.error),
    activity: activity.ok ? okSection(activity.value) : errorSection(activity.error),
    access: access.ok ? okSection(access.value) : errorSection(access.error),
    // A1-A3 for the app's account; null when the read failed or the app has no organization
    // (the console then shows no checklist rather than a wrong one).
    activation: (await activationP?.then((r) => {
      if (r.ok) return r.value
      hlog.warn('home: activation steps read failed', { projectId: id, err: String(r.error instanceof Error ? r.error.message : r.error) })
      return null
    })) ?? null,
    visitsOff: await visitsOffP,
    // ADR 0128: is the starting point on for this app, and the goal's steps (null when off, no goal
    // or a failed read: the console then keeps the A1-A3 rows).
    startingPoint: await startingPointP.then((r) => r.ok && r.value === true),
    firstSteps: (await firstStepsP?.then((r) => {
      if (r.ok) return r.value
      hlog.warn('home: first steps read failed', { projectId: id, goal, err: String(r.error instanceof Error ? r.error.message : r.error) })
      return null
    })) ?? null,
    partial,
  }
}

/** Every SDK check-in that has an origin came from a local address (J7's suggestion, never a decision). */
function looksLocalApp(origins: ReadonlyArray<string | null | undefined>): boolean {
  const seen = origins.filter((o): o is string => typeof o === 'string' && o.length > 0)
  return seen.length > 0 && seen.every((o) => isLocalDevUrl(o))
}

async function projectFor(c: Ctx, db: Db): Promise<{ project: ProjectRow; role: string } | { response: Response }> {
  const parsed = parseUuidParam(c)
  if (!parsed.ok) return { response: parsed.error }
  const access = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
  if (!access.allowed) return { response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404) }
  const read = (columns: string) => db.from('projects').select(columns).eq('id', parsed.value).maybeSingle()
  const columns = 'id, name, slug, created_at, organization_id, owner_id, icon_url, icon_source'
  let { data, error } = await read(`${columns}, no_live_site`)
  // A database before 20261207200000: the row without it, and Home reads the flag alone (undefined).
  const flagRead = !(error && /42703|PGRST204/.test((error as { code?: string }).code ?? ''))
  if (!flagRead) ({ data, error } = await read(columns))
  if (error) return { response: dbError(c, error) }
  if (!data) return { response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404) }
  const row = data as unknown as ProjectRow
  row.roleTeamId = row.organization_id
  // Someone not on the app's team sees the app, not its team (members, team settings; review r5).
  if (row.organization_id && !(await memberTeams(db, c.get('userId') as string)).has(row.organization_id)) row.organization_id = null
  return { project: { ...row, no_live_site: flagRead ? (row.no_live_site ?? null) : undefined }, role: access.role ?? 'viewer' }
}

export function registerProjectHomeRoutes(app: Hono<{ Variables: Variables }>, deps: ProjectHomeDeps = defaultProjectHomeDeps): void {
  app.get('/v1/admin/projects/:id/home', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const p = await projectFor(c, db)
    if ('response' in p) return p.response
    // The role is part of the key: a lowered role never sees the answer kept for the higher one.
    const memoKey = `${c.get('userId') as string}:${p.role}:${p.project.id}:${homeQuery(c.req.url)}`
    const kept = homeMemo.get(memoKey)
    if (kept) {
      c.header('Server-Timing', 'memo;dur=0')
      return c.json({ ok: true, data: kept.value })
    }
    const timings: Record<string, number> = {}
    const started = performance.now()
    const userId = c.get('userId') as string
    const data = c.req.query('view') === 'needs'
      ? await readHomeNeeds(db, p.project, deps, userId, timings, p.role)
      : await readProjectHome(db, p.project, deps, userId, timings, p.role, parseGoal(c.req.query('goal')))
    homeMemo.set(memoKey, data)
    const total = Math.round(performance.now() - started)
    // Which section held Home up: DevTools shows Server-Timing on the request.
    c.header('Server-Timing', [...Object.entries(timings).map(([name, ms]) => `${name};dur=${ms}`), `total;dur=${total}`].join(', '))
    if (total >= SLOW_HOME_MS) {
      const slowest = Object.entries(timings).sort((a, b) => b[1] - a[1])[0]
      hlog.warn('home: slow', { projectId: p.project.id, totalMs: total, slowest: slowest?.[0] ?? null, sections: timings })
    }
    return c.json({ ok: true, data })
  })

  // J7: the owner says this app has (or has not) a live site. Members who can change the app may.
  app.post('/v1/admin/projects/:id/home/live-site', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const p = await projectFor(c, db)
    if ('response' in p) return p.response
    if (p.role === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot change the app.' } }, 403)
    const body = (await c.req.json().catch(() => null)) as { noLiveSite?: unknown } | null
    if (typeof body?.noLiveSite !== 'boolean') return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'noLiveSite must be true or false.' } }, 400)
    const { error } = await db.from('projects').update({ no_live_site: body.noLiveSite }).eq('id', p.project.id)
    if (error) return dbError(c, error)
    await logAudit(db, p.project.id, c.get('userId') as string, 'settings.updated', 'project_live_site', p.project.id, { noLiveSite: body.noLiveSite }).catch(() => {})
    return c.json({ ok: true, data: { noLiveSite: body.noLiveSite } })
  })

  app.post('/v1/admin/projects/:id/home/thumbnail', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const p = await projectFor(c, db)
    if ('response' in p) return p.response
    if (p.role === 'viewer') return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot take a new screenshot.' } }, 403)
    const id = p.project.id
    // The live address Home's card shows, read the one way (live-url.ts, r8 walk #22).
    const [pageUrl, fc] = await Promise.all([readLiveUrl(db, id), deps.resolveFirecrawl(db, id).catch(() => null)])
    if (!pageUrl) return c.json({ ok: false, error: { code: 'NO_LIVE_URL', message: "Add your live site address first: your app's web address in Settings, the site watch or the site audit." } }, 409)
    if (!assertSafeOutboundUrl(pageUrl).ok) return c.json({ ok: false, error: { code: 'UNSAFE_URL', message: 'The live site address is not a public https address.' } }, 400)
    if (!fc || fc.source !== 'byok') {
      return c.json({ ok: false, error: { code: 'FIRECRAWL_KEY_REQUIRED', message: 'Add your own Firecrawl key in Settings → Web tools. Mushi Mushi never uses its own key for this.' } }, 409)
    }
    const now = deps.now()
    let claimed: boolean
    try {
      claimed = await claimCapture(db, id, now, THUMBNAIL_MANUAL_GAP_MS)
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) })
    }
    if (!claimed) {
      c.header('Retry-After', String(THUMBNAIL_MANUAL_GAP_MS / 1000))
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'A screenshot was taken in the last 10 minutes. Try again shortly.' } }, 429)
    }
    try {
      const path = await deps.captureThumbnail(db, id, pageUrl, fc.key, { provider: fc.provider })
      await logAudit(db, id, c.get('userId') as string, 'settings.updated', 'home_thumbnail', id, { pageUrl }).catch(() => {})
      const { data } = await db.storage.from(THUMBNAIL_BUCKET).createSignedUrl(path, THUMBNAIL_URL_TTL_SEC)
      return c.json({ ok: true, data: { url: toPublicSupabaseUrl(data?.signedUrl ?? null), capturedAt: now.toISOString(), pageUrl } })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      hlog.warn('thumbnail capture failed', { projectId: id, err: message.slice(0, 200) })
      return c.json({ ok: false, error: { code: 'CAPTURE_FAILED', message } }, 502)
    }
  })
}
