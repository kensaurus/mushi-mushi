/**
 * FILE: apps/admin/src/components/anomalies/SpikesOverview.tsx
 * PURPOSE: Unusual spikes, once there is data: each metric drawn over time
 *          with a dashed line per release and a dot per spike, and under it
 *          the spikes still waiting for you with Confirm / Dismiss. Metrics
 *          with an open spike come first; at most three are drawn (the rest
 *          are on the Metrics tab).
 *
 * Data: GET /v1/admin/metric-series?project_id=  (newest 500 points)
 *       GET /v1/admin/anomalies?project_id=&status=  (every status)
 *       GET /v1/admin/releases?limit=50  (published ones become markers)
 */

import type { ReactNode } from 'react'
import { Btn, Card, Loading } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { MetricTimeline } from '../charts/MetricTimeline'
import { listRows } from '../../lib/listRows'
import { usePageData } from '../../lib/usePageData'
import { pluralizeWithCount, consoleDate } from '../../lib/format'

interface MetricPoint {
  ts: string
  value: number
  metric_name: string
  /** Which of the metric's series this point belongs to. */
  dimension?: string | null
}

interface Spike {
  id: string
  metric_name: string
  detected_at: string
  value: number
  status: 'open' | 'confirmed' | 'dismissed'
  method: string
}

interface ReleaseRow {
  id: string
  project_id: string
  version: string | null
  title: string | null
  status: string
  published_at: string | null
}

interface MetricView {
  metric: string
  name: string
  points: Array<{ ts: string; value: number }>
  spikes: Spike[]
  open: Spike[]
}

const MAX_CHARTS = 3

/** @internal Exported for tests only. One view per series; those with open spikes first, then the busiest. */
export function buildMetricViews(points: readonly MetricPoint[], spikes: readonly Spike[]): MetricView[] {
  const views = [...new Set(points.map((p) => p.metric_name))].flatMap((metric) => {
    const all = points.filter((p) => p.metric_name === metric)
    const named = [...new Set(all.map((p) => p.dimension ?? null))]
    // Parts measured side by side come back, or share a moment. One new name per point is a run's id: one line.
    const sideBySide = named.length < all.length || new Set(all.map((p) => p.ts)).size < all.length
    const parts = sideBySide ? named : [null]
    const series = parts.map((part) => ({
      metric,
      name: parts.length > 1 && part ? `${metric} · ${part}` : metric,
      points: all.filter((p) => !sideBySide || (p.dimension ?? null) === part).map((p) => ({ ts: p.ts, value: p.value })),
      spikes: [] as Spike[],
    }))
    // A spike names its metric, not its series: it goes where its value was measured.
    for (const s of spikes) {
      if (s.metric_name !== metric) continue
      const home = series.find((v) => v.points.some((p) => p.value === s.value)) ?? series[0]
      home?.spikes.push(s)
    }
    return series.map((v) => ({ ...v, open: v.spikes.filter((s) => s.status === 'open') }))
  })
  return views
    .sort((a, b) => b.open.length - a.open.length || b.points.length - a.points.length || a.name.localeCompare(b.name))
}

/** Detector ids in words. */
export function spikeKind(method: string): string {
  if (method === 'release-regression') return 'Started with a release'
  if (method === 'page-hinkley') return 'Slow drift'
  return 'Sudden jump'
}

export function SpikesOverview({
  projectId,
  onConfirm,
  onDismiss,
  otherwise = null,
}: {
  projectId: string
  /** Left out for someone who may only look: then no buttons. */
  onConfirm?: (id: string) => Promise<void>
  onDismiss?: (id: string) => Promise<void>
  /** Shown when no metric has points to draw. */
  otherwise?: ReactNode
}) {
  const series = usePageData<MetricPoint[]>(`/v1/admin/metric-series?project_id=${projectId}`, { deps: [projectId] })
  const anomalies = usePageData<{ data: Spike[] }>(`/v1/admin/anomalies?project_id=${projectId}&limit=200&status=`, { deps: [projectId] })
  const decide = async (run: (id: string) => Promise<void>, id: string) => {
    await run(id)
    anomalies.reload()
  }
  const releases = usePageData<{ data: ReleaseRow[] }>('/v1/admin/releases?limit=50&status=published', { deps: [projectId] })

  if (series.error) return <PageLoadError error={series.error} resource="your metrics" onRetry={series.reload} />
  if (series.loading && !series.data) return <Loading text="Drawing your metrics…" />

  const views = buildMetricViews(listRows(series.data), listRows(anomalies.data))
  if (views.length === 0) return <>{otherwise}</>
  const markers = listRows(releases.data)
    .filter((r) => r.project_id === projectId && r.published_at)
    .map((r) => ({ ts: r.published_at as string, label: r.version ?? r.title ?? 'Release' }))
  const shown = views.slice(0, MAX_CHARTS)
  const drawn = new Set(shown.map((v) => v.metric))
  const moreMetrics = new Set(views.map((v) => v.metric).filter((m) => !drawn.has(m))).size

  return (
    <section aria-labelledby="spikes-overview" className="space-y-3" data-testid="spikes-overview">
      <h2 id="spikes-overview" className="text-sm font-semibold text-fg">
        Your metrics, with releases and spikes
      </h2>
      {shown.map((v) => (
        <Card key={v.name} className="space-y-2 p-3">
          <MetricTimeline
            title={v.name}
            points={v.points}
            markers={markers}
            dots={v.spikes.map((s) => ({
              ts: s.detected_at,
              value: s.value,
              label: `${spikeKind(s.method)} (${s.status === 'open' ? 'waiting for you' : s.status})`,
              state: s.status === 'open' ? 'open' : 'closed',
            }))}
          />
          {v.open.length > 0 ? (
            <ul className="list-none space-y-1.5 p-0" aria-label={`Spikes to check on ${v.name}`}>
              {v.open.slice(0, 3).map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 text-fg-secondary">
                    <span className="font-medium text-danger">{spikeKind(s.method)}</span>
                    {' · '}
                    {s.value} on {consoleDate(s.detected_at, { time: true })}
                  </span>
                  {onConfirm && onDismiss && <span className="flex shrink-0 gap-1.5">
                    <Btn kind="save" size="sm" variant="ghost" onClick={() => void decide(onConfirm, s.id)}>
                      Confirm
                    </Btn>
                    <Btn kind="save" glyph="cross" size="sm" variant="ghost" onClick={() => void decide(onDismiss, s.id)}>
                      Dismiss
                    </Btn>
                  </span>}
                </li>
              ))}
              {v.open.length > 3 ? (
                <li className="text-2xs text-fg-muted">{pluralizeWithCount(v.open.length - 3, 'more spike')} on the Spikes tab.</li>
              ) : null}
            </ul>
          ) : (
            <p className="text-xs text-fg-muted">No spike waiting on this metric.</p>
          )}
        </Card>
      ))}
      {moreMetrics > 0 ? (
        <p className="text-xs text-fg-muted">{pluralizeWithCount(moreMetrics, 'more metric')} on the Metrics tab.</p>
      ) : null}
    </section>
  )
}
