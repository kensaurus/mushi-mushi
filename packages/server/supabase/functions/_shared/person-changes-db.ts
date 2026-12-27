/**
 * FILE: packages/server/supabase/functions/_shared/person-changes-db.ts
 * PURPOSE: Reads of fix_change_requests ("Ask for changes", MB-007) shared by
 *          auto-decide and the merge gates. The rules are in person-changes.ts.
 */

import { cleanText } from './clean-text.ts'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { askIsActive, askStatus, pushedAfterAsk, type AskStatus, type AskStatusRow } from './person-changes-status.ts'

/** The table does not exist yet (before migration 20261212300400). */
const TABLE_MISSING = new Set(['42P01', 'PGRST205'])
export const asksTableMissing = (error: { code?: string } | null | undefined): boolean => TABLE_MISSING.has(String(error?.code ?? ''))

/** What "Ask for changes" answers on a server without the table. Merging is not affected. */
export const ASKS_NOT_SET_UP = 'This server is missing migration 20261212300400. Ask the operator to apply it, then ask for changes again. The pull request is still open.'

/** The newest ask per fix, for display. A failed read (or no table yet) is no asks: the pull request reads as before. */
export async function loadAskStatuses(db: SupabaseClient, attemptIds: readonly string[], now = new Date()): Promise<Map<string, AskStatus>> {
  const ids = [...new Set(attemptIds)]
  const newest = new Map<string, AskStatusRow>()
  const read = async (part: string[]) => {
    const { data } = await db.from('fix_change_requests').select('fix_attempt_id, status, runner, model, reason, created_at, finished_at, head_sha_before, head_sha_after').in('fix_attempt_id', part)
    for (const a of (data ?? []) as Array<AskStatusRow & { fix_attempt_id: string }>) {
      const seen = newest.get(a.fix_attempt_id)
      if (!seen || Date.parse(a.created_at) > Date.parse(seen.created_at)) newest.set(a.fix_attempt_id, a)
    }
  }
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100))
  await Promise.all(parts.map(read)).catch(() => {})
  // Read only when an ask failed, which is rare.
  const failed = [...newest].filter(([, a]) => a.status === 'needs_person').map(([id]) => id)
  const reviews = new Map<string, Array<{ head_sha: string | null; created_at: string }>>()
  for (let i = 0; i < failed.length; i += 100) {
    const { data } = await Promise.resolve(db.from('fix_reviews').select('fix_attempt_id, head_sha, created_at').in('fix_attempt_id', failed.slice(i, i + 100))).catch(() => ({ data: null }))
    for (const r of (data ?? []) as Array<{ fix_attempt_id: string; head_sha: string | null; created_at: string }>) reviews.set(r.fix_attempt_id, [...(reviews.get(r.fix_attempt_id) ?? []), r])
  }
  return new Map([...newest].map(([id, a]) => [id, askStatus(a, now, pushedAfterAsk(a, reviews.get(id) ?? []))]))
}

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

/** The reports among `reportIds` whose fix an ask is being worked on (every report of a combined fix). Throws when a read failed. */
export async function reportsWithActiveAsk(db: SupabaseClient, reportIds: readonly string[], now: Date): Promise<Set<string>> {
  if (reportIds.length === 0) return new Set()
  const { data, error } = await db.from('fix_change_request_reports').select('request_id, report_id').in('report_id', [...reportIds])
  if (error && !asksTableMissing(error)) throw new Error(`asks for changes read failed: ${error.message}`)
  const links = (data ?? []) as Array<{ request_id: string; report_id: string }>
  if (links.length === 0) return new Set()
  const { data: asks, error: asksErr } = await db
    .from('fix_change_requests')
    .select('id, status, created_at')
    .in('id', [...new Set(links.map((l) => l.request_id))])
    .in('status', ['queued', 'dispatched', 'running'])
  if (asksErr) throw new Error(`asks for changes read failed: ${asksErr.message}`)
  const active = new Set(((asks ?? []) as Array<{ id: string; status: string; created_at: string }>).filter((a) => askIsActive(a, now)).map((a) => a.id))
  return new Set(links.filter((l) => active.has(l.request_id)).map((l) => l.report_id))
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

export interface DispatchedAsk {
  id: string
  body: string
  pr_url: string
}

/**
 * The ask a fix job was made for (dispatch_metadata.ask_id), or null for any
 * other job. The job never carries the person's words: they are read here,
 * so an ask that ended, or whose words were erased, does not run.
 */
export async function askForDispatch(
  db: SupabaseClient,
  dispatch: { report_id: string; dispatch_metadata: unknown },
  now = new Date(),
): Promise<{ ok: true; ask: DispatchedAsk } | { ok: false; reason: string } | null> {
  const id = (dispatch.dispatch_metadata as { ask_id?: unknown } | null)?.ask_id
  if (typeof id !== 'string') return null
  const { data, error } = await db.from('fix_change_requests').select('id, status, runner, report_id, body, pr_url, created_at').eq('id', id).maybeSingle()
  if (error) return { ok: false, reason: 'Skipped: the changes a person asked for could not be read.' }
  const a = data as (DispatchedAsk & { status: string; runner: string; report_id: string | null; body: string | null; created_at: string }) | null
  if (!a || a.runner !== 'builtin' || a.report_id !== dispatch.report_id || !a.body || !askIsActive(a, now)) {
    return { ok: false, reason: 'Skipped: the changes a person asked for were stopped, finished or erased.' }
  }
  return { ok: true, ask: { id: a.id, body: a.body, pr_url: a.pr_url } }
}

/** The built-in fixer pushed an ask's changes: the ask is done and follows the fix that owns the pull request now. */
export async function finishAsk(db: SupabaseClient, askId: string, done: { fixAttemptId: string; headSha: string }, now = new Date()): Promise<void> {
  const at = now.toISOString()
  const { error } = await db
    .from('fix_change_requests')
    .update({ status: 'completed', head_sha_after: done.headSha, fix_attempt_id: done.fixAttemptId, reason: null, finished_at: at, updated_at: at })
    .eq('id', askId)
    .in('status', ['queued', 'dispatched', 'running'])
  // The worker tick closes it from the finished job if this write is lost.
  if (error) console.warn(JSON.stringify({ level: 'warn', msg: 'ask not marked done', askId, err: cleanText(error.message) }))
}

/** An ask a person ended, with what is needed to stop its Cursor agent. */
export interface EndedAsk {
  id: string
  project_id: string
  runner: string
  cursor_agent_id: string | null
  cursor_run_id: string | null
  key_id: string | null
  key_kind: 'pool' | 'legacy' | null
}

/** End the active ask on a fix, for good: the worker stops working on it. Throws when the write failed. */
export async function endActiveAsks(db: SupabaseClient, fixId: string, reason: string, now: Date): Promise<EndedAsk[]> {
  const at = now.toISOString()
  const { data, error } = await db
    .from('fix_change_requests')
    .update({ status: 'needs_person', reason, finished_at: at, updated_at: at, run_id: null, claimed_at: null })
    .eq('fix_attempt_id', fixId)
    .in('status', ['queued', 'dispatched', 'running'])
    .select('id, project_id, runner, cursor_agent_id, cursor_run_id, key_id, key_kind')
  if (error && !asksTableMissing(error)) throw new Error(`the changes being made could not be stopped: ${error.message}`)
  return (data ?? []) as EndedAsk[]
}

/** Why a merge waits for an ask on these fixes or this pull request, or null. A console owner or admin may merge past it with a reason. */
export async function activeAskRefusal(db: SupabaseClient, attemptIds: readonly string[], prUrl: string | null, now = new Date()): Promise<{ code: string; message: string; overridable: boolean } | null> {
  try {
    if ((await fixesWithActiveAsk(db, attemptIds, now)).size === 0 && !(prUrl && (await prHasActiveAsk(db, prUrl, now)))) return null
    return { code: 'CHANGES_IN_PROGRESS', message: 'A person asked for changes to this pull request, and an agent is making them. It can merge once they are in and reviewed.', overridable: true }
  } catch {
    return { code: 'CHANGES_UNREADABLE', message: 'Mushi Mushi could not check whether changes are being made to this pull request. Try again.', overridable: true }
  }
}
