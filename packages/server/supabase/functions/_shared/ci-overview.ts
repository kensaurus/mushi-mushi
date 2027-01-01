/**
 * FILE: packages/server/supabase/functions/_shared/ci-overview.ts
 * PURPOSE: Build GET /v1/admin/ci/overview (Plan 022 Phase 4) from the
 *          stored CI data of the projects the caller can read: hosts →
 *          runners → repos → live jobs, stats and advice.
 *
 *   loadCiOverviewRows — the reads. One query per table, except ci_jobs:
 *                        each project's newest rows, then `steps` for the
 *                        rows kept (see readOverviewJobs)
 *   buildCiOverview    — pure: rows → CiOverview (ci-overview-types.ts)
 *
 * Jobs: every queued / running job in the window first, never cut off, then
 * the newest finished jobs, up to 200 in total. Stats read at most 1,000
 * finished jobs, newest first. The pass rate is passed ÷ jobs that finished
 * testing; a machine stop is not in it.
 */

import { cleanText } from './clean-text.ts'
import { adviseCi, percentile, slowSteps, STALE_HEARTBEAT_MS, type AdvisorJob } from './ci-advisor.ts'
import { repeatedFailureIds } from './ci-repeats.ts'
import { ciFailingNow } from './ci-failing-now.ts'
import { defaultBranches, testsLiveCode } from './ci-live-code.ts'
import { runnerBaseName, runnerKindOf, runnerNameMatches } from './ci-infra.ts'
import type { CiJobKind, CiOverview } from './ci-overview-types.ts'
import type { RepoPermissions } from './ci-collector.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc?: (fn: string, args: Record<string, unknown>) => any }

export const OVERVIEW_JOB_LIMIT = 200
/**
 * Finished jobs always sent, however many are queued (2026-11-07: with 214 queued or running, the
 * 200 limit left no room for finished jobs and the Now view said "Finished 3 in the last 2 hours").
 */
export const OVERVIEW_FINISHED_MIN = 100
/** Job types in stats.byJob, slowest (p90) first. */
export const OVERVIEW_JOB_TYPES = 60
/** Newest test-machine stops sent on top of OVERVIEW_JOB_LIMIT, so the Machines list matches its count. */
export const OVERVIEW_INFRA_JOBS = 10
const FINISHED_READ_LIMIT = 1000
/** Projects whose job windows are read at once. Each read is one index range. */
const JOB_PROJECT_CONCURRENCY = 4
/** Primary-key lookups for `steps`. 100 uuids stay inside a PostgREST URL. */
const STEP_ID_CHUNK = 100

export interface JobRow {
  id: string
  project_id: string
  repo: string
  run_id: number
  run_attempt: number
  job_id: number
  workflow_name: string | null
  job_name: string
  head_branch: string | null
  /** What started the run: push, schedule, pull_request, dynamic (GitHub's update bot)… */
  event?: string | null
  pr_number: number | null
  status: string
  conclusion: string | null
  ci_kind: CiJobKind
  infra: boolean
  infra_detail: string | null
  /** Failed only because another job of its run did (ci_repeated_failures); set on read. */
  repeats?: boolean
  /** It tested a pull request or ran for the update bot, not the code people have (ci-live-code.ts); set on read. */
  not_live?: boolean
  /** One of the checks that fail on the app's default branch now, as Home counts them (ci-failing-now.ts); set on read. */
  fails_now?: boolean
  runner_name: string | null
  runner_kind: 'self_hosted' | 'github_hosted' | 'unknown'
  /** "GitHub Actions" for hosted runners; read to heal rows stored as unknown before 2026-10-22. */
  runner_group_name?: string | null
  runner_labels: string[] | null
  queue_seconds: number | null
  duration_seconds: number | null
  gh_created_at: string
  started_at: string | null
  completed_at: string | null
  html_url: string | null
  steps: Array<{ name: string; conclusion: string | null; seconds: number | null }> | null
}

export interface RunnerRow {
  project_id: string
  repo: string
  runner_name: string
  status: 'online' | 'offline' | 'unknown'
  busy: boolean | null
  labels: string[] | null
  kind: 'self_hosted' | 'github_hosted' | 'unknown'
  first_seen_at: string | null
  last_job_at: string | null
}

export interface HostRow {
  organization_id: string
  project_id: string | null
  host_id: string
  hostname: string
  platform: 'linux' | 'wsl2' | 'macos' | 'windows'
  cpu_count: number | null
  mem_total_mb: number | null
  last_heartbeat_at: string
  metrics: Record<string, unknown> | null
  runners: Array<Record<string, unknown>> | null
  mushi_version: string | null
}

export interface SampleRow {
  host_id: string
  runner_name: string
  repo: string
  run_id: number
  run_attempt: number
  phase: 'started' | 'completed'
  at: string
  mem_peak_mb: number | null
  mem_max_mb: number | null
  oom_kills: number | null
}

export interface OverviewRows {
  projects: Array<{ id: string; name: string | null; organization_id: string | null }>
  repoBindings: Array<{ project_id: string; repo: string }>
  unfinished: JobRow[]
  finished: JobRow[]
  runners: RunnerRow[]
  hosts: HostRow[]
  samples: SampleRow[]
  permissions: Record<string, RepoPermissions>
  /** When the jobs were last read from GitHub: the newer of the collector's run (one without an error) and the page's own live sync. */
  lastReadAt: string | null
  workflows: Array<{ projectId: string; repo: string; path: string; text: string }>
  /**
   * Jobs per UTC hour over the whole window, counted in the database (`ci_jobs_hourly`); null
   * when the function is unavailable, and the overview falls back to the capped job list.
   */
  hourCounts?: HourCount[] | null
}

/** One row of `ci_jobs_hourly`. */
export interface HourCount {
  hour: string
  jobs: number
  passed: number
  code_failures: number
  infra_failures: number
}

/** Everything the overview reads except `steps` (loaded later, by primary key). */
const NARROW_JOB_COLUMNS =
  'id, project_id, repo, run_id, run_attempt, job_id, workflow_name, job_name, head_branch, event, pr_number, status, conclusion, ci_kind, infra, infra_detail, runner_name, runner_kind, runner_group_name, runner_labels, queue_seconds, duration_seconds, gh_created_at, started_at, completed_at, html_url'

function throwIfReadFailed(what: string, error: { message?: string } | null | undefined): void {
  if (error) throw new Error(`${what} read failed: ${error.message ?? 'unknown error'}`)
}

/** Newest `limit` jobs by `gh_created_at`. `kept` is already in that order. */
function mergeNewest(kept: JobRow[], extra: JobRow[], limit: number): JobRow[] {
  if (extra.length === 0) return kept
  const merged = kept.concat(extra)
  merged.sort((a, b) => (a.gh_created_at < b.gh_created_at ? 1 : a.gh_created_at > b.gh_created_at ? -1 : 0))
  if (merged.length > limit) merged.length = limit
  return merged
}

/**
 * Newest unfinished and finished jobs in the window.
 *
 * `project_id IN (...) ORDER BY gh_created_at DESC` makes Postgres gather
 * every matching row — and detoast its `steps` jsonb — before LIMIT. That
 * statement hits the 8s timeout (`ci_jobs read failed: canceling statement
 * due to statement timeout`). One project at a time, with `project_id =`,
 * uses idx_ci_jobs_project_created and idx_ci_jobs_unfinished
 * (`WHERE status <> 'completed'`, so the unfinished read must stay
 * `neq`) and stops at FINISHED_READ_LIMIT. The global newest
 * FINISHED_READ_LIMIT is unchanged: any job in it is among its own
 * project's newest FINISHED_READ_LIMIT.
 */
async function readOverviewJobs(db: Db, projectIds: string[], fromIso: string): Promise<{ unfinished: JobRow[]; finished: JobRow[] }> {
  const ids = [...new Set(projectIds)]
  if (ids.length === 0) return { unfinished: [], finished: [] }

  const readProject = async (projectId: string, completed: boolean): Promise<JobRow[]> => {
    const q = db.from('ci_jobs').select(NARROW_JOB_COLUMNS).eq('project_id', projectId).gte('gh_created_at', fromIso)
    // `neq` matches the partial index predicate `status <> 'completed'`.
    if (completed) q.eq('status', 'completed')
    else q.neq('status', 'completed')
    const res = await q.order('gh_created_at', { ascending: false }).limit(FINISHED_READ_LIMIT)
    throwIfReadFailed('ci_jobs', res.error)
    return ((res.data ?? []) as JobRow[]).map((row) => ({ ...row, steps: null }))
  }

  let unfinished: JobRow[] = []
  let finished: JobRow[] = []
  for (let i = 0; i < ids.length; i += JOB_PROJECT_CONCURRENCY) {
    const parts = await Promise.all(ids.slice(i, i + JOB_PROJECT_CONCURRENCY).map(async (projectId) => {
      const [open, done] = await Promise.all([readProject(projectId, false), readProject(projectId, true)])
      return { open, done }
    }))
    for (const part of parts) {
      unfinished = mergeNewest(unfinished, part.open, FINISHED_READ_LIMIT)
      finished = mergeNewest(finished, part.done, FINISHED_READ_LIMIT)
    }
  }

  const byId = new Map([...unfinished, ...finished].map((job) => [job.id, job]))
  const stepIds = [...byId.keys()]
  for (let i = 0; i < stepIds.length; i += STEP_ID_CHUNK) {
    const res = await db.from('ci_jobs').select('id, steps').in('id', stepIds.slice(i, i + STEP_ID_CHUNK))
    throwIfReadFailed('ci_jobs', res.error)
    for (const row of (res.data ?? []) as Array<{ id: string; steps: JobRow['steps'] }>) {
      const job = byId.get(row.id)
      if (job) job.steps = row.steps ?? null
    }
  }
  return { unfinished, finished }
}

/**
 * The first step that failed, so the console can say what "tests failed" means
 * ("Dead code (production)", "Draft PRs run no CI") instead of only the job name
 * (2026-11-16). Null when no step failed or the steps were not read.
 */
export function firstFailedStep(steps: JobRow['steps']): string | null {
  for (const st of steps ?? []) if (st?.conclusion === 'failure' && typeof st.name === 'string' && st.name.trim()) return st.name.trim()
  return null
}

function repoOf(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** Every read the overview needs. A failed read throws: the route answers 500, never an empty CI view. */
export async function loadCiOverviewRows(db: Db, projectIds: string[], from: Date): Promise<OverviewRows> {
  const fromIso = from.toISOString()
  const check = <T>(res: { data: unknown; error: { message?: string } | null }, what: string): T[] => {
    throwIfReadFailed(what, res.error)
    return (res.data ?? []) as T[]
  }
  const [projectsRes, reposRes, runnersRes, stateRes, snapsRes, jobs, hourCounts, repeats] = await Promise.all([
    db.from('projects').select('id, name, organization_id').in('id', projectIds),
    db.from('project_repos').select('project_id, repo_url, default_branch').in('project_id', projectIds).order('is_primary', { ascending: false }).order('created_at', { ascending: true }),
    db.from('ci_runners').select('project_id, repo, runner_name, status, busy, labels, kind, first_seen_at, last_job_at').in('project_id', projectIds),
    db.from('ci_collector_state').select('project_id, permissions, last_live_sync_at, last_collected_at, last_error').in('project_id', projectIds),
    db.from('connector_snapshots').select('project_id, snapshot').in('project_id', projectIds).eq('kind', 'github').eq('is_current', true).eq('ok', true),
    readOverviewJobs(db, projectIds, fromIso),
    readHourCounts(db, projectIds, fromIso),
    repeatedFailureIds(db, projectIds, fromIso),
  ])
  const projects = check<OverviewRows['projects'][number]>(projectsRes, 'projects')
  const orgIds = [...new Set(projects.map((p) => p.organization_id).filter((x): x is string => !!x))]
  const [hostsRes, samplesRes] = orgIds.length
    ? await Promise.all([
        db.from('ci_runner_hosts').select('organization_id, project_id, host_id, hostname, platform, cpu_count, mem_total_mb, last_heartbeat_at, metrics, runners, mushi_version').in('organization_id', orgIds),
        db.from('ci_runner_job_samples').select('host_id, runner_name, repo, run_id, run_attempt, phase, at, mem_peak_mb, mem_max_mb, oom_kills').in('organization_id', orgIds).gte('at', fromIso).order('at', { ascending: false }).limit(FINISHED_READ_LIMIT),
      ])
    : [{ data: [], error: null }, { data: [], error: null }]

  const permissions: Record<string, RepoPermissions> = {}
  let lastReadAt: string | null = null
  for (const s of check<{ permissions: Record<string, RepoPermissions> | null; last_live_sync_at: string | null; last_collected_at: string | null; last_error: string | null }>(stateRes, 'ci_collector_state')) {
    Object.assign(permissions, s.permissions ?? {})
    // The collector stamps its run even when GitHub refused it: such a run read nothing new.
    for (const at of [s.last_live_sync_at, s.last_error ? null : s.last_collected_at]) if (at && (!lastReadAt || Date.parse(at) > Date.parse(lastReadAt))) lastReadAt = at
  }

  const workflows: OverviewRows['workflows'] = []
  // A missing GitHub connector snapshot only silences the workflow rules.
  for (const s of (snapsRes.error ? [] : (snapsRes.data ?? [])) as Array<{ project_id: string; snapshot: { facts?: { workflowFiles?: Record<string, string> }; resources?: Array<{ kind?: string; externalId?: string }> } | null }>) {
    const repo = s.snapshot?.resources?.find((r) => r.kind === 'repo')?.externalId ?? null
    if (!repo) continue
    for (const [path, text] of Object.entries(s.snapshot?.facts?.workflowFiles ?? {})) {
      if (typeof text === 'string') workflows.push({ projectId: s.project_id, repo, path, text })
    }
  }

  const { unfinished, finished } = jobs
  const branches = defaultBranches((reposRes.data ?? []) as Array<{ project_id: string; default_branch?: string | null }>)
  for (const j of finished) {
    if (repeats.has(j.id)) j.repeats = true
    if (!testsLiveCode(j, branches.get(j.project_id))) j.not_live = true
  }
  // Home reads the app's first repo; the same jobs are marked here, so its "3 code checks fail" opens three.
  const seen = new Set<string>()
  for (const r of (reposRes.data ?? []) as Array<{ project_id: string; repo_url: string; default_branch?: string | null }>) {
    if (seen.has(r.project_id)) continue
    seen.add(r.project_id)
    const repo = repoOf(r.repo_url)
    const onBranch = [...unfinished, ...finished].filter((j) => j.project_id === r.project_id && j.repo === repo && j.head_branch === (r.default_branch ?? 'main'))
    for (const j of ciFailingNow(onBranch, new Date()).failing) j.fails_now = true
  }
  const runners = check<RunnerRow>(runnersRes, 'ci_runners')
  healRunnerKinds([...unfinished, ...finished], runners)

  return {
    projects,
    repoBindings: check<{ project_id: string; repo_url: string }>(reposRes, 'project_repos')
      .map((r) => ({ project_id: r.project_id, repo: repoOf(r.repo_url) }))
      .filter((r): r is { project_id: string; repo: string } => !!r.repo),
    unfinished,
    finished,
    runners,
    hosts: check<HostRow>(hostsRes, 'ci_runner_hosts'),
    samples: check<SampleRow>(samplesRes, 'ci_runner_job_samples'),
    permissions,
    lastReadAt,
    workflows,
    hourCounts,
  }
}

/**
 * Jobs per UTC hour over the whole window (`ci_jobs_hourly`). The finished-job read stops at
 * FINISHED_READ_LIMIT, which a busy day fills in hours (1,005 jobs in 8 hours on 2026-11-17,
 * against 10,954 in the week), so the week's shape is counted in the database. A missing or
 * failing function only drops back to the capped list, whose gaps the console hatches.
 */
async function readHourCounts(db: Db, projectIds: string[], fromIso: string): Promise<HourCount[] | null> {
  if (typeof db.rpc !== 'function' || projectIds.length === 0) return null
  try {
    const res = await db.rpc('ci_jobs_hourly', { p_project_ids: projectIds, p_from: fromIso })
    if (res?.error) {
      console.warn('[ci-overview] ci_jobs_hourly failed; the week falls back to the capped job list', cleanText(res.error.message ?? res.error))
      return null
    }
    return ((res?.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      hour: String(r.hour),
      jobs: Number(r.jobs ?? 0),
      passed: Number(r.passed ?? 0),
      code_failures: Number(r.code_failures ?? 0),
      infra_failures: Number(r.infra_failures ?? 0),
    }))
  } catch (err) {
    console.warn('[ci-overview] ci_jobs_hourly threw; the week falls back to the capped job list', cleanText(err))
    return null
  }
}

/**
 * Rows stored before the runner-group rule (ci-infra.ts runnerKindOf, 2026-10-22)
 * say `unknown` for self-hosted jobs whose label is not `self-hosted`. Heal them
 * on read from the stored runner group, and give a runner the kind its jobs
 * have, so the CI view is right without rewriting stored rows.
 */
export function healRunnerKinds(jobs: JobRow[], runners: RunnerRow[]): void {
  const byRunner = new Map<string, JobRow['runner_kind']>()
  for (const j of jobs) {
    if (j.runner_kind === 'unknown') {
      j.runner_kind = runnerKindOf({ labels: j.runner_labels ?? [], runner_name: j.runner_name, runner_group_name: j.runner_group_name ?? null })
    }
    if (j.runner_name && j.runner_kind !== 'unknown') byRunner.set(`${j.repo}|${j.runner_name}`, j.runner_kind)
  }
  for (const r of runners) {
    if (r.kind === 'unknown') r.kind = byRunner.get(`${r.repo}|${r.runner_name}`) ?? 'unknown'
  }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const UNFINISHED_QUEUED = new Set(['queued', 'waiting', 'requested', 'pending'])
/**
 * Jobs that finished testing. A machine stop (`runner_lost`, `queue_expired`)
 * never ran the tests, and a cancel or skip did not finish them, so none of
 * those count as a pass or a fail.
 */
const FINISHED_TESTING = new Set<CiJobKind>(['passed', 'code_failure'])

/** A verdict of its own: a gate that failed only because another job of its run did says nothing new (BL-430). */
const counted = (j: Pick<JobRow, 'ci_kind' | 'repeats'>): boolean => FINISHED_TESTING.has(j.ci_kind) && !j.repeats
const codeFailed = (j: Pick<JobRow, 'ci_kind' | 'repeats'>): boolean => j.ci_kind === 'code_failure' && !j.repeats

/** Pass rate of jobs that finished testing. Null when none did. */
function passRate(jobs: readonly JobRow[]): number | null {
  const tested = jobs.filter(counted)
  if (tested.length === 0) return null
  return Math.round((tested.filter((j) => j.ci_kind === 'passed').length / tested.length) * 1000) / 1000
}

function nums(jobs: readonly JobRow[], key: 'queue_seconds' | 'duration_seconds'): number[] {
  return jobs.map((j) => j[key]).filter((x): x is number => typeof x === 'number')
}

function aggregatePermission(values: Array<'ok' | 'missing' | 'unknown' | undefined>): 'ok' | 'missing' | 'unknown' {
  if (values.includes('missing')) return 'missing'
  if (values.includes('ok')) return 'ok'
  return 'unknown'
}

const HOUR_MS = 3_600_000
/** At most this many hours in `stats.hourly` (a 31-day window). */
const HOURLY_MAX = 31 * 24

type HourlyPoint = CiOverview['stats']['hourly'][number]

/**
 * Jobs started per UTC hour over the window, oldest first, one entry per hour
 * (zeros included) so the console can draw a day × hour heatmap and a daily
 * pass rate in the viewer's own time zone. `coveredFrom` is the first hour the
 * read fully covers: when the finished-job read hit its limit, older hours are
 * incomplete and the console greys them instead of drawing them as quiet.
 */
export function hourlySeries(
  jobs: readonly Pick<JobRow, 'gh_created_at' | 'ci_kind' | 'infra' | 'status' | 'repeats'>[],
  from: Date,
  now: Date,
  coveredFrom: Date,
): { hourly: HourlyPoint[]; hourlyFrom: string } {
  const first = Math.max(Math.floor(from.getTime() / HOUR_MS), Math.floor(now.getTime() / HOUR_MS) - HOURLY_MAX + 1)
  const last = Math.floor(now.getTime() / HOUR_MS)
  const hourly: HourlyPoint[] = []
  for (let h = first; h <= last; h++) hourly.push({ at: new Date(h * HOUR_MS).toISOString(), jobs: 0, passed: 0, codeFailures: 0, infraFailures: 0 })
  for (const j of jobs) {
    const t = Date.parse(j.gh_created_at)
    if (!Number.isFinite(t)) continue
    const slot = hourly[Math.floor(t / HOUR_MS) - first]
    if (!slot) continue
    slot.jobs++
    if (j.ci_kind === 'passed') slot.passed++
    else if (codeFailed(j)) slot.codeFailures++
    if (j.infra && j.status === 'completed') slot.infraFailures++
  }
  const coveredHour = Math.max(first, Math.ceil(coveredFrom.getTime() / HOUR_MS))
  return { hourly, hourlyFrom: new Date(coveredHour * HOUR_MS).toISOString() }
}

/**
 * `hourlySeries` from database counts (`ci_jobs_hourly`): the whole window is covered, so
 * `hourlyFrom` is the window's first full hour. Also returns the window's true totals.
 */
export function hourlyFromCounts(
  counts: readonly HourCount[],
  from: Date,
  now: Date,
): { hourly: HourlyPoint[]; hourlyFrom: string; windowJobs: number; windowPassRate: number | null } {
  const first = Math.max(Math.floor(from.getTime() / HOUR_MS), Math.floor(now.getTime() / HOUR_MS) - HOURLY_MAX + 1)
  const last = Math.floor(now.getTime() / HOUR_MS)
  const hourly: HourlyPoint[] = []
  for (let h = first; h <= last; h++) hourly.push({ at: new Date(h * HOUR_MS).toISOString(), jobs: 0, passed: 0, codeFailures: 0, infraFailures: 0 })
  let jobs = 0
  let passed = 0
  let failed = 0
  for (const c of counts) {
    const t = Date.parse(c.hour)
    if (!Number.isFinite(t)) continue
    jobs += c.jobs
    passed += c.passed
    failed += c.code_failures
    const slot = hourly[Math.floor(t / HOUR_MS) - first]
    if (!slot) continue
    slot.jobs += c.jobs
    slot.passed += c.passed
    slot.codeFailures += c.code_failures
    slot.infraFailures += c.infra_failures
  }
  const coveredHour = Math.max(first, Math.ceil(from.getTime() / HOUR_MS))
  return {
    hourly,
    hourlyFrom: new Date(coveredHour * HOUR_MS).toISOString(),
    windowJobs: jobs,
    windowPassRate: passed + failed > 0 ? Math.round((passed / (passed + failed)) * 1000) / 1000 : null,
  }
}

export function buildCiOverview(rows: OverviewRows, opts: { now: Date; days: number; from: Date; refreshedAt: string | null }): CiOverview {
  const { now } = opts
  const nowMs = now.getTime()
  const all = [...rows.unfinished, ...rows.finished]
  const projectName = new Map(rows.projects.map((p) => [p.id, p.name ?? p.id.slice(0, 8)]))
  const scopedRepos = new Set([...rows.repoBindings.map((r) => r.repo), ...all.map((j) => j.repo), ...rows.runners.map((r) => r.repo)])
  const projectIds = new Set(rows.projects.map((p) => p.id))

  // Hosts and samples are read per organization, but a member of one project
  // must not see another project's repos or memory figures on a shared
  // machine. A host shows when it pushed with one of these projects' keys or
  // runs one of these repos; only the runner entries of these repos show
  // (an entry with no repo only when the host is this project's); samples
  // only for these repos. A runner name is not proof: names repeat.
  const hostInScope = (h: HostRow) => Boolean(h.project_id && projectIds.has(h.project_id))
  const runnerEntryInScope = (h: HostRow, r: Record<string, unknown>) => {
    const repo = str(r.repo)
    return repo ? scopedRepos.has(repo) : hostInScope(h)
  }
  const scopedSamples = rows.samples.filter((s) => scopedRepos.has(s.repo))

  const hosts = rows.hosts
    .filter((h) => hostInScope(h) || (h.runners ?? []).some((r) => {
      const repo = str(r.repo)
      return repo != null && scopedRepos.has(repo)
    }))
    .map((h) => ({ ...h, runners: (h.runners ?? []).filter((r) => runnerEntryInScope(h, r)) }))
    .map((h) => {
      const m = h.metrics ?? {}
      return {
        hostId: h.host_id,
        hostname: h.hostname,
        platform: h.platform,
        cpuCount: h.cpu_count,
        memTotalMb: h.mem_total_mb,
        lastHeartbeatAt: h.last_heartbeat_at,
        stale: nowMs - Date.parse(h.last_heartbeat_at) > STALE_HEARTBEAT_MS,
        mushiVersion: h.mushi_version,
        metrics: Object.fromEntries(
          ([['load1', 'load1'], ['memUsedMb', 'mem_used_mb'], ['swapUsedMb', 'swap_used_mb'], ['swapTotalMb', 'swap_total_mb'], ['diskFreeGb', 'disk_free_gb']] as const)
            .map(([to, fromKey]) => [to, num(m[fromKey])])
            .filter(([, v]) => v != null),
        ) as CiOverview['hosts'][number]['metrics'],
        runners: (h.runners ?? []).map((r) => ({
          name: String(r.name ?? ''),
          repo: str(r.repo),
          service: str(r.service),
          active: r.active === true,
          restarts: num(r.restarts),
          memCurrentMb: num(r.mem_current_mb),
          memMaxMb: num(r.mem_max_mb),
          oomKills: num(r.oom_kills),
        })),
      }
    })
  const hostOfRunner = (name: string, repo: string): string | null => {
    const exact = hosts.find((h) => h.runners.some((r) => runnerNameMatches(r.name, name) && (!r.repo || r.repo === repo)))
    return exact?.hostId ?? null
  }

  const dayAgo = nowMs - 24 * 60 * 60_000
  const weekAgo = nowMs - 7 * 24 * 60 * 60_000
  // One-job runners (`<label>-<stamp>[-<suffix>]`, runnerBaseName) fold into one runner per label.
  const grouped = new Map<string, typeof rows.runners>()
  for (const r of rows.runners) {
    const key = `${r.project_id}|${r.repo}|${runnerBaseName(r.runner_name)}`
    grouped.set(key, [...(grouped.get(key) ?? []), r])
  }
  const runners = [...grouped.values()].map((group) => {
    const r = group[0]
    const name = runnerBaseName(r.runner_name)
    const mine = all.filter((j) => j.repo === r.repo && j.project_id === r.project_id && j.runner_name != null && runnerBaseName(j.runner_name) === name)
    const status = group.some((g) => g.status === 'online') ? 'online' : group.some((g) => g.status === 'offline') ? 'offline' : r.status
    const lastJobAt = group.map((g) => g.last_job_at).filter((x): x is string => !!x).sort().at(-1) ?? null
    return {
      projectId: r.project_id,
      repo: r.repo,
      name,
      status,
      busy: group.some((g) => g.busy === true) ? true : group.every((g) => g.busy === false) ? false : null,
      labels: [...new Set(group.flatMap((g) => g.labels ?? []))],
      kind: r.kind,
      hostId: hostOfRunner(name, r.repo),
      lastJobAt,
      jobs24h: mine.filter((j) => Date.parse(j.gh_created_at) >= dayAgo).length,
      infraFailures7d: mine.filter((j) => j.infra && Date.parse(j.gh_created_at) >= weekAgo).length,
    }
  })

  const repoKeys = new Map<string, { projectId: string; repo: string }>()
  for (const b of rows.repoBindings) repoKeys.set(`${b.project_id}|${b.repo}`, { projectId: b.project_id, repo: b.repo })
  for (const j of all) repoKeys.set(`${j.project_id}|${j.repo}`, { projectId: j.project_id, repo: j.repo })
  const repos = [...repoKeys.values()].map(({ projectId, repo }) => {
    const jobs = all.filter((j) => j.project_id === projectId && j.repo === repo)
    return {
      projectId,
      projectName: projectName.get(projectId) ?? projectId.slice(0, 8),
      repo,
      queued: jobs.filter((j) => UNFINISHED_QUEUED.has(j.status)).length,
      running: jobs.filter((j) => j.status === 'in_progress').length,
      jobs7d: jobs.length,
      passRate: passRate(jobs),
      queueP95s: percentile(nums(jobs, 'queue_seconds'), 95),
      durationP50s: percentile(nums(jobs.filter((j) => j.status === 'completed'), 'duration_seconds'), 50),
    }
  })

  const peakOf = new Map<string, number>()
  for (const s of scopedSamples) {
    if (s.phase !== 'completed' || s.mem_peak_mb == null) continue
    peakOf.set(`${s.repo}|${s.run_id}|${s.run_attempt}|${s.runner_name}`, s.mem_peak_mb)
  }
  const newest = [...rows.unfinished, ...rows.finished.slice(0, Math.max(OVERVIEW_FINISHED_MIN, OVERVIEW_JOB_LIMIT - rows.unfinished.length))]
  // The newest test-machine stops always ride along (2026-11-07): the Machines tab badge counts
  // every stop in the window, but its list read only the newest 200 jobs, so it said "No test
  // machine stopped a job" under a badge of 121.
  const newestIds = new Set(newest.map((j) => j.id))
  const older = rows.finished.filter((j) => !newestIds.has(j.id))
  const shown = [...newest, ...older.filter((j) => j.infra).slice(0, OVERVIEW_INFRA_JOBS), ...older.filter((j) => j.fails_now)]
  const jobs = shown.map((j) => ({
    id: j.id,
    projectId: j.project_id,
    repo: j.repo,
    runId: Number(j.run_id),
    jobId: Number(j.job_id),
    workflowName: j.workflow_name,
    jobName: j.job_name,
    headBranch: j.head_branch,
    prNumber: j.pr_number,
    status: j.status,
    conclusion: j.conclusion,
    ciKind: j.ci_kind,
    infra: j.infra,
    infraDetail: j.infra_detail,
    runnerName: j.runner_name,
    runnerKind: j.runner_kind,
    labels: j.runner_labels ?? [],
    queueSeconds: j.queue_seconds,
    durationSeconds: j.duration_seconds,
    createdAt: j.gh_created_at,
    startedAt: j.started_at,
    completedAt: j.completed_at,
    htmlUrl: j.html_url,
    memPeakMb: j.runner_name ? peakOf.get(`${j.repo}|${j.run_id}|${j.run_attempt}|${j.runner_name}`) ?? null : null,
    failedStep: firstFailedStep(j.steps),
    ...(j.repeats ? { repeats: true as const } : {}),
    ...(j.not_live ? { notLive: true as const } : {}),
    ...(j.fails_now ? { failsNow: true as const } : {}),
  }))

  const finished = rows.finished
  // One row per runner, one-job runners folded into their base name.
  const byRunner = [...new Set(all.map((j) => j.runner_name).filter((x): x is string => !!x).map(runnerBaseName))].map((runner) => {
    const mine = all.filter((j) => j.runner_name != null && runnerBaseName(j.runner_name) === runner)
    return {
      runner,
      jobs: mine.length,
      busySeconds: nums(mine, 'duration_seconds').reduce((a, b) => a + b, 0),
      infraFailures: mine.filter((j) => j.infra).length,
      queueP95s: percentile(nums(mine, 'queue_seconds'), 95),
    }
  }).sort((a, b) => b.jobs - a.jobs)
  const wfKeys = new Map<string, { repo: string; workflow: string }>()
  for (const j of finished) wfKeys.set(`${j.repo}|${j.workflow_name ?? '(unnamed)'}`, { repo: j.repo, workflow: j.workflow_name ?? '(unnamed)' })
  const byWorkflow = [...wfKeys.values()].map(({ repo, workflow }) => {
    const mine = finished.filter((j) => j.repo === repo && (j.workflow_name ?? '(unnamed)') === workflow)
    const tested = mine.filter(counted)
    return {
      repo,
      workflow,
      jobs: mine.length,
      durationP50s: percentile(nums(mine, 'duration_seconds'), 50),
      durationP95s: percentile(nums(mine, 'duration_seconds'), 95),
      failRate: tested.length ? Math.round((tested.filter(codeFailed).length / tested.length) * 1000) / 1000 : null,
    }
  }).sort((a, b) => b.jobs - a.jobs)

  // Per job (repo + workflow + job name): run time, wait and failures, the way GitHub's Actions
  // performance metrics and Buildkite's insights break a pipeline down. Skipped runs are left out
  // (GitHub excludes them too); a run time needs a start, so only jobs a machine took count.
  const jobKeys = new Map<string, JobRow[]>()
  for (const j of finished) {
    if (j.ci_kind === 'skipped') continue
    const k = `${j.repo}|${j.workflow_name ?? '(unnamed)'}|${j.job_name}`
    const list = jobKeys.get(k)
    if (list) list.push(j)
    else jobKeys.set(k, [j])
  }
  const byJob = [...jobKeys.values()].map((mine) => {
    const tested = mine.filter(counted)
    const durations = nums(mine.filter((j) => j.started_at), 'duration_seconds')
    return {
      repo: mine[0].repo,
      workflow: mine[0].workflow_name ?? '(unnamed)',
      job: mine[0].job_name,
      runs: mine.length,
      durationP50s: percentile(durations, 50),
      durationP90s: percentile(durations, 90),
      durationMaxS: durations.length ? Math.max(...durations) : null,
      queueP50s: percentile(nums(mine, 'queue_seconds'), 50),
      codeFailures: mine.filter(codeFailed).length,
      infraFailures: mine.filter((j) => j.infra).length,
      failRate: tested.length ? Math.round((tested.filter(codeFailed).length / tested.length) * 1000) / 1000 : null,
      lastRunAt: mine.map((j) => j.completed_at ?? j.gh_created_at).sort().at(-1) ?? null,
    }
  }).sort((a, b) => (b.durationP90s ?? 0) - (a.durationP90s ?? 0)).slice(0, OVERVIEW_JOB_TYPES)

  const advisorJobs: AdvisorJob[] = all.map((j) => ({
    repo: j.repo,
    jobName: j.job_name,
    status: j.status,
    ciKind: j.ci_kind,
    infra: j.infra,
    runnerName: j.runner_name,
    runnerKind: j.runner_kind,
    labels: j.runner_labels ?? [],
    queueSeconds: j.queue_seconds,
    durationSeconds: j.duration_seconds,
    createdAt: j.gh_created_at,
    steps: j.steps ?? [],
  }))
  const watched: Record<string, string> = {}
  for (const r of rows.runners) {
    if (!r.first_seen_at) continue
    if (!watched[r.repo] || r.first_seen_at < watched[r.repo]) watched[r.repo] = r.first_seen_at
  }
  const advice = adviseCi({
    now,
    jobs: advisorJobs,
    runners: rows.runners.map((r) => ({ repo: r.repo, name: r.runner_name, kind: r.kind, labels: r.labels ?? [], firstSeenAt: r.first_seen_at })),
    hosts: hosts.map((h) => ({
      hostId: h.hostId,
      hostname: h.hostname,
      lastHeartbeatAt: h.lastHeartbeatAt,
      metrics: { swapUsedMb: h.metrics.swapUsedMb, swapTotalMb: h.metrics.swapTotalMb },
      runners: h.runners.map((r) => ({ name: r.name, memCurrentMb: r.memCurrentMb, memMaxMb: r.memMaxMb, oomKills: r.oomKills })),
    })),
    samples: scopedSamples
      .filter((s) => s.phase === 'completed')
      .map((s) => ({ hostId: s.host_id, runnerName: s.runner_name, repo: s.repo, at: s.at, memPeakMb: s.mem_peak_mb, memMaxMb: s.mem_max_mb, oomKills: s.oom_kills })),
    workflows: rows.workflows.map((w) => ({ projectId: w.projectId, repo: w.repo, path: w.path, text: w.text })),
    repoWatchedSince: watched,
  })

  const permissionValues = [...scopedRepos].map((r) => rows.permissions[r])
  return {
    generatedAt: now.toISOString(),
    refreshedAt: opts.refreshedAt,
    window: { days: opts.days, from: opts.from.toISOString() },
    permissions: {
      jobs: aggregatePermission(permissionValues.map((p) => p?.jobs)),
      runners: aggregatePermission(permissionValues.map((p) => p?.runners)),
      jobsMissingRepos: [...scopedRepos].filter((r) => rows.permissions[r]?.jobs === 'missing').sort(),
    },
    hosts,
    runners,
    repos,
    jobs,
    stats: {
      jobs: all.length,
      passRate: passRate(all),
      passed: all.filter((j) => j.ci_kind === 'passed').length,
      queueP50s: percentile(nums(all, 'queue_seconds'), 50),
      queueP95s: percentile(nums(all, 'queue_seconds'), 95),
      durationP50s: percentile(nums(finished, 'duration_seconds'), 50),
      durationP95s: percentile(nums(finished, 'duration_seconds'), 95),
      infraFailures: finished.filter((j) => j.infra).length,
      codeFailures: finished.filter(codeFailed).length,
      byRunner,
      byWorkflow,
      byJob,
      slowSteps: slowSteps(advisorJobs),
      ...(rows.hourCounts
        ? hourlyFromCounts(rows.hourCounts, opts.from, now)
        : hourlySeries(
            all,
            opts.from,
            now,
            // The finished read stops at FINISHED_READ_LIMIT: hours older than its oldest job are partial.
            rows.finished.length >= FINISHED_READ_LIMIT ? new Date(rows.finished[rows.finished.length - 1]!.gh_created_at) : opts.from,
          )),
    },
    advice,
  }
}
