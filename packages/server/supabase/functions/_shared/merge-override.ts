/**
 * FILE: packages/server/supabase/functions/_shared/merge-override.ts
 * PURPOSE: "Merged over a hold by <who>: <reason>". The reason a person gave for merging past a gate is
 *          stored only in the audit log (gated-merge.ts writes it), so the bug and its fix timeline read it
 *          from there, for whoever may read that audit log and nobody else (ADR 0090: owners and admins
 *          every row, other members their own).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { resolveUserDisplays, NIL_UUID } from './user-display.ts'

export interface MergeOverride {
  /** "Merged over a hold by Sam". */
  said: string
  /** The reason as it was typed; null when none was stored. */
  reason: string | null
  at: string
}

/** Whose audit rows the caller may read: every one, only their own, or none. */
export type AuditReader = { rows: 'all' } | { rows: 'own'; actorId: string } | { rows: 'none' }

export interface MergeAuditRow {
  actor_id: string | null
  actor_email: string | null
  actor_type: string | null
  resource_id: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

/** The audit row is written right after GitHub answers the merge. */
const AROUND_MERGE_MS = 10 * 60_000
const MERGE_ACTIONS = ['fix.merge', 'pull_request.merged']

/** What the merge went past, in words; null for a merge that passed every gate. */
function wentPast(meta: Record<string, unknown>): string | null {
  if (meta.review_override === true) {
    if (meta.review_state === 'hold') return 'over a hold'
    if (meta.review_state === 'fix_first') return 'over the AI review’s “fix first”'
    if (meta.review_state === 'stale') return 'over an AI review of an older commit'
    return 'over the AI review'
  }
  if (meta.merged_before_review === true) return 'before its AI review was done'
  const gates = Array.isArray(meta.gate_overrides) ? meta.gate_overrides.length : 0
  if (gates > 0) return gates === 1 ? 'over a failed check' : `over ${gates} failed checks`
  return null
}

/** Who merged. Rows from before the way of signing in was stored cannot tell a person from their key. */
function byWhom(row: MergeAuditRow, name: string | null): string {
  const how = row.metadata?.auth_method
  if (how === 'service' || row.actor_type === 'system' || row.actor_id === NIL_UUID) return 'by a rule of Mushi Mushi'
  const who = name ?? 'someone who is not in this team now'
  if (how === 'apiKey' || row.actor_type === 'api_key') return `by a key of ${who}`
  return how === 'jwt' ? `by ${who}` : `in the name of ${who}`
}

export function mergeOverrideOf(row: MergeAuditRow, name: string | null): MergeOverride | null {
  const past = wentPast(row.metadata ?? {})
  if (!past) return null
  const reason = row.metadata?.override_reason
  return {
    said: `Merged ${past} ${byWhom(row, name)}`,
    reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
    at: row.created_at,
  }
}

/** The override a merged fix carries, or null: none, none the caller may read, or the log could not be read. */
export async function loadMergeOverride(
  db: SupabaseClient,
  fix: { projectId: string; attemptIds: readonly string[]; mergedAt: string | null | undefined },
  reader: AuditReader,
): Promise<MergeOverride | null> {
  const merged = Date.parse(fix.mergedAt ?? '')
  if (reader.rows === 'none' || !Number.isFinite(merged)) return null
  let q = db
    .from('audit_logs')
    .select('actor_id, actor_email, actor_type, resource_id, metadata, created_at')
    .eq('project_id', fix.projectId)
    .in('action', MERGE_ACTIONS)
    .gte('created_at', new Date(merged - AROUND_MERGE_MS).toISOString())
    .lte('created_at', new Date(merged + AROUND_MERGE_MS).toISOString())
  if (reader.rows === 'own') q = q.eq('actor_id', reader.actorId)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(100)
  if (error) return null
  const row = ((data ?? []) as MergeAuditRow[]).find((r) => {
    const carried = r.metadata?.fix_attempt_ids
    const ids = [r.resource_id, ...(Array.isArray(carried) ? carried : [])]
    return ids.some((id) => fix.attemptIds.includes(id as string)) && wentPast(r.metadata ?? {}) !== null
  })
  if (!row) return null
  const person = row.actor_id
    ? (await resolveUserDisplays(db as unknown as Parameters<typeof resolveUserDisplays>[0], [row.actor_id])).get(row.actor_id)
    : undefined
  return mergeOverrideOf(row, person?.name ?? row.actor_email ?? person?.email ?? null)
}
