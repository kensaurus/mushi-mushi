/**
 * FILE: packages/server/supabase/functions/_shared/ci-failing-now.ts
 * PURPOSE: Which code checks fail on an app's default branch now: THE number of "3 code checks fail" on Home and in
 *          the menu (project-home.ts), on All apps (portfolio.ts), the jobs the CI page lists behind it
 *          (ci-overview.ts), and the CI card of "What it is built from" (recipe-compose.ts). One function, so they
 *          cannot disagree (ADR 0176).
 *
 *          The newest run counts, and so does each other workflow's newest run of the last 7 days: a nightly scan
 *          that failed is not healed by the next push of another workflow.
 */

import type { getServiceClient } from './db.ts'
import { testsLiveCode } from './ci-live-code.ts'
import { parseGithubRepoUrl } from './github.ts'
import { readAllPages } from './paged-read.ts'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const CI_FAIL: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

export interface CiRunJob {
  run_id: number
  run_attempt: number
  workflow_name?: string | null
  event?: string | null
  job_name: string
  conclusion: string | null
  /** The machine stopped (ADR 0033): not a failure of the code. */
  infra: boolean
  gh_created_at: string
}

/** The newest jobs of one repo's default branch, as `ciFailingNow` reads them. `repo` is "owner/name". */
export function branchJobsQuery(db: ReturnType<typeof getServiceClient>, projectId: string, repo: string, branch: string) {
  return db
    .from('ci_jobs')
    .select('run_id, run_attempt, workflow_name, event, job_name, status, conclusion, infra, gh_created_at, completed_at')
    .eq('project_id', projectId)
    .eq('repo', repo)
    .eq('head_branch', branch)
    .order('gh_created_at', { ascending: false })
    .limit(1000) // the most one request gives; a busy app has 750 a week
}

/** The latest attempt of each job in the newest run (a re-run replaces it). */
function newestRun<T extends CiRunJob>(rows: readonly T[]): T[] {
  const newest = Math.max(...rows.map((j) => j.run_id))
  const latest = new Map<string, T>()
  for (const j of rows) {
    if (j.run_id !== newest) continue
    const prev = latest.get(j.job_name)
    if (!prev || j.run_attempt > prev.run_attempt) latest.set(j.job_name, j)
  }
  return [...latest.values()]
}

/** `jobs`: one repo's jobs on its default branch, any order. `newest` is the run Home reads the other states from. */
export function ciFailingNow<T extends CiRunJob>(jobs: readonly T[], now?: Date): { newest: T[]; failing: T[]; stopped: T[] } {
  if (jobs.length === 0) return { newest: [], failing: [], stopped: [] }
  // GitHub's update bot runs on the branch too, and tests nothing of the app.
  const own = jobs.filter((j) => testsLiveCode(j))
  const newest = newestRun(own.length > 0 ? own : jobs)
  const failed = (rows: readonly T[]) => rows.filter((j) => j.conclusion && CI_FAIL.has(j.conclusion))
  const weekAgo = now ? now.getTime() - WEEK_MS : Infinity
  const others = own.filter((j) => j.workflow_name && j.workflow_name !== newest[0]?.workflow_name && Date.parse(j.gh_created_at) >= weekAgo)
  const red = failed(newest)
  for (const name of new Set(others.map((j) => j.workflow_name))) red.push(...failed(newestRun(others.filter((j) => j.workflow_name === name))).filter((j) => !j.infra))
  return { newest, failing: red.filter((j) => !j.infra), stopped: red.filter((j) => j.infra) }
}

type AppJob = CiRunJob & { project_id: string; repo: string; head_branch: string | null }
const APP_JOB = 'project_id, repo, head_branch, run_id, run_attempt, workflow_name, event, job_name, conclusion, infra, gh_created_at'

/**
 * `ciFailingNow` for many apps at once, as All apps counts them: how many checks fail per app; an app without a
 * failure is not in the map. Two reads for all apps together, never one per app: the failures of the last 7 days
 * (few), then every job of those workflows since the oldest of them, because a newer run of any result settles an
 * old failure. `repos`: each app's first row is the repo Home reads, so send them primary first, then oldest.
 *
 * The one gap: an app whose newest run of all is over 7 days old and failed. Home still shows it.
 */
export async function failingByApp(
  db: ReturnType<typeof getServiceClient>,
  repos: ReadonlyArray<{ project_id: string; repo_url: string; default_branch?: string | null }>,
  now: Date,
): Promise<{ failing: Map<string, number>; truncated: boolean }> {
  const home = new Map<string, { repo: string | null; branch: string }>()
  for (const r of repos) {
    if (home.has(r.project_id)) continue
    const ref = parseGithubRepoUrl(r.repo_url)
    home.set(r.project_id, { repo: ref && `${ref.owner}/${ref.repo}`, branch: r.default_branch ?? 'main' })
  }
  const branches = [...new Set([...home.values()].map((h) => h.branch))]
  const ofHome = (j: AppJob) => home.get(j.project_id)?.repo === j.repo && home.get(j.project_id)?.branch === j.head_branch
  const failing = new Map<string, number>()
  if (home.size === 0) return { failing, truncated: false }

  const weekAgo = new Date(now.getTime() - WEEK_MS).toISOString()
  const red = await readAllPages<AppJob>(
    (from, to, count) => db.from('ci_jobs').select(APP_JOB, { count }).in('project_id', [...home.keys()]).in('head_branch', branches).in('conclusion', [...CI_FAIL]).eq('infra', false).gte('gh_created_at', weekAgo).order('gh_created_at').order('id').range(from, to),
    { what: 'failed CI jobs', maxRows: 5000 },
  )
  const suspects = red.rows.filter((j) => ofHome(j) && testsLiveCode(j))
  if (suspects.length === 0) return { failing, truncated: red.truncated }
  const since = suspects[0]!.gh_created_at
  const workflows = [...new Set(suspects.flatMap((j) => j.workflow_name ?? []))]
  const after = await readAllPages<AppJob>(
    (from, to, count) => db.from('ci_jobs').select(APP_JOB, { count }).in('project_id', [...new Set(suspects.map((j) => j.project_id))]).in('head_branch', branches).in('workflow_name', workflows).gte('gh_created_at', since).order('gh_created_at', { ascending: false }).order('id').range(from, to),
    { what: 'CI jobs after a failure', maxRows: 10_000 },
  )
  for (const id of new Set(suspects.map((j) => j.project_id))) {
    const n = ciFailingNow(after.rows.filter((j) => j.project_id === id && ofHome(j)), now).failing.length
    if (n > 0) failing.set(id, n)
  }
  return { failing, truncated: red.truncated || after.truncated }
}
