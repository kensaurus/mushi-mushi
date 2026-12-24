/**
 * FILE: packages/server/supabase/functions/_shared/breakdowns-shown.ts
 * PURPOSE: Does the Bugs list have a "How it broke" to show here (ADR 0131)? The release flag is the
 *          one Home's "breakdowns are off for this app" reads. An app without breakdowns gets neither
 *          the column nor the filter, unless a bug in this list was given one before: nothing stored
 *          disappears. A read that fails answers yes, so the console never hides on a guess; a
 *          database without the columns yet has nothing stored, and answers no.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isMissingColumnError } from './experience-read.ts'
import { log } from './logger.ts'
import { releaseFlagOn } from './rollout.ts'

/** `projectIds` is one app, or every app of the All apps list; there a stored breakdown decides alone. */
export async function breakdownsShown(db: SupabaseClient, projectIds: string[], lane: string): Promise<boolean> {
  try {
    if (projectIds.length === 1 && (await releaseFlagOn(db, projectIds[0]!, 'ebt_v1'))) return true
    // `none` is a fixed rule's "nobody's flow broke": the row shows no words for it.
    const { data, error } = await db.from('reports').select('id').in('project_id', projectIds).eq('lane', lane)
      .not('eb_primary', 'is', null).neq('eb_primary', 'none').limit(1)
    if (isMissingColumnError(error)) return false
    if (error) throw error
    return (data ?? []).length > 0
  } catch (err) {
    log.warn('reports list: could not read whether breakdowns are shown', { err: String((err as { message?: string })?.message ?? err) })
    return true
  }
}
