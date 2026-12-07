/**
 * FILE: packages/server/supabase/functions/_shared/storage-remove.ts
 * PURPOSE: Delete files from Supabase Storage, then purge them from its CDN.
 *
 * A deleted file's link can still be served from the CDN cache for up to about
 * 60 seconds (Smart CDN invalidates on its own within that time). Purging right
 * after the delete closes that gap. A purge that fails is logged and tried
 * again a few times; it never undoes the delete, and the CDN catches up by
 * itself within the minute anyway.
 *
 * Every delete of a person's or an app's files goes through removeStoredFiles
 * (storage-remove.test.ts lists the exceptions).
 */
import type { getServiceClient } from './db.ts'
import { log as rootLog } from './logger.ts'

type Db = ReturnType<typeof getServiceClient>

const log = rootLog.child('storage-remove')

/** Above this many files, one purge of the whole bucket instead of one per file. */
const PER_FILE_LIMIT = 20
const ATTEMPTS = 3
const WAITS_MS = [250, 1000]
const TIMEOUT_MS = 5000

export type CdnPurge = (bucket: string, key: string | null) => Promise<void>

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** DELETE /storage/v1/cdn/<bucket>[/<key>] with the service key. Throws on a failure worth retrying. */
async function purgeOnce(bucket: string, key: string | null): Promise<'done' | 'skip'> {
  const env = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env
  let base: string | undefined
  let secret: string | undefined
  try {
    base = env?.get('SUPABASE_URL')?.replace(/\/+$/, '')
    secret = env?.get('SUPABASE_SERVICE_ROLE_KEY')
  } catch {
    // No permission to read the environment (a Deno test): no CDN to purge.
    return 'skip'
  }
  if (!base || !secret) return 'skip'
  const path = [bucket, ...(key ? key.split('/') : [])].map(encodeURIComponent).join('/')
  const res = await fetch(`${base}/storage/v1/cdn/${path}`, {
    method: 'DELETE',
    headers: { apikey: secret, Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  await res.body?.cancel().catch(() => {})
  if (res.ok) return 'done'
  // 4xx other than 429: nothing to retry (no CDN on this server, or nothing cached).
  if (res.status !== 429 && res.status < 500) return 'skip'
  throw new Error(`HTTP ${res.status}`)
}

/** Purge with retries. Never throws. */
export const purgeStorageCdn: CdnPurge = async (bucket, key) => {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await purgeOnce(bucket, key)
      return
    } catch (err) {
      if (attempt === ATTEMPTS) {
        log.warn('storage_cdn_purge_failed', { bucket, whole_bucket: key === null, attempts: attempt, err: String(err).slice(0, 120) })
        return
      }
      await sleep(WAITS_MS[attempt - 1] ?? 1000)
    }
  }
}

/**
 * storage.from(bucket).remove(keys), then a CDN purge of what was deleted.
 * Same answer as remove(): the purge never changes it.
 */
export async function removeStoredFiles(
  db: Db,
  bucket: string,
  keys: readonly string[],
  purge: CdnPurge = purgeStorageCdn,
): Promise<{ data: unknown[] | null; error: { message: string } | null }> {
  if (keys.length === 0) return { data: [], error: null }
  const { data, error } = await db.storage.from(bucket).remove([...keys])
  if (error) return { data: null, error }
  if (keys.length > PER_FILE_LIMIT) await purge(bucket, null)
  else for (const key of keys) await purge(bucket, key)
  return { data: (data ?? []) as unknown[], error: null }
}
