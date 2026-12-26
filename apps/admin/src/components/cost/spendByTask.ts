/**
 * FILE: apps/admin/src/components/cost/spendByTask.ts
 * PURPOSE: What the AI cost each day, split into the task that cost the most and everything else, from the
 *          summary the page already loads, which adds up every call. A call without a known price is counted,
 *          never added as $0.
 */

import type { SummaryRow } from './types'

const DAY_MS = 86_400_000

export interface SpendByTask {
  /** Spend per day in USD, oldest first, ending today (UTC). */
  values: number[]
  totalUsd: number
  /** The most expensive task in the window; null when nothing was spent. */
  top: { operation: string; usd: number; values: number[] } | null
  /** Tasks in the window that cost anything. */
  tasks: number
  /** Calls in the window with no known price: in none of the values. */
  unpricedCalls: number
}

export function spendByTask(rows: readonly SummaryRow[], now: number = Date.now(), windowDays = 14): SpendByTask {
  const days = Array.from({ length: windowDays }, (_, i) => new Date(now - (windowDays - 1 - i) * DAY_MS).toISOString().slice(0, 10))
  const at = new Map(days.map((d, i) => [d, i]))
  const byTask = new Map<string, number[]>()
  const values = days.map(() => 0)
  let unpricedCalls = 0
  for (const r of rows) {
    const i = at.get(r.day.slice(0, 10))
    if (i === undefined) continue
    unpricedCalls += r.unpriced_calls ?? 0
    const usd = Number(r.total_cost_usd)
    if (!(usd > 0)) continue
    values[i]! += usd
    const task = byTask.get(r.operation) ?? days.map(() => 0)
    task[i]! += usd
    byTask.set(r.operation, task)
  }
  const sum = (v: readonly number[]) => v.reduce((a, b) => a + b, 0)
  const ranked = [...byTask].map(([operation, v]) => ({ operation, usd: sum(v), values: v })).sort((a, b) => b.usd - a.usd)
  return { values, totalUsd: sum(values), top: ranked[0] ?? null, tasks: ranked.length, unpricedCalls }
}
