/**
 * FILE: packages/server/supabase/functions/_shared/owner-merges.ts
 * PURPOSE: The per-app rule that only its owner merges (ADR 0088 amendment, 2026-12-17). Read by the two
 *          merge functions (gated-merge.ts), the merge queue, Decide for me and the approvals route.
 *          A small file of its own: api-ext loads it and sits near its upload limit.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/**
 * "Only the owner merges" (project_settings.owner_merges_only, off by default; owner, 2026-12-17): in
 * such an app Mushi merges nothing, whatever the review, the risk or "Decide for me" says. A read that
 * fails answers 'unread', which refuses like on; a database before the column answers off.
 */
export async function ownerMergesOnly(db: SupabaseClient, projectId: string): Promise<'on' | 'off' | 'unread'> {
  try {
    const { data, error } = await db.from('project_settings').select('owner_merges_only').eq('project_id', projectId).maybeSingle()
    if (error) return ['42P01', '42703', 'PGRST204', 'PGRST205'].includes((error as { code?: string }).code ?? '') ? 'off' : 'unread'
    return (data as { owner_merges_only?: unknown } | null)?.owner_merges_only === true ? 'on' : 'off'
  } catch {
    return 'unread'
  }
}

/** The line a merge, a queue row or a decision shows in such an app. */
export const OWNER_MERGES_MESSAGE = 'Only the owner merges in this app. Open the fix and merge it there, signed in as an owner.'
