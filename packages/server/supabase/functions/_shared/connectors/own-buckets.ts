/**
 * FILE: packages/server/supabase/functions/_shared/connectors/own-buckets.ts
 * PURPOSE: Which Storage buckets are this app's, when several apps share one Supabase project.
 *          "Your files have no backup" was filed on all four apps of one database, for each other's
 *          buckets (2026-12-29). A bucket is this app's when its name starts with the app's own name,
 *          or when the app's indexed code names it.
 */

import type { ConnectorContext } from './types.ts'

type Db = ConnectorContext['db']

const MAX_BUCKETS = 50
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * The app's own bucket names on a shared database; null when no other app uses the database, or when it
 * could not be read. Null means "count every bucket", as before: a failed read never hides files.
 */
export async function ownBuckets(db: Db, projectId: string, ref: string, buckets: readonly string[]): Promise<string[] | null> {
  if (buckets.length === 0 || buckets.length > MAX_BUCKETS) return null
  const others = await db.from('project_settings').select('project_id').eq('supabase_project_ref', ref).neq('project_id', projectId).limit(1)
  if (others.error || !others.data?.length) return null
  const app = await db.from('projects').select('slug').eq('id', projectId).maybeSingle()
  if (app.error) return null
  const name = plain(String((app.data as { slug?: string | null } | null)?.slug ?? ''))
  const own = await Promise.all(buckets.map(async (bucket) => {
    if (name && plain(bucket).startsWith(name)) return true
    const { data, error } = await db.from('project_codebase_files').select('id').eq('project_id', projectId).is('tombstoned_at', null).like('content_preview', `%${likeText(bucket)}%`).limit(1)
    return error ? null : Boolean(data?.length)
  }))
  if (own.includes(null)) return null
  return buckets.filter((_, i) => own[i])
}
