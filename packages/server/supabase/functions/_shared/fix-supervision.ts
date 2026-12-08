/**
 * FILE: packages/server/supabase/functions/_shared/fix-supervision.ts
 * PURPOSE: The supervision strip on the Fixes queue (ADR 0132, show only):
 *          over the last 30 days, how many AI fixes shipped without a person
 *          reading the diff, who decided each fix (ADR 0124's four kinds),
 *          and how many shipped fixes regressed (ADR 0035's watch,
 *          `fix_attempts.regressed_at`). Read from `fix_decisions`,
 *          `fix_attention_events` and `fix_attempts`; no new tables. Nothing
 *          reads it to merge, hold or dispatch.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isReadRow } from './diff-read-gate.ts'
import type { DeciderKind } from './fix-decisions.ts'

const SUPERVISION_DAYS = 30
const DAY_MS = 86_400_000

interface FixSupervision {
  days: number
  /** Fixes merged or folded in the window. */
  shipped: number
  /** Of those, how many no person read before the decision; null when attention could not be read. */
  shippedUnread: number | null
  /** Every decision in the window, by who made it. */
  byKind: Record<DeciderKind, number>
  /** Of the shipped fixes, how many the regression watch flagged; null when it could not be read. */
  regressed: number | null
}

interface DecisionRow {
  fix_attempt_id: string
  decision: string
  decided_by_kind: string
  decided_at: string
}

interface AttentionRow {
  fix_attempt_id: string
  source: string
  actor_kind: string
  dwell_bucket: string | null
  state: string | null
  at: string
}

/** Pure: the strip's numbers from the rows. */
export function summarizeSupervision(
  decisions: readonly DecisionRow[],
  attention: readonly AttentionRow[] | null,
  regressedIds: ReadonlySet<string> | null,
): FixSupervision {
  const byKind: Record<DeciderKind, number> = { person: 0, fold_agent: 0, mushi_policy: 0, external: 0 }
  const shipped = decisions.filter((d) => d.decision === 'merged' || d.decision === 'folded')
  for (const d of decisions) if (d.decided_by_kind in byKind) byKind[d.decided_by_kind as DeciderKind]++
  let shippedUnread: number | null = null
  if (attention) {
    const firstRead = new Map<string, number>()
    for (const r of attention) {
      if (!isReadRow(r)) continue
      const t = Date.parse(r.at)
      const prev = firstRead.get(r.fix_attempt_id)
      if (Number.isFinite(t) && (prev === undefined || t < prev)) firstRead.set(r.fix_attempt_id, t)
    }
    shippedUnread = shipped.filter((d) => {
      const read = firstRead.get(d.fix_attempt_id)
      return read === undefined || read > Date.parse(d.decided_at)
    }).length
  }
  const regressed = regressedIds ? shipped.filter((d) => regressedIds.has(d.fix_attempt_id)).length : null
  return { days: SUPERVISION_DAYS, shipped: shipped.length, shippedUnread, byKind, regressed }
}

/** The strip for one app; null when the decisions cannot be read (before ADR 0124's migration). */
export async function loadFixSupervision(db: SupabaseClient, projectId: string, now = new Date()): Promise<FixSupervision | null> {
  const since = new Date(now.getTime() - SUPERVISION_DAYS * DAY_MS).toISOString()
  // Attention from before the window can still be the read that preceded a decision in it.
  const attentionSince = new Date(now.getTime() - 2 * SUPERVISION_DAYS * DAY_MS).toISOString()
  const [decisions, attention, regressed] = await Promise.all([
    db.from('fix_decisions').select('fix_attempt_id, decision, decided_by_kind, decided_at').eq('project_id', projectId).gte('decided_at', since).limit(2000),
    db.from('fix_attention_events').select('fix_attempt_id, source, actor_kind, dwell_bucket, state, at').eq('project_id', projectId).eq('actor_kind', 'person').gte('at', attentionSince).limit(5000),
    db.from('fix_attempts').select('id').eq('project_id', projectId).not('regressed_at', 'is', null).gte('regressed_at', since).limit(2000),
  ])
  if (decisions.error) return null
  return summarizeSupervision(
    (decisions.data ?? []) as DecisionRow[],
    attention.error ? null : ((attention.data ?? []) as AttentionRow[]),
    regressed.error ? null : new Set(((regressed.data ?? []) as Array<{ id: string }>).map((r) => r.id)),
  )
}
