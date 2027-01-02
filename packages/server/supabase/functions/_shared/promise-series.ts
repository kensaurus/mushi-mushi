/**
 * FILE: packages/server/supabase/functions/_shared/promise-series.ts
 * PURPOSE: The promise numbers' history (console review 2026-12-18, G1: every promise showed only its
 *          current value, so nobody could tell whether one was getting better or worse).
 *
 *          The daily promise-snapshot function writes one metric_series row per computed metric per
 *          UTC day: metric_name `promise.<metric id>`, dimension the promise (N1–N7), ts the day's
 *          start. GET …/promise-health reads the last TREND_DAYS days back as `trends`.
 *
 *          Kept PROMISE_SERIES_KEEP_DAYS days (retention-sweep). anomaly-detector leaves these rows
 *          alone: a promise number is judged against its own target, not against its past.
 *
 *          Small on purpose: retention-sweep and the api read it without the promise computation.
 */
import { readRows } from './paged-read.ts'

export const PROMISE_SERIES_PREFIX = 'promise.'
export const PROMISE_SERIES_KEEP_DAYS = 400
/** How far back the console's sparkline reads. */
export const TREND_DAYS = 30

const DAY_MS = 86_400_000

/** The start of `now`'s UTC day, as stored in `ts`. */
export function seriesDay(now: Date): string {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS).toISOString()
}

export interface PromiseSeriesRow {
  project_id: string
  metric_name: string
  dimension: string
  ts: string
  value: number
}

/** One row per metric with a value; a metric nobody could compute writes nothing, never a zero. */
export function promiseSeriesRows(
  projectId: string,
  promises: ReadonlyArray<{ promise: string; metrics: ReadonlyArray<{ id: string; computed: boolean; value: number | null }> }>,
  now: Date,
): PromiseSeriesRow[] {
  const ts = seriesDay(now)
  const out: PromiseSeriesRow[] = []
  for (const p of promises) {
    for (const m of p.metrics) {
      if (!m.computed || m.value == null || !Number.isFinite(m.value)) continue
      out.push({ project_id: projectId, metric_name: `${PROMISE_SERIES_PREFIX}${m.id}`, dimension: p.promise, ts, value: m.value })
    }
  }
  return out
}

/** One point of a trend: the UTC day and that day's value. */
export interface TrendPoint {
  day: string
  value: number
}

// deno-lint-ignore no-explicit-any
type Db = any

/** The last TREND_DAYS days per metric id, oldest first. Throws when the read fails. */
export async function readPromiseTrends(db: Db, projectId: string, now: Date): Promise<Record<string, TrendPoint[]>> {
  const from = new Date(new Date(seriesDay(now)).getTime() - TREND_DAYS * DAY_MS).toISOString()
  const { data, error } = await readRows('metric_series', (count) => db
    .from('metric_series')
    .select('metric_name, ts, value', { count })
    .eq('project_id', projectId)
    .like('metric_name', `${PROMISE_SERIES_PREFIX}%`)
    .gte('ts', from)
    .order('ts', { ascending: true }))
  if (error) throw new Error(`metric_series: ${error.message}`)
  const out: Record<string, TrendPoint[]> = {}
  for (const r of (data ?? []) as Array<{ metric_name: string; ts: string; value: number }>) {
    const id = r.metric_name.slice(PROMISE_SERIES_PREFIX.length)
    ;(out[id] ??= []).push({ day: r.ts.slice(0, 10), value: Number(r.value) })
  }
  return out
}

/** Today's rows for one app, replacing any written earlier today: a second run changes nothing. */
export async function writePromiseSeries(db: Db, projectId: string, rows: readonly PromiseSeriesRow[], now: Date): Promise<number> {
  const ts = seriesDay(now)
  const cleared = await db.from('metric_series').delete().eq('project_id', projectId).like('metric_name', `${PROMISE_SERIES_PREFIX}%`).eq('ts', ts)
  if (cleared.error) throw new Error(`metric_series clear: ${cleared.error.message}`)
  if (rows.length === 0) return 0
  const { error } = await db.from('metric_series').insert(rows)
  if (error) throw new Error(`metric_series insert: ${error.message}`)
  return rows.length
}

/** Rows past PROMISE_SERIES_KEEP_DAYS. Returns how many went; throws when the delete fails. */
export async function sweepPromiseSeries(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - PROMISE_SERIES_KEEP_DAYS * DAY_MS).toISOString()
  const { data, error } = await db.from('metric_series').delete().like('metric_name', `${PROMISE_SERIES_PREFIX}%`).lt('ts', cutoff).select('id')
  if (error) throw new Error(`metric_series sweep: ${error.message}`)
  return (data ?? []).length
}
