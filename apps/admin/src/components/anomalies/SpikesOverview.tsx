/**
 * FILE: apps/admin/src/components/anomalies/SpikesOverview.tsx
 * PURPOSE: Unusual spikes, once there is data: each metric drawn over time
 *          with a dashed line per release and a dot per spike, and under it
 *          the spikes still waiting for you with Confirm / Dismiss. Metrics
 *          with an open spike come first; at most three are drawn (the rest
 *          are on the Metrics tab).
 *
 *          2026-12-30: starts with the answer (none, or how many to check). Only a metric with an open
 *          spike has the large chart; a calm one is one line, its first and newest value at the ends of
 *          its trend, and opens to the chart with the releases on it.
 *
 * Data: GET /v1/admin/metric-series?project_id=  (newest 500 points)
 *       GET /v1/admin/anomalies?project_id=&status=  (every status)
 *       GET /v1/admin/releases?limit=50  (published ones become markers)
 */

import type { ReactNode } from 'react'
import { Btn, Card, Loading, Sparkline } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { MetricTimeline } from '../charts/MetricTimeline'
import { listRows } from '../../lib/listRows'
import { usePageData } from '../../lib/usePageData'
import { pluralizeWithCount, consoleDate } from '../../lib/format'
import { metricLabel, metricShortLabel } from '../../lib/promiseHealth'
import { StatusGlyph } from '../signal/StatusGlyph'
import { IconChevronRight } from '../icons'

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
/** How many jumps one read holds; fewer came back means that they are all here. */
const JUMPS_READ = 200
/** Calm metrics are one line each: this many before the Metrics tab takes over. */
const MAX_LINES = 20

const GOAL_NUMBER = 'promise.'
const NO_NAME = metricLabel('')

/** Mushi Mushi's own goal numbers by the name Experience goals gives them; an app's own metric as it was sent. */
export function metricName(name: string): string {
  if (!name.startsWith(GOAL_NUMBER)) return name
  const [id = '', ...part] = name.slice(GOAL_NUMBER.length).split(' · ')
  const words = metricShortLabel(id)
  return words === NO_NAME ? name : [words, ...part].join(' · ')
}

function plainValue(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 3 })
}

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
  openCount = 0,
  otherwise = null,
}: {
  projectId: string
  /** Left out for someone who may only look: then no buttons. */
  onConfirm?: (id: string) => Promise<void>
  onDismiss?: (id: string) => Promise<void>
  /** Every open jump of the app, as the page counted them: used when there are more jumps than one read holds. */
  openCount?: number
  /** Shown when no metric has points to draw. */
  otherwise?: ReactNode
}) {
  const series = usePageData<MetricPoint[]>(`/v1/admin/metric-series?project_id=${projectId}`, { deps: [projectId] })
  const anomalies = usePageData<{ data: Spike[] }>(`/v1/admin/anomalies?project_id=${projectId}&limit=${JUMPS_READ}&status=`, { deps: [projectId] })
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
  const charts = views.filter((v) => v.open.length > 0).slice(0, MAX_CHARTS)
  const lines = views.filter((v) => !charts.includes(v)).slice(0, MAX_LINES)
  const drawn = new Set([...charts, ...lines].map((v) => v.metric))
  const moreMetrics = new Set(views.map((v) => v.metric).filter((m) => !drawn.has(m))).size
  const openIn = (list: readonly MetricView[]) => list.reduce((n, v) => n + v.open.length, 0)
  // A jump also waits when its number has no value among the newest 500, or is not drawn: the heading counts it all the same.
  // The page's own count is needed only when the list is cut: right after an answer it can still be the older one.
  const jumps = listRows(anomalies.data)
  const openRead = jumps.filter((s) => s.status === 'open').length
  const waiting = jumps.length < JUMPS_READ ? openRead : Math.max(openCount, openRead)
  const elsewhere = waiting - openIn([...charts, ...lines])
  // "None" is said only after the jumps were read; a failed read is never good news.
  const read = Boolean(anomalies.data) && !anomalies.error
  const times = lines.flatMap((v) => v.points.map((p) => Date.parse(p.ts))).filter(Number.isFinite)
  const chartOf = (v: MetricView) => (
    <MetricTimeline
      title={metricName(v.name)}
      points={v.points}
      markers={markers}
      dots={v.spikes.map((s) => ({
        ts: s.detected_at,
        value: s.value,
        label: `${spikeKind(s.method)} (${s.status === 'open' ? 'waiting for you' : s.status})`,
        state: s.status === 'open' ? 'open' : 'closed',
      }))}
    />
  )

  return (
    <section aria-labelledby="spikes-overview" className="space-y-3" data-testid="spikes-overview">
      {anomalies.error ? <PageLoadError error={anomalies.error} resource="the sudden jumps" onRetry={anomalies.reload} /> : null}
      <h2 id="spikes-overview" className="section-title flex items-center gap-2">
        {read ? <StatusGlyph tone={waiting > 0 ? 'danger' : 'ok'} className="size-4!" /> : null}
        {!read ? 'Your numbers' : waiting > 0 ? `${pluralizeWithCount(waiting, 'sudden jump')} to check` : 'No sudden jump to check'}
      </h2>
      {read && elsewhere > 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="spikes-elsewhere">
          {pluralizeWithCount(elsewhere, 'jump')} to check {elsewhere === 1 ? 'is on a number' : 'are on numbers'} not drawn here. See the Spikes tab.
        </p>
      ) : null}
      {charts.map((v) => (
        <Card key={v.name} className="space-y-2 p-3">
          {chartOf(v)}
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
          ) : null}
        </Card>
      ))}
      {lines.length > 0 ? (
        <div className="@container min-w-0">
          {times.length > 0 ? (
            <p className="mb-1 text-sm text-fg-secondary" data-testid="spikes-range">
              Values from {consoleDate(Math.min(...times))} to {consoleDate(Math.max(...times))}: each number's first and newest. Open one for its chart.
            </p>
          ) : null}
          <ul className="grid list-none grid-cols-1 items-start gap-x-10 p-0 @4xl:grid-cols-2" aria-label="Your numbers">
            {lines.map((v) => <MetricLine key={v.name} view={v}>{chartOf(v)}</MetricLine>)}
          </ul>
        </div>
      ) : null}
      {moreMetrics > 0 ? (
        <p className="text-xs text-fg-muted">{pluralizeWithCount(moreMetrics, 'more metric')} on the Metrics tab.</p>
      ) : null}
    </section>
  )
}

/** One calm metric: its name, then first value, trend and newest value. It opens to the full chart. */
function MetricLine({ view, children }: { view: MetricView; children: ReactNode }) {
  const sorted = [...view.points].filter((p) => Number.isFinite(Date.parse(p.ts))).sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  if (!first || !last) return null
  const open = view.open.length > 0
  return (
    <li className="min-w-0 border-b border-rule-subtle" data-testid="spikes-line">
      <details className="group min-w-0">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-x-3 rounded-sm max-sm:flex-wrap py-1.5 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none [&::-webkit-details-marker]:hidden" title={view.name}>
          <span aria-hidden="true" className="inline-flex shrink-0 text-fg-secondary group-open:rotate-90 motion-safe:transition-transform"><IconChevronRight size={14} /></span>
          <span className="min-w-0 flex-1 text-sm font-medium break-words text-fg max-sm:basis-4/5">
            {metricName(view.name)}
            {open ? <span className="ml-2 inline-flex items-center gap-1 text-danger"><StatusGlyph tone="danger" />{view.open.length} to check</span> : null}
          </span>
          <span className="flex shrink-0 items-center gap-2 tabular-nums max-sm:ml-auto">
            <span className="w-12 text-right text-sm text-fg-secondary">{plainValue(first.value)}</span>
            <span className={`inline-flex ${open ? 'text-danger' : 'text-accent'}`}>
              <Sparkline values={sorted.map((p) => p.value)} width={72} height={24} ariaLabel={`from ${plainValue(first.value)} to ${plainValue(last.value)}`} />
            </span>
            <span className="ground-figure w-16">{plainValue(last.value)}</span>
          </span>
        </summary>
        <div className="pt-1 pb-3">{children}</div>
      </details>
    </li>
  )
}
