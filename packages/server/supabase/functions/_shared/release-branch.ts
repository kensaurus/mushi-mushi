/**
 * FILE: packages/server/supabase/functions/_shared/release-branch.ts
 * PURPOSE: Does a CI run on this branch ship the app? A deploy that ran there can prove a fix live
 *          (fix-live.ts), and an update published from there can carry it to phones (fix-verifier).
 *
 * main and master always count. So does the repo's own default branch, whatever its name
 * (project_repos.default_branch, written from GitHub when the repo is connected): before
 * 24 Dec 2026 an app that ships from "trunk" never had a fix seen live.
 *
 * A default branch where work is gathered first (develop, staging, …) does not count: its deploys
 * go to a test environment in most repos, and "live" would then be told before users have the fix.
 * Such an app is seen through main or master, or through the deploy targets in its recipe.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { repoFullName } from './repo-target.ts'

const ALWAYS: ReadonlySet<string> = new Set(['main', 'master'])
const GATHERS_WORK: ReadonlySet<string> = new Set(['dev', 'develop', 'development', 'staging', 'stage', 'integration', 'qa', 'test', 'testing'])

/** Said on a CI page when markDefaultBranch could not read the repos. */
export const DEFAULT_BRANCH_UNREAD = "Your repos' default branches could not be read, so only main and master count as the main branch."

/** One ci_jobs row's branch; `on_default_branch` is set by markDefaultBranch. */
export interface BranchRow {
  head_branch: string | null
  on_default_branch?: boolean
}

export function shipsFrom(row: BranchRow): boolean {
  const name = (row.head_branch ?? '').toLowerCase()
  return ALWAYS.has(name) || (row.on_default_branch === true && !GATHERS_WORK.has(name))
}

/**
 * Is this the repo's main line? Unlike shipsFrom, a default branch where work is gathered counts too:
 * the CI pages ask which runs belong to the main branch, not which ones reach users.
 * SQL twin: ci_cost_facts (migration 20261225100000).
 */
export function onMainLine(row: BranchRow): boolean {
  return isMainOrMaster(row.head_branch) || row.on_default_branch === true
}

export function isMainOrMaster(branch: string | null): boolean {
  return ALWAYS.has((branch ?? '').toLowerCase())
}

/**
 * Marks the rows that ran on their own repo's default branch. Reads project_repos only when a row is
 * on another branch than main or master. After a failed read those rows stay unmarked, and `error` says so.
 */
export async function markDefaultBranch<T extends BranchRow & { project_id: string; repo?: string | null }>(
  db: SupabaseClient,
  rows: T[],
): Promise<{ rows: T[]; error: string | null }> {
  const open = rows.filter((r) => r.head_branch && !shipsFrom(r))
  if (open.length === 0) return { rows, error: null }
  const { data, error } = await db
    .from('project_repos')
    .select('project_id, repo_url, default_branch')
    .in('project_id', [...new Set(open.map((r) => r.project_id))])
  if (error) return { rows, error: error.message }
  const key = (projectId: string, repo: string | null | undefined, branch: string | null) => `${projectId} ${(repo ?? '').toLowerCase()} ${branch ?? ''}`
  const defaults = new Set(
    ((data ?? []) as Array<{ project_id: string; repo_url: string | null; default_branch: string | null }>)
      .filter((r) => r.default_branch)
      .map((r) => key(r.project_id, repoFullName(r.repo_url), r.default_branch)),
  )
  return { rows: rows.map((r) => (defaults.has(key(r.project_id, r.repo, r.head_branch)) ? { ...r, on_default_branch: true } : r)), error: null }
}
