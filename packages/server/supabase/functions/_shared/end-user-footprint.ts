/**
 * FILE: packages/server/supabase/functions/_shared/end-user-footprint.ts
 * PURPOSE: Whether one project has seen an end user. end_users are org-wide and
 *          the SDK key is public, so a route on that key answers only for people
 *          its own project has seen; anyone else looks like an unknown user.
 */
import type { getServiceClient } from './db.ts'

const END_USER_FOOTPRINT_TABLES = [
  'reports',
  'end_user_activity',
  'end_user_sessions',
  'product_events',
  'sdk_assistant_messages',
] as const

export async function projectHasSeenEndUser(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  endUserId: string,
): Promise<boolean> {
  for (const table of END_USER_FOOTPRINT_TABLES) {
    const rows = db
      .from(table)
      .select('end_user_id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .eq('end_user_id', endUserId)
    // A bonus is given by the team, so it never shows that the app has seen the person.
    const { count } = await (table === 'end_user_activity' ? rows.neq('action', 'bonus_manual') : rows).limit(1)
    if ((count ?? 0) > 0) return true
  }
  return false
}
