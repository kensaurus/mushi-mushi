/**
 * anomaly-detector — Phase 6
 *
 * Analyzes recent metric_series data for each project and detects anomalies using:
 *   - Page-Hinkley test (streaming change-point detection for mean shift)
 *   - Z-score with rolling baseline (STL-inspired: subtract rolling mean, normalize by std)
 *   - Release boundary regression (spike in error rate just after a release)
 *
 * For confirmed anomalies, auto-creates a bug report in the reports table.
 *
 * POST body: { project_id: string, metric_name?: string, lookback_hours?: number }
 * Cron: pg_cron (mushi-anomaly-detector, hourly) posts { trigger: 'cron' } with no
 * project_id; that walks every project. Until 2026-09-22 the cron call was
 * refused (401 at the gateway, then 400 for the missing project_id), so the
 * hourly scan had never run.
 */

import { getServiceClient } from '../_shared/db.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { PROMISE_SERIES_PREFIX } from '../_shared/promise-series.ts'
import { hasNewSince, splitSeries, type SeriesRow } from '../_shared/anomaly-series.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { readRows } from '../_shared/paged-read.ts'

// ─── Statistical helpers ──────────────────────────────────────────────────────

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
}

function std(xs: number[], m?: number): number {
  const mu = m ?? mean(xs)
  if (xs.length < 2) return 0
  return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1))
}

// Page-Hinkley: returns cumulative test statistic; fires when > threshold
interface PHState { sum: number; min: number; count: number }
function pageHinkley(prevState: PHState, newValue: number, mu: number, delta = 0.005): { state: PHState; fire: boolean; score: number } {
  const diff = newValue - mu - delta
  const sum = prevState.sum + diff
  const min = Math.min(prevState.min, sum)
  const score = sum - min
  return {
    state: { sum, min: min, count: prevState.count + 1 },
    fire: score > 50,
    score,
  }
}

// Z-score anomaly
function zScore(value: number, mu: number, sigma: number): number {
  return sigma > 0 ? Math.abs(value - mu) / sigma : 0
}

// ─── Analysis ────────────────────────────────────────────────────────────────

type Db = ReturnType<typeof getServiceClient>

/** Detect anomalies in one project's recent metric series; returns inserted detection ids. */
async function analyzeProject(
  db: Db,
  projectId: string,
  metricFilter: string | null,
  lookbackHours: number,
): Promise<string[]> {
  const cutoff = new Date(Date.now() - lookbackHours * 3_600_000).toISOString()

  // Load recent metric series
  const { data: rows, error: rowsError } = await readRows('metric_series', (count) => {
    const q = db
      .from('metric_series')
      .select('metric_name, dimension, ts, value, release_id, created_at', { count })
      .eq('project_id', projectId)
      .gte('ts', cutoff)
      .order('ts', { ascending: true })
    // Promise numbers (promise-series.ts) are judged against their own targets, never against their past.
    return metricFilter ? q.eq('metric_name', metricFilter) : q.not('metric_name', 'like', `${PROMISE_SERIES_PREFIX}%`)
  })
  // One app that cannot be read never stops the scan of the others.
  if (rowsError) console.warn('metric series unreadable; this app is not scanned', { projectId, err: errorForLog(rowsError) })

  if (!rows?.length) return []

  // Read once, before anything is added: two parts of one metric can both jump in one scan.
  const { data: found, error: foundError } = await db
    .from('anomaly_detections')
    .select('metric_name, status, created_at')
    .eq('project_id', projectId)
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false })
  // Without the earlier finds the same jump would be raised again: leave it to the next scan.
  if (foundError) {
    console.error('[anomaly-detector] earlier finds could not be read', { projectId, error: errorForLog(foundError) })
    return []
  }

  const anomaliesInserted: string[] = []

  for (const { metricName, points } of splitSeries(rows as SeriesRow[])) {
    const values = points.map(p => p.value)
    if (values.length < 5) continue

    // Rolling baseline: first 75% of window
    const baselineN = Math.max(3, Math.floor(values.length * 0.75))
    const baseline = values.slice(0, baselineN)
    const mu = mean(baseline)
    const sigma = std(baseline, mu)

    // Page-Hinkley on full series
    let phState: PHState = { sum: 0, min: 0, count: 0 }
    let phFired = false
    let phScore = 0
    for (const v of values) {
      const { state, fire, score } = pageHinkley(phState, v, mu)
      phState = state
      if (fire) { phFired = true; phScore = score }
    }

    // Z-score on the last value
    const lastValue = values.at(-1)!
    const lastZ = zScore(lastValue, mu, sigma)
    const zFired = lastZ > 3

    // Release boundary: if the last point has a release_id, compare before/after
    const lastPoint = points.at(-1)!
    let releaseFired = false
    let releaseId: string | null = null
    if (lastPoint.release_id) {
      const preRelease = values.slice(0, -3)
      const postRelease = values.slice(-3)
      const preMu = mean(preRelease)
      const postMu = mean(postRelease)
      releaseFired = preMu > 0 && (postMu - preMu) / preMu > 0.5
      if (releaseFired) releaseId = lastPoint.release_id
    }

    if (!phFired && !zFired && !releaseFired) continue

    const method = phFired ? 'page-hinkley' : zFired ? 'z-score' : 'release-regression'
    const score = phFired ? phScore : zFired ? lastZ : 0
    const threshold = phFired ? 50 : zFired ? 3 : 0.5

    // Dedup: skip a metric with an open anomaly from the last 4h, and one where
    // no number arrived since the last find, whatever was decided about it.
    const mine = (found ?? []).filter((f) => f.metric_name === metricName)
    if (mine.some((f) => f.status === 'open' && Date.parse(f.created_at) >= Date.now() - 4 * 3_600_000)) continue
    if (!hasNewSince(points, mine[0]?.created_at ?? null)) continue

    const { data: detection } = await db.from('anomaly_detections').insert({
      project_id: projectId,
      metric_name: metricName,
      detected_at: new Date().toISOString(),
      method,
      score,
      threshold,
      value: lastValue,
      baseline_mean: mu,
      baseline_std: sigma,
      release_id: releaseId,
      confirmed: false,
    }).select().single()

    if (detection) anomaliesInserted.push(detection.id)

    // Auto-report for release regressions
    if (releaseFired && detection) {
      try {
        const { data: reportRow } = await db.from('reports').insert({
          project_id: projectId,
          title: `[Auto] Metric regression on ${metricName} after release`,
          description: `Anomaly detector found a >${((lastValue / mu - 1) * 100).toFixed(0)}% spike in "${metricName}" immediately after release ${releaseId}. Baseline mean: ${mu.toFixed(2)}, current: ${lastValue.toFixed(2)}.`,
          severity: 'high',
          category: 'regression',
          source: 'anomaly-detector',
        }).select().single()
        if (reportRow) {
          await db.from('anomaly_detections').update({ auto_report_id: reportRow.id, confirmed: true }).eq('id', detection.id)
        }
      } catch { /* best effort auto-report */ }
    }
  }

  return anomaliesInserted
}

// ─── Main ────────────────────────────────────────────────────────────────────

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

Deno.serve(
  withSentry(async (req: Request) => {
    if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 })
    const authErr = requireServiceRoleAuth(req)
    if (authErr) return authErr

    const db = getServiceClient()
    const body = await req.json().catch(() => ({}))
    const projectId: string | null = body.project_id ?? null
    const metricFilter: string | null = body.metric_name ?? null
    const lookbackHours: number = body.lookback_hours ?? 48

    if (projectId) {
      const ids = await analyzeProject(db, projectId, metricFilter, lookbackHours)
      return json({ ok: true, anomalies: ids.length, ids })
    }

    if (body.trigger !== 'cron') return json({ error: 'project_id required' }, 400)

    // Hourly scan: every project; one without metric data in the window
    // returns after a single indexed query.
    const { data: projects, error } = await db.from('projects').select('id')
    if (error) return json({ ok: false, error: error.message }, 500)
    let anomalies = 0
    for (const p of projects ?? []) {
      anomalies += (await analyzeProject(db, p.id as string, metricFilter, lookbackHours)).length
    }
    return json({ ok: true, projects: projects?.length ?? 0, anomalies })
  }),
)
