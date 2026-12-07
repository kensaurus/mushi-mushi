/**
 * FILE: packages/server/supabase/functions/_shared/project-files.ts
 * PURPOSE: Delete every file stored for a project, before its rows go.
 *
 * Every bucket keeps a project's files under the project's id, so they are found by path, not by the
 * rows that point at them: a file no row names goes too. Callers delete the project only when this
 * returns `done`. A failed or unfinished run is safe to repeat.
 *
 * A new bucket with project files belongs in PROJECT_FILE_FOLDERS (project-files-delete.test.ts
 * fails when a bucket in the migrations is missing here).
 */
import type { getServiceClient } from './db.ts'
import { deleteProjectScreenshots } from './report-objects.ts'
import { removeStoredFiles } from './storage-remove.ts'

type Db = ReturnType<typeof getServiceClient>

const FINE_TUNE_BUCKET = 'mushi-private'

/** bucket -> the folder that holds one project's files. */
export const PROJECT_FILE_FOLDERS: Readonly<Record<string, (projectId: string) => string>> = {
  screenshots: (id) => id,
  'voice-intake': (id) => id,
  'ux-captures': (id) => id,
  'app-thumbnails': (id) => id,
  'release-kits': (id) => id,
  [FINE_TUNE_BUCKET]: (id) => `fine-tune/${id}`,
}

const PAGE = 1000
const REMOVE_BATCH = 100
/** Stop well inside the edge function's 150 s limit and let the caller ask again. */
const TIME_BUDGET_MS = 60_000

export interface ProjectFilesResult {
  /** done: nothing is left. failed: a file could not be deleted. unfinished: out of time, ask again. */
  status: 'done' | 'failed' | 'unfinished'
  deleted: number
  error?: string
}

/** A bucket this server never created holds no files. */
const bucketMissing = (message: string) => /bucket not found/i.test(message)

class OutOfTime extends Error {}

/** Empty one folder. Lists again after every pass, so it ends only when storage says nothing is left. */
async function emptyFolder(db: Db, bucket: string, folder: string, run: { deleted: number; deadline: number }): Promise<void> {
  for (;;) {
    if (Date.now() > run.deadline) throw new OutOfTime()
    const { data, error } = await db.storage.from(bucket).list(folder, { limit: PAGE })
    if (error) {
      if (bucketMissing(error.message)) return
      throw new Error(`${bucket}: ${error.message}`)
    }
    if (!data || data.length === 0) return
    const before = run.deleted
    const files = data.filter((e) => e.id !== null).map((e) => `${folder}/${e.name}`)
    for (let i = 0; i < files.length; i += REMOVE_BATCH) {
      const { data: gone, error: rmErr } = await removeStoredFiles(db, bucket, files.slice(i, i + REMOVE_BATCH))
      if (rmErr) throw new Error(`${bucket}: ${rmErr.message}`)
      run.deleted += gone?.length ?? 0
    }
    for (const sub of data.filter((e) => e.id === null)) await emptyFolder(db, bucket, `${folder}/${sub.name}`, run)
    // Storage can answer "ok" and delete nothing; without this the loop would never end.
    if (run.deleted === before) throw new Error(`${bucket}: ${data.length} item(s) could not be deleted`)
  }
}

export async function deleteProjectFiles(db: Db, projectId: string, budgetMs = TIME_BUDGET_MS): Promise<ProjectFilesResult> {
  const run = { deleted: 0, deadline: Date.now() + budgetMs }
  try {
    // Files in the project's own bucket (S3, R2, GCS) are known only by their report rows.
    const reports = await deleteProjectScreenshots(db, projectId)
    run.deleted += reports.deleted
    if (reports.failed > 0) return { status: 'failed', deleted: run.deleted, error: `${reports.failed} report file(s) could not be deleted` }
    for (const [bucket, folder] of Object.entries(PROJECT_FILE_FOLDERS)) await emptyFolder(db, bucket, folder(projectId), run)
    return { status: 'done', deleted: run.deleted }
  } catch (err) {
    if (err instanceof OutOfTime) return { status: 'unfinished', deleted: run.deleted }
    return { status: 'failed', deleted: run.deleted, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Delete a fine-tune job's export from our storage and clear its path. The file is only needed until
 * the job is submitted and done; a new run exports again. It holds report text, so an app on legal
 * hold keeps it ('held') and its path. Throws when it cannot be deleted or the hold cannot be read.
 */
export async function deleteFineTuneExport(db: Db, job: { id: string; project_id: string; export_storage_path: string | null }): Promise<'done' | 'held'> {
  const path = job.export_storage_path
  // Anything else (a self-hoster's own S3 path for Bedrock) is not our file.
  if (!path || !path.startsWith(`fine-tune/${job.project_id}/`)) return 'done'
  const { data: policy, error: holdErr } = await db.from('project_retention_policies').select('legal_hold').eq('project_id', job.project_id).maybeSingle()
  if (holdErr) throw new Error(`The legal hold could not be checked: ${holdErr.message}`)
  if ((policy as { legal_hold?: boolean } | null)?.legal_hold === true) return 'held'
  const { error } = await removeStoredFiles(db, FINE_TUNE_BUCKET, [path])
  if (error && !bucketMissing(error.message)) throw new Error(`The fine-tune export file could not be deleted: ${error.message}`)
  const { error: upErr } = await db.from('fine_tuning_jobs').update({ export_storage_path: null }).eq('id', job.id)
  if (upErr) throw new Error(`The fine-tune job could not be updated: ${upErr.message}`)
  return 'done'
}
