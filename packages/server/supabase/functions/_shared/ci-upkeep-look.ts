/**
 * FILE: packages/server/supabase/functions/_shared/ci-upkeep-look.ts
 * PURPOSE: Upkeep looks at the CI of an app by itself, once a day (ADR 0162). It runs in the CI collector's cron, one
 *          app per tick, and only where a person switched it on. A person can also start one look with "Check now"
 *          (api/routes/ci-upkeep.ts), with or without the daily one. It reads the stored jobs, the workflow files and
 *          the required checks, and stores what the rules find as a list on the gate `ci_upkeep`.
 *
 * It changes nothing in a repository and tells nobody: the list waits on the Upkeep page.
 *
 * A look that could not read everything is no look: it is stored as an error and tried again after an hour. What a
 * token may not read is something else. Then the rules that need it say so (`unjudged`), and the rest counts.
 */

import { boundRepos, keepOrigins, keepTrees } from './ci-collector.ts'
import { runFromFork, type GhRun } from './ci-jobs.ts'
import { githubIsBusy } from './github-required-checks.ts'
import { readWorkflow, type ReadWorkflow } from './ci-cost-rules.ts'
import { PAST_TIME_LIMIT } from './ci-infra.ts'
import { CI_RULE_ID } from './ci-upkeep-answers.ts'
import { CI_FIND, findCiWork, isOwnRun, poolOf, type CiFind, type CiFindJob, type CiUnjudged } from './ci-upkeep-rules.ts'
import { ciFindText } from './ci-upkeep-text.ts'
import { fetchWithTimeout } from './http.ts'
import { CI_UPKEEP_GATE } from './gate-ids.ts'
import { readAllPages } from './paged-read.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any }

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
export const CI_LOOK = {
  everyMs: DAY_MS,
  /** After a look that failed. */
  againMs: HOUR_MS,
  /** Repositories of one app. Each costs three GitHub calls, and all together at most `runCalls` more. */
  repos: 10,
  jobs: 40_000,
  /** Pages of 100 runs, in one look. What is left over comes with the next look. */
  runCalls: 20,
  /** Calls of this hour that stay for fixes and checks, as for the code index (GITHUB_CALLS_KEPT). */
  callsKept: 2_000,
  finds: 200,
  listsKept: 5,
  /** A look that failed, or that never ended. */
  failedKeptMs: 7 * DAY_MS,
  /** One that runs longer never ended: no edge function call lives past 400 s. */
  stuckMs: 7 * 60_000,
  /** Between the end of a look and the next one that a person starts. */
  restMs: 2 * 60_000,
} as const

export interface CiLookDeps {
  /** Null: there is none. Throws when GitHub could not answer just now. */
  resolveToken: (db: Db, projectId: string, installationId: number | null) => Promise<string | null>
  /** Null: this token may not read them. Throws when GitHub could not answer just now. */
  requiredChecks: (token: string, repo: string, branch: string) => Promise<string[] | null>
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}

/** A find as it is stored and shown. */
export interface StoredCiFind extends CiFind {
  repo: string
}
export interface CiLookSummary {
  /** Days of jobs there were, at most the window of the rules. */
  days: number
  /** Jobs that count: those of the repository's own runs. */
  jobs: number
  /** Jobs of pull requests whose branch is not in the repository, or where that is not known. */
  jobsLeftOut?: number
  /** Only while GitHub was not asked about all runs yet: how many were, of the runs with stored jobs. */
  runs?: { checked: number; of: number }
  repos: Array<{ repo: string; workflowFiles: number | null; requiredChecks: boolean }>
  /** Repositories over the limit of one look. */
  reposLeftOut: number
  unjudged: Array<CiUnjudged & { repo: string }>
  /** More jobs than one look reads, so nothing was judged. */
  tooManyJobs?: boolean
}

export interface CiLookResult {
  projectId: string
  finds: number
  error: string | null
}

/** Why a look does not count, as the console says it: the words of the error itself stay in the logs. */
export type CiLookWhy = 'github' | 'mushi' | 'never_ended'

/** Something that may work an hour later. */
class LookFailed extends Error {
  constructor(message: string, readonly why: CiLookWhy = 'github') {
    super(message)
  }
}

/** `ask`, whose failure is one of GitHub. */
async function ofGithub<T>(what: string, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask()
  } catch (err) {
    throw err instanceof LookFailed ? err : new LookFailed(`${what}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function must<T>(r: { data: unknown; error: { message?: string } | null }, what: string): T {
  if (r.error) throw new LookFailed(`${what}: ${r.error.message ?? 'database error'}`, 'mushi')
  return r.data as T
}

/** The apps that wait for their daily look, the next one first. Whoever was never looked at, or longest ago, goes first:
 *  with more apps than a day has turns, each still gets one. */
export async function dueApps(db: Db, now: Date): Promise<string[]> {
  const on = await readAllPages<{ project_id: string }>(
    (lo, hi, count) => db.from('project_settings').select('project_id', { count }).eq('ci_upkeep_enabled', true).order('project_id', { ascending: true }).range(lo, hi),
    { what: 'apps with CI upkeep', maxRows: 50_000 },
  )
  if (on.rows.length === 0) return []
  // The newest first: if there were more than this, the apps that are missing are those that waited longest.
  const looks = await readAllPages<{ project_id: string; status: string; started_at: string }>(
    (lo, hi, count) => db.from('gate_runs').select('project_id, status, started_at', { count }).eq('gate', CI_UPKEEP_GATE).order('started_at', { ascending: false }).order('id', { ascending: true }).range(lo, hi),
    { what: 'looks', maxRows: 50_000 },
  )
  const tried = new Map<string, number>()
  const done = new Set<string>()
  for (const r of looks.rows) {
    const at = Date.parse(r.started_at)
    if (r.status === 'pass' && at > now.getTime() - CI_LOOK.everyMs) done.add(r.project_id)
    tried.set(r.project_id, Math.max(tried.get(r.project_id) ?? 0, at))
  }
  return on.rows
    .map((r) => r.project_id)
    .filter((id) => !done.has(id) && (tried.get(id) ?? 0) <= now.getTime() - CI_LOOK.againMs)
    .sort((a, b) => (tried.get(a) ?? 0) - (tried.get(b) ?? 0))
}

const WORKFLOWS_QUERY =
  'query($owner: String!, $name: String!, $at: String!) { repository(owner: $owner, name: $name) { object(expression: $at) { ... on Tree { entries { name object { ... on Blob { text isTruncated } } } } } } }'

/** What GitHub's GraphQL says when this token may not see the repository. */
const MAY_NOT = new Set(['NOT_FOUND', 'FORBIDDEN', 'INSUFFICIENT_SCOPES'])

/** Every workflow file of a branch in one call. Null: this token may not read them. */
async function workflowFiles(deps: CiLookDeps, token: string, repo: string, branch: string): Promise<Array<{ path: string; text: string }> | null> {
  const [owner, name] = repo.split('/')
  const ask = deps.fetchImpl ?? ((url: string, init: RequestInit) => fetchWithTimeout(url, init, 15_000))
  const res = await ofGithub('workflow files', () => ask('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'mushi-mushi-ci' },
    body: JSON.stringify({ query: WORKFLOWS_QUERY, variables: { owner, name, at: `${branch}:.github/workflows` } }),
  }))
  if (!res.ok) {
    if (await githubIsBusy(res)) throw new LookFailed(`workflow files: GitHub answered ${res.status}`)
    return null
  }
  type Entry = { name: string; object?: { text?: string | null; isTruncated?: boolean } | null }
  const body = (await res.json().catch(() => null)) as { data?: { repository?: { object?: { entries?: Entry[] } | null } | null }; errors?: Array<{ type?: string }> } | null
  if (body?.errors?.some((e) => e.type === 'RATE_LIMITED')) throw new LookFailed('workflow files: GitHub has no calls left for this hour')
  if (!body?.data?.repository) {
    if (body?.errors?.some((e) => MAY_NOT.has(e.type ?? ''))) return null
    throw new LookFailed('workflow files: GitHub gave no answer')
  }
  return (body.data.repository.object?.entries ?? [])
    .filter((e) => /\.ya?ml$/.test(e.name) && typeof e.object?.text === 'string' && !e.object.isTruncated)
    .map((e) => ({ path: `.github/workflows/${e.name}`, text: e.object!.text! }))
}

/** Which facts of a run a job row still lacks: where a pull request came from, and the files of its commit. */
const lacks = (r: JobRow, trees: ReadonlyMap<string, string>): boolean =>
  r.from_fork !== true && ((r.from_fork === null && !isOwnRun({ event: r.event, fromFork: null })) || ((r.event === 'push' || r.event === 'pull_request') && r.head_sha !== null && !trees.has(r.head_sha)))

/**
 * Asks GitHub for the runs of these jobs whose facts are not stored: from before Mushi stored them, or from ten minutes
 * with more runs than the collector lists. The newest first, and then back in time, because GitHub answers one search
 * with 1,000 runs at most: each call is a search of its own, up to the oldest run seen. An answer counts for the run it
 * names, so a run that no answer names stays not known. Writes the answers into the rows, the map and the tables.
 * Returns how many runs the next look still has to ask for.
 */
async function askForRuns(db: Db, deps: CiLookDeps, token: string, projectId: string, repo: string, rows: readonly JobRow[], trees: Map<string, string>, calls: { left: number }): Promise<number> {
  const ask = deps.fetchImpl ?? ((url: string, init: RequestInit) => fetchWithTimeout(url, init, 15_000))
  const wanted = new Map<number, number>()
  for (const r of rows) if (lacks(r, trees)) wanted.set(r.run_id, Math.max(wanted.get(r.run_id) ?? 0, Date.parse(r.gh_created_at)))
  let until = Math.ceil(Math.max(...wanted.values()) / 1000) * 1000
  while (wanted.size > 0 && calls.left > 0) {
    calls.left--
    const query = new URLSearchParams({ created: `<=${new Date(until).toISOString().slice(0, 19)}Z`, per_page: '100', exclude_pull_requests: 'true' })
    const res = await ofGithub('runs', () => ask(`https://api.github.com/repos/${repo}/actions/runs?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'mushi-mushi-ci' },
    }))
    if (!res.ok) {
      if (await githubIsBusy(res)) throw new LookFailed(`runs: GitHub answered ${res.status}`)
      return 0
    }
    const left = Number(res.headers.get('x-ratelimit-remaining') ?? Infinity)
    if (left < CI_LOOK.callsKept) calls.left = 0
    const { workflow_runs: runs = [], total_count: total = 0 } = (await ofGithub('runs', () => res.json())) as { workflow_runs?: GhRun[]; total_count?: number }
    const oldest = Math.min(...runs.map((r) => Date.parse(r.created_at ?? '')).filter(Number.isFinite))
    const got = new Map(runs.filter((r) => wanted.delete(r.id)).map((r) => [r.id, r]))
    if (got.size > 0) {
      const answers = [...got.values()]
      for (const spelled of new Set(rows.map((r) => r.repo))) await keepOrigins(db, { projectId, repo: spelled }, answers)
      for (const { sha, tree } of await keepTrees(db, { projectId, repo }, answers)) trees.set(sha, tree)
      for (const r of rows) {
        const run = got.get(r.run_id)
        if (run && r.from_fork === null) r.from_fork = runFromFork(run)
      }
    }
    if (runs.length === 0 || runs.length >= total) return 0
    // The runs of its oldest second come again, because some of them may be on the next page.
    const next = oldest < until ? oldest : until - 1000
    // A job starts after its run was made; one that was started again, up to a day after. A run that is still missing then
    // is not on GitHub any more, and it does not keep this look or the next from the older ones.
    for (const [id, at] of wanted) if (at > oldest + DAY_MS) wanted.delete(id)
    until = Math.min(next, Math.ceil(Math.max(...wanted.values()) / 1000) * 1000)
  }
  return wanted.size
}

interface JobRow {
  repo: string; run_id: number; run_attempt: number; workflow_name: string | null; job_name: string; event: string | null; from_fork: boolean | null; head_branch: string | null; head_sha: string | null
  conclusion: string | null; infra: boolean; infra_detail: string | null; gh_created_at: string; queue_seconds: number | null; duration_seconds: number | null; runner_kind: string | null; runner_labels: string[] | null
}
const JOB_COLUMNS = 'repo, run_id, run_attempt, workflow_name, job_name, event, from_fork, head_branch, head_sha, conclusion, infra, infra_detail, gh_created_at, queue_seconds, duration_seconds, runner_kind, runner_labels'

const jobOf = (r: JobRow): CiFindJob => ({
  repo: r.repo,
  runId: Number(r.run_id),
  runAttempt: r.run_attempt,
  workflow: r.workflow_name ?? '',
  job: r.job_name,
  event: r.event,
  fromFork: r.from_fork,
  branch: r.head_branch,
  sha: r.head_sha,
  conclusion: r.conclusion,
  infra: r.infra,
  atLimit: r.infra_detail === PAST_TIME_LIMIT,
  createdAt: Date.parse(r.gh_created_at),
  queueSeconds: r.queue_seconds,
  durationSeconds: r.duration_seconds,
  pool: poolOf(r.runner_kind, r.runner_labels ?? []),
})

async function judge(db: Db, deps: CiLookDeps, projectId: string, now: Date): Promise<{ finds: StoredCiFind[]; summary: CiLookSummary }> {
  const since = new Date(now.getTime() - CI_FIND.windowDays * DAY_MS).toISOString()
  const jobs = await readAllPages<JobRow>(
    (lo, hi, count) => db.from('ci_jobs').select(JOB_COLUMNS, { count }).eq('project_id', projectId).gt('gh_created_at', since).order('gh_created_at', { ascending: true }).order('id', { ascending: true }).range(lo, hi),
    { what: 'CI jobs', maxRows: CI_LOOK.jobs },
  )
  // Half of the jobs would give wrong hours. An hour later there are not fewer, so this look counts.
  if (jobs.truncated) return { finds: [], summary: { days: CI_FIND.windowDays, jobs: jobs.total ?? jobs.rows.length, repos: [], reposLeftOut: 0, unjudged: [], tooManyJobs: true } }
  const trees = await readAllPages<{ repo: string; sha: string; tree: string }>(
    (lo, hi, count) => db.from('ci_commit_trees').select('repo, sha, tree', { count }).eq('project_id', projectId).order('repo', { ascending: true }).order('sha', { ascending: true }).range(lo, hi),
    { what: 'commit trees', maxRows: CI_LOOK.jobs },
  )
  // The collector writes GitHub's spelling or the one in the settings: compare without case.
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const bound = await boundRepos(db, [projectId])
  const calls = { left: CI_LOOK.runCalls }
  const runs = { left: 0, of: 0 }
  const looked: Array<{ b: (typeof bound)[number]; token: string | null; rows: JobRow[]; trees: Map<string, string> }> = []
  for (const b of bound.slice(0, CI_LOOK.repos)) {
    const rows = jobs.rows.filter((j) => same(j.repo, b.repo))
    if (rows.length === 0) continue
    const token = await ofGithub('token', () => deps.resolveToken(db, projectId, b.installationId))
    const treeOf = new Map(trees.rows.filter((t) => same(t.repo, b.repo)).map((t) => [t.sha, t.tree]))
    runs.of += new Set(rows.map((r) => r.run_id)).size
    if (token) runs.left += await askForRuns(db, deps, token, projectId, b.repo, rows, treeOf, calls)
    looked.push({ b, token, rows, trees: treeOf })
  }
  const counts = (r: JobRow) => isOwnRun({ event: r.event, fromFork: r.from_fork })
  const counted = jobs.rows.filter(counts)
  const finds: StoredCiFind[] = []
  const summary: CiLookSummary = {
    days: Math.min(CI_FIND.windowDays, Math.ceil((now.getTime() - (Date.parse(counted[0]?.gh_created_at ?? '') || now.getTime())) / DAY_MS)),
    jobs: counted.length,
    ...(counted.length < jobs.rows.length ? { jobsLeftOut: jobs.rows.length - counted.length } : {}),
    ...(runs.left > 0 ? { runs: { checked: runs.of - runs.left, of: runs.of } } : {}),
    repos: [],
    reposLeftOut: Math.max(0, bound.length - CI_LOOK.repos),
    unjudged: [],
  }
  for (const { b, token, rows, trees: treeOf } of looked) {
    const own = rows.filter(counts).map(jobOf)
    if (own.length === 0) continue
    const branch = b.defaultBranch || 'main'
    const files = token ? await workflowFiles(deps, token, b.repo, branch) : null
    const requiredChecks = token ? await ofGithub('required checks', () => deps.requiredChecks(token, b.repo, branch)) : null
    const got = findCiWork({
      now: now.getTime(),
      defaultBranch: branch,
      jobs: own,
      workflows: (files ?? []).map((f) => readWorkflow({ repo: b.repo, ...f })).filter((w): w is ReadWorkflow => w !== null),
      requiredChecks,
      trees: treeOf,
      mainShas: own.filter((j) => j.event === 'push' && j.branch === branch && j.sha).map((j) => j.sha!),
    })
    finds.push(...got.finds.map((f) => ({ ...f, repo: b.repo })))
    summary.unjudged.push(...got.unjudged.map((u) => ({ ...u, repo: b.repo })))
    summary.repos.push({ repo: b.repo, workflowFiles: files?.length ?? null, requiredChecks: requiredChecks !== null })
  }
  finds.sort((x, y) => y.machineHoursWeek - x.machineHoursWeek || y.earlierHoursWeek - x.earlierHoursWeek)
  return { finds: finds.slice(0, CI_LOOK.finds), summary: { ...summary, unjudged: summary.unjudged.slice(0, 100) } }
}

/** The same job found by the same rule tomorrow has the same key, so an answer still counts. */
async function findKey(f: StoredCiFind): Promise<string> {
  const text = JSON.stringify([f.rule, f.repo.toLowerCase(), f.workflow, f.job, f.scheduled === true])
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function store(db: Db, projectId: string, runId: string, got: { finds: StoredCiFind[]; summary: CiLookSummary }): Promise<void> {
  const rows = await Promise.all(got.finds.map(async (find) => ({
    project_id: projectId,
    gate_run_id: runId,
    severity: 'info',
    rule_id: CI_RULE_ID[find.rule],
    // deno-lint-ignore no-control-regex
    message: ciFindText(find).title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 500),
    suggested_fix: { find },
    finding_key: await findKey(find),
  })))
  if (rows.length > 0) must(await db.from('gate_findings').insert(rows), 'finds')
  // It counts only now: half a list is never the newest one.
  must(await db.from('gate_runs').update({ status: 'pass', findings_count: rows.length, completed_at: new Date().toISOString(), summary: got.summary }).eq('id', runId).eq('status', 'running'), 'look')
  // The list is there. What goes wrong with the old ones is tried again tomorrow.
  const { data: old } = await db.from('gate_runs').select('id').eq('project_id', projectId).eq('gate', CI_UPKEEP_GATE).eq('status', 'pass').order('started_at', { ascending: false }).range(CI_LOOK.listsKept, CI_LOOK.listsKept + 50)
  if (old?.length) await db.from('gate_runs').delete().in('id', (old as Array<{ id: string }>).map((r) => r.id))
}

/** A look that has begun: its row is there, so the console can show it. */
export interface StartedLook {
  id: string
  projectId: string
  startedAt: string
}

/** Begins a look at one app. Null: another one is running. */
export async function startLook(db: Db, projectId: string, by: 'cron' | 'person', now: Date): Promise<StartedLook | null> {
  const looks = () => db.from('gate_runs').select('id').eq('project_id', projectId).eq('gate', CI_UPKEEP_GATE).eq('status', 'running')
  const stuckBefore = new Date(now.getTime() - CI_LOOK.stuckMs).toISOString()
  if (must<unknown[]>(await looks().gte('started_at', stuckBefore).limit(1), 'looks').length > 0) return null
  // Best effort, as every clean-up here: a look matters more than what is left of old ones.
  await db.from('gate_runs').delete().eq('project_id', projectId).eq('gate', CI_UPKEEP_GATE).in('status', ['error', 'running']).lt('started_at', new Date(now.getTime() - CI_LOOK.failedKeptMs).toISOString())
  const startedAt = now.toISOString()
  const run = must<{ id: string }>(
    await db.from('gate_runs').insert({ project_id: projectId, gate: CI_UPKEEP_GATE, status: 'running', triggered_by: by, started_at: startedAt, findings_count: 0, summary: {} }).select('id').single(),
    'look',
  )
  // Two at the same moment: the first one goes on. The other leaves no row, which would count as a try.
  const [first] = must<Array<{ id: string }>>(await looks().gte('started_at', stuckBefore).order('started_at', { ascending: true }).order('id', { ascending: true }).limit(1), 'looks')
  if (first && first.id !== run.id) {
    await db.from('gate_runs').delete().eq('id', run.id)
    return null
  }
  return { id: run.id, projectId, startedAt }
}

/** Does the look that began. Never throws: what went wrong is in its row, and in the answer. */
export async function finishLook(db: Db, deps: CiLookDeps, run: StartedLook, now: Date): Promise<CiLookResult> {
  const { projectId } = run
  try {
    const got = await judge(db, deps, projectId, now)
    await store(db, projectId, run.id, got)
    return { projectId, finds: got.finds.length, error: null }
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 300)
    const why: CiLookWhy = err instanceof LookFailed ? err.why : 'mushi'
    await db.from('gate_runs').update({ status: 'error', completed_at: new Date().toISOString(), summary: { error, why } }).eq('id', run.id).eq('status', 'running')
    return { projectId, finds: 0, error }
  }
}

/** The daily look at one app, if one is due. Null: nothing to do. */
export async function runCiLook(db: Db, deps: CiLookDeps, now: Date): Promise<CiLookResult | null> {
  const [projectId] = await dueApps(db, now)
  const run = projectId ? await startLook(db, projectId, 'cron', now) : null
  return run && await finishLook(db, deps, run, now)
}
