/**
 * FILE: apps/admin/src/pages/IntelligencePage.tsx
 * PURPOSE: V5.3 §2.16 — banner + INTELLIGENCE SNAPSHOT + tabs:
 *          Overview | Reports | Pipeline.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch, apiFetchRaw } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageCopy } from '../lib/copy'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Card, Btn, EmptyState, SegmentedControl, ProseBlock } from '../components/ui'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { useToast } from '../lib/toast'
import { describeApiError } from '../lib/humanizeApiError'
import { PageLoadError } from '../components/PageLoadError'
import {
  ActiveJobCard,
  LastFailureNote,
  RecentJobsList,
} from '../components/intelligence/IntelligenceJobs'
import { IntelligenceStatusBanner } from '../components/intelligence/IntelligenceStatusBanner'
import { IntelligenceSnapshotStrip } from '../components/intelligence/IntelligenceSnapshotStrip'
import {
  ContainedBlock,
  SignalChip,
} from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import { digestBody, formatDigestWeek, showInsightsSnapshot } from '../lib/intelligenceView'
import {
  EMPTY_INTELLIGENCE_STATS,
  type IntelligenceStats,
  type IntelligenceTabId,
} from '../components/intelligence/IntelligenceStatsTypes'
import { BenchmarkOptInCard } from '../components/intelligence/BenchmarkOptInCard'
import { ModernizationFindings } from '../components/intelligence/ModernizationFindings'
import { IntelligenceReportCard } from '../components/intelligence/IntelligenceReportCard'
import { usePublishPageContext } from '../lib/pageContext'
import { useEntitlements } from '../lib/useEntitlements'
import { UpgradePrompt } from '../components/billing/UpgradePrompt'
import type {
  BenchmarkSettings,
  IntelligenceJob,
  IntelligenceReport,
  ModernizationFinding,
} from '../components/intelligence/types'
import { tabVisible } from '../lib/useFocusRefresh'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

const TABS: Array<{ id: IntelligenceTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture banner, this week\'s narrative, benchmarking opt-in, and generation status.',
  },
  {
    id: 'reports',
    label: 'Digests',
    description: 'Archived weekly digests with stats and exportable HTML summaries.',
  },
  {
    id: 'pipeline',
    label: 'Pipeline',
    description: 'Past runs of this report, and library updates that wait for you.',
  },
]

function resolveIntelligenceTab(value: string | null): IntelligenceTabId {
  if (value === 'reports' || value === 'pipeline') return value
  return 'overview'
}

export function IntelligencePage() {
  const copy = usePageCopy('/intelligence')
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = resolveIntelligenceTab(searchParams.get('tab'))

  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null

  const toast = useToast()
  const entitlements = useEntitlements()
  const intelligenceUnlocked = entitlements.has('intelligence_reports')
  // Each change here is refused to a viewer (intelligence-synthetic.ts, modernization-health-super.ts).
  const { canEditProject } = entitlements

  const [generating, setGenerating] = useState(false)
  const [benchmark, setBenchmark] = useState<BenchmarkSettings>({ optIn: false, optInAt: null })
  const [dispatchingId, setDispatchingId] = useState<string | null>(null)

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    errorCode: statsErrorCode,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<IntelligenceStats>('/v1/admin/intelligence/stats')
  const stats = { ...EMPTY_INTELLIGENCE_STATS, ...statsData }

  const reportsPath = activeProjectId && (activeTab === 'reports' || activeTab === 'overview') ? '/v1/admin/intelligence' : null
  const jobsPath = activeProjectId && (activeTab === 'overview' || activeTab === 'pipeline') ? '/v1/admin/intelligence/jobs' : null
  const findingsPath = activeProjectId && (activeTab === 'overview' || activeTab === 'pipeline') ? '/v1/admin/modernization?status=pending' : null

  const {
    data: reportsPayload,
    loading: reportsLoading,
    error: reportsError,
    errorCode: reportsErrorCode,
    reload: reloadReports,
  } = usePageData<{ reports: IntelligenceReport[] }>(reportsPath, { deps: [activeProjectId, activeTab] })

  const {
    data: jobsPayload,
    loading: jobsLoading,
    error: jobsError,
    errorCode: jobsErrorCode,
    reload: reloadJobs,
  } = usePageData<{ jobs: IntelligenceJob[] }>(jobsPath, { deps: [activeProjectId, activeTab] })

  const {
    data: findingsPayload,
    loading: findingsLoading,
    error: findingsError,
    errorCode: findingsErrorCode,
    reload: reloadFindings,
  } = usePageData<{ findings: ModernizationFinding[] }>(findingsPath, { deps: [activeProjectId, activeTab] })

  const { data: settingsPayload } = usePageData<{
    benchmarking_optin?: boolean
    benchmarking_optin_at?: string | null
  }>('/v1/admin/settings')

  useEffect(() => {
    if (settingsPayload) {
      setBenchmark({
        optIn: settingsPayload.benchmarking_optin === true,
        optInAt: settingsPayload.benchmarking_optin_at ?? null,
      })
    }
  }, [settingsPayload])

  const reloadAll = useCallback(() => {
    reloadStats()
    reloadReports()
    reloadJobs()
    reloadFindings()
  }, [reloadStats, reloadReports, reloadJobs, reloadFindings])

  useRealtimeReload(
    ['intelligence_reports', 'intelligence_generation_jobs', 'modernization_findings'],
    reloadAll,
    { projectId: activeProjectId },
  )

  const reports = reportsPayload?.reports ?? []
  const jobs = jobsPayload?.jobs ?? []
  const findings = findingsPayload?.findings ?? []

  const activeJob = jobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null
  const recentJobs = jobs.slice(0, 8)

  const setActiveTab = useCallback(
    (tab: IntelligenceTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (tab === 'overview') next.delete('tab')
        else next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  useEffect(() => {
    if (!activeJob) return
    const id = window.setInterval(() => {
      if (!tabVisible()) return
      reloadJobs()
      reloadReports()
      reloadStats()
    }, 3000)
    return () => clearInterval(id)
  }, [activeJob, reloadJobs, reloadReports, reloadStats])

  const generateNow = useCallback(async () => {
    if (!activeProjectId) {
      toast.error('Pick an app at the top first')
      return
    }
    setGenerating(true)
    try {
      const res = await apiFetch<{ jobId: string; deduplicated?: boolean }>(
        '/v1/admin/intelligence',
        { method: 'POST' },
      )
      if (res.ok && res.data) {
        if (res.data.deduplicated) {
          toast.push({ tone: 'info', message: 'A generation job is already running for this project' })
        } else {
          toast.push({ tone: 'success', message: 'Generation started — watch Pipeline for progress' })
        }
      } else {
        const e = describeApiError(res.error, 'Could not start the digest')
        toast.error(e.title, e.hint)
      }
      reloadAll()
    } finally {
      setGenerating(false)
    }
  }, [activeProjectId, reloadAll, toast])

  const cancelJob = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/intelligence/jobs/${id}/cancel`, { method: 'POST' })
    if (res.ok) {
      toast.push({ tone: 'info', message: 'Job cancelled' })
      reloadAll()
    } else {
      const e = describeApiError(res.error, 'Could not cancel the job')
      toast.error(e.title, e.hint)
    }
  }, [reloadAll, toast])

  const dispatchFinding = useCallback(async (id: string, group?: 'minor') => {
    setDispatchingId(id)
    try {
      const res = await apiFetch<{ dispatchId: string; findingIds?: string[] }>(
        `/v1/admin/modernization/${id}/dispatch`,
        { method: 'POST', body: JSON.stringify(group ? { group } : {}) },
      )
      if (res.ok) {
        const n = res.data?.findingIds?.length ?? 1
        toast.push({
          tone: 'success',
          message: group ? `${n} minor upgrade${n === 1 ? '' : 's'} started as one fix. Track on Fixes` : 'Modernization fix started. Track on Fixes',
        })
        reloadFindings()
        reloadStats()
      } else {
        const e = describeApiError(res.error, 'Could not start the upgrade fix')
        toast.error(e.title, e.hint)
      }
    } finally {
      setDispatchingId(null)
    }
  }, [reloadFindings, reloadStats, toast])

  const dismissFinding = useCallback(async (id: string) => {
    const res = await apiFetch(`/v1/admin/modernization/${id}/dismiss`, { method: 'POST' })
    if (res.ok) {
      toast.push({ tone: 'info', message: 'Finding dismissed' })
      reloadFindings()
      reloadStats()
    } else {
      const e = describeApiError(res.error, 'Could not dismiss the finding')
      toast.error(e.title, e.hint)
    }
  }, [reloadFindings, reloadStats, toast])

  const toggleOptIn = useCallback(async (next: boolean) => {
    const prev = benchmark
    setBenchmark({ optIn: next, optInAt: next ? new Date().toISOString() : null })
    const res = await apiFetch('/v1/admin/settings/benchmarking', {
      method: 'PUT',
      body: JSON.stringify({ optIn: next }),
    })
    if (!res.ok) {
      setBenchmark(prev)
      toast.push({ tone: 'error', message: 'Could not change the sharing. Nothing was saved.' })
    } else {
      toast.push({
        tone: 'success',
        message: next ? 'Your totals are now compared with other apps' : 'Your totals are no longer shared',
      })
      reloadStats()
    }
  }, [benchmark, reloadStats, toast])

  const downloadPdf = useCallback(async (id: string, weekStart: string) => {
    try {
      const res = await apiFetchRaw(`/v1/admin/intelligence/${id}/html`)
      if (!res.ok) {
        toast.push({ tone: 'error', message: `Failed to load report (${res.status})` })
        return
      }
      const html = await res.text()
      const blob = new Blob([html], { type: 'text/html' })
      const url = URL.createObjectURL(blob)
      const win = window.open(url, '_blank')
      if (!win) {
        const a = document.createElement('a')
        a.href = url
        a.download = `bug-intelligence-${weekStart}.html`
        a.click()
      } else {
        win.addEventListener('load', () => setTimeout(() => win.print(), 200))
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      toast.push({ tone: 'error', message: `Could not open report: ${e instanceof Error ? e.message : String(e)}` })
    }
  }, [toast])

  const tabOptions = useMemo(
    () =>
      TABS.map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        // The Digests count is the tile above; the tab does not repeat it (round-2 sweep 2026-11-18).
        count:
          t.id === 'pipeline' && (stats.pendingFindings > 0 || stats.activeJobCount > 0)
              ? stats.pendingFindings + stats.activeJobCount
              : undefined,
      })),
    [copy?.tabLabels, stats.reportCount, stats.pendingFindings, stats.activeJobCount],
  )

  usePublishPageContext({
    route: '/intelligence',
    title: projectName ? `Intelligence · ${projectName}` : 'Intelligence',
    summary: !statsData
      // Not read (yet): nothing is known, and "none" would be a claim.
      ? statsLoading ? 'Loading intelligence…' : undefined
      : stats.activeJobCount > 0
        ? 'Digest generation running'
        : stats.reportCount === 0
          ? 'No digests yet'
          : `${stats.reportCount} digest${stats.reportCount === 1 ? '' : 's'} on file`,
    criticalCount: stats.pendingFindings + stats.activeJobCount,
  })

  if (statsLoading && !statsData) {
    return <PageState><PanelSkeleton label="Loading the weekly insights" inCard={false} /></PageState>
  }

  // A read past the 15 s GET limit is "not checked" with a retry, never an
  // endless skeleton (round-2 sweep 2026-11-18, 390 px showed only skeletons).
  if (statsError && statsErrorCode === 'TIMEOUT') {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted" data-testid="insights-not-checked">
        <span aria-hidden className="ci-nodata inline-block h-3 w-6 shrink-0 rounded-sm border border-edge-subtle" />
        Weekly insights not checked: the read took too long.
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reloadStats}>
          Try again
        </Btn>
      </p>
    )
  }
  if (statsError) {
    return <PageState><PageLoadError error={statsError} code={statsErrorCode} onRetry={reloadStats} /></PageState>
  }

  const latestForOverview = reports[0] ?? null

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-intelligence">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          strip="hub"
          title={copy?.title ?? 'Weekly insights'}
          projectScope={stats.projectName ?? projectName ?? undefined}
          helpTitle={copy?.help?.title ?? 'About Bug Intelligence'}
          helpWhatIsIt={copy?.help?.whatIsIt ?? 'Weekly LLM-authored digest of your bug pipeline — trends, fix velocity, hotspots, and recommendations.'}
          helpUseCases={copy?.help?.useCases ?? [
            'Share a one-page status with stakeholders every Monday',
            'Spot regressions early — week-over-week category and severity drift',
            'Compare fix velocity against anonymised industry benchmarks (opt-in)',
          ]}
          helpHowToUse={copy?.help?.howToUse ?? 'Reports generate automatically every Monday by cron. Click Generate to run for the current project — Pipeline shows live status.'}
        />
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            children: (
              <IntelligenceStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating}
                onGenerate={canEditProject ? () => void generateNow() : undefined}
                generating={generating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: showInsightsSnapshot(stats),
            children: (
              <IntelligenceSnapshotStrip
                stats={stats}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
              />
            ),
          },
        ]}
      />

      <ReadOnlyLine />

      {!intelligenceUnlocked && !entitlements.loading && (
        <UpgradePrompt flag="intelligence_reports" currentPlan={entitlements.planName} />
      )}

      <SegmentedControl<IntelligenceTabId> appearance="tabs"
      size="sm"
      scrollable
      ariaLabel="Intelligence sections"
      value={activeTab}
      options={tabOptions}
      onChange={setActiveTab}
    />

      {!activeProjectId ? (
        <NoAppState purpose="see its weekly summaries and findings" />
      ) : (
        <>
          {activeTab === 'overview' && (
            <div className="space-y-4">

              <ThisWeekNarrative latest={latestForOverview} projectName={projectName} stats={stats} />

              {jobsLoading ? (
                <TableSkeleton rows={2} columns={3} showFilters={false} label="Loading job status" />
              ) : (
                <>
                  {activeJob && (
                    <ActiveJobCard job={activeJob} onCancel={canEditProject ? () => void cancelJob(activeJob.id) : undefined} />
                  )}
                  {!activeJob && (
                    <LastFailureNote
                      jobs={recentJobs}
                      sentence={stats.topPriority === 'job_failed' ? stats.topPriorityLabel : null}
                      onRetry={canEditProject ? () => void generateNow() : undefined}
                      retrying={generating}
                    />
                  )}
                </>
              )}

              <BenchmarkOptInCard benchmark={benchmark} onToggle={(v) => void toggleOptIn(v)} mayChange={canEditProject} />
            </div>
          )}

          {activeTab === 'reports' && (
            <div className="space-y-3">
              {reportsLoading ? (
                <TableSkeleton rows={4} columns={4} showFilters={false} label="Loading reports" />
              ) : reportsError ? (
                <PageLoadError error={reportsError} code={reportsErrorCode} resource="digests" onRetry={reloadReports} />
              ) : reports.length === 0 ? (
                <EmptyState
                  title="No intelligence reports yet"
                  description={
                    projectName
                      ? `No digests archived for ${projectName}. Generate this week or wait for Monday cron.`
                      : 'Generate a weekly digest to see archived reports here.'
                  }
                  hints={[
                    'Each digest includes report volume, fix velocity, and AI narrative',
                    'Open / Print PDF exports via the browser print dialog',
                    'Benchmark comparison requires opt-in on Overview',
                  ]}
                  action={
                    canEditProject ? <Btn kind="run"
                      size="sm"
                      variant="primary"
                      onClick={() => void generateNow()}
                      disabled={generating || stats.activeJobCount > 0 || !intelligenceUnlocked}
                      loading={generating}
                    >
                      Generate this week
                    </Btn> : undefined
                  }
                />
              ) : (
                reports.map((r) => (
                  <IntelligenceReportCard
                    key={r.id}
                    report={r}
                    onDownload={() => void downloadPdf(r.id, r.week_start)}
                  />
                ))
              )}
            </div>
          )}

          {activeTab === 'pipeline' && (
            <div className="space-y-4">
              {findingsError && (
                <PageLoadError error={findingsError} code={findingsErrorCode} resource="library updates" onRetry={reloadFindings} />
              )}
              <ModernizationFindings
                findings={findings}
                dispatchingId={dispatchingId}
                projectName={projectName}
                loading={findingsLoading}
                onDispatch={(id) => void dispatchFinding(id)}
                onDismiss={(id) => void dismissFinding(id)}
                mayChange={canEditProject}
              />
              <RecentJobsList jobs={recentJobs} projectName={projectName} loading={jobsLoading} />
              {jobsError && <PageLoadError error={jobsError} code={jobsErrorCode} resource="recent jobs" onRetry={reloadJobs} />}
            </div>
          )}
        </>
      )}
    </div>
  )
}

interface ThisWeekNarrativeProps {
  latest: IntelligenceReport | null
  projectName: string | null
  stats: IntelligenceStats
}

function ThisWeekNarrative({ latest, projectName, stats }: ThisWeekNarrativeProps) {
  if (!latest && stats.reportCount === 0) {
    return (
      <Card className="space-y-3 p-4">
        <SignalChip tone="brand">This week</SignalChip>
        <EmptySectionMessage
          text={
            projectName
              ? `No intelligence digest for ${projectName} yet.`
              : 'No intelligence digest yet.'
          }
          hint="Monday cron writes automatically, or use Generate this week for an immediate run."
        />
        {stats.lastJobStatus === 'failed' && stats.lastJobError && (
          <ContainedBlock tone="warn">
            <p className="text-xs text-danger">Last job failed: {stats.lastJobError}</p>
          </ContainedBlock>
        )}
      </Card>
    )
  }

  // The body without the lines that only name the digest: a box holding
  // "Weekly digest — kensaur.us / Week of 2026-11-02" under "Week of 2026-11-02"
  // said the title twice and nothing else (round-2 sweep 2026-11-18).
  const body = digestBody(latest?.summary_md)
  const week = formatDigestWeek(latest?.week_start)
  return (
    <Card className="p-4" data-testid="insights-this-week">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{week ? `Week of ${week}` : 'Latest digest'}</h3>
        {latest?.llm_model && <span className="text-xs text-fg-secondary">{latest.llm_model}</span>}
      </div>
      {body ? (
        <ProseBlock value={body} mode="excerpt" tone="muted" />
      ) : (
        <p className="text-xs text-fg-muted" data-testid="insights-no-body">
          This digest has only its title, no written summary. Generate this week for a fresh one.
        </p>
      )}
    </Card>
  )
}
