/**
 * FILE: packages/server/supabase/functions/_shared/report-objects.ts
 * PURPOSE: Delete a report's stored objects (screenshot and session
 *          replay), wherever they live.
 *
 * A report row is the only record of its objects' keys, so every path
 * that deletes report rows (subject erasure, the retention sweep) deletes the
 * object first and keeps the row when that fails, so a retry can find it.
 * Supabase paths go straight to their bucket; BYO storage (S3, R2, GCS) goes
 * through the project's configured adapter only. A missing object counts as
 * deleted (the adapters treat 404 as success), so a retry is safe.
 */
import type { getServiceClient } from './db.ts'
import { getStorageAdapter, getStorageSettings } from './storage.ts'
import { parseStoragePath } from './subject-erasure.ts'
import { asksTableMissing } from './person-changes-db.ts'

type Db = ReturnType<typeof getServiceClient>

/**
 * PostgREST select for a report's stored objects. The replay's path sits in
 * custom_metadata.replayPath (api/helpers.ts, `<project>/replays/<id>.json`).
 */
export const REPORT_OBJECT_COLUMNS = 'screenshot_path, replay_path:custom_metadata->>replayPath'

/** Every stored object a report row points at. */
export function reportObjectPaths(row: { screenshot_path?: string | null; replay_path?: string | null }): string[] {
  return [row.screenshot_path, row.replay_path].filter((p): p is string => typeof p === 'string' && p.length > 0)
}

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
 * Delete every stored screenshot and replay of a project's reports, before the project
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
      .select(`id, ${REPORT_OBJECT_COLUMNS}`)
      .eq('project_id', projectId)
      .or('screenshot_path.not.is.null,custom_metadata->>replayPath.not.is.null')
      .gt('id', after || '00000000-0000-0000-0000-000000000000')
      .order('id', { ascending: true })
      .limit(500)
    if (error) throw new Error(`listing screenshots failed: ${error.message}`)
    const rows = (data ?? []) as Array<{ id: string; screenshot_path: string | null; replay_path?: string | null }>
    if (rows.length === 0) break
    after = rows[rows.length - 1].id
    const supabase = new Map<string, string[]>()
    const other: string[] = []
    for (const path of rows.flatMap(reportObjectPaths)) {
      const parsed = parseStoragePath(path)
      if (parsed?.provider === 'supabase') supabase.set(parsed.bucket, [...(supabase.get(parsed.bucket) ?? []), parsed.key])
      else other.push(path)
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

/** How long a subject-export screenshot link works. */
export const EXPORT_LINK_TTL_SECS = 3600

/**
 * Short-lived download links for a subject export (G-07). Supabase objects
 * get a signed URL; BYO objects are listed by path only, because only the
 * customer's bucket can sign them. A failed signature is reported, not hidden.
 */
export async function signScreenshotLinks(
  db: Db,
  rows: ReadonlyArray<{ report_id: string; path: string }>,
): Promise<Array<{ report_id: string; url: string | null; expires_in: number | null; note?: string }>> {
  const out: Array<{ report_id: string; url: string | null; expires_in: number | null; note?: string }> = []
  for (const row of rows) {
    const parsed = parseStoragePath(row.path)
    if (!parsed || parsed.provider !== 'supabase') {
      out.push({ report_id: row.report_id, url: null, expires_in: null, note: 'Stored in the app owner\'s own bucket; ask them for a copy.' })
      continue
    }
    const { data, error } = await db.storage.from(parsed.bucket).createSignedUrl(parsed.key, EXPORT_LINK_TTL_SECS)
    out.push(error || !data?.signedUrl
      ? { report_id: row.report_id, url: null, expires_in: null, note: 'Link could not be created; retry the export.' }
      : { report_id: row.report_id, url: data.signedUrl, expires_in: EXPORT_LINK_TTL_SECS })
  }
  return out
}

/**
 * Everything one project holds about one end user (export_subject), with
 * screenshot links. Throws when the export cannot be read.
 */
export async function exportSubjectData(db: Db, projectId: string, externalUserId: string): Promise<Record<string, unknown>> {
  const { data, error } = await db.rpc('export_subject', { p_project_id: projectId, p_external_user_id: externalUserId })
  if (error) throw new Error(`export_subject failed: ${error.message}`)
  const out = { ...((data ?? {}) as Record<string, unknown>) }
  const paths = Array.isArray(out.screenshot_paths) ? (out.screenshot_paths as Array<{ report_id: string; path: string }>) : []
  delete out.screenshot_paths
  out.screenshots = await signScreenshotLinks(db, paths)
  // What the team asked to change in the fixes of this person's reports (fix_change_requests, MB-007):
  // no staff names, and marked internal like a team comment, so the app's owner can leave it out. A
  // combined fix's ask is about other people's reports too: the owner reads it before passing it on.
  const reportIds = (Array.isArray(out.reports) ? (out.reports as Array<{ id?: unknown }>) : []).map((r) => r.id).filter((id): id is string => typeof id === 'string')
  const asks: unknown[] = []
  for (let i = 0; i < reportIds.length; i += 100) {
    const { data: rows, error: asksErr } = await db
      .from('fix_change_request_reports')
      .select('report_id, fix_change_requests(body, report_count, created_at)')
      .in('report_id', reportIds.slice(i, i + 100))
    if (asksErr && !asksTableMissing(asksErr)) throw new Error(`asks for changes could not be exported: ${asksErr.message}`)
    for (const row of (rows ?? []) as unknown as Array<{ report_id: string; fix_change_requests: { body: string | null; report_count: number; created_at: string } | null }>) {
      const a = row.fix_change_requests
      if (!a?.body) continue
      asks.push({
        report_id: row.report_id,
        body: a.body,
        created_at: a.created_at,
        visible_to_reporter: false,
        may_mention_other_reporters: a.report_count > 1,
        ...(a.report_count > 1 ? { note: `This ask was about ${a.report_count} reports. Check it for other people's details before you pass it on.` } : {}),
      })
    }
  }
  out.change_requests = asks
  return out
}
