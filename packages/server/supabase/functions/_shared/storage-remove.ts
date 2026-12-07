/**
 * FILE: packages/server/supabase/functions/_shared/storage-remove.ts
 * PURPOSE: The one way to delete a person's or an app's files from Supabase
 *          Storage. storage-remove.test.ts fails when other code deletes such
 *          files itself, so every delete path stays in one place.
 *
 * No CDN purge: Smart CDN invalidates a deleted file on its own, and a manual
 * purge has the same window of up to 60 seconds (Supabase, purge-cdn-cache).
 */
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** storage.from(bucket).remove(keys), with the same answer. */
export async function removeStoredFiles(
  db: Db,
  bucket: string,
  keys: readonly string[],
): Promise<{ data: unknown[] | null; error: { message: string } | null }> {
  if (keys.length === 0) return { data: [], error: null }
  const { data, error } = await db.storage.from(bucket).remove([...keys])
  if (error) return { data: null, error }
  return { data: (data ?? []) as unknown[], error: null }
}
