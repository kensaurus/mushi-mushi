// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-meter.ts
 * PURPOSE: Measured cost and pacing for the role router (ADR 0140): each routed run's share of its
 *          account's meter rise, the run's end, and the dual pacing multiplier μ per pool. Kept
 *          apart from model-router-db.ts so the meter refresh (cursor-usage-db.ts) and the shared
 *          cloud-agent outcome path (agent-adapters.ts), both bundled into the api functions, load
 *          nothing else of the router.
 *
 *          Cursor reports no per-run usage (verified 2026-12-15: GET /v1/agents/:id/runs/:runId
 *          carries durationMs, no tokens or credit). So a pool's rise between two meter readings is
 *          shared among the routed runs that were RUNNING in that window, by how long each ran in
 *          it; a run's measured cost is the sum of its shares. Other use of the account in the
 *          window (a person's editor) lands on these runs too: the measure is an upper bound.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { capsOf, type CursorPool, type CursorUsage } from './cursor-usage.ts'
import { log } from './logger.ts'
import { paceStep, poolPressure, targetSpendPerRun } from './model-router-pacing.ts'

export interface MeteredRun {
  id: string
  pool: CursorPool | null
  started_at: string
  /** null while it still runs. */
  finished_at: string | null
}

/**
 * Each run's share of each pool's rise between two readings of the same cycle, weighted by the
 * time it ran inside the window (a run still going counts to the later reading).
 */
export function apportionMeterDelta(before: CursorUsage, after: CursorUsage, runs: readonly MeteredRun[]): Array<{ id: string; pct: number }> {
  if (before.resetAt !== after.resetAt) return []
  const t0 = Date.parse(before.at)
  const t1 = Date.parse(after.at)
  if (!(t1 > t0)) return []
  const out: Array<{ id: string; pct: number }> = []
  for (const pool of ['first', 'other'] as const) {
    const b = pool === 'first' ? before.first : before.other
    const a = pool === 'first' ? after.first : after.other
    if (b === null || a === null) continue
    const overlap = runs
      .filter((r) => r.pool === pool)
      .map((r) => {
        const s = Math.max(t0, Date.parse(r.started_at))
        const e = Math.min(t1, r.finished_at ? Date.parse(r.finished_at) : t1)
        return { id: r.id, w: Math.max(0, e - s) }
      })
      .filter((x) => x.w > 0)
    const total = overlap.reduce((s, x) => s + x.w, 0)
    if (!total) continue
    const delta = Math.max(0, a - b)
    for (const x of overlap) out.push({ id: x.id, pct: (delta * x.w) / total })
  }
  return out
}

const PACING_WINDOW_MS = 7 * 86_400_000

/**
 * After a new meter reading: add each routed run's share of the rise to its measured cost, then,
 * for each run that ended in the window (its cost is now final), take one pacing step on its pool:
 * μ ← max(0, μ + η·(c/ρ − 1)), ρ = the pool's room ÷ the routed runs expected before the reset.
 */
export async function storeMeasuredShares(
  db: SupabaseClient,
  keyId: string,
  before: CursorUsage | null,
  after: CursorUsage,
  caps: { usage_cap_first?: unknown; usage_cap_other?: unknown } | null = null,
): Promise<number> {
  if (!before) return 0
  const since = new Date(Date.parse(after.at) - 2 * 86_400_000).toISOString()
  const { data, error } = await db
    .from('model_router_decisions')
    .select('id, pool, created_at, run_started_at, run_finished_at, measured_pct, run_agent_id')
    .eq('key_id', keyId)
    .not('run_agent_id', 'is', null)
    .gte('created_at', since)
    .lt('created_at', after.at)
    .limit(300)
  if (error) return 0
  const rows = ((data ?? []) as Array<{ id: string; pool: CursorPool | null; created_at: string; run_started_at: string | null; run_finished_at: string | null; measured_pct: number | string | null }>)
    .filter((r) => !r.run_finished_at || Date.parse(r.run_finished_at) > Date.parse(before.at))
  const shares = apportionMeterDelta(before, after, rows.map((r) => ({ id: r.id, pool: r.pool, started_at: r.run_started_at ?? r.created_at, finished_at: r.run_finished_at })))
  const total = new Map<string, number>()
  for (const s of shares) {
    const r = rows.find((x) => x.id === s.id)!
    const next = Number(r.measured_pct ?? 0) + s.pct
    total.set(s.id, next)
    await db.from('model_router_decisions').update({ measured_pct: next }).eq('id', s.id)
  }
  // Runs that ended inside this window: their cost is final, one pacing step each.
  const ended = rows.filter((r) => r.run_finished_at && Date.parse(r.run_finished_at) <= Date.parse(after.at) && r.pool)
  for (const r of ended) {
    const spent = total.get(r.id) ?? Number(r.measured_pct ?? 0)
    await paceOnce(db, keyId, r.pool!, spent, after, caps).catch(() => null)
  }
  return shares.length
}

async function paceOnce(db: SupabaseClient, keyId: string, pool: CursorPool, spent: number, usage: CursorUsage, capsRow: { usage_cap_first?: unknown; usage_cap_other?: unknown } | null): Promise<void> {
  const caps = capsOf(capsRow)
  const now = new Date(usage.at)
  const pr = poolPressure(usage, pool, pool === 'first' ? caps.first : caps.other, now)
  const { count } = await db
    .from('model_router_decisions')
    .select('id', { count: 'exact', head: true })
    .eq('key_id', keyId)
    .eq('pool', pool)
    .not('run_agent_id', 'is', null)
    .gte('created_at', new Date(now.getTime() - PACING_WINDOW_MS).toISOString())
  const rho = targetSpendPerRun(pr.headroom, pr.daysLeft, (count ?? 0) / 7)
  const { data } = await db.from('model_router_pacing').select('mu, updates').eq('key_id', keyId).eq('pool', pool).maybeSingle()
  const cur = (data as { mu?: number | string; updates?: number } | null) ?? null
  const mu = paceStep(Number(cur?.mu ?? 0), cur?.updates ?? 0, spent, rho)
  await db.from('model_router_pacing').upsert({ key_id: keyId, pool, mu, updates: (cur?.updates ?? 0) + 1, updated_at: now.toISOString() }, { onConflict: 'key_id,pool' })
}

const missing = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(e.code ?? '') || /does not exist|Could not find/i.test(e.message ?? ''))

/**
 * A routed run ended: when, and for how long. The first caller wins (the poller, the webhook or the
 * GitHub indexer, whichever closes the attempt first). Best effort, never throws.
 */
export async function markRouterRunFinished(
  db: SupabaseClient,
  where: { attemptId: string; role: 'plan' | 'write' | 'review'; reviewId?: string | null },
  durationMs: number | null,
  now = new Date(),
): Promise<void> {
  try {
    let q = db
      .from('model_router_decisions')
      .update({ run_finished_at: now.toISOString(), run_duration_ms: durationMs !== null && Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs)) : null })
      .eq('fix_attempt_id', where.attemptId)
      .eq('role', where.role)
      .is('run_finished_at', null)
      .not('run_agent_id', 'is', null)
    if (where.reviewId) q = q.eq('fix_review_id', where.reviewId)
    const { error } = await q
    if (error && !missing(error)) log.child('model-router').warn('run end not stored', { attemptId: where.attemptId, err: error.message })
  } catch {
    // best effort
  }
}
