/**
 * FILE: packages/server/supabase/functions/_shared/person-changes-db.ts
 * PURPOSE: Reads of fix_change_requests ("Ask for changes", MB-007) shared by
 *          auto-decide and the merge gates. The rules are in person-changes.ts.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { askIsActive } from './person-changes.ts'

/** The table does not exist yet (before migration 20261212200000). */
const TABLE_MISSING = new Set(['42P01', 'PGRST205'])
export const asksTableMissing = (error: { code?: string } | null | undefined): boolean => TABLE_MISSING.has(String(error?.code ?? ''))

/** What "Ask for changes" answers on a server without the table. Merging is not affected. */
export const ASKS_NOT_SET_UP = 'This server is missing migration 20261212200000. Ask the operator to apply it, then ask for changes again. The pull request is still open.'

/** The fixes among `attemptIds` whose pull request an ask is being worked on. Throws when the read failed. */
export async function fixesWithActiveAsk(db: SupabaseClient, attemptIds: readonly string[], now: Date): Promise<Set<string>> {
  const ids = [...new Set(attemptIds)]
  if (ids.length === 0) return new Set()
  const { data, error } = await db
    .from('fix_change_requests')
    .select('fix_attempt_id, status, created_at')
    .in('fix_attempt_id', ids)
    .in('status', ['queued', 'dispatched', 'running'])
  if (error) {
    if (asksTableMissing(error)) return new Set()
    throw new Error(`asks for changes read failed: ${error.message}`)
  }
  return new Set(((data ?? []) as Array<{ fix_attempt_id: string; status: string; created_at: string }>).filter((a) => askIsActive(a, now)).map((a) => a.fix_attempt_id))
}

/** Asks whose one automatic retry Cursor accepted since `dayStart`: they count against the automatic limits. */
export async function askRetriesToday(db: SupabaseClient, projectIds: readonly string[], dayStart: string): Promise<number> {
  const { data, error } = await db.from('fix_change_requests').select('id').in('project_id', [...projectIds]).eq('retried', true).gte('dispatched_at', dayStart).limit(1000)
  if (error && !asksTableMissing(error)) throw new Error(`asks for changes today read failed: ${error.message}`)
  return (data ?? []).length
}

/** An active ask on this pull request, found by its address: the fix may be gone (its report was deleted). */
async function prHasActiveAsk(db: SupabaseClient, prUrl: string, now: Date): Promise<boolean> {
  const { data, error } = await db.from('fix_change_requests').select('status, created_at').eq('pr_url', prUrl.toLowerCase()).in('status', ['queued', 'dispatched', 'running'])
  if (error && !asksTableMissing(error)) throw new Error(`asks for changes read failed: ${error.message}`)
  return ((data ?? []) as Array<{ status: string; created_at: string }>).some((a) => askIsActive(a, now))
}

/** Why a merge waits for an ask on these fixes or this pull request, or null. A console owner or admin may merge past it with a reason. */
export async function activeAskRefusal(db: SupabaseClient, attemptIds: readonly string[], prUrl: string | null, now = new Date()): Promise<{ code: string; message: string; overridable: boolean } | null> {
  try {
    if ((await fixesWithActiveAsk(db, attemptIds, now)).size === 0 && !(prUrl && (await prHasActiveAsk(db, prUrl, now)))) return null
    return { code: 'CHANGES_IN_PROGRESS', message: 'A person asked for changes to this pull request, and an agent is making them. It can merge once they are in and reviewed.', overridable: true }
  } catch {
    return { code: 'CHANGES_UNREADABLE', message: 'Mushi could not check whether changes are being made to this pull request. Try again.', overridable: true }
  }
}
