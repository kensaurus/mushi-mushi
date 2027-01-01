/**
 * FILE: packages/server/supabase/functions/_shared/verified-read.ts
 * PURPOSE: A person's verified decision on a fix's head (R4-2; ADR 0132 as amended by the lead, on
 *          the owner's delegation, 2026-12-10): the only read the merge queue, release trains and
 *          the verified merge accept for a fix that needs a person's read. A minute's console view
 *          is something an agent driving the owner's signed-in browser can produce, so for these
 *          merges, which no person watches, views stay attention signals only.
 *
 *   recordVerifiedReads  a proof was claimed for these fixes ("I read it: fine", a console merge or
 *                        approval with the check, queueing with the check): one row per fix, pinned
 *                        to the fix's current head. Then the queue rows this gate blocked move on.
 *   readVerifiedRead     the reader diff-read-db.ts uses for a service caller.
 *
 * Never throws: a failed write leaves the fix waiting for a person, never merging unread.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('verified-read')

export type VerifiedReadVia = 'hold_fine' | 'merge' | 'approve' | 'queue'

/**
 * Record that a verified person decided these fixes at their current heads. Returns the attempt ids
 * recorded. `attemptIds` are fix attempts; each is pinned to its own commit_sha (none: skipped).
 */
export async function recordVerifiedReads(
  db: SupabaseClient,
  /** `heads`: the commit the person's page showed, by fix, where the page names it. */
  input: { attemptIds: readonly string[]; proofId: string; userId: string; via: VerifiedReadVia; heads?: Readonly<Record<string, string>> },
): Promise<string[]> {
  const ids = [...new Set(input.attemptIds.filter(Boolean))]
  if (ids.length === 0 || !input.proofId) return []
  try {
    const { data, error } = await db.from('fix_attempts').select('id, project_id, commit_sha').in('id', ids)
    if (error) throw new Error(error.message)
    const rows = ((data ?? []) as Array<{ id: string; project_id: string; commit_sha: string | null }>)
      .map((a) => ({ ...a, commit_sha: input.heads?.[a.id] ?? a.commit_sha }))
      .filter((a) => typeof a.commit_sha === 'string' && a.commit_sha.length > 0)
      .map((a) => ({ fix_attempt_id: a.id, project_id: a.project_id, head_sha: a.commit_sha, proof_id: input.proofId, user_id: input.userId, via: input.via }))
    if (rows.length === 0) return []
    const { error: upErr } = await db.from('fix_verified_reads').upsert(rows, { onConflict: 'fix_attempt_id,head_sha,proof_id', ignoreDuplicates: true })
    if (upErr) throw new Error(upErr.message)
    return rows.map((r) => r.fix_attempt_id)
  } catch (err) {
    log.warn('verified read not recorded', { err: errorForLog(err) })
    return []
  }
}

/** Whether a verified person decided one of these attempts at this head. */
export async function readVerifiedRead(db: SupabaseClient, attemptIds: readonly string[], headSha: string): Promise<'read' | 'not_read' | 'unavailable'> {
  try {
    const { data, error } = await db.from('fix_verified_reads').select('fix_attempt_id').in('fix_attempt_id', [...attemptIds]).eq('head_sha', headSha).limit(1)
    if (error) return 'unavailable'
    return (data ?? []).length > 0 ? 'read' : 'not_read'
  } catch {
    return 'unavailable'
  }
}
