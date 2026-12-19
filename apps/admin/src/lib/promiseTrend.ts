/**
 * FILE: apps/admin/src/lib/promiseTrend.ts
 * PURPOSE: A promise number's last 30 days beside its value (console review 2026-12-18, G1: every promise
 *          showed only its current value). The kept days come from the daily promise-snapshot
 *          (GET …/promise-health `trends`); today's point is the live value, so the line always ends on
 *          the number beside it. Fewer than MIN_LINE_DAYS days draw points, not a line: a count too small
 *          to judge stays a count (ADR 0147 §4).
 */

import { msWords, type PromiseHealthMetric } from './promiseHealth'
import { VISIT_VITAL_GOOD } from './vitalTargets'

/** Under this many days the trend is drawn as points. */
export const MIN_LINE_DAYS = 7

export interface TrendPoint {
  day: string
  value: number
}

/** The kept days, with today's live value as the last point (it replaces a kept point for today). */
export function trendPoints(kept: readonly TrendPoint[] | undefined, live: number | null, now: number): TrendPoint[] {
  const today = new Date(now).toISOString().slice(0, 10)
  const days = (kept ?? []).filter((p) => p.day < today && Number.isFinite(p.value))
  return live == null || !Number.isFinite(live) ? days : [...days, { day: today, value: live }]
}

/** A value as its row says it: "88%", "4.0 s", "0.12", "3". */
export function trendValueWords(unit: PromiseHealthMetric['unit'], v: number): string {
  if (unit === 'share') return `${Math.round(v * 100)}%`
  if (unit === 'ms') return msWords(v)
  if (unit === 'score') return v.toFixed(2)
  return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toFixed(1)
}

/** The line in words, for a screen reader and the tooltip: "From 1.9 s to 4.0 s over 12 days". */
export function trendWords(points: readonly TrendPoint[], unit: PromiseHealthMetric['unit']): string {
  if (points.length === 0) return 'No days kept yet'
  if (points.length === 1) return `${trendValueWords(unit, points[0]!.value)} today; the trend starts tomorrow`
  const first = points[0]!
  const last = points[points.length - 1]!
  return `From ${trendValueWords(unit, first.value)} to ${trendValueWords(unit, last.value)} over ${points.length} days`
}

/** The line the number is held to, on the same scale as the points; null when it has none. */
export function trendBar(metricId: string, meter: { target: number | null } | null | undefined): number | null {
  if (metricId in VISIT_VITAL_GOOD) return VISIT_VITAL_GOOD[metricId as keyof typeof VISIT_VITAL_GOOD]
  return meter?.target ?? null
}

/**
 * Whether any number has a kept day yet. Until the first daily snapshot there is nothing to draw, and a
 * "from today" on every row read as noise (live walk 2026-12-19): the column and lines stay out until then.
 */
export function anyKeptDay(trends: Record<string, readonly TrendPoint[]> | null | undefined, now: number): boolean {
  // A day kept today is replaced by the live value (trendPoints), so only an earlier day draws a trend.
  const today = new Date(now).toISOString().slice(0, 10)
  return !!trends && Object.values(trends).some((points) => points.some((p) => p.day < today))
}
