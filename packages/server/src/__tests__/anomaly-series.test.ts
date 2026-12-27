import { describe, expect, it } from 'vitest'
import { hasNewSince, splitSeries, type SeriesRow } from '../../supabase/functions/_shared/anomaly-series.ts'

const row = (dimension: string | null, value: number, at = '2026-12-12T08:23:00Z'): SeriesRow => ({
  metric_name: 'code_health.unknown_knowns', dimension, value, ts: at, created_at: at, release_id: null,
})

describe('splitSeries', () => {
  it('keeps the parts of one metric apart, so their distance is not a jump', () => {
    const series = splitSeries([row('todo', 56), row('emptyCatch', 387), row('todo', 58), row(null, 1)])
    expect(series.map((s) => s.points.map((p) => p.value))).toEqual([[56, 58], [387], [1]])
    expect(new Set(series.map((s) => s.metricName))).toEqual(new Set(['code_health.unknown_knowns']))
  })
})

describe('hasNewSince', () => {
  const points = [row('todo', 56, '2026-12-12T08:23:00Z'), row('todo', 58, '2026-12-18T17:07:00Z')]
  it('is false when the last find already saw every point', () => {
    expect(hasNewSince(points, '2026-12-18T18:07:00Z')).toBe(false)
  })
  it('is true for a point that arrived later, or when nothing was found before', () => {
    expect(hasNewSince(points, '2026-12-18T16:00:00Z')).toBe(true)
    expect(hasNewSince(points, null)).toBe(true)
  })
})
