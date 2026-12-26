/**
 * FILE: packages/server/supabase/functions/_shared/code-index-use.ts
 * PURPOSE: One answer to "may diagnoses read this app's stored code?"
 *
 * The one switch a person has is per repo (`project_repos.indexing_enabled`), so it is read first, also
 * for a connected app: a repo whose indexing is off is not read. `project_settings.codebase_index_enabled`
 * is set by connecting a GitHub repo and by nothing else, so false means "no repo was connected that
 * way", not "somebody said no". Code sent with `mushi index` counts as soon as it is there, unless the
 * switch is off; an upload never changes the switch.
 *
 * With several repos only the files of the repo that is off are left out (keepReadable). A row that a rename
 * retired (move_renamed_repository) is off too, but nobody switched it off: it does not count (inUse).
 *
 * Reading a repo from GitHub is a different permission: agent-pr-review asks for the setting itself.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { logDbFailure } from './error-codes.ts'
import { log as rootLog } from './logger.ts'

const log = rootLog.child('code-index-use')

/**
 * `repo`: a connected repo fills the index. `upload`: files sent with `mushi index`, no repo.
 * `off`: a person switched the indexing of the app's repo (or of all its repos) off. `none`: nothing is indexed.
 * `unknown`: the database did not answer (logged). It is neither off nor read.
 */
export type CodeIndexUse = 'repo' | 'upload' | 'off' | 'none' | 'unknown'

export interface OffRepo {
  id: string
  repo_url: string | null
}

export interface CodeReading {
  use: CodeIndexUse
  /** The repos whose indexing is switched off. With `use: 'repo'` another repo of the app is still read. */
  off: OffRepo[]
}

/** `enabled`: the setting, when the caller has read it already. */
export async function loadCodeReading(db: SupabaseClient, projectId: string, enabled?: boolean | null): Promise<CodeReading> {
  const [repos, setting] = await Promise.all([
    db.from('project_repos').select('id, repo_url, indexing_enabled, is_primary, github_repo_id').eq('project_id', projectId),
    enabled === undefined
      ? db.from('project_settings').select('codebase_index_enabled').eq('project_id', projectId).maybeSingle()
      : { data: { codebase_index_enabled: enabled }, error: null },
  ])
  if (repos.error || setting.error) return unread(repos.error ?? setting.error, projectId)
  const rows = inUse((repos.data ?? []) as RepoRow[])
  const off = rows.filter((r) => r.indexing_enabled === false).map(({ id, repo_url }) => ({ id, repo_url }))
  if (off.length > 0 && off.length === rows.length) return { use: 'off', off }
  if ((setting.data as { codebase_index_enabled?: boolean | null } | null)?.codebase_index_enabled) return { use: 'repo', off }

  const parts = await db.from('project_codebase_files').select('id').eq('project_id', projectId).is('tombstoned_at', null).limit(1)
  if (parts.error) return unread(parts.error, projectId)
  if ((parts.data ?? []).length === 0) return { use: 'none', off }
  return { use: rows.length > 0 ? 'repo' : 'upload', off }
}

interface RepoRow extends OffRepo {
  indexing_enabled: boolean | null
  is_primary: boolean | null
  github_repo_id: number | null
}

/**
 * Without the rows a rename retired: off, not the main one, and another row with the same GitHub number is on.
 * While that one is off too, both count, so files stored under either stay unread.
 */
function inUse(rows: readonly RepoRow[]): RepoRow[] {
  return rows.filter((r) => r.indexing_enabled !== false || r.is_primary || r.github_repo_id == null ||
    !rows.some((o) => o !== r && o.github_repo_id === r.github_repo_id && o.indexing_enabled !== false))
}

export async function loadCodeIndexUse(db: SupabaseClient, projectId: string, enabled?: boolean | null): Promise<CodeIndexUse> {
  return (await loadCodeReading(db, projectId, enabled)).use
}

/** Diagnoses, fix prompts and Ask read the index. */
export function codeIsRead(use: CodeIndexUse): boolean {
  return use === 'repo' || use === 'upload'
}

/** True when only some of the app's repos are switched off: then each file has to be looked at. */
export function partlyOff(reading: CodeReading): boolean {
  return codeIsRead(reading.use) && reading.off.length > 0
}

interface FileRepoRow {
  file_path: string
  repo_id: string | null
  indexed_at: string | null
}

/**
 * The paths that may be read, in an app where some repos are switched off. A stored part does not say
 * which repo it came from; project_codebase_index_files does, per file:
 *   - sent with `mushi index` (no repo): read;
 *   - in several repos: the one that was read last wrote the stored text;
 *   - no row: left out. A repo that is on gets its rows from the next sweep, one that is off never does.
 */
export function readablePaths(rows: readonly FileRepoRow[], off: readonly OffRepo[]): Set<string> {
  const offIds = new Set(off.map((r) => r.id))
  const newest = new Map<string, FileRepoRow>()
  for (const r of rows) {
    if (r.repo_id !== null && !r.indexed_at) continue
    const known = newest.get(r.file_path)
    if (!known || (known.repo_id !== null && (r.repo_id === null || Date.parse(r.indexed_at!) > Date.parse(known.indexed_at!)))) newest.set(r.file_path, r)
  }
  return new Set([...newest].filter(([, r]) => r.repo_id === null || !offIds.has(r.repo_id)).map(([path]) => path))
}

/** PostgREST answers with 1,000 rows at most. */
const PAGE = 1000
/** More paths than this in one filter make the address too long: then the whole list is read. */
const PATHS_PER_FILTER = 100

/**
 * `items` without those whose file may not be read. Null when that could not be checked (logged): the
 * caller says so, and reads nothing.
 */
export async function keepReadable<T>(
  db: SupabaseClient,
  projectId: string,
  reading: CodeReading,
  items: readonly T[],
  pathOf: (item: T) => string,
): Promise<T[] | null> {
  if (reading.use === 'unknown') return null
  if (!codeIsRead(reading.use)) return []
  if (reading.off.length === 0 || items.length === 0) return [...items]
  const paths = [...new Set(items.map(pathOf))]
  const rows: FileRepoRow[] = []
  for (let from = 0; ; from += PAGE) {
    let q = db.from('project_codebase_index_files').select('file_path, repo_id, indexed_at').eq('project_id', projectId)
    if (paths.length <= PATHS_PER_FILTER) q = q.in('file_path', paths)
    const { data, error } = await q.order('file_path', { ascending: true }).order('repo_id', { ascending: true }).range(from, from + PAGE - 1)
    if (error) {
      unread(error, projectId)
      return null
    }
    rows.push(...((data ?? []) as FileRepoRow[]))
    if ((data?.length ?? 0) < PAGE) break
  }
  const readable = readablePaths(rows, reading.off)
  return items.filter((item) => readable.has(pathOf(item)))
}

/** How many hits to ask the search for: it cannot leave a repo out itself, and gives 50 at most. */
export function hitsToAskFor(reading: CodeReading, wanted: number): number {
  return partlyOff(reading) ? 50 : wanted
}

function unread(error: Parameters<typeof logDbFailure>[2], projectId: string): CodeReading {
  logDbFailure(log, 'code index state not read', error, { projectId })
  return { use: 'unknown', off: [] }
}
