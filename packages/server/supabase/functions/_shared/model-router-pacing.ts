// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-pacing.ts
 * PURPOSE: The role router's pool arithmetic (ADR 0140): room, days left, pace, the share per run
 *          that lasts to the reset, and the dual pacing step. Tiny and pure, so the meter refresh
 *          (bundled into the api functions) loads it without the optimiser.
 */

import type { CursorPool, CursorUsage } from './cursor-usage.ts'

const DAY_MS = 86_400_000

export interface PoolPressure {
  state: 'no_reading' | 'at_cap' | 'ok'
  /** Percent points left before the cap. */
  headroom: number
  daysLeft: number
  /** Percent points a day since the cycle began. */
  perDay: number
}

/** The cycle start: one calendar month before the reset (Cursor plans reset monthly). */
export function cycleStart(resetAt: string): Date {
  const d = new Date(resetAt)
  d.setUTCMonth(d.getUTCMonth() - 1)
  return d
}

/** One pool of one account: room before its cap, days to its reset, pace since the cycle began. */
export function poolPressure(u: CursorUsage | null, pool: CursorPool, cap: number, now: Date): PoolPressure {
  const none: PoolPressure = { state: 'no_reading', headroom: 0, daysLeft: 0, perDay: 0 }
  if (!u || !u.resetAt) return none
  const used = pool === 'first' ? (u.first ?? u.total) : (u.other ?? u.total)
  if (used === null) return none
  const headroom = cap - (u.onDemand?.enabled ? 1 : 0) - used
  const daysLeft = Math.max(0, (Date.parse(u.resetAt) - now.getTime()) / DAY_MS)
  const elapsed = Math.max(1, (now.getTime() - cycleStart(u.resetAt).getTime()) / DAY_MS)
  return { state: headroom <= 0 ? 'at_cap' : 'ok', headroom, daysLeft, perDay: used / elapsed }
}

/**
 * The pool's spend per run that lasts to the reset: room ÷ the routed runs expected before it
 * (their recent rate × days left, at least one).
 */
export function targetSpendPerRun(headroom: number, daysLeft: number, runsPerDay: number): number {
  const expected = Math.max(1, runsPerDay * daysLeft)
  return Math.max(0, headroom) / expected
}

/**
 * One dual (mirror) descent step on the pool's pacing multiplier μ (Balseiro & Gur): a run that
 * spent more than its share ρ raises μ, one that spent less lowers it, never below 0. Step
 * η = 1/√(n + 1) after n updates. λ_pace = λ_opp·μ, so the step is in units of the share.
 */
export function paceStep(mu: number, n: number, spent: number, rho: number): number {
  if (!(rho > 0)) return Math.max(0, mu + 1 / Math.sqrt(n + 1))
  return Math.max(0, mu + (spent / rho - 1) / Math.sqrt(n + 1))
}

