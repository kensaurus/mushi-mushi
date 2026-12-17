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
 *
 *          Changes a person asked for and review changes run on the same accounts, so they take
 *          their share too (fix_change_requests and fix_review_followups `measured_pct`). Before
 *          2026-12-17 theirs landed on whatever review ran beside them.
 *
 *          A run nobody closed counts for RUN_COUNTS_MS at most. Four runs whose end was never
 *          stored took 74 points of two accounts between them, a share of every rise for two days.
 *          Such a run is closed with `measure_note` 'end_unknown': its share is not a price, so the
 *          router's costs and pacing leave it out.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { capsOf, poolForModel, type CursorPool, type CursorUsage } from './cursor-usage.ts'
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
/** The longest a run counts with no stored end. The longest real one took 50 minutes (2026-12-17). */
export const RUN_COUNTS_MS = 2 * 3_600_000

/** When a run stops counting: its stored end, else RUN_COUNTS_MS after it started. */
export function countsUntil(startedAt: string, finishedAt: string | null): number {
  return finishedAt ? Date.parse(finishedAt) : Date.parse(startedAt) + RUN_COUNTS_MS
}

/** The two other kinds of agent run an account pays for, and where each keeps its share. */
const OTHER_RUNS = ['fix_change_requests', 'fix_review_followups'] as const

interface OtherRun extends MeteredRun {
  table: (typeof OTHER_RUNS)[number]
  share: number
  /** The table has no `measured_pct` yet (before migration 20261218270000): counted, not stored. */
  stored: boolean
}

async function otherRuns(db: SupabaseClient, keyId: string, since: string, after: CursorUsage): Promise<OtherRun[]> {
  const out: OtherRun[] = []
  for (const table of OTHER_RUNS) {
    const read = (cols: string) => db.from(table).select(cols).eq('key_id', keyId).not('cursor_agent_id', 'is', null).gte('dispatched_at', since).lt('dispatched_at', after.at).limit(300)
    let stored = true
    let res = await read('id, model, dispatched_at, finished_at, measured_pct')
    if (res.error) {
      stored = false
      res = await read('id, model, dispatched_at, finished_at')
    }
    for (const r of (res.error ? [] : (res.data ?? [])) as unknown as Array<{ id: string; model: string | null; dispatched_at: string; finished_at: string | null; measured_pct?: number | string | null }>) {
      out.push({ id: r.id, pool: poolForModel(r.model, after), started_at: r.dispatched_at, finished_at: new Date(countsUntil(r.dispatched_at, r.finished_at)).toISOString(), table, share: Number(r.measured_pct ?? 0), stored })
    }
  }
  return out
}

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
  const windowStart = Date.parse(before.at)
  const rows = ((data ?? []) as Array<{ id: string; pool: CursorPool | null; created_at: string; run_started_at: string | null; run_finished_at: string | null; measured_pct: number | string | null }>)
    .map((r) => ({ ...r, started: r.run_started_at ?? r.created_at }))
  // Close what nobody closed. It stays out of the pacing below: its share is not what it cost.
  for (const r of rows) {
    const until = countsUntil(r.started, r.run_finished_at)
    if (r.run_finished_at || until > Date.parse(after.at)) continue
    await closeUnknown(db, r.id, new Date(until).toISOString())
  }
  const counted = rows.filter((r) => countsUntil(r.started, r.run_finished_at) > windowStart)
  const others = (await otherRuns(db, keyId, since, after)).filter((r) => Date.parse(r.finished_at!) > windowStart)
  const shares = apportionMeterDelta(before, after, [
    ...counted.map((r) => ({ id: r.id, pool: r.pool, started_at: r.started, finished_at: new Date(countsUntil(r.started, r.run_finished_at)).toISOString() })),
    ...others,
  ])
  const total = new Map<string, number>()
  for (const s of shares) {
    const other = others.find((x) => x.id === s.id)
    if (other) {
      if (other.stored) await db.from(other.table).update({ measured_pct: other.share + s.pct }).eq('id', s.id)
      continue
    }
    const r = counted.find((x) => x.id === s.id)!
    const next = Number(r.measured_pct ?? 0) + s.pct
    total.set(s.id, next)
    await db.from('model_router_decisions').update({ measured_pct: next }).eq('id', s.id)
  }
  // Runs that ended inside this window: their cost is final, one pacing step each.
  const ended = counted.filter((r) => r.run_finished_at && Date.parse(r.run_finished_at) <= Date.parse(after.at) && r.pool)
  for (const r of ended) {
    const spent = total.get(r.id) ?? Number(r.measured_pct ?? 0)
    await paceOnce(db, keyId, r.pool!, spent, after, caps).catch(() => null)
  }
  return shares.length
}

/** Close a run whose end nobody stored, and say so; a database without the note column only gets the end. */
async function closeUnknown(db: SupabaseClient, id: string, at: string): Promise<void> {
  const close = (patch: Record<string, unknown>) => db.from('model_router_decisions').update(patch).eq('id', id).is('run_finished_at', null)
  const { error } = await close({ run_finished_at: at, measure_note: 'end_unknown' })
  // Without the column its inflated share would read as a price, so it is cleared instead.
  if (error) await close({ run_finished_at: at, measured_pct: null })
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

export { markRouterRunFinished } from './model-router-run.ts'
