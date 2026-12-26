/**
 * FILE: packages/server/supabase/functions/webhooks-github-indexer/repo-projects.ts
 * PURPOSE: The projects bound to the GitHub repository a webhook is about.
 *
 *          Every GitHub App installation shares one webhook secret, so a
 *          verified delivery proves it came from GitHub, not which tenant it
 *          belongs to. check_run, pull_request and push handlers used to find
 *          fix_attempts by branch name, commit SHA or head ref alone, so a
 *          same-named branch in another installed repo could update another
 *          project's attempt and emit fix_events under its project_id. Those
 *          lookups now stay inside the projects that bound
 *          `repository.full_name`, through any of the bindings the
 *          fix-worker reads: a project_repos row, or project_settings
 *          github_repo_url / codebase_repo_url, plus the organization
 *          default (organization_integration_settings.github_repo_url) that
 *          projects without their own repo inherit.
 *
 *          Pure apart from the injected client, so the vitest suite can run it.
 *
 * DEPENDENCIES:
 * - _shared/error-codes.ts — retryTransientRead (an outage of under a minute
 *   does not lose a delivery) and dbFailureMessage (keep a gateway HTML page
 *   out of the thrown message).
 */

import { TWO_MORE_TRIES_MS, dbFailureMessage, isWorthAnotherTry, retryTransientRead } from '../_shared/error-codes.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc?: (fn: string, args: Record<string, unknown>) => any }
type DbError = { message: string; code?: string | null }
type QueryResult = { data?: Array<Record<string, unknown>> | null; error: DbError | null; status?: number }

/**
 * A binding lookup failed. `dbError` keeps the PostgREST error, code included,
 * so the route can tell a pooler outage (503, logged as a warning) from a real
 * error (500, reported to Sentry).
 */
export class RepoLookupError extends Error {
  constructor(what: string, readonly dbError: DbError) {
    super(`${what}: ${dbFailureMessage(dbError)}`)
    this.name = 'RepoLookupError'
  }
}

const REPO_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i

/** True when `url` points at the GitHub repository `owner/repo` (case-insensitive). */
export function isRepoUrl(url: unknown, fullName: string): boolean {
  if (typeof url !== 'string') return false
  const m = REPO_URL_RE.exec(url.trim())
  return !!m && `${m[1]}/${m[2]}`.toLowerCase() === fullName.toLowerCase()
}

function isStatementTimeout(err: DbError | null | undefined): boolean {
  return !!err && (err.code === '57014' || /statement timeout/i.test(err.message ?? ''))
}

/**
 * These tables hold a few rows each, so a statement timeout means the database
 * was stalled for the whole 8 s, not a slow query: it is tried once more
 * (MUSHI-MUSHI-SERVER-2X), and an outage twice more (MUSHI-9d390abc).
 */
const isWorthAnotherLookup = (err: DbError, tries: number) => isWorthAnotherTry(err) || (tries === 1 && isStatementTimeout(err))
const again = (run: () => PromiseLike<QueryResult>) => retryTransientRead(run, TWO_MORE_TRIES_MS, isWorthAnotherLookup)

/** Escape LIKE wildcards; repo names may contain `_`. */
export function likeLiteral(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/**
 * Project ids bound to `fullName` (`owner/repo`). Empty when the payload has
 * no repository or no project bound it. Throws on a read error so the
 * delivery fails and GitHub redelivers it. `foreign` are the apps that bound
 * this name to another repository (repo-identity.ts); they never match, and
 * an organization default of theirs under this name does not either.
 */
export async function projectIdsForRepo(db: Db, fullName: string | null | undefined, foreign: ReadonlySet<string> = new Set()): Promise<string[]> {
  if (!fullName || !fullName.includes('/')) return []
  const pattern = `%github.com/${likeLiteral(fullName)}%`
  const viaRpc = await candidatesViaRpc(db, pattern)
  if (viaRpc) {
    const ids = new Set<string>()
    const orgIds = new Set<string>()
    for (const row of viaRpc) {
      if (!isRepoUrl(row.url, fullName)) continue
      if (typeof row.project_id === 'string') ids.add(row.project_id)
      if (typeof row.organization_id === 'string') orgIds.add(row.organization_id)
    }
    return withOrgProjects(db, ids, orgIds, foreign)
  }
  const sources: Array<{ table: string; column: string }> = [
    { table: 'project_repos', column: 'repo_url' },
    { table: 'project_settings', column: 'github_repo_url' },
    { table: 'project_settings', column: 'codebase_repo_url' },
    { table: 'organization_integration_settings', column: 'github_repo_url' },
  ]
  const results = await Promise.all(sources.map(({ table, column }) => {
    const key = table === 'organization_integration_settings' ? 'organization_id' : 'project_id'
    return again(() => db.from(table).select(`${key}, ${column}`).ilike(column, pattern))
  }))
  const ids = new Set<string>()
  const orgIds = new Set<string>()
  results.forEach((res: QueryResult, i) => {
    const { table, column } = sources[i]
    if (res.error) {
      throw new RepoLookupError(`${table}.${column} lookup failed`, res.error)
    }
    for (const row of res.data ?? []) {
      if (!isRepoUrl(row[column], fullName)) continue
      if (typeof row.project_id === 'string') ids.add(row.project_id)
      if (typeof row.organization_id === 'string') orgIds.add(row.organization_id)
    }
  })
  return withOrgProjects(db, ids, orgIds, foreign)
}

/**
 * Add the projects of each organization whose default is this repository. A
 * project with a repository of its own does not inherit the default, so the
 * default's CI runs and pushes are not its business.
 */
async function withOrgProjects(db: Db, ids: Set<string>, orgIds: Set<string>, foreign: ReadonlySet<string>): Promise<string[]> {
  for (const id of foreign) ids.delete(id)
  if (orgIds.size === 0) return [...ids]
  const read = async (what: string, query: () => PromiseLike<QueryResult>): Promise<Array<Record<string, unknown>>> => {
    const res = await again(query)
    if (res.error) throw new RepoLookupError(`${what} lookup failed`, res.error)
    return res.data ?? []
  }
  if (foreign.size > 0) {
    for (const row of await read('projects', () => db.from('projects').select('organization_id').in('id', [...foreign]))) orgIds.delete(String(row.organization_id))
    if (orgIds.size === 0) return [...ids]
  }
  const inherit = new Set<string>()
  for (const row of await read('projects', () => db.from('projects').select('id').in('organization_id', [...orgIds]))) {
    if (typeof row.id === 'string' && !ids.has(row.id)) inherit.add(row.id)
  }
  if (inherit.size === 0) return [...ids]
  const [repos, settings] = await Promise.all([
    read('project_repos', () => db.from('project_repos').select('project_id, repo_url').in('project_id', [...inherit])),
    read('project_settings', () => db.from('project_settings').select('project_id, github_repo_url, codebase_repo_url').in('project_id', [...inherit])),
  ])
  const named = (v: unknown) => typeof v === 'string' && v.trim() !== ''
  for (const row of [...repos, ...settings]) {
    if (named(row.repo_url) || named(row.github_repo_url) || named(row.codebase_repo_url)) inherit.delete(String(row.project_id))
  }
  return [...ids, ...inherit]
}

type CandidateRow = { source?: string; project_id?: unknown; organization_id?: unknown; url?: unknown }

/**
 * The four binding lookups in one call (`repo_binding_candidates`, migration
 * 20261129050307): same rows, same ILIKE pattern, ~3 fewer PostgREST calls a
 * delivery. Null when the function is missing (PGRST202) or the client has no
 * rpc, so the caller runs the four reads. A read error gets the same two
 * more tries, then throws.
 */
async function candidatesViaRpc(db: Db, pattern: string): Promise<CandidateRow[] | null> {
  if (typeof db.rpc !== 'function') return null
  const res = await again(() => db.rpc!('repo_binding_candidates', { p_pattern: pattern }))
  if (res.error?.code === 'PGRST202') return null
  if (res.error) throw new RepoLookupError('repository bindings lookup failed', res.error)
  return (res.data ?? []) as CandidateRow[]
}
