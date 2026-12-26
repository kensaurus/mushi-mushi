/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-github.ts
 * PURPOSE: What the server itself reads about an upkeep job on GitHub (ADR 0161): the commit a run starts from,
 *          and the commit of a job with its limits.
 *
 * Three answers are kept apart. "none": the app has no GitHub connection, so only a machine can check. "unreadable":
 * it has one and GitHub did not answer now; nothing is decided. "ok": read. A bad minute at GitHub must never turn
 * a job the server can check into one that only a machine has checked.
 *
 * Only reads; the pull request at the end of a run is in upkeep-pull-request.ts. Never with the server's own GitHub
 * token: a project may name any repository.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isTestPath, norm, type PrFile } from './diff-analysis.ts'
import { GithubAppScopeError, githubJobScope } from './github-job-scope.ts'
import { parseGithubRepoUrl, resolveProjectGithubToken, type GithubRepoRef } from './github.ts'
import { githubJsonHeaders } from './github-pr-checks.ts'
import { fetchWithTimeout } from './http.ts'
import { checkUpkeepCommit, checkUpkeepDiff, type UpkeepItem, type UpkeepNumbers, type UpkeepProblem } from './upkeep.ts'

/** GitHub lists at most this many files of one commit on a page. */
const MAX_FILES = 300

type UpkeepRepo = { kind: 'none' } | { kind: 'unreadable'; why: string } | { kind: 'ok'; ref: GithubRepoRef; token: string }

const unreadable = (why: string) => ({ kind: 'unreadable' as const, why })

/** `upkeep` may also open the run's pull request; `read` may only read. */
export async function upkeepRepo(db: SupabaseClient, projectId: string, job: 'read' | 'upkeep' = 'read'): Promise<UpkeepRepo> {
  const { data, error } = await db.from('project_repos').select('repo_url, is_primary, github_app_installation_id').eq('project_id', projectId)
  if (error) return unreadable('the connected repository could not be read')
  const rows = (data ?? []) as Array<{ repo_url: string | null; is_primary: boolean | null; github_app_installation_id: unknown }>
  const row = rows.find((r) => r.is_primary) ?? rows[0]
  const ref = parseGithubRepoUrl(row?.repo_url ?? null)
  if (!row || !ref) return { kind: 'none' }
  const installation = Number(row.github_app_installation_id)
  try {
    const token = await resolveProjectGithubToken(db as never, projectId, installation > 0 ? installation : null, { allowEnvFallback: false, scope: githubJobScope(job, `${ref.owner}/${ref.repo}`) })
    if (token) return { kind: 'ok', ref, token }
  } catch (err) {
    // Names the right that the installation lacks: the person can add it.
    return unreadable(err instanceof GithubAppScopeError ? err.message : 'GitHub gave no access')
  }
  // A token that is stored but does not open is a fault, not "no connection".
  const { data: settings, error: settingsError } = await db.from('project_settings').select('github_installation_token_ref').eq('project_id', projectId).maybeSingle()
  const stored = (settings as { github_installation_token_ref?: string | null } | null)?.github_installation_token_ref
  return settingsError || stored ? unreadable('the stored GitHub access could not be opened') : { kind: 'none' }
}

export type OkRepo = Extract<UpkeepRepo, { kind: 'ok' }>

async function get(repo: OkRepo, path: string, accept?: string): Promise<{ status: number; res: Response | null }> {
  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(repo.ref.owner)}/${encodeURIComponent(repo.ref.repo)}${path}`
    const res = await fetchWithTimeout(url, { headers: { ...githubJsonHeaders(repo.token), ...(accept ? { Accept: accept } : {}) } }, 15_000)
    return { status: res.status, res }
  } catch {
    return { status: 0, res: null }
  }
}

const pathOf = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** A GET as JSON, or what GitHub said instead. `missing`: a 404. */
export async function githubJson<T>(repo: OkRepo, path: string, what: string): Promise<{ body: T } | { why: string; missing: boolean }> {
  const r = await get(repo, path)
  const body = r.status === 200 ? ((await r.res!.json().catch(() => null)) as T | null) : null
  return body ? { body } : { why: `GitHub answered ${r.status || 'nothing'} for ${what}`, missing: r.status === 404 }
}

export async function defaultBranch(repo: OkRepo): Promise<{ branch: string } | { why: string }> {
  const info = await githubJson<{ default_branch?: string }>(repo, '', 'the repository')
  if ('why' in info) return info
  return info.body.default_branch ? { branch: info.body.default_branch } : { why: 'GitHub named no default branch' }
}

/** The newest commit of the default branch. */
export async function upkeepStart(repo: OkRepo): Promise<{ sha: string } | { why: string }> {
  const main = await defaultBranch(repo)
  if ('why' in main) return main
  const { branch } = main
  const head = await branchCommit(repo, branch)
  return 'sha' in head && head.sha ? { sha: head.sha } : { why: `the branch ${branch} could not be read` }
}

/** The commit a branch of this repository points at; null when there is no such branch. */
export async function branchCommit(repo: OkRepo, branch: string): Promise<{ sha: string | null } | { why: string }> {
  const r = await githubJson<{ object?: { sha?: string } }>(repo, `/git/ref/heads/${pathOf(branch)}`, 'the branch')
  if ('why' in r) return r.missing ? { sha: null } : r
  return r.body.object?.sha ? { sha: r.body.object.sha } : { why: 'GitHub named no commit for the branch' }
}

type UpkeepRead =
  | { kind: 'read'; problems: UpkeepProblem[]; numbers: UpkeepNumbers; files: string[] }
  | { kind: 'not_pushed' }
  | { kind: 'unreadable'; why: string }

/**
 * The limits on a job's commit, from the commit itself. It has to be what the job's own branch points at: GitHub
 * also shows commits of forks under the address of this repository, and those were never pushed here.
 */
export async function readUpkeepCommit(repo: OkRepo, job: { item: UpkeepItem; start: string; branch: string }, commit: string): Promise<UpkeepRead> {
  const head = await branchCommit(repo, job.branch)
  if ('why' in head) return unreadable(head.why)
  if (head.sha !== commit) return { kind: 'not_pushed' }
  const r = await get(repo, `/commits/${commit}`)
  const body = r.status === 200 ? ((await r.res!.json().catch(() => null)) as { parents?: Array<{ sha?: string }>; files?: PrFile[] } | null) : null
  if (!body || !Array.isArray(body.parents) || !Array.isArray(body.files)) return unreadable(`GitHub answered ${r.status || 'nothing'} for the commit`)

  const files = body.files.map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? null, previous_filename: f.previous_filename ?? null }))
  const complete = files.length < MAX_FILES
  // What a test imported from the item decides which of its assertions may leave, as on the machine.
  const before = new Map<string, string>()
  const tests = job.item.kind === 'unused' && complete ? files.filter((f) => f.deletions > 0 && isTestPath(f.filename)) : []
  // More changed files than a job may have are refused anyway, so they need no reading.
  for (const f of tests.slice(0, 8)) {
    const text = await get(repo, `/contents/${pathOf(f.filename)}?ref=${job.start}`, 'application/vnd.github.raw+json')
    if (text.status === 404) continue
    if (text.status !== 200) return unreadable(`GitHub answered ${text.status || 'nothing'} for a changed test`)
    before.set(norm(f.filename), await text.res!.text())
  }
  const { problems, numbers } = checkUpkeepDiff(job.item, files, { complete, before })
  const parent = checkUpkeepCommit({ parents: body.parents.map((p) => p.sha ?? ''), expected: job.start })
  if (parent) problems.unshift(parent)
  return { kind: 'read', problems, numbers, files: files.map((f) => f.filename) }
}
