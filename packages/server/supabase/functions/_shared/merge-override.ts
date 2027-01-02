/**
 * FILE: packages/server/supabase/functions/_shared/merge-override.ts
 * PURPOSE: "Merged over a hold by an account with owner or admin rights: <reason>". It names nobody and shows no mail
 *          address; the audit trail does. The reason a person gave for merging past a gate is stored only in the audit log (gated-merge.ts writes it), so the bug and its fix timeline read it
 *          from there, for whoever may read that audit log and nobody else (ADR 0090: owners and admins
 *          every row, other members their own). What the AI review still asked for at that moment comes from
 *          fix_reviews, one row per fix that a later review writes over. So it is said only when that row is about
 *          the very commit that was merged and is older than the merge.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { NIL_UUID } from './user-display.ts'

/** One thing the AI review still asked for: a finding, something users lose, or a decision. */
export interface OpenPoint {
  kind: 'decision' | 'blocker' | 'major' | 'minor' | 'removes'
  text: string
}

export interface MergeOverride {
  /** "Merged over a hold by an account with owner or admin rights". */
  said: string
  /** The reason as it was typed; null when none was stored. */
  reason: string | null
  at: string
  /** What was still open. Absent when the stored review is not provably the one that was passed. */
  points?: OpenPoint[]
}

/** Whose audit rows the caller may read: every one, only their own, or none. */
export type AuditReader = { rows: 'all' } | { rows: 'own'; actorId: string } | { rows: 'none' }

export interface MergeAuditRow {
  actor_id: string | null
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

/** Who merged, by their rights. Only an owner or an admin gets past a gate (fix-review.ts overrideRefusal); anyone in the team may merge before the review. */
function byWhom(row: MergeAuditRow): string {
  const meta = row.metadata ?? {}
  if (meta.auth_method === 'service' || row.actor_type === 'system' || row.actor_id === NIL_UUID) return ' by a rule of Mushi Mushi'
  return meta.review_override === true || Array.isArray(meta.gate_overrides) ? ' by an account with owner or admin rights' : ''
}

export function mergeOverrideOf(row: MergeAuditRow): MergeOverride | null {
  const past = wentPast(row.metadata ?? {})
  if (!past) return null
  const reason = row.metadata?.override_reason
  return {
    said: `Merged ${past}${byWhom(row)}`,
    reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
    at: row.created_at,
  }
}

interface ReviewPointsRow {
  findings: unknown
  removes_behavior: unknown
  needs_human_decision: unknown
}

const FINDING_ORDER = ['blocker', 'major', 'minor'] as const

/** A decision first, then the findings by weight, then what users lose. */
export function openPointsOf(review: ReviewPointsRow): OpenPoint[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const findings = list(review.findings) as Array<{ severity?: unknown; issue?: unknown } | null>
  const points: Array<{ kind: OpenPoint['kind']; text: unknown }> = [
    { kind: 'decision', text: review.needs_human_decision },
    ...FINDING_ORDER.flatMap((kind) => findings.filter((f) => f?.severity === kind).map((f) => ({ kind, text: f?.issue }))),
    ...list(review.removes_behavior).map((text) => ({ kind: 'removes' as const, text })),
  ]
  return points.flatMap(({ kind, text }) => (typeof text === 'string' && text.trim() ? [{ kind, text: text.trim() }] : []))
}

/** What the review that was passed still asked for; empty when the stored one is about another commit or came later. */
async function loadOpenPoints(db: SupabaseClient, projectId: string, attemptIds: readonly string[], row: MergeAuditRow): Promise<OpenPoint[]> {
  const meta = row.metadata ?? {}
  const head = meta.merged_head_sha
  if (meta.review_override !== true || typeof head !== 'string' || !head) return []
  const { data, error } = await db
    .from('fix_reviews')
    .select('findings, removes_behavior, needs_human_decision')
    .eq('project_id', projectId)
    .in('fix_attempt_id', [...attemptIds])
    .eq('head_sha', head)
    .lte('reviewed_at', row.created_at)
    .limit(1)
  return error || !data?.[0] ? [] : openPointsOf(data[0] as ReviewPointsRow)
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
    .select('actor_id, actor_type, resource_id, metadata, created_at')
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
  const override = row ? mergeOverrideOf(row) : null
  if (!row || !override) return null
  // A combined fix is reviewed once, on its lead: the merge names every attempt it carried.
  const carried = row.metadata?.fix_attempt_ids
  const ids = [...new Set([...fix.attemptIds, ...(Array.isArray(carried) ? carried.filter((id): id is string => typeof id === 'string') : [])])]
  const points = await loadOpenPoints(db, fix.projectId, ids, row)
  return points.length > 0 ? { ...override, points } : override
}
