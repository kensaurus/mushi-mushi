/**
 * FILE: packages/server/supabase/functions/_shared/index-age.ts
 * PURPOSE: How old an excerpt from the codebase index is. An agent that gets a
 *          piece of the index instead of the file itself has to know that the
 *          file may look different by now.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

const DAY_MS = 86_400_000

/** "From the code index, as of 12 days ago. ..." Empty when the time is unknown. */
export function indexAgeLine(readAt: string | null | undefined, nowMs: number = Date.now()): string {
  const at = readAt ? Date.parse(readAt) : NaN
  if (!Number.isFinite(at)) return ''
  const days = Math.max(0, Math.floor((nowMs - at) / DAY_MS))
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
  return `From the code index, as of ${when}. The file may have changed since.`
}

/**
 * The files with the last time their indexed text was known to be the file's
 * text (`readAt`): when it was read, or, for a file with a recorded version,
 * the last sweep that found nothing different in its repo. Best effort: a
 * failed lookup leaves the time out, never the excerpt.
 */
export async function withReadTimes<T extends { filePath: string }>(
  db: SupabaseClient,
  projectId: string,
  files: readonly T[],
): Promise<Array<T & { readAt?: string }>> {
  const paths = [...new Set(files.map((f) => f.filePath))].slice(0, 100)
  if (paths.length === 0) return []
  const times = new Map<string, string>()
  try {
    // One row per file and repo. A file from before these rows existed has none: then the parts' own time.
    const { data } = await db.from('project_codebase_index_files').select('file_path, repo_id, blob_sha, indexed_at, failed_at')
      .eq('project_id', projectId).in('file_path', paths).not('indexed_at', 'is', null)
    note(times, data, 'indexed_at')
    const { data: repos } = await db.from('project_repos').select('id, index_files_behind, index_swept_at')
      .eq('project_id', projectId).eq('index_files_behind', 0).not('index_swept_at', 'is', null)
    const sweptAt = new Map((repos ?? []).map((r: { id: string; index_swept_at: string }) => [r.id, r.index_swept_at]))
    const compared = ((data ?? []) as Array<{ file_path: string; repo_id: string; blob_sha: string | null; failed_at: string | null }>)
      .filter((f) => f.blob_sha !== null && f.failed_at === null && sweptAt.has(f.repo_id))
      .map((f) => ({ file_path: f.file_path, swept_at: sweptAt.get(f.repo_id)! }))
    note(times, compared, 'swept_at')
    const missing = paths.filter((p) => !times.has(p))
    if (missing.length > 0) {
      const { data: parts } = await db.from('project_codebase_files').select('file_path, last_modified')
        .eq('project_id', projectId).in('file_path', missing).is('tombstoned_at', null).not('last_modified', 'is', null)
      note(times, parts, 'last_modified')
    }
  } catch {
    // The excerpt goes out without its age.
  }
  return files.map((f) => ({ ...f, ...(times.has(f.filePath) ? { readAt: times.get(f.filePath) } : {}) }))
}

/** Keep the newest time per path. */
function note(into: Map<string, string>, rows: unknown, column: string): void {
  for (const r of (rows ?? []) as Array<Record<string, string>>) {
    const known = into.get(r.file_path)
    if (!known || Date.parse(r[column]) > Date.parse(known)) into.set(r.file_path, r[column])
  }
}
