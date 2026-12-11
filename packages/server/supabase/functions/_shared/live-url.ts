/**
 * FILE: packages/server/supabase/functions/_shared/live-url.ts
 * PURPOSE: Read an app's live address once, the way Home reads it (pickLiveUrl in project-home.ts).
 *          r8 walk #22: Connect's site-policy check read only the recipe, the watch and the audit,
 *          so kensaur.us (known to Home from its SDK's origin) read "No live site address is known".
 *          Every caller that has no rows of its own reads the address here.
 */

import { pickLiveUrl } from './project-home.ts'
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/**
 * The app's live address, or null. `declared`: addresses the app declares elsewhere (recipe deploy
 * targets, the last story-map crawl), or a read of them that runs beside these.
 */
export async function readLiveUrl(
  db: Db,
  projectId: string,
  declared: ReadonlyArray<string | null | undefined> | PromiseLike<ReadonlyArray<string | null | undefined>> = [],
): Promise<string | null> {
  const [watch, audit, settings, keys, declaredUrls] = await Promise.all([
    db.from('site_watches').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('site_audits').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('project_settings').select('crawler_base_url').eq('project_id', projectId).maybeSingle(),
    db.from('project_api_keys').select('last_seen_origin').eq('project_id', projectId),
    declared,
  ])
  return pickLiveUrl({
    watch: ((watch.data as { base_url?: string | null } | null)?.base_url) ?? null,
    audit: ((audit.data as { base_url?: string | null } | null)?.base_url) ?? null,
    crawler: ((settings.data as { crawler_base_url?: string | null } | null)?.crawler_base_url) ?? null,
    declared: declaredUrls,
    origins: ((keys.data ?? []) as Array<{ last_seen_origin: string | null }>).map((k) => k.last_seen_origin),
  })
}
