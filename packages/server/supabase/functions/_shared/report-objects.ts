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
import { getStorageAdapter, getStorageSettings, storageFetch, type StorageAdapter } from './storage.ts'
import { toPublicSupabaseUrl } from './public-url.ts'
import { parseStoragePath } from './subject-erasure.ts'
import { asksTableMissing } from './person-changes-db.ts'
import { removeStoredFiles } from './storage-remove.ts'
import { log as rootLog } from './logger.ts'

const log = rootLog.child('report-objects')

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

type StoredObject = NonNullable<ReturnType<typeof parseStoragePath>>

/** Where reports' files go unless the app has storage of its own (storage.ts). */
const DEFAULT_BUCKET = 'screenshots'

/** Ingest writes `<project>/<uuid>.png` and `<project>/replays/<uuid>.json` (api/helpers.ts). */
const OBJECT_NAME = /^(?:replays\/)?[\w-]+\.\w+$/

/**
 * The stored object, when it belongs to this app; null otherwise. The path on
 * a report row decides nothing by itself: every read and delete below runs
 * with the service role, so each goes through here first. The key must sit in
 * the app's own folder. On Supabase the folder is at the top and the bucket is
 * the app's (or the default one, where uploads go when its own storage cannot
 * be reached); in the app's own S3 or GCS bucket a path prefix may come first.
 * Throws when the app's storage settings cannot be read.
 */
async function ownObject(projectId: string, storagePath: string | null | undefined): Promise<StoredObject | null> {
  const parsed = parseStoragePath(storagePath)
  if (!parsed || !projectId) return null
  const folder = `${projectId}/`
  const at = parsed.key.indexOf(folder)
  const supabase = parsed.provider === 'supabase'
  if (at !== 0 && (supabase || at < 0 || parsed.key[at - 1] !== '/')) return null
  if (!OBJECT_NAME.test(parsed.key.slice(at + folder.length))) return null
  if (supabase && parsed.bucket !== DEFAULT_BUCKET) {
    const settings = await getStorageSettings(projectId, { strict: true })
    if (settings?.provider !== 'supabase' || settings.bucket !== parsed.bucket) return null
  }
  return parsed
}

/**
 * Delete one stored screenshot or replay (`storage://<provider>/<bucket>/<key>`).
 * Throws on failure. A path that is not this app's is left alone and logged,
 * and the answer is false: it must not stop the delete of the report.
 */
export async function deleteStoredObject(db: Db, projectId: string, storagePath: string): Promise<boolean> {
  const own = await ownObject(projectId, storagePath)
  if (!own) {
    log.warn('stored path is not in the app\'s folder: left alone', { projectId })
    return false
  }
  if (own.provider === 'supabase') {
    const { error } = await removeStoredFiles(db, own.bucket, [own.key])
    if (error) throw new Error(`supabase remove failed: ${error.message}`)
    return true
  }
  const adapter = await byoAdapterFor(projectId, own)
  if (!adapter) throw new Error(`no configured adapter for ${own.provider} bucket`)
  await adapter.delete(own.key)
  return true
}

/** BYO storage: only the project's configured bucket is reachable. */
async function byoAdapterFor(projectId: string, parsed: { provider: string; bucket: string }): Promise<StorageAdapter | null> {
  const settings = await getStorageSettings(projectId)
  const family = (p: string) => (p === 'gcs' ? 'gcs' : 's3')
  if (!settings || settings.bucket !== parsed.bucket || family(settings.provider) !== family(parsed.provider)) return null
  return getStorageAdapter(projectId)
}

/**
 * The longest a link to a report's screenshot or replay works. Links are made
 * when a person or a key reads the report, after its access check, and never
 * stored: a stored link would outlive a member's access.
 */
export const REPORT_OBJECT_LINK_MAX_SECS = 3600

/**
 * `not_own`: the path on the row is not this app's, so storage was never asked.
 * `gone`: storage answered that the file is not there. `failed`: anything else.
 */
export type StoredObjectLink = { url: string } | { url: null; why: 'not_own' | 'gone' } | { url: null; why: 'failed'; error: string }

/** Storage's answer for a missing file. A missing bucket is also a 404, and is a real failure. */
const isObjectGone = (e: { message?: string; statusCode?: string | number }): boolean =>
  String(e.statusCode) === '404' && /^object not found$/i.test(e.message ?? '')

/** A link to one stored object, valid at most an hour, or why there is none. Never throws. */
export async function linkStoredObject(db: Db, projectId: string, storagePath: string | null | undefined, ttlSecs = REPORT_OBJECT_LINK_MAX_SECS): Promise<StoredObjectLink> {
  const ttl = Math.max(60, Math.min(ttlSecs, REPORT_OBJECT_LINK_MAX_SECS))
  const failed = (error: string): StoredObjectLink => ({ url: null, why: 'failed', error: error.slice(0, 200) })
  try {
    const parsed = await ownObject(projectId, storagePath)
    if (!parsed) return { url: null, why: 'not_own' }
    if (parsed.provider === 'supabase') {
      const { data, error } = await db.storage.from(parsed.bucket).createSignedUrl(parsed.key, ttl)
      if (error) return isObjectGone(error as { message?: string; statusCode?: string }) ? { url: null, why: 'gone' } : failed(error.message)
      return data?.signedUrl ? { url: toPublicSupabaseUrl(data.signedUrl) } : failed('storage returned no link')
    }
    const adapter = await byoAdapterFor(projectId, parsed)
    return adapter ? { url: await adapter.signedUrl(parsed.key, ttl) } : failed(`no configured adapter for ${parsed.provider} bucket`)
  } catch (err) {
    return failed(String(err))
  }
}

/** A link to one stored object, valid at most an hour; null when there is no object or it cannot be signed. */
export async function signStoredObject(db: Db, projectId: string, storagePath: string | null | undefined, ttlSecs = REPORT_OBJECT_LINK_MAX_SECS): Promise<string | null> {
  return (await linkStoredObject(db, projectId, storagePath, ttlSecs)).url
}

/** Largest screenshot read for the AI image check. */
const MAX_IMAGE_BYTES = 5_000_000

/**
 * A stored screenshot's bytes, for the AI image check: the model provider gets
 * the image itself, never a link it could keep. Null when missing or too large.
 */
export async function readStoredImage(db: Db, projectId: string, storagePath: string | null | undefined): Promise<{ bytes: Uint8Array; mediaType: string } | null> {
  try {
    const parsed = await ownObject(projectId, storagePath)
    if (!parsed) return null
    const mediaType = /\.png$/i.test(parsed.key) ? 'image/png' : /\.webp$/i.test(parsed.key) ? 'image/webp' : 'image/jpeg'
    let blob: Blob | null = null
    if (parsed.provider === 'supabase') {
      const { data, error } = await db.storage.from(parsed.bucket).download(parsed.key)
      if (error || !data) return null
      blob = data
    } else {
      const url = await signStoredObject(db, projectId, storagePath, 60)
      if (!url) return null
      const res = await storageFetch(url, { redirect: 'error' })
      if (!res.ok || Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) return null
      blob = await res.blob()
    }
    if (blob.size === 0 || blob.size > MAX_IMAGE_BYTES) return null
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType }
  } catch {
    return null
  }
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
      const own = await ownObject(projectId, path)
      if (own?.provider === 'supabase') supabase.set(own.bucket, [...(supabase.get(own.bucket) ?? []), own.key])
      else other.push(path)
    }
    for (const [bucket, keys] of supabase) {
      for (let i = 0; i < keys.length; i += 100) {
        const chunk = keys.slice(i, i + 100)
        const { error: rmErr } = await removeStoredFiles(db, bucket, chunk)
        if (rmErr) failed += chunk.length
        else deleted += chunk.length
      }
    }
    for (const path of other) {
      try {
        if ((await deleteObject(db, projectId, path)) !== false) deleted++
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
  projectId: string,
  rows: ReadonlyArray<{ report_id: string; path: string }>,
): Promise<Array<{ report_id: string; url: string | null; expires_in: number | null; note?: string }>> {
  const out: Array<{ report_id: string; url: string | null; expires_in: number | null; note?: string }> = []
  for (const row of rows) {
    const parsed = await ownObject(projectId, row.path)
    if (!parsed || parsed.provider !== 'supabase') {
      out.push({ report_id: row.report_id, url: null, expires_in: null, note: parsed ? 'Stored in the app owner\'s own bucket; ask them for a copy.' : 'This file could not be found.' })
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
  out.screenshots = await signScreenshotLinks(db, projectId, paths)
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
