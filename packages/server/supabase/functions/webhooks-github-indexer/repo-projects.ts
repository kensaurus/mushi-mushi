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
 * - _shared/error-codes.ts — isTransientDbConnectionError (which lookups are
 *   worth one retry) and dbDiagnosticMessage (keep a gateway HTML page out of
 *   the thrown message).
 */

import { dbDiagnosticMessage, isTransientDbConnectionError } from '../_shared/error-codes.ts'

// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any; rpc?: (fn: string, args: Record<string, unknown>) => any }
type DbError = { message: string; code?: string | null }
type QueryResult = { data?: Array<Record<string, unknown>> | null; error?: DbError | null }

/**
 * A binding lookup failed. `dbError` keeps the PostgREST error, code included,
 * so the route can tell a pooler outage (503, logged as a warning) from a real
 * error (500, reported to Sentry).
 */
export class RepoLookupError extends Error {
  constructor(message: string, readonly dbError: DbError) {
    super(message)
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
 * Worth one more attempt: a statement timeout (the database stalled for the
 * whole 8 s) or a transient connection failure — a pooler reset, or a gateway
 * that answered with an HTML error page instead of the row (MUSHI-9d390abc).
 */
function isWorthOneRetry(err: DbError | null | undefined): boolean {
  return isStatementTimeout(err) || isTransientDbConnectionError(err)
}

/** Escape LIKE wildcards; repo names may contain `_`. */
function likeLiteral(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/**
 * Project ids bound to `fullName` (`owner/repo`). Empty when the payload has
 * no repository or no project bound it. Throws on a read error so the
 * delivery fails and GitHub redelivers it.
 */
export async function projectIdsForRepo(db: Db, fullName: string | null | undefined): Promise<string[]> {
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
    return withOrgProjects(db, ids, orgIds)
  }
  const sources: Array<{ table: string; column: string }> = [
    { table: 'project_repos', column: 'repo_url' },
    { table: 'project_settings', column: 'github_repo_url' },
    { table: 'project_settings', column: 'codebase_repo_url' },
    { table: 'organization_integration_settings', column: 'github_repo_url' },
  ]
  const lookup = ({ table, column }: { table: string; column: string }): Promise<QueryResult> => {
    const key = table === 'organization_integration_settings' ? 'organization_id' : 'project_id'
    return db.from(table).select(`${key}, ${column}`).ilike(column, pattern)
  }
  const first: QueryResult[] = await Promise.all(sources.map(lookup))
  // These tables hold a few rows each, so a statement timeout here means the
  // database was stalled for the whole 8 s, not a slow query: try that lookup
  // once more before failing a delivery GitHub will not resend on its own
  // (MUSHI-MUSHI-SERVER-2X). A transient gateway or pooler failure gets the
  // same one retry (MUSHI-9d390abc).
  const results = await Promise.all(
    first.map((res, i) => (isWorthOneRetry(res.error) ? lookup(sources[i]) : res)),
  )
  const ids = new Set<string>()
  const orgIds = new Set<string>()
  results.forEach((res: QueryResult, i) => {
    const { table, column } = sources[i]
    if (res.error) {
      throw new RepoLookupError(
        `${table}.${column} lookup failed: ${dbDiagnosticMessage(res.error.message)}`,
        res.error,
      )
    }
    for (const row of res.data ?? []) {
      if (!isRepoUrl(row[column], fullName)) continue
      if (typeof row.project_id === 'string') ids.add(row.project_id)
      if (typeof row.organization_id === 'string') orgIds.add(row.organization_id)
    }
  })
  return withOrgProjects(db, ids, orgIds)
}

/**
 * Add the projects of each organization whose default is this repository. A
 * project with a repository of its own does not inherit the default, so the
 * default's CI runs and pushes are not its business.
 */
async function withOrgProjects(db: Db, ids: Set<string>, orgIds: Set<string>): Promise<string[]> {
  if (orgIds.size === 0) return [...ids]
  const read = async (what: string, query: Promise<QueryResult>): Promise<Array<Record<string, unknown>>> => {
    const res = await query
    if (res.error) throw new RepoLookupError(`${what} lookup failed: ${dbDiagnosticMessage(res.error.message)}`, res.error)
    return res.data ?? []
  }
  const inherit = new Set<string>()
  for (const row of await read('projects', db.from('projects').select('id').in('organization_id', [...orgIds]))) {
    if (typeof row.id === 'string' && !ids.has(row.id)) inherit.add(row.id)
  }
  if (inherit.size === 0) return [...ids]
  const [repos, settings] = await Promise.all([
    read('project_repos', db.from('project_repos').select('project_id, repo_url').in('project_id', [...inherit])),
    read('project_settings', db.from('project_settings').select('project_id, github_repo_url, codebase_repo_url').in('project_id', [...inherit])),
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
 * rpc, so the caller runs the four reads. A read error gets the same one
 * retry, then throws for GitHub to redeliver.
 */
async function candidatesViaRpc(db: Db, pattern: string): Promise<CandidateRow[] | null> {
  if (typeof db.rpc !== 'function') return null
  const call = (): Promise<QueryResult> => db.rpc!('repo_binding_candidates', { p_pattern: pattern })
  let res = await call()
  if (res.error?.code === 'PGRST202') return null
  if (isWorthOneRetry(res.error)) res = await call()
  if (res.error) {
    throw new RepoLookupError(`repository bindings lookup failed: ${dbDiagnosticMessage(res.error.message)}`, res.error)
  }
  return (res.data ?? []) as CandidateRow[]
}
