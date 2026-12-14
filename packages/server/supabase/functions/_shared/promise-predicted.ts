/**
 * FILE: packages/server/supabase/functions/_shared/promise-predicted.ts
 * PURPOSE: Predicted numbers for N4 "Displays agree with reality" (owner's North Star UI spec,
 *          2026-12-14, §1.5, §3.1): what the code lives with, from Health › Code size's weekly
 *          count (CI posts one `code_health.unknown_knowns` point per kind,
 *          scripts/unknown-knowns.mjs --metrics): errors caught and dropped, tests skipped, lint
 *          rules switched off by hand, type errors silenced, TODO and FIXME notes, "known issue"
 *          lines. Code that swallows an error is a likely place for a screen to disagree with what
 *          happened, so these estimate N4 from the code. They are never a measurement: they ride
 *          beside the promises (`predicted` on GET /v1/admin/projects/:id/promise-health), never
 *          inside a promise's metrics, so they cannot count toward its state.
 *
 * One indexed read (metric_series (project_id, metric_name, ts desc)). An app CI never counted
 * gets an empty list (no line at all, never a 0); a failed read is null.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const UNKNOWN_KNOWNS_METRIC = 'code_health.unknown_knowns'
/** How far back the newest weekly count is looked for. */
export const PREDICTED_LOOKBACK_DAYS = 90
/** Points read: six kinds a week, with room for a few weeks. */
const PREDICTED_ROWS = 60

/** One predicted number (spec §4 PromiseMetric with source 'predicted'). */
export interface PredictedMetric {
  promise: 'N4'
  /** The kind as the script names it (emptyCatch, skippedTests, …). */
  key: string
  value: number
  /** When CI counted it. */
  lastComputedAt: string
  state: 'predicted'
  source: 'predicted'
}

export interface MetricPoint {
  dimension: string | null
  value: number | string | null
  ts: string
}

/** The newest count per kind, in the order read (newest first). Pure. @internal Exported for tests. */
export function predictedFromPoints(points: readonly MetricPoint[]): PredictedMetric[] {
  const newest = new Map<string, MetricPoint>()
  for (const p of points) {
    // A missing count is no count, never a 0 (Number(null) is 0).
    if (!p.dimension || p.value == null || p.value === '' || !Number.isFinite(Number(p.value))) continue
    const seen = newest.get(p.dimension)
    if (!seen || Date.parse(p.ts) > Date.parse(seen.ts)) newest.set(p.dimension, p)
  }
  return [...newest.values()].map((p) => ({
    promise: 'N4',
    key: p.dimension!,
    value: Number(p.value),
    lastComputedAt: new Date(p.ts).toISOString(),
    state: 'predicted',
    source: 'predicted',
  }))
}

/** The app's predicted numbers; null when the read failed. Never throws. */
export async function readPredicted(db: SupabaseClient, projectId: string, now = Date.now()): Promise<PredictedMetric[] | null> {
  try {
    const { data, error } = await db
      .from('metric_series')
      .select('dimension, value, ts')
      .eq('project_id', projectId)
      .eq('metric_name', UNKNOWN_KNOWNS_METRIC)
      .gte('ts', new Date(now - PREDICTED_LOOKBACK_DAYS * 86_400_000).toISOString())
      .order('ts', { ascending: false })
      .limit(PREDICTED_ROWS)
    if (error) return null
    return predictedFromPoints((data ?? []) as MetricPoint[])
  } catch {
    return null
  }
}
