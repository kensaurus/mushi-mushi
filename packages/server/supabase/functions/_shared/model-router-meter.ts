// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-meter.ts
 * PURPOSE: Measured cost for the role router (ADR 0140): each routed run's share of its account's
 *          meter rise. Kept apart from model-router-db.ts so the meter refresh (cursor-usage-db.ts,
 *          bundled into the api functions) loads nothing else of the router.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { CursorPool, CursorUsage } from './cursor-usage.ts'

/**
 * Share a meter's rise between two readings among the routed runs on that key that finished in
 * between, by run time (Cursor reports no per-run usage, verified 2026-12-15: GET
 * /v1/agents/:id/runs/:runId carries durationMs and no tokens or credit). Other use of the
 * account in the window (a person's editor) lands on these runs too: the measured cost is an
 * upper bound, stated as such in ADR 0140.
 */
export function apportionMeterDelta(
  before: CursorUsage,
  after: CursorUsage,
  runs: ReadonlyArray<{ id: string; pool: CursorPool | null; duration_ms: number | null }>,
): Array<{ id: string; pct: number }> {
  if (before.resetAt !== after.resetAt) return []
  const out: Array<{ id: string; pct: number }> = []
  for (const pool of ['first', 'other'] as const) {
    const b = pool === 'first' ? before.first : before.other
    const a = pool === 'first' ? after.first : after.other
    const mine = runs.filter((r) => r.pool === pool)
    if (b === null || a === null || !mine.length) continue
    const delta = Math.max(0, a - b)
    const weights = mine.map((r) => Math.max(1, r.duration_ms ?? 1))
    const total = weights.reduce((s, w) => s + w, 0)
    mine.forEach((r, i) => out.push({ id: r.id, pct: (delta * weights[i]!) / total }))
  }
  return out
}

/** After a new meter reading: store each finished routed run's share of the rise. */
export async function storeMeasuredShares(db: SupabaseClient, keyId: string, before: CursorUsage | null, after: CursorUsage): Promise<number> {
  if (!before) return 0
  const { data, error } = await db
    .from('model_router_decisions')
    .select('id, pool, run_duration_ms')
    .eq('key_id', keyId)
    .is('measured_pct', null)
    .gt('run_finished_at', before.at)
    .lte('run_finished_at', after.at)
    .limit(200)
  if (error) return 0
  const shares = apportionMeterDelta(before, after, ((data ?? []) as Array<{ id: string; pool: CursorPool | null; run_duration_ms: number | null }>).map((r) => ({ id: r.id, pool: r.pool, duration_ms: r.run_duration_ms })))
  for (const s of shares) await db.from('model_router_decisions').update({ measured_pct: s.pct }).eq('id', s.id)
  return shares.length
}
