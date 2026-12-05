/**
 * FILE: packages/server/supabase/functions/_shared/merge-queue-settle.ts
 * PURPOSE: Take merge-queue rows whose pull request is already closed or
 *          merged out of the queue (2026-12-04). Rows of PRs closed in
 *          October and November stayed "queued": the train tick only looks
 *          at a repo's PRs when it builds a train, and a held train, a
 *          missing token or a PR GitHub no longer returns skipped them. The
 *          panel counted them in "next train leaves within a few minutes".
 *
 *          The fix's own record (`fix_attempts.pr_state`, `merged_at`) is
 *          enough to know, so this needs no GitHub call. The merge-queue
 *          tick runs it first, and GET /v1/admin/merge-queue runs it on read.
 *          A row in a release train (`train_id`) or leased by a running tick
 *          is left to that train or tick.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Queue states that still wait to merge. */
export const ACTIVE_QUEUE_STATES = ['queued', 'waiting', 'resolving', 'blocked'] as const

export const CLOSED_DETAIL = 'The pull request was closed without merging.'
export const MERGED_ELSEWHERE_DETAIL = 'Merged outside the queue.'

export interface SettleRow {
  id: string
  fix_attempt_id: string
  state: string
  train_id?: string | null
  claimed_until?: string | null
}

export interface SettledRow {
  state: 'removed' | 'merged'
  detail: string
  merged_at: string | null
}

/** What a queue row becomes, given its fix's PR state; null = it stays. */
export function settledState(attempt: { pr_state: string | null; merged_at: string | null } | undefined): SettledRow | null {
  if (!attempt) return null
  if (attempt.merged_at || attempt.pr_state === 'merged') {
    return { state: 'merged', detail: MERGED_ELSEWHERE_DETAIL, merged_at: attempt.merged_at }
  }
  if (attempt.pr_state === 'closed') return { state: 'removed', detail: CLOSED_DETAIL, merged_at: null }
  return null
}

/**
 * Marks each active row whose PR is closed or merged, and returns what each
 * changed row became (by row id). A failed read changes nothing.
 */
export async function settleClosedQueueRows(
  db: SupabaseClient,
  rows: ReadonlyArray<SettleRow>,
  nowIso: string = new Date().toISOString(),
): Promise<Map<string, SettledRow>> {
  const out = new Map<string, SettledRow>()
  const candidates = rows.filter(
    (r) =>
      (ACTIVE_QUEUE_STATES as readonly string[]).includes(r.state) &&
      !r.train_id &&
      !(r.claimed_until && r.claimed_until >= nowIso),
  )
  if (candidates.length === 0) return out
  const ids = [...new Set(candidates.map((r) => r.fix_attempt_id))]
  const attempts = new Map<string, { pr_state: string | null; merged_at: string | null }>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('fix_attempts').select('id, pr_state, merged_at').in('id', ids.slice(i, i + 100))
    if (error) return out
    for (const a of (data ?? []) as Array<{ id: string; pr_state: string | null; merged_at: string | null }>) attempts.set(a.id, a)
  }
  for (const r of candidates) {
    const next = settledState(attempts.get(r.fix_attempt_id))
    if (!next) continue
    // Compare-and-set: a row a person or a tick moved since the read stays as they left it.
    const { data, error } = await db
      .from('fix_merge_queue')
      .update({ state: next.state, detail: next.detail, merged_at: next.merged_at, updated_at: nowIso, claimed_until: null })
      .eq('id', r.id)
      .eq('state', r.state)
      .is('train_id', null)
      .select('id')
    if (error || !data || (data as unknown[]).length === 0) continue
    out.set(r.id, next)
  }
  return out
}
