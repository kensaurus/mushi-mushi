/**
 * FILE: apps/admin/src/pages/AnomaliesPage.tsx
 * PURPOSE: Anomaly detection console — banner + ANOMALIES SNAPSHOT + tabs:
 *          Overview | Anomalies | Metrics | Detect.
 */

import { NoAppState } from '../components/NoAppState'
import { useState, useCallback, useMemo } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageCopy } from '../lib/copy'
import { useToast } from '../lib/toast'
import { describeApiError } from '../lib/humanizeApiError'
import { parseBoundedInt, utcInputToIso, consoleDate } from '../lib/format'
import { PageLoadError } from '../components/PageLoadError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers'
import { Card, Badge, Btn, Input, EmptyState, RelativeTime, Section, SegmentedControl, Tooltip } from '../components/ui'
import { IconCheck, IconClose } from '../components/icons'
import {
  ContainedBlock,
  InlineProof,
  SignalChip,
} from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { AnomaliesStatusBanner, isAnomaliesStatusBannerCritical } from '../components/anomalies/AnomaliesStatusBanner'
import { AnomaliesDetectionGuide } from '../components/anomalies/AnomaliesDetectionGuide'
import { AnomaliesSnapshotStrip } from '../components/anomalies/AnomaliesSnapshotStrip'
import { AnomaliesReadout } from '../components/anomalies/AnomaliesReadout'
import { spikeKind, SpikesOverview } from '../components/anomalies/SpikesOverview'
import {
  EMPTY_ANOMALIES_STATS,
  type AnomaliesStats,
  type AnomaliesTabId,
} from '../components/anomalies/AnomaliesStatsTypes'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { BarSparkline } from '../components/charts'
import { HelpNote } from '../components/ui/HelpNote'
import { CHIP_TONE, chipToneKeyOf } from '../lib/chipTone'

interface AnomalyDetection {
  id: string
  project_id: string
  metric_name: string
  detected_at: string
  method: string
  score: number
  threshold: number
  value: number
  baseline_mean: number | null
  baseline_std: number | null
  status: 'open' | 'confirmed' | 'dismissed'
  confirmed: boolean
  release_id: string | null
  auto_report_id: string | null
  created_at: string
}

interface MetricPoint {
  ts: string
  value: number
  metric_name: string
  dimension: string | null
}

const METHOD_CLS: Record<string, string> = {
  'page-hinkley': CHIP_TONE.warn,
  'z-score': CHIP_TONE.danger,
  'release-regression': CHIP_TONE.danger,
}

/** "21", "157.8": up to three digits after the point, none when there are none. */
function plainNumber(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 1 : 3 })
}

function methodBadge(m: string) {
  return <Badge tone={chipToneKeyOf(METHOD_CLS[m])}>{spikeKind(m)}</Badge>
}

function listRows<T>(payload: T[] | { data: T[] } | null | undefined): T[] {
  if (!payload) return []
  return Array.isArray(payload) ? payload : (payload.data ?? [])
}

const TABS: Array<{ id: AnomaliesTabId; label: string; description: string }> = [
  { id: 'overview', label: 'Overview', description: 'Status and how your metrics feed spike detection.' },
  { id: 'anomalies', label: 'Spikes', description: 'Spikes to confirm or dismiss, and the reports filed for them.' },
  { id: 'metrics', label: 'Metrics', description: 'Send metric values and see each metric over time.' },
]

/** "Check now" was a tab of its own; it is an action on Spikes now, so old `?tab=detect` links land there. */
function resolveAnomaliesTab(value: string | null): AnomaliesTabId {
  if (value === 'anomalies' || value === 'metrics') return value
  if (value === 'detect') return 'anomalies'
  return 'overview'
}

export function AnomaliesPage() {
  const copy = usePageCopy('/anomalies')
  const toast = useToast()
  const projectId = useActiveProjectId()
  const setup = useSetupStatus(projectId)
  const projectName = setup.activeProject?.project_name ?? null
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = resolveAnomaliesTab(searchParams.get('tab'))

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<AnomaliesStats>('/v1/admin/anomalies/stats')
  const stats = { ...EMPTY_ANOMALIES_STATS, ...statsData }

  const {
    data: anomalyData,
    loading: anomalyLoading,
    error: anomalyError,
    errorCode: anomalyErrorCode,
    reload: reloadAnomalies,
  } = usePageData<{ data: AnomalyDetection[]; total: number }>(
    projectId && (activeTab === 'anomalies' || (activeTab === 'overview' && stats.openAnomalies > 0)) ? `/v1/admin/anomalies?project_id=${projectId}&limit=100` : null,
    { deps: [projectId, activeTab] },
  )

  const {
    data: metricsData,
    loading: metricsLoading,
    error: metricsError,
    errorCode: metricsErrorCode,
    reload: reloadMetrics,
  } = usePageData<{ data: MetricPoint[] }>(
    projectId && activeTab === 'metrics' ? `/v1/admin/metric-series?project_id=${projectId}` : null,
    { deps: [projectId, activeTab] },
  )

  const anomalies = listRows(anomalyData)
  const metrics = listRows(metricsData)

  const setActiveTab = useCallback(
    (tab: AnomaliesTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (tab === 'overview') next.delete('tab')
        else next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  const reloadAll = useCallback(() => {
    reloadStats()
    reloadAnomalies()
    reloadMetrics()
  }, [reloadStats, reloadAnomalies, reloadMetrics])

  const tabOptions = useMemo(
    () =>
      TABS.map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        count: t.id === 'anomalies' && stats.openAnomalies > 0 ? stats.openAnomalies : undefined,
      })),
    [copy?.tabLabels, stats.openAnomalies],
  )

  usePublishPageContext({
    route: '/anomalies',
    title: projectName ? `Anomalies · ${projectName}` : 'Anomalies',
    summary: statsLoading
      ? 'Loading anomaly posture…'
      : stats.metricPointCount === 0
        ? 'No metric data yet'
        : `${stats.openAnomalies} open · ${stats.distinctMetrics} metrics`,
    criticalCount: stats.releaseRegressionOpen + stats.highScoreOpen,
  })

  const confirm = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/anomalies/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'confirmed', confirmed: true }),
    })
    if (!res.ok) {
      const e = describeApiError(res.error, 'Could not confirm the anomaly')
      toast.error(e.title, e.hint)
      return
    }
    toast.success('Anomaly confirmed')
    reloadAll()
  }, [reloadAll, toast])

  const dismiss = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/anomalies/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'dismissed' }),
    })
    if (!res.ok) {
      const e = describeApiError(res.error, 'Could not dismiss the anomaly')
      toast.error(e.title, e.hint)
      return
    }
    toast.success('Anomaly dismissed')
    reloadAll()
  }, [reloadAll, toast])

  const onDetectDone = useCallback(() => {
    reloadAll()
    setActiveTab('anomalies')
  }, [reloadAll, setActiveTab])

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading anomalies">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>
    )
  }

  if (statsError) {
    return <PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadStats} />
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-anomalies">
      <PageHeaderBar
        title={copy?.title ?? 'Unusual spikes'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        // No unexplained "C Check" stage chip before the heading (round 3): the section bar names the place.
        helpTitle={copy?.help?.title ?? 'Anomaly detection'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Send any number your app tracks (error rate, latency, sign-ups) from the Metrics tab or the SDK. Mushi Mushi checks them every hour, draws each one with your releases on it, and opens a bug report when a spike starts right after a release.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Detect crash-rate spikes after a release',
          'Flag latency regressions against rolling baseline',
          'Auto-open a bug report when a regression is confirmed',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Send some values from the Metrics tab, then click Check now or wait for the hourly check. Confirm a real spike or dismiss noise under its chart.'}
      />

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // No metrics: the snapshot below is the page's one first step (P3).
            // The status sentence below says the same thing; the banner stands in only when it is hidden.
            show: isAnomaliesStatusBannerCritical(stats) && stats.topPriority !== 'no_metrics' && !stats.hasAnyProject,
            children: (
              <AnomaliesStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <AnomaliesSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
                onAddMetrics={() => setActiveTab('metrics')}
                onReview={() => setActiveTab('anomalies')}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            // With no metrics the first-step card is the one thing to do; the
            // guide would be a second, competing block (P3).
            show:
              activeTab === 'overview' &&
              stats.metricPointCount > 0 &&
              !shouldHideGuideWhenBannerActive(
                isAnomaliesStatusBannerCritical(stats),
                COMMON_HEALTHY_PRIORITIES,
                stats.topPriority,
              ),
            children: <AnomaliesDetectionGuide topPriority={stats.topPriority} stats={stats} />,
          },
        ]}
      />

      {/* No metrics yet: the "No metric data yet" state above is the one thing on the page. The
          tabs come once a number arrives, or once you open Metrics from that state (round 3:
          Summary / Spikes / Metrics and an explainer sat under the empty state). */}
      {(stats.metricPointCount > 0 || activeTab !== 'overview') && (
      <SegmentedControl<AnomaliesTabId> appearance="tabs"
        size="sm"
        scrollable
        ariaLabel="Anomalies sections"
        value={activeTab}
        options={tabOptions}
        onChange={setActiveTab}
      />
      )}

      {activeTab === 'overview' && (
        <div className="space-y-4">
          {/* The metrics themselves, with releases and spikes on them: the
              status sentence above already says how many spikes wait. */}
          {projectId && stats.metricPointCount > 0 && (
            <SpikesOverview
              projectId={projectId}
              onConfirm={confirm}
              onDismiss={dismiss}
              // No points to draw for any metric, but spikes wait: list them here, not behind a tab.
              otherwise={
                stats.openAnomalies > 0 ? (
                  <AnomaliesTab anomalies={anomalies} loading={anomalyLoading} error={anomalyError} errorCode={anomalyErrorCode} onRetry={reloadAnomalies} onConfirm={confirm} onDismiss={dismiss} projectId={projectId} noMetrics={false} />
                ) : null
              }
            />
          )}
          <AnomaliesReadout
            stats={stats}
            fetchedAt={statsFetchedAt}
            isValidating={statsValidating}
          />
        </div>
      )}

      {activeTab === 'anomalies' && (
        <div className="space-y-4">
        <CheckNowCard projectId={projectId ?? ''} onDone={onDetectDone} hasMetrics={stats.metricPointCount > 0} />
        <AnomaliesTab
          anomalies={anomalies}
          loading={anomalyLoading}
          error={anomalyError}
          errorCode={anomalyErrorCode}
          onRetry={reloadAnomalies}
          onConfirm={confirm}
          onDismiss={dismiss}
          projectId={projectId ?? ''}
          noMetrics={stats.metricPointCount === 0}
        />
        </div>
      )}

      {activeTab === 'metrics' && (
        <MetricsTab
          metrics={metrics}
          loading={metricsLoading}
          error={metricsError}
          errorCode={metricsErrorCode}
          onRetry={reloadMetrics}
          projectId={projectId ?? ''}
          onIngest={reloadAll}
        />
      )}

    </div>
  )
}

function AnomaliesTab({
  anomalies, loading, error, errorCode, onRetry, onConfirm, onDismiss, projectId, noMetrics,
}: {
  anomalies: AnomalyDetection[]
  loading: boolean
  error: string | null
  errorCode: string | null
  onRetry: () => void
  onConfirm: (id: string) => void
  onDismiss: (id: string) => void
  projectId: string
  noMetrics: boolean
}) {
  if (!projectId) return <NoAppState purpose="see its metric alerts" />
  if (loading) return <TableSkeleton rows={5} />
  if (error) return <PageLoadError error={error} code={errorCode} resource="anomalies" onRetry={onRetry} />
  // No numbers: the page's first step at the top ("No metric data yet" + Add metrics) is the one
  // empty state; a second "No numbers yet" and a second "Add metrics" here repeated it (2026-11-18).
  if (!anomalies.length && noMetrics) return null
  if (!anomalies.length) {
    return (
      <div className="space-y-3">
        <EmptySectionMessage text="No spikes right now" hint="Mushi Mushi checks every hour. No spikes is good news." />
      </div>
    )
  }

  return (
    <Section title="Spikes to check">
      <div className="panel-bleed overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-y border-rule-subtle bg-surface-root text-2xs text-fg-secondary">
            <th scope="col" className="py-1.5 pr-3 pl-4 text-left font-semibold">Metric</th>
            <th scope="col" className="px-3 py-1.5 text-left font-semibold">How it was found</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Score</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Value</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">Usual value</th>
            <th scope="col" className="px-3 py-1.5 text-left font-semibold">Found</th>
            <th scope="col" className="py-1.5 pr-4 pl-3"><span className="sr-only">Decide</span></th>
          </tr>
        </thead>
        <tbody>
          {anomalies.map((a) => (
            <tr key={a.id} className="border-b border-rule-subtle last:border-0 hover:bg-surface-hover">
              <td className="py-1.5 pr-3 pl-4"><code className="text-xs text-fg">{a.metric_name}</code></td>
              <td className="px-3 py-1.5">{methodBadge(a.method)}</td>
              <td className="px-3 py-1.5 text-right">
                {/* How far off it is: a bar is one hue, so the state stays with the decision. */}
                <span className="font-medium tabular-nums">{a.score.toFixed(1)}</span>
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums">{plainNumber(a.value)}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-xs">
                {a.baseline_mean != null ? plainNumber(a.baseline_mean) : '—'}
              </td>
              <td className="px-3 py-1.5 text-xs">
                <RelativeTime value={a.detected_at} />
              </td>
              <td className="px-3 py-1.5">
                <div className="flex gap-1 justify-end flex-wrap">
                  {a.status === 'open' && (
                    <>
                      <Tooltip content="Confirm anomaly">
                        <Btn kind="save" glyph="none"
                          size="sm"
                          variant="ghost"
                          className="px-2"
                          aria-label={`Confirm anomaly on ${a.metric_name}`}
                          onClick={() => onConfirm(a.id)}
                        >
                          <IconCheck />
                        </Btn>
                      </Tooltip>
                      <Tooltip content="Dismiss anomaly">
                        <Btn kind="save" glyph="none"
                          size="sm"
                          variant="ghost"
                          className="px-2"
                          aria-label={`Dismiss anomaly on ${a.metric_name}`}
                          onClick={() => onDismiss(a.id)}
                        >
                          <IconClose />
                        </Btn>
                      </Tooltip>
                    </>
                  )}
                  {a.auto_report_id && (
                    <Badge className="text-xs">
                      Auto-reported
                    </Badge>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </Section>
  )
}

function MetricsTab({ metrics, loading, error, errorCode, onRetry, projectId, onIngest }: {
  metrics: MetricPoint[]
  loading: boolean
  error: string | null
  errorCode: string | null
  onRetry: () => void
  projectId: string
  onIngest: () => void
}) {
  const toast = useToast()
  const [form, setForm] = useState({ metric_name: '', value: '', ts: new Date().toISOString().slice(0, 16) })
  const [saving, setSaving] = useState(false)

  const ingest = async () => {
    if (!form.metric_name || !form.value) { toast.error('Name + value required'); return }
    if (!projectId) { toast.error('Pick an app at the top first'); return }
    // The field is labelled UTC and defaults to the UTC clock, so read it as
    // UTC (new Date(value) parsed it as local time, shifting points by the
    // user's offset).
    const ts = utcInputToIso(form.ts)
    if (!ts) { toast.error('Check the timestamp', 'Pick a date and time (UTC).'); return }
    setSaving(true)
    try {
      const res = await apiFetch('/v1/admin/metric-series', {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          metric_name: form.metric_name,
          value: parseFloat(form.value),
          ts,
        }),
      })
      if (!res.ok) {
        const e = describeApiError(res.error, 'Could not ingest the point')
        toast.error(e.title, e.hint)
        return
      }
      toast.success('Point ingested')
      onIngest()
    } finally { setSaving(false) }
  }

  const uniqueMetrics = [...new Set(metrics.map((m) => m.metric_name))]

  return (
    <div className="space-y-6">
      {!projectId && <NoAppState purpose="see its metric alerts" />}
      {projectId && (
        <>
          <Card className="space-y-3">
            <h2 className="text-sm font-semibold text-fg">Add a data point</h2>
            <div className="grid max-w-lg grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-fg-secondary">Metric name</span>
                <Input value={form.metric_name} onChange={(e) => setForm((f) => ({ ...f, metric_name: e.target.value }))} placeholder="error_rate" />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-fg-secondary">Value</span>
                <Input type="number" step="any" value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} placeholder="0.042" />
              </label>
              <label className="block space-y-1 col-span-2">
                <span className="text-xs font-medium text-fg-secondary">Timestamp (UTC)</span>
                <Input type="datetime-local" value={form.ts} onChange={(e) => setForm((f) => ({ ...f, ts: e.target.value }))} />
              </label>
            </div>
            <Btn kind="save" glyph="plus" variant="primary" size="sm" onClick={ingest} loading={saving}>Ingest</Btn>
          </Card>

          {loading ? <TableSkeleton rows={5} /> : error ? (
            <PageLoadError error={error} code={errorCode} resource="metric data" onRetry={onRetry} />
          ) : metrics.length === 0 ? (
            <EmptyState title="No metric data" description="Ingest data points above or send via SDK." />
          ) : (
            <div className="space-y-4">
              {uniqueMetrics.map((name) => {
                const pts = metrics.filter((m) => m.metric_name === name).slice(0, 50)
                const vals = pts.map((p) => p.value)
                const max = Math.max(...vals)
                const min = Math.min(...vals)
                return (
                  <Card key={name} className="p-4">
                    <h2 className="mb-2 text-sm font-semibold text-fg"><code>{name}</code></h2>
                    <BarSparkline
                      values={vals}
                      xLabels={pts.map((p) =>
                        new Date(p.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                      )}
                      barTitles={pts.map((p) => `${consoleDate(p.ts, { time: true })}: ${p.value}`)}
                      accent="bg-brand"
                      height={80}
                      showAxes
                      scaleToData
                      valueFormat="raw"
                      yAxisCaption={name}
                      xAxisCaption="Sample time"
                      showPeakLabel
                      ariaLabel={`${name} metric samples`}
                    />
                    <div className="flex justify-between gap-2">
                      <InlineProof className="flex-1">{pts.length} samples</InlineProof>
                      <InlineProof className="flex-1 text-right">
                        min {min.toFixed(3)} · max {max.toFixed(3)}
                      </InlineProof>
                    </div>
                  </Card>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/**
 * Exported for tests; page modules are knip entries. Why "Check now" cannot run, or null when it
 * can. It stayed enabled with no numbers to check, under an amber box (2026-11-18).
 */
export function checkNowBlocker(projectId: string, hasMetrics: boolean): string | null {
  if (!projectId) return 'Pick an app in the header first.'
  if (!hasMetrics) return 'No numbers to check yet: add metrics first.'
  return null
}

function CheckNowCard({ projectId, onDone, hasMetrics }: { projectId: string; onDone: () => void; hasMetrics: boolean }) {
  const toast = useToast()
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ anomalies: number; ids: string[] } | null>(null)
  // Lookback stays as typed text and is validated on Run, so a cleared
  // field is never sent as NaN → null.
  const [form, setForm] = useState({ metric_name: '', lookback_hours: '48' })
  const lookbackHours = parseBoundedInt(form.lookback_hours, 1, 720)
  const blocker = checkNowBlocker(projectId, hasMetrics)

  const run = async () => {
    if (!projectId) { toast.error('Pick an app at the top first'); return }
    if (lookbackHours == null) {
      toast.error('Check "Lookback (hours)"', 'Enter a whole number from 1 to 720.')
      return
    }
    setLoading(true)
    setResult(null)
    try {
      const res = await apiFetch<{ anomalies: number; ids: string[] }>('/v1/admin/anomalies/detect', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, metric_name: form.metric_name, lookback_hours: lookbackHours }),
      })
      if (!res.ok) {
        // describeApiError never passes a raw JSON worker reply through.
        const e = describeApiError(res.error, 'Detection failed')
        toast.error(e.title, e.hint)
        return
      }
      setResult(res.data ?? { anomalies: 0, ids: [] })
      toast.success(`${res.data?.anomalies ?? 0} anomalies detected`)
      onDone()
    } finally { setLoading(false) }
  }

  return (
    <Card className="space-y-3">
      <h2 className="text-sm font-semibold text-fg">Check now</h2>
      <HelpNote>
        Looks for spikes in your numbers now, including ones that started with a release. What it finds is listed below.
      </HelpNote>
      {/* Blocked: the button stays visible, disabled, with its reason beside it; no form to fill. */}
      {blocker ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="anomalies-check-blocked">
          <Btn kind="run" variant="primary" disabled aria-describedby="anomalies-check-reason">Check now</Btn>
          <p id="anomalies-check-reason" className="text-xs text-fg-secondary">{blocker}</p>
        </div>
      ) : (
      <>
      <div className="grid max-w-lg grid-cols-2 gap-4">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-fg-secondary">Metric name (optional)</span>
          <Input value={form.metric_name} onChange={(e) => setForm((f) => ({ ...f, metric_name: e.target.value }))} placeholder="all metrics" />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-fg-secondary">Lookback (hours)</span>
          <Input type="number" min={1} max={720} value={form.lookback_hours} aria-invalid={lookbackHours == null} onChange={(e) => setForm((f) => ({ ...f, lookback_hours: e.target.value }))} />
        </label>
      </div>
      {lookbackHours == null && <p className="text-xs text-danger">Enter a whole number of hours from 1 to 720.</p>}
      <Btn kind="run" variant="primary" onClick={run} loading={loading}>Check now</Btn>
      </>
      )}
      {result && (
        <ContainedBlock tone="info">
          <SignalChip tone="ok" className="font-medium">
            {result.anomalies} anomalies detected
          </SignalChip>
        </ContainedBlock>
      )}
    </Card>
  )
}
