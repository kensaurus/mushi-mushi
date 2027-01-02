/**
 * FILE: packages/server/supabase/functions/_shared/ci-failing-now.ts
 * PURPOSE: Which code checks fail on an app's default branch now: THE number of "3 code checks fail" on Home and in
 *          the menu (project-home.ts), the jobs the CI page lists behind it (ci-overview.ts), and the CI card of
 *          "What it is built from" (recipe-compose.ts). One function, so they cannot disagree (ADR 0176).
 *
 *          The newest run counts, and so does each other workflow's newest run of the last 7 days: a nightly scan
 *          that failed is not healed by the next push of another workflow.
 */

import type { getServiceClient } from './db.ts'
import { testsLiveCode } from './ci-live-code.ts'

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
    .limit(500)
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
