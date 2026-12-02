/**
 * FILE: packages/server/supabase/functions/_shared/report-objects.ts
 * PURPOSE: Delete a report's stored screenshot, wherever it lives.
 *
 * A report row is the only record of its screenshot's key, so every path
 * that deletes report rows (subject erasure, the retention sweep) deletes the
 * object first and keeps the row when that fails, so a retry can find it.
 * Supabase paths go straight to their bucket; BYO storage (S3, R2, GCS) goes
 * through the project's configured adapter only. A missing object counts as
 * deleted (the adapters treat 404 as success), so a retry is safe.
 */
import type { getServiceClient } from './db.ts'
import { getStorageAdapter, getStorageSettings } from './storage.ts'
import { parseStoragePath } from './subject-erasure.ts'

type Db = ReturnType<typeof getServiceClient>

/** Delete one stored screenshot (`storage://<provider>/<bucket>/<key>`). Throws on failure. */
export async function deleteStoredObject(db: Db, projectId: string, storagePath: string): Promise<void> {
  const parsed = parseStoragePath(storagePath)
  if (!parsed) throw new Error('unrecognised storage path')
  if (parsed.provider === 'supabase') {
    const { error } = await db.storage.from(parsed.bucket).remove([parsed.key])
    if (error) throw new Error(`supabase remove failed: ${error.message}`)
    return
  }
  // BYO storage: only the project's configured bucket is reachable.
  const settings = await getStorageSettings(projectId)
  const family = (p: string) => (p === 'gcs' ? 'gcs' : 's3')
  if (
    !settings ||
    settings.bucket !== parsed.bucket ||
    family(settings.provider) !== family(parsed.provider)
  ) {
    throw new Error(`no configured adapter for ${parsed.provider} bucket`)
  }
  await (await getStorageAdapter(projectId)).delete(parsed.key)
}

/**
 * Delete every stored screenshot of a project's reports, before the project
 * row (and so its reports) cascade away. Supabase objects go in batches of
 * 100 per bucket; BYO objects one by one. Returns how many were deleted and
 * how many failed; the caller stops the project delete when any failed.
 */
export async function deleteProjectScreenshots(
  db: Db,
  projectId: string,
  deleteObject: typeof deleteStoredObject = deleteStoredObject,
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  let failed = 0
  let after = ''
  for (let page = 0; page < 1000; page++) {
    const { data, error } = await db
      .from('reports')
      .select('id, screenshot_path')
      .eq('project_id', projectId)
      .not('screenshot_path', 'is', null)
      .gt('id', after || '00000000-0000-0000-0000-000000000000')
      .order('id', { ascending: true })
      .limit(500)
    if (error) throw new Error(`listing screenshots failed: ${error.message}`)
    const rows = (data ?? []) as Array<{ id: string; screenshot_path: string | null }>
    if (rows.length === 0) break
    after = rows[rows.length - 1].id
    const supabase = new Map<string, string[]>()
    const other: string[] = []
    for (const r of rows) {
      const parsed = parseStoragePath(r.screenshot_path)
      if (parsed?.provider === 'supabase') supabase.set(parsed.bucket, [...(supabase.get(parsed.bucket) ?? []), parsed.key])
      else if (r.screenshot_path) other.push(r.screenshot_path)
    }
    for (const [bucket, keys] of supabase) {
      for (let i = 0; i < keys.length; i += 100) {
        const chunk = keys.slice(i, i + 100)
        const { error: rmErr } = await db.storage.from(bucket).remove(chunk)
        if (rmErr) failed += chunk.length
        else deleted += chunk.length
      }
    }
    for (const path of other) {
      try {
        await deleteObject(db, projectId, path)
        deleted++
      } catch {
        failed++
      }
    }
    if (rows.length < 500) break
  }
  return { deleted, failed }
}
