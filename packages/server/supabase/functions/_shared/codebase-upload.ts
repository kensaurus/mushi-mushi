/**
 * FILE: packages/server/supabase/functions/_shared/codebase-upload.ts
 * PURPOSE: Store one file sent with `mushi index`; both upload routes go through storeUpload.
 *
 * The parts are written by the indexer's own indexFiles, so text that is
 * stored already is not embedded again, and a function that is gone from the
 * file leaves the index. The plan's file limit is the one the sweep keeps:
 * a file the index holds is always updated, a new one only while there is room.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { loadCodeIndexUse, type CodeIndexUse } from './code-index-use.ts'
import { clearFormerUpload, formerUpload, indexFiles, noteUploadedFile, removeFromIndex } from './codebase-index-run.ts'
import { createEmbeddingBatch } from './embeddings.ts'
import { INDEX_FILE_CAP_ENV, indexFileCapForPlan } from './index-coverage.ts'
import { IndexBudget } from './index-work.ts'
import { resolveProjectPlan } from './quota.ts'

export interface StoredUpload {
  /** Parts of this version the index now holds, unchanged ones included. */
  chunks: number
  /** Whether diagnoses read it now; only when something is stored. */
  index?: CodeIndexUse
  /** Why nothing, or not everything, was stored. Every CLI version prints the first one for a file with 0 parts. */
  chunk_errors?: string[]
  /** The index is full; `limit` is how many files it may hold. */
  skipped?: 'file_limit'
  limit?: number
}

/**
 * Files the index of an app holds. The list of read files is still filling
 * for apps whose repo was indexed before it existed, so the repos' own counts
 * are asked too, and the larger number wins.
 */
async function filesHeld(db: SupabaseClient, projectId: string): Promise<number> {
  const [listed, repos] = await Promise.all([
    db.from('project_codebase_index_files').select('file_path', { count: 'exact', head: true })
      .eq('project_id', projectId).or('repo_id.is.null,indexed_at.not.is.null'),
    db.from('project_repos').select('index_files_indexed').eq('project_id', projectId),
  ])
  const error = listed.error ?? repos.error
  if (error) throw new Error(error.message)
  const counted = ((repos.data ?? []) as Array<{ index_files_indexed: number | null }>)
    .reduce((n, r) => n + (r.index_files_indexed ?? 0), 0)
  return Math.max(listed.count ?? 0, counted)
}

/** Null when there is room for a file the index does not hold yet; otherwise the answer. Throws when that cannot be read. */
async function noRoom(db: SupabaseClient, projectId: string): Promise<StoredUpload | null> {
  const [plan, held] = await Promise.all([resolveProjectPlan(db as never, projectId), filesHeld(db, projectId)])
  const { cap, source } = indexFileCapForPlan(plan, Deno.env.get(INDEX_FILE_CAP_ENV))
  if (held < cap) return null
  const most = source === 'env' ? `this server allows (${INDEX_FILE_CAP_ENV})` : 'its plan allows'
  return {
    chunks: 0,
    skipped: 'file_limit',
    limit: cap,
    chunk_errors: [`Not taken: the index of this app is full. It holds ${cap.toLocaleString('en-US')} files, the most ${most}. Files it holds are still updated.`],
  }
}

export async function storeUpload(
  db: SupabaseClient,
  file: { projectId: string; path: string; source: string; formerPath?: string; functionName: string },
): Promise<StoredUpload> {
  const { projectId, path, source, functionName } = file
  try {
    const { data: live, error } = await db.from('project_codebase_files').select('id')
      .eq('project_id', projectId).eq('file_path', path).is('tombstoned_at', null).limit(1)
    if (error) throw new Error(error.message)
    const former = file.formerPath ? await formerUpload(db, projectId, path, file.formerPath) : null
    // A file that replaces its entry under an older version's path takes no more room.
    if (live.length === 0 && former !== 'held') {
      const full = await noRoom(db, projectId)
      if (full) return full
    }
  } catch {
    return { chunks: 0, chunk_errors: ['Mushi Mushi could not check how many files the index of this app holds, so nothing was stored. Run the command again in a moment.'] }
  }

  let result: Awaited<ReturnType<typeof indexFiles>>
  try {
    result = await indexFiles(db, {
      projectId,
      repoId: null,
      files: [{ path, sha: null, size: source.length }],
      state: new Map(),
      budget: new IndexBudget({ files: 1, work: Infinity, ms: Infinity }),
      // An empty file has nothing to read, like one from GitHub.
      read: () => Promise.resolve({ reads: [{ path, sha: null, ...(source.trim() ? { text: source } : { skip: 'unstorable' as const }) }], remaining: null }),
      embed: (texts) => createEmbeddingBatch(texts, { projectId, functionName }),
    })
  } catch (err) {
    return { chunks: 0, chunk_errors: [err instanceof Error ? err.message : String(err)] }
  }

  const chunks = result.inserted + result.refreshed + result.unchanged
  const errors = result.lastError ? { chunk_errors: [result.lastError] } : {}
  if (chunks === 0) {
    // Nothing left to read in it: the index holds the file no more.
    if (!result.lastError && result.removedParts > 0) await removeFromIndex(db, projectId, [path])
    return { chunks, ...errors }
  }
  await noteUploadedFile(db, projectId, path)
  // Only part of it stored: the entry under the older path stays until the new one is complete.
  if (file.formerPath && !result.lastError) await clearFormerUpload(db, projectId, path, file.formerPath)
  return { chunks, index: await loadCodeIndexUse(db, projectId), ...errors }
}
