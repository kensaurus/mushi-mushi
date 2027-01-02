// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/model-router-harm.ts
 * PURPOSE: What a review is worth per risk tier, from evidence (ADR 0140 amendment 2026-12-16):
 *          how often merged AI fixes of each tier regressed, were reverted or reopened within 30
 *          days. model-router.ts tierValue turns these counts into V_tier. Kept apart from
 *          model-router-db.ts so only the review pick (cursor-review-db.ts) loads the path rules of
 *          quality-gate.ts.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { changeRisk, riskSeverity } from './quality-gate.ts'
import { tierValue, type RiskTier, type TierHarmCount, type TierValue } from './model-router.ts'
import { OUTCOME_WINDOW_MS } from './model-router-db.ts'
import { isBugFix } from './upkeep-link.ts'
import { readRows } from './paged-read.ts'

/** A merged fix counts once its 30 days have passed: a regression or reopen inside them is harm. */
const HARM_WINDOW_MS = 30 * 86_400_000

interface MergedFix {
  id: string
  reportId: string | null
  mergedAt: string
  files: readonly string[]
}

/**
 * @internal Exported for tests. The risk tier of a merged fix from its stored file list, by the same path rules the review uses
 * (quality-gate.ts changeRisk, riskSeverity; review r4 P1-5). Not high risk: tier 3. No file list:
 * null (unknown risk is not counted).
 */
export function mergedFixTier(files: readonly string[]): RiskTier | null {
  if (!files.length) return null
  const risk = changeRisk(files.map((filename) => ({ filename, patch: null })), true)
  return riskSeverity([...new Set(risk.high.map((h) => h.what))]) ?? 3
}

/**
 * @internal Exported for tests. Per tier: merged fixes, and how many came back within 30 days of their merge (a regression signal
 * or a revert, fix_regressions; or the report reopened, reports.reopened_at). Pure.
 */
export function countTierHarm(
  fixes: readonly MergedFix[],
  regressions: ReadonlyArray<{ fixAttemptId: string; at: string }>,
  reopens: ReadonlyMap<string, string>,
): Partial<Record<RiskTier, TierHarmCount>> {
  const regressedAt = new Map<string, number[]>()
  for (const r of regressions) {
    const t = Date.parse(r.at)
    if (Number.isFinite(t)) regressedAt.set(r.fixAttemptId, [...(regressedAt.get(r.fixAttemptId) ?? []), t])
  }
  const out: Partial<Record<RiskTier, TierHarmCount>> = {}
  for (const f of fixes) {
    const tier = mergedFixTier(f.files)
    const merged = Date.parse(f.mergedAt)
    if (!tier || !Number.isFinite(merged)) continue
    const inWindow = (t: number) => t >= merged && t <= merged + HARM_WINDOW_MS
    const reopened = f.reportId ? Date.parse(reopens.get(f.reportId) ?? '') : Number.NaN
    const harmed = (regressedAt.get(f.id) ?? []).some(inWindow) || (Number.isFinite(reopened) && reopened > merged && inWindow(reopened))
    const cur = out[tier] ?? { n: 0, harmed: 0 }
    out[tier] = { n: cur.n + 1, harmed: cur.harmed + (harmed ? 1 : 0) }
  }
  return out
}

let cache: { at: number; counts: Partial<Record<RiskTier, TierHarmCount>> } | null = null

/** The counts over every app (the evidence is about tiers, not apps), cached an hour. Unreadable: none. */
async function loadTierHarm(db: SupabaseClient, now = new Date()): Promise<Partial<Record<RiskTier, TierHarmCount>>> {
  if (cache && now.getTime() - cache.at < 3_600_000) return cache.counts
  const until = new Date(now.getTime() - HARM_WINDOW_MS).toISOString()
  const since = new Date(now.getTime() - HARM_WINDOW_MS - OUTCOME_WINDOW_MS).toISOString()
  const [fixes, regs, reopens] = await Promise.all([
    readRows('fix_attempts', (count) => db.from('fix_attempts').select('id, agent, report_id, merged_at, files_changed', { count }).gte('merged_at', since).lte('merged_at', until).not('files_changed', 'is', null)),
    readRows('fix_regressions', (count) => db.from('fix_regressions').select('fix_attempt_id, created_at', { count }).gte('created_at', since)),
    readRows('reports', (count) => db.from('reports').select('id, reopened_at', { count }).gte('reopened_at', since)),
  ])
  if (fixes.error || regs.error || reopens.error) return {}
  const counts = countTierHarm(
    ((fixes.data ?? []) as Array<{ id: string; agent?: string | null; report_id: string | null; merged_at: string; files_changed: unknown }>).filter(isBugFix).map((r) => ({
      id: r.id,
      reportId: r.report_id,
      mergedAt: r.merged_at,
      files: Array.isArray(r.files_changed) ? (r.files_changed as unknown[]).filter((f): f is string => typeof f === 'string' && f.length > 0) : [],
    })),
    ((regs.data ?? []) as Array<{ fix_attempt_id: string; created_at: string }>).map((r) => ({ fixAttemptId: r.fix_attempt_id, at: r.created_at })),
    new Map(((reopens.data ?? []) as Array<{ id: string; reopened_at: string | null }>).filter((r) => r.reopened_at).map((r) => [r.id, r.reopened_at!])),
  )
  cache = { at: now.getTime(), counts }
  return counts
}

/** V_tier for one review pick: 1 (plain quality) when the evidence cannot be read. */
export async function reviewTierValue(db: SupabaseClient, tier: RiskTier, now = new Date()): Promise<TierValue> {
  try {
    return tierValue(tier, await loadTierHarm(db, now))
  } catch {
    return { v: 1, n: 0, source: 'too_few_outcomes' }
  }
}
