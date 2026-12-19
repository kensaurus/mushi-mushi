/**
 * FILE: promise-series.test.ts
 * PURPOSE: The promise numbers' daily history (console review 2026-12-18, G1): one row per computed
 *          metric per UTC day, a rerun the same day changes nothing, a metric nobody computed writes
 *          no zero, the console reads 30 days back, and rows past 400 days go.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { PROMISE_SERIES_KEEP_DAYS, promiseSeriesRows, readPromiseTrends, seriesDay, sweepPromiseSeries, writePromiseSeries } from '../../supabase/functions/_shared/promise-series.ts'

const P = '1000000e-0000-4000-8000-000000000021'
const OTHER = '1000000e-0000-4000-8000-000000000022'
const NOW = new Date('2026-12-19T23:40:00Z')
const promises = [
  { promise: 'N2', metrics: [{ id: 'visit_lcp_p75', computed: true, value: 4000 }, { id: 'visit_inp_p75', computed: true, value: null }] },
  { promise: 'N6', metrics: [{ id: 'by_person', computed: false, value: null }, { id: 'high_risk_unread', computed: true, value: 0 }] },
]

describe('promise series', () => {
  it('one row per computed value, at the start of the UTC day; nothing for a number nobody computed', () => {
    const rows = promiseSeriesRows(P, promises, NOW)
    expect(rows).toEqual([
      { project_id: P, metric_name: 'promise.visit_lcp_p75', dimension: 'N2', ts: '2026-12-19T00:00:00.000Z', value: 4000 },
      { project_id: P, metric_name: 'promise.high_risk_unread', dimension: 'N6', ts: '2026-12-19T00:00:00.000Z', value: 0 },
    ])
    expect(seriesDay(new Date('2026-12-19T00:00:00Z'))).toBe('2026-12-19T00:00:00.000Z')
  })

  it('a second run the same day replaces the day, and never touches other metrics or apps', async () => {
    const keep = [
      { id: 'a', project_id: P, metric_name: 'bundle.main_kb', dimension: null, ts: '2026-12-19T00:00:00.000Z', value: 300 },
      { id: 'b', project_id: OTHER, metric_name: 'promise.visit_lcp_p75', dimension: 'N2', ts: '2026-12-19T00:00:00.000Z', value: 1 },
      { id: 'c', project_id: P, metric_name: 'promise.visit_lcp_p75', dimension: 'N2', ts: '2026-12-18T00:00:00.000Z', value: 3500 },
    ]
    const db = makeFakeDb({ metric_series: keep })
    const rows = promiseSeriesRows(P, promises, NOW)
    expect(await writePromiseSeries(db as never, P, rows, NOW)).toBe(2)
    expect(await writePromiseSeries(db as never, P, rows, NOW)).toBe(2)
    const all = db.table('metric_series')
    expect(all.filter((r) => r.project_id === P && r.ts === '2026-12-19T00:00:00.000Z' && String(r.metric_name).startsWith('promise.'))).toHaveLength(2)
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining(['a', 'b', 'c']))
  })

  it('the console reads the last 30 days per metric, oldest first', async () => {
    const row = (day: string, value: number, metric = 'promise.visit_lcp_p75', project = P) => ({ project_id: project, metric_name: metric, dimension: 'N2', ts: `${day}T00:00:00.000Z`, value })
    const db = makeFakeDb({ metric_series: [row('2026-12-18', 3500), row('2026-11-01', 1000), row('2026-12-17', 3000), row('2026-12-18', 9, 'bundle.main_kb'), row('2026-12-18', 7, 'promise.visit_lcp_p75', OTHER)] })
    expect(await readPromiseTrends(db as never, P, NOW)).toEqual({ visit_lcp_p75: [{ day: '2026-12-17', value: 3000 }, { day: '2026-12-18', value: 3500 }] })
  })

  it('a failed read is an error, never an empty trend', async () => {
    const db = makeFakeDb({ metric_series: [] }, { failRead: () => 'boom' })
    await expect(readPromiseTrends(db as never, P, NOW)).rejects.toThrow('metric_series')
  })

  it('rows past their 400 days go; younger ones and other metrics stay', async () => {
    const old = new Date(NOW.getTime() - (PROMISE_SERIES_KEEP_DAYS + 1) * 86_400_000).toISOString()
    const db = makeFakeDb({ metric_series: [
      { id: 'old', project_id: P, metric_name: 'promise.x', ts: old, value: 1 },
      { id: 'young', project_id: P, metric_name: 'promise.x', ts: '2026-12-01T00:00:00.000Z', value: 1 },
      { id: 'other', project_id: P, metric_name: 'bundle.main_kb', ts: old, value: 1 },
    ] })
    expect(await sweepPromiseSeries(db as never, NOW)).toBe(1)
    expect(db.table('metric_series').map((r) => r.id).sort()).toEqual(['other', 'young'])
  })

  it('anomaly detection leaves promise numbers alone, and the sweep and the daily run use this module', () => {
    const fn = (p: string) => readFileSync(join(__dirname, '../../supabase/functions', p), 'utf8')
    expect(fn('anomaly-detector/index.ts')).toContain("q.not('metric_name', 'like', `${PROMISE_SERIES_PREFIX}%`)")
    expect(fn('retention-sweep/index.ts')).toContain('sweepPromiseSeries(db')
    expect(fn('promise-snapshot/index.ts')).toContain("buildPromiseHealth(inputs, now, 'users')")
    expect(fn('api/routes/promise-health.ts')).toContain('readPromiseTrends(db, projectId, now)')
  })
})
