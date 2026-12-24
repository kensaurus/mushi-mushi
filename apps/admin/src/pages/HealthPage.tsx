/**
 * FILE: apps/admin/src/pages/HealthPage.tsx
 * PURPOSE: Real-time LLM + cron telemetry. Banner + HEALTH SNAPSHOT + one row of sections
 *          (components/health/HealthSectionsBar): Overview | AI calls | Scheduled jobs |
 *          Recent traces | Code size | Schema changes | Unusual spikes, under the page title
 *          (ADR 0066). Two stacked bars
 *          (the hub's views, then this view's tabs) were flattened into one (2026-11-18).
 */

import { Suspense, useCallback, useEffect, useMemo, useState, lazy, type ReactNode } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useRealtime } from '../lib/realtime'
import { useVisiblePolling } from '../lib/useVisiblePolling'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useToast } from '../lib/toast'
import { langfuseTraceUrl } from '../lib/env'
import {
  Section,
  Badge,
  Btn,
  EmptyState,
  RecommendedAction,
  SelectField,
  FilterSelect,
  Loading, } from '../components/ui'
import { HealthStatusBanner, isHealthStatusBannerCritical } from '../components/health/HealthStatusBanner'
import { HealthSnapshotStrip, healthLead, healthVerdict } from '../components/health/HealthSnapshotStrip'
import { PipelineRecoveryPanel } from '../components/health/PipelineRecoveryPanel'
import { HealthProbesGuide } from '../components/health/HealthProbesGuide'
import { InlineProof } from '../components/report-detail/ReportSurface'
import {
  EMPTY_HEALTH_STATS,
  type HealthStats,
  type HealthTabId,
} from '../components/health/HealthStatsTypes'
import { HealthSkeleton } from '../components/skeletons/HealthSkeleton'
import { HeroPulseHealth, HeroSearch } from '../components/illustrations/HeroIllustrations'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageCopy } from '../lib/copy'
import { describeApiFailure } from '../lib/humanizeApiError'
import { ADMIN_ONLY_HINT } from '../lib/orgPermissions'
import { useEntitlements } from '../lib/useEntitlements'
import { READ_ONLY_LINE, ReadOnlyLine } from '../components/ReadOnlyLine'
import { fallbackRateDetail, latencyDetail } from '../lib/statTooltips/health'
import { markJudgeBatchSeen } from '../lib/judgeFreshness'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { shouldHideGuideWhenBannerActive } from '../lib/pagePostureHelpers'
import { CheckVerificationHub } from '../components/check/CheckVerificationHub'
import { HealthSectionsBar, resolveHealthView, type HealthSection } from '../components/health/HealthSectionsBar'
import { PageHeaderTabsProvider } from '../components/PageHeaderTabs'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'
import { cronJobState } from '../components/health/cronJobState'
import { groupRecentCalls } from '../components/health/recentCalls'
import { BarCell } from '../components/signal/BarCell'
import { StatusGlyph, TONE_INK } from '../components/signal/StatusGlyph'
import { PageLoadError } from '../components/PageLoadError'
import { PlatformDoctorCard } from '../components/health/PlatformDoctorCard'
import { summarizeScheduledJobs, type ScheduledJobRow } from '../components/health/scheduledJobs'
import { ConsoleHelpIndex } from '../components/ConsoleHelpPanel'
import { consoleDate } from '../lib/format'
import { usePhone } from '../lib/phone'
import { ResponsiveTable } from '../components/ResponsiveTable'

const CodeHealthPage = lazy(() => import('./CodeHealthPage').then((m) => ({ default: m.CodeHealthPage })))
const DriftPage = lazy(() => import('./DriftPage').then((m) => ({ default: m.DriftPage })))
const AnomaliesPage = lazy(() => import('./AnomaliesPage').then((m) => ({ default: m.AnomaliesPage })))
const SafetyStopsPage = lazy(() => import('./SafetyStopsPage').then((m) => ({ default: m.SafetyStopsPage })))

interface LlmRecent {
  function_name: string
  used_model: string
  primary_model: string
  fallback_used: boolean
  status: string
  latency_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  created_at: string
  langfuse_trace_id: string | null
  report_id: string | null
  key_source: string | null
}

interface LlmHealth {
  window: string
  totalCalls: number
  fallbacks: number
  fallbackRate: number
  errors: number
  errorRate: number
  avgLatencyMs: number
  p95LatencyMs?: number
  /** False while latency comes from the newest calls only. */
  latencyExact?: boolean
  /** The breakdowns below cover the newest `breakdownCalls` of `totalCalls`. */
  breakdownCalls?: number
  byModel: Record<string, { calls: number; errors: number; tokens: number }>
  byFunction: Record<string, {
    calls: number
    errors: number
    fallbacks: number
    avgLatencyMs: number
    p95LatencyMs?: number
    costUsd?: number
    /** Calls with no price in the price book; not in costUsd. */
    unpricedCalls?: number
    lastFailureAt?: string | null
  }>
  recent: LlmRecent[]
}

interface CronJobHealth {
  lastRun: string | null
  lastStatus: string | null
  successRate: number
  avgDurationMs: number
  runs: number
  stalenessMinutes?: number | null
  staleness?: 'ok' | 'warn' | 'stale' | 'never'
}

interface CronHealth {
  byJob: Record<string, CronJobHealth>
  /** Every job in the pg_cron catalog (scheduledJobs.ts); null when the catalog could not be read. */
  jobs?: ScheduledJobRow[] | null
  /** The latest runs; sent to the platform operator only (jobs run for every app). */
  recent?: Array<{
    id: string
    job_name: string
    trigger: string
    status: string
    started_at: string
    finished_at: string | null
    duration_ms: number | null
    rows_affected: number | null
    error_message: string | null
  }>
}

const KNOWN_JOBS = ['judge-batch', 'intelligence-report', 'data-retention'] as const
const WINDOW_OPTIONS = [
  { value: '1h', label: 'Last hour' },
  { value: '24h', label: 'Last 24h' },
  { value: '7d', label: 'Last 7 days' },
]
const RECENT_FILTER_OPTIONS = ['', 'errors', 'fallbacks']

function resolveHealthTab(value: string | null): HealthTabId {
  if (value === 'llm' || value === 'cron' || value === 'activity') return value
  return 'overview'
}

/** How often the open Health page re-reads cron health (it polls cron_runs instead of subscribing). */
const CRON_POLL_MS = 60_000
export function HealthPage() {
  const [hubParams] = useSearchParams()
  if (hubParams.get('hub') === 'check') {
    return <CheckVerificationHub />
  }
  // Mushi health (Plan 021; renamed from App health, P6): Code size, Schema changes and Unusual spikes are views here now,
  // each a section of the one bar (HealthSectionsBar) next to the AI & jobs sections.
  const view = resolveHealthView(hubParams)
  if (view === 'integrations') return <HealthPageContent />
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      {/* The one bar sits under the view's page title (ADR 0066). */}
      <PageHeaderTabsProvider tabs={<HealthSectionsBar tabLabels={HEALTH_TAB_LABELS} />}>
        <Suspense fallback={<Loading text="Loading…" />}>
          {view === 'code' ? <CodeHealthPage /> : view === 'schema' ? <DriftPage /> : view === 'safety' ? <SafetyStopsPage /> : <AnomaliesPage />}
        </Suspense>
      </PageHeaderTabsProvider>
    </div>
  )
}

/** The AI & jobs section names the page copy gives, so the bar reads the same on every view. */
const HEALTH_TAB_LABELS: Record<string, string> = { overview: 'Overview', llm: 'AI calls', cron: 'Scheduled jobs', activity: 'Recent traces' }

function HealthPageContent() {
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const copy = usePageCopy('/health')
  const { canEditProject } = useEntitlements()
  const phone = usePhone()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab = resolveHealthTab(tabParam)
  const window = searchParams.get('window') ?? '24h'
  const recentFilter = searchParams.get('recent') ?? ''
  const fnFilter = searchParams.get('fn') ?? ''

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<HealthStats>(`/v1/admin/health/stats?window=${window}`, { deps: [window] })
  const stats = { ...EMPTY_HEALTH_STATS, ...statsData }

  const setActiveTab = useCallback(
    (tab: HealthTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (tab === 'overview') next.delete('tab')
        else next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )

  const llmQuery = usePageData<LlmHealth>(`/v1/admin/health/llm?window=${window}`, { deps: [window] })
  const cronQuery = usePageData<CronHealth>('/v1/admin/health/cron')
  const [triggering, setTriggering] = useState<string | null>(null)
  const [probing, setProbing] = useState<string | null>(null)
  const [probeResults, setProbeResults] = useState<Record<string, { status: string; latencyMs: number; detail?: string; at: string }>>({})

  const llm = llmQuery.data
  const cron = cronQuery.data
  // Never an endless skeleton: a read that has not answered in 10 s says "not checked" with Retry.
  const statsWait = useReadTimedOut(statsLoading && !statsData)
  const detailWait = useReadTimedOut(llmQuery.loading || cronQuery.loading)

  const reloadAll = useCallback(() => {
    reloadStats()
    llmQuery.reload()
    cronQuery.reload()
  }, [reloadStats, llmQuery, cronQuery])

  useRealtime({ table: 'llm_invocations' }, reloadAll)
  // cron_runs is polled, not subscribed: it takes a write every few seconds
  // (every cron tick) and this page was its only listener, so it left the
  // Realtime publication on 2026-11-11 (cost audit). A minute matches the
  // fastest job's cadence.
  useVisiblePolling(reloadAll, CRON_POLL_MS)

  useEffect(() => {
    const lastRun = cron?.byJob['judge-batch']?.lastRun
    if (!lastRun) return
    const ts = Date.parse(lastRun)
    if (!Number.isFinite(ts)) return
    markJudgeBatchSeen(ts)
  }, [cron])

  const statusParam = searchParams.get('status')
  useEffect(() => {
    if (!statusParam) return
    const next = new URLSearchParams(searchParams)
    next.delete('status')
    if (statusParam === 'red') {
      next.set('tab', stats.cronErrorCount > 0 ? 'cron' : 'llm')
    } else if (statusParam === 'amber') {
      next.set('tab', stats.cronStaleCount > 0 || stats.cronWarnCount > 0 ? 'cron' : 'llm')
    }
    setSearchParams(next, { replace: true })
  }, [statusParam, stats.cronErrorCount, stats.cronStaleCount, stats.cronWarnCount, searchParams, setSearchParams])

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams)
    if (value) next.set(key, value)
    else next.delete(key)
    setSearchParams(next, { replace: true })
  }

  const filteredRecent = useMemo<LlmRecent[]>(() => {
    if (!llm) return []
    let rows = llm.recent ?? []
    if (recentFilter === 'errors') rows = rows.filter((r) => r.status !== 'success')
    if (recentFilter === 'fallbacks') rows = rows.filter((r) => r.fallback_used)
    if (fnFilter) rows = rows.filter((r) => r.function_name === fnFilter)
    return rows
  }, [llm, recentFilter, fnFilter])

  async function probeProvider(kind: 'anthropic' | 'openai') {
    setProbing(kind)
    try {
      const res = await apiFetch<{ status: string; latencyMs: number; detail?: string }>(
        `/v1/admin/health/integration/${kind}`,
        { method: 'POST' },
      )
      if (!res.ok || !res.data) {
        const t = describeApiFailure(res.error, `Could not test ${kind === 'anthropic' ? 'Anthropic' : 'OpenAI'}`)
        toast.error(t.title, t.description)
        setProbeResults((prev) => ({
          ...prev,
          [kind]: { status: 'down', latencyMs: 0, detail: res.error?.message, at: new Date().toISOString() },
        }))
        return
      }
      setProbeResults((prev) => ({
        ...prev,
        [kind]: { ...res.data!, at: new Date().toISOString() },
      }))
      if (res.data.status === 'ok') toast.success(`${kind} healthy`, `${res.data.latencyMs}ms`)
      else toast.error(`${kind} probe ${res.data.status}`, res.data.detail)
    } finally {
      setProbing(null)
    }
  }

  async function triggerJob(job: 'judge-batch' | 'intelligence-report') {
    setTriggering(job)
    try {
      const res = await apiFetch(`/v1/admin/health/cron/${job}/trigger`, { method: 'POST' })
      if (!res.ok) {
        const t = describeApiFailure(res.error, `Could not run ${job}`)
        toast.error(t.title, t.description)
        return
      }
      toast.success(`Ran ${job}`, 'Its result shows in the job card below.')
      reloadAll()
    } catch {
      toast.error(`Could not run ${job}`, 'Could not reach Mushi Mushi. Check your connection and retry.')
    } finally {
      setTriggering(null)
    }
  }

  // An overdue or late job is a problem too: never "All systems nominal" beside it. One count for
  // the overdue card and the summary's tone, so the summary is never green beside it (2026-11-18).
  // Round 3: the rows, the overdue card and the strip's "Jobs on time" all read cronJobState, so a
  // row is never green beside "1 job is overdue". The stats route stands in only without the rows.
  // A job that never ran is not nominal either (review §4.11): the hero label, the tab title and
  // the status line all read one lead (healthLead → healthVerdict).
  const cronStates = KNOWN_JOBS.map((j) => ({ job: j, state: cronJobState(cron?.byJob[j]) }))
  // 2026-12-05: every job in the pg_cron catalog when the server sends it (scheduledJobs.ts);
  // the three KNOWN_JOBS rows stand in only when the catalog could not be read.
  const allJobs = cron?.jobs ?? null
  const jobSummary = allJobs ? summarizeScheduledJobs(allJobs) : null
  const overdueCron = jobSummary ? jobSummary.overdue : cron ? cronStates.filter((c) => c.state.overdue).map((c) => c.job) : []
  const failingCron = jobSummary ? jobSummary.failing : cron ? cronStates.filter((c) => c.state.failed).map((c) => c.job) : []
  // No run on record. Only once there are AI calls: a fresh app whose jobs have not come round yet is not a problem.
  const neverRunCron =
    cron && stats.totalCalls > 0 ? (jobSummary ? jobSummary.neverRun : KNOWN_JOBS.filter((j) => !cron.byJob[j]?.lastRun)) : []
  const lateCount = cron ? overdueCron.length : stats.cronStaleCount + stats.cronWarnCount
  const jobCount = jobSummary ? jobSummary.total : KNOWN_JOBS.length
  const jobsOnTime = jobSummary
    ? { ok: jobSummary.ok, total: jobSummary.total, failed: jobSummary.failed }
    : cron
      ? { ok: cronStates.filter((c) => c.state.tone === 'ok').length, total: KNOWN_JOBS.length, failed: failingCron.length }
      : undefined
  const lead = healthLead({ stats, failing: failingCron, overdue: overdueCron, neverRun: neverRunCron, jobCount, window })
  const verdict = healthVerdict(stats, lead)

  const healthRed = stats.redCount
  const healthAmber = stats.amberCount

  usePublishPageContext({
    route: '/health',
    title: projectName ? `Health · ${projectName}` : 'Health',
    summary: statsLoading
      ? 'Loading health metrics…'
      : healthRed > 0
        ? `${healthRed} red · ${stats.totalCalls} calls · ${stats.errorRatePct}% errors`
        : healthAmber > 0
          ? `${healthAmber} warning · ${stats.totalCalls} calls`
          : `${verdict} · ${stats.totalCalls} calls`,
    criticalCount: healthRed,
    questions: stats.hasAnyProject
      ? [
          healthRed > 0
            ? 'Which red signal should I investigate first and why?'
            : 'Are there any worrying trends I might be missing?',
          'Show me the most expensive LLM functions over the last 24h.',
          stats.fallbackRatePct > 5
            ? 'Why are we falling back to OpenAI so often?'
            : 'Which models are doing the heavy lifting right now?',
        ]
      : undefined,
    actions: [
      {
        id: 'reload-health',
        label: 'Refresh metrics',
        hint: 'Re-pull LLM + cron health data',
        run: () => { void reloadAll() },
      },
    ],
  })

  const sectionCounts = useMemo<Partial<Record<HealthSection, number>>>(
    () => ({
      cron: stats.cronErrorCount > 0 ? stats.cronErrorCount : undefined,
      llm: stats.errorRatePct > 5 ? 1 : undefined,
    }),
    [stats.cronErrorCount, stats.errorRatePct],
  )
  const tabLabels = { ...HEALTH_TAB_LABELS, ...copy?.tabLabels }
  // The one bar is on every state of the page, loading and errors too: under
  // the page title once it renders (ADR 0066), above the content until then.
  const withBar = (node: ReactNode) => (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <PageHeaderTabsProvider tabs={<HealthSectionsBar tabLabels={tabLabels} counts={sectionCounts} />}>
        {node}
      </PageHeaderTabsProvider>
    </div>
  )
  const retryAll = () => {
    statsWait.restart()
    detailWait.restart()
    reloadAll()
  }

  if (statsLoading && !statsData && statsWait.timedOut) {
    return withBar(<CiNotChecked what="Mushi Mushi health" testId="health-not-checked" onRetry={retryAll} />)
  }
  if (statsLoading && !statsData) {
    return withBar(
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading health">
        <div className="h-8 w-48 rounded bg-surface-raised" />
        <div className="h-16 rounded bg-surface-raised/60" />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded bg-surface-raised" />
          ))}
        </div>
      </div>,
    )
  }

  if (statsError) {
    return withBar(<PageLoadError error={statsError} resource="health stats" onRetry={reloadStats} />)
  }

  if ((llmQuery.loading || cronQuery.loading) && detailWait.timedOut && !llm) {
    return withBar(<CiNotChecked what="AI calls and scheduled jobs" testId="health-detail-not-checked" onRetry={retryAll} />)
  }
  if (llmQuery.loading || cronQuery.loading) return withBar(<HealthSkeleton />)
  if (llmQuery.error || !llm) {
    return withBar(
      <PageLoadError error={llmQuery.error ?? 'No data came back.'} resource="health metrics" onRetry={reloadAll} />,
    )
  }

  const fallbackPct = ((llm.fallbackRate ?? 0) * 100).toFixed(1)
  const byFunction = llm.byFunction ?? {}
  const byModel = llm.byModel ?? {}
  const fnNames = Object.keys(byFunction).sort()
  const jobMarks = jobSummary ? jobSummary.marks : cronStates.map(({ job, state }) => ({ job, tone: state.tone, label: state.label }))
  const recommendedAction = (() => {
    // No app yet: the banner below says it, with the one button that helps.
    if (!stats.hasAnyProject) return null
    if (llm.totalCalls === 0) {
      return (
        <RecommendedAction
          tone="info"
          title={`No AI calls in the last ${window}`}
          description="The pipeline is idle. Submit a test report from the onboarding wizard to verify routing end-to-end."
          cta={{ label: 'Open setup wizard', to: '/onboarding' }}
        />
      )
    }
    // Healthy: the status sentence above already says so. A second
    // "All systems nominal" card beside an amber error rate read as a
    // contradiction (console journeys 2026-10-27).
    return null
  })()

  return withBar(
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-health">
      <PageHeaderBar
        title={copy?.title ?? 'Mushi Mushi health'}
        projectScope={stats.projectName ?? projectName ?? undefined}

        helpTitle={copy?.help?.title ?? 'About Mushi Mushi health'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'Live operational dashboard showing every LLM call routed by Mushi Mushi (Anthropic primary, OpenAI fallback) and every scheduled job (judge, intelligence, retention). Each event is written to a telemetry table and streamed here via Supabase Realtime.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Catch when Anthropic rate-limits cause a fallback storm',
          'See if scheduled jobs (cron) are actually running, succeeding, and on time',
          'Spot model-level latency regressions before they impact users',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? "No action needed for healthy state. If fallback rate spikes, check Anthropic status. If a cron job hasn't run in its expected window, trigger it manually with the buttons below. Click any LLM call to open its Langfuse trace."}
      >
        <PhoneLead>
        <SelectField
          aria-label="Time window"
          value={window}
          onChange={(e) => updateParam('window', e.currentTarget.value)}
          className="w-32"
        >
          {WINDOW_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </SelectField>
        </PhoneLead>
        <Btn kind="bring" glyph="refresh"
          variant="ghost"
          size="sm"
          onClick={reloadAll}
          loading={statsValidating || llmQuery.isValidating || cronQuery.isValidating}
        >
          Refresh
        </Btn>
      </PageHeaderBar>

      {/* The sections are the one bar above the page (HealthSectionsBar); the overview's problem comes before the numbers. */}

      {/* RecommendedAction is always shown on the overview tab — it gives every
          mode (quickstart/beginner/advanced) an actionable next step rather than
          leaving the page blank below the KPI snapshot. PageHero (PDCA chrome)
          is still advanced-only. */}
      {activeTab === 'overview' ? recommendedAction : <ReadOnlyLine />}
      {/* Reports stuck before triage, with the button that recovers them (console 2026-11-19). */}
      {activeTab === 'overview' && <PipelineRecoveryPanel canRun={stats.canRunJobs !== false} variant="alert" />}

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.status,
            // The status sentence below says the same thing; the banner stands in only when it is hidden.
            show: isHealthStatusBannerCritical(stats) && !stats.hasAnyProject,
            children: (
              <HealthStatusBanner
                stats={stats}
                onTab={setActiveTab}
                onRefresh={reloadAll}
                refreshing={statsValidating || llmQuery.isValidating || cronQuery.isValidating}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <HealthSnapshotStrip
                stats={stats}
                lateJobs={lateCount}
                jobs={jobsOnTime}
                jobMarks={cron ? jobMarks : undefined}
                failingJobs={failingCron}
                overdueJobs={overdueCron}
                neverRunJobs={neverRunCron}
                window={window}
                onRunJob={(job) => void triggerJob(job)}
                runningJob={triggering}
                // No button to the tab you are on.
                onTab={lead.action?.kind === 'tab' && lead.action.tab === activeTab ? undefined : setActiveTab}
                statsFetchedAt={statsFetchedAt}
                statsValidating={statsValidating}
                statLabels={copy?.statLabels}
              />
            ),
          },
          {
            priority: POSTURE_PRIORITY.guide,
            show:
              activeTab === 'overview' &&
              !shouldHideGuideWhenBannerActive(
                isHealthStatusBannerCritical(stats),
                ['healthy', 'idle'],
                stats.topPriority,
              ),
            children: <HealthProbesGuide topPriority={stats.topPriority} stats={stats} />,
          },
        ]}
      />

      {activeTab === 'overview' && fnNames.length > 0 && (
        <Section
          title={`What the AI calls were for, last ${window}`}
          action={
            <Btn kind="open" size="sm" variant="link" onClick={() => setActiveTab('llm')}>
              All AI calls
            </Btn>
          }
        >
          <FunctionCallsTable byFunction={byFunction} limit={6} />
        </Section>
      )}

      {activeTab === 'llm' && (
        <>
          {/* Round 3: calls and the error rate are in the strip above, once; the strip has the one
              "Updated". What is left are the two figures the strip does not show, flat. */}
          <Section title={`Speed and backup, last ${window}`}>
            <dl className="grid grid-cols-2 gap-3" data-dav-anchor="health:decide" data-testid="health-llm-figures">
              <div className="min-w-0">
                <dt className="text-sm text-fg-secondary">Answered by the backup model</dt>
                <dd className={`text-2xl font-semibold tracking-tight tabular-nums ${llm.fallbackRate > 0 ? TONE_INK.warn : 'text-fg'}`}>{fallbackPct}%</dd>
                <dd className="text-2xs text-fg-muted">{fallbackRateDetail()}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-sm text-fg-secondary">Time per call</dt>
                <dd className="text-2xl font-semibold tracking-tight tabular-nums text-fg">
                  {seconds(llm.avgLatencyMs)} / {seconds(llm.p95LatencyMs ?? 0)}
                </dd>
                <dd className="text-2xs text-fg-muted">{llm.latencyExact === false ? `${latencyDetail()}, newest calls only` : latencyDetail()}</dd>
              </div>
            </dl>
          </Section>

          <Section title="What the calls were for">
            {llm.breakdownCalls != null && llm.breakdownCalls < llm.totalCalls && (
              <InlineProof className="mb-2">
                Covers the newest {llm.breakdownCalls.toLocaleString()} of {llm.totalCalls.toLocaleString()} calls in
                this window. The totals above count every call.
              </InlineProof>
            )}
            {fnNames.length === 0 ? (
              <EmptyState
                icon={<HeroPulseHealth />}
                title={`No AI calls in the last ${window}`}
                description="Once your project starts classifying, fixing, or judging reports, every model call will land here with latency, cost, and a Langfuse trace deep-link."
                hints={[
                  'Send a demo bug from the Dashboard to light up Classify and Fix in real time.',
                  'Switch the time window above to look back further if your traffic is bursty.',
                ]}
              />
            ) : (
              <FunctionCallsTable
                byFunction={byFunction}
                filtered={fnFilter}
                onFilter={(fn) => {
                  updateParam('fn', fnFilter === fn ? '' : fn)
                  if (fnFilter !== fn) setActiveTab('activity')
                }}
              />
            )}
          </Section>

          <Section title="Which models answered">
            {Object.keys(byModel).length === 0 ? (
              <EmptyState
                icon={<HeroPulseHealth accent="text-info" />}
                title={`No AI calls in the last ${window}`}
                description="When models start serving traffic, you'll see Haiku, Sonnet, and the judge each broken out with their own latency and cost."
              />
            ) : phone ? (
                <CallsList label="AI calls by model">
                  {Object.entries(byModel)
                    .sort((x, y) => y[1].calls - x[1].calls)
                    .map(([model, m]) => (
                      <CallsRow key={model} name={model} calls={m.calls} max={Math.max(...Object.values(byModel).map((x) => x.calls))} facts={`${m.tokens.toLocaleString('en-US')} tokens`}>
                        {m.errors > 0 ? <ProblemMark tone="danger">{`${m.errors} error${m.errors === 1 ? '' : 's'}`}</ProblemMark> : null}
                      </CallsRow>
                    ))}
                </CallsList>
              ) : (
              <CallsTable label="AI calls by model" columns={['Model', 'Calls', 'Tokens', 'Problems']}>
                {Object.entries(byModel)
                  .sort((x, y) => y[1].calls - x[1].calls)
                  .map(([model, m]) => (
                    <tr key={model} className="border-t border-rule-subtle hover:bg-surface-hover">
                      <th scope="row" className="py-2 pr-3 pl-4 text-left font-normal"><code className="break-all text-xs text-fg">{model}</code></th>
                      <td className={NUMBER_CELL}><BarCell value={m.calls} max={Math.max(...Object.values(byModel).map((x) => x.calls))} tone="info" text={m.calls.toLocaleString('en-US')} /></td>
                      <td className={NUMBER_CELL}>{m.tokens.toLocaleString('en-US')}</td>
                      <td className="py-2 pr-4 text-sm">{m.errors > 0 ? <ProblemMark tone="danger">{`${m.errors} error${m.errors === 1 ? '' : 's'}`}</ProblemMark> : null}</td>
                    </tr>
                  ))}
              </CallsTable>
            )}
          </Section>
        </>
      )}

      {activeTab === 'cron' && (
        // One status per job from its last run AND its schedule (cronJobState): a job that ran
        // fine 9 days ago on a weekly schedule is "overdue 9d", never a green "success" (round 3).
        // Flat rows, the tab's own name, and no second "Updated": the strip above has it.
        <>
        <Section title="Stuck reports">
          <PipelineRecoveryPanel canRun={stats.canRunJobs !== false} variant="row" />
        </Section>
        <Section title={jobSummary ? `Scheduled jobs · ${jobSummary.ok} of ${jobSummary.total} OK` : 'Scheduled jobs'}>
          {allJobs ? (
            <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:verify" data-testid="health-cron-jobs">
              {allJobs.map((j) => {
                const runnable = j.key === 'judge-batch' || j.key === 'intelligence-report'
                return (
                  <li key={j.jobname} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2" data-testid={`health-cron-${j.key}`} data-tone={j.tone}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-fg" title={`${j.jobname} · ${j.schedule}`}>{j.key}</span>
                        <span className={`inline-flex items-center gap-1 text-2xs font-semibold ${TONE_INK[j.tone]}`} data-status-word>
                          <StatusGlyph tone={j.tone} />
                          {j.word}
                        </span>
                      </div>
                      <p className="break-words text-xs text-fg-secondary">
                        {j.lastRunAt ? `Last run ${consoleDate(j.lastRunAt, { time: true })} · ` : ''}
                        {j.reason}
                      </p>
                    </div>
                    {runnable && (
                      <Btn kind="run"
                        size="sm"
                        variant="ghost"
                        onClick={() => triggerJob(j.key as 'judge-batch' | 'intelligence-report')}
                        loading={triggering === j.key}
                        disabled={stats.canRunJobs === false}
                        title={stats.canRunJobs === false ? ADMIN_ONLY_HINT : 'Runs this job now; it spends AI budget.'}
                      >
                        Run now
                      </Btn>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
          <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:verify" data-testid="health-cron-jobs">
            {KNOWN_JOBS.map((job) => {
              const j = cron?.byJob[job]
              const s = cronJobState(j)
              const isManual = job !== 'data-retention'
              return (
                <li key={job} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2" data-testid={`health-cron-${job}`} data-tone={s.tone}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-xs font-medium text-fg">{job}</code>
                      <span className={`inline-flex items-center gap-1 text-2xs font-semibold ${TONE_INK[s.tone]}`}>
                        <StatusGlyph tone={s.tone} />
                        {s.label}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-fg-secondary" title={j?.lastRun ? `Last run ${consoleDate(j.lastRun, { time: true })}` : undefined}>
                      {s.detail}
                    </p>
                  </div>
                  {isManual && (
                    <Btn kind="run"
                      size="sm"
                      variant="ghost"
                      onClick={() => triggerJob(job as 'judge-batch' | 'intelligence-report')}
                      loading={triggering === job}
                      disabled={stats.canRunJobs === false}
                      title={stats.canRunJobs === false ? ADMIN_ONLY_HINT : 'Runs this job now; it spends AI budget.'}
                    >
                      Run now
                    </Btn>
                  )}
                </li>
              )
            })}
          </ul>
          )}
        </Section>
        </>
      )}

      {activeTab === 'activity' && (
        <>
          {/* Round 3: the how-it-works sentence once, not under each "not probed" row. */}
          <Section title="Test the AI providers">
            <p className="mb-1 text-xs text-fg-muted">One tiny call to each provider, stopped after 5 seconds.</p>
            <ul className="divide-y divide-rule-subtle" data-dav-anchor="health:act" data-testid="health-probes">
              {(['anthropic', 'openai'] as const).map((kind) => {
                const r = probeResults[kind]
                const tone = r?.status === 'ok' ? 'ok' : r?.status === 'degraded' ? 'warn' : r?.status === 'down' ? 'danger' : 'off'
                return (
                  <li key={kind} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-fg">{kind === 'anthropic' ? 'Anthropic' : 'OpenAI'}</span>
                        <span className={`inline-flex items-center gap-1 text-2xs font-semibold ${TONE_INK[tone]}`}>
                          <StatusGlyph tone={tone} />
                          {PROBE_WORD[r?.status ?? ''] ?? r?.status ?? 'Not tested yet'}
                        </span>
                      </div>
                      {r && (
                        <p className="mt-0.5 text-xs text-fg-secondary">
                          {`${seconds(r.latencyMs)} · tested ${consoleDate(r.at, { time: true })}${r.detail ? ` · ${r.detail.slice(0, 120)}` : ''}`}
                        </p>
                      )}
                    </div>
                    <Btn kind="run" size="sm" variant="ghost" onClick={() => probeProvider(kind)} loading={probing === kind} disabled={!canEditProject} title={canEditProject ? undefined : READ_ONLY_LINE}>
                      Test now
                    </Btn>
                  </li>
                )
              })}
            </ul>
          </Section>

          <Section
            title={fnFilter ? `Newest AI calls · ${fnFilter}` : 'Newest AI calls'}
            action={
              <FilterSelect
                label="calls"
                value={recentFilter}
                options={RECENT_FILTER_OPTIONS}
                optionLabel={(o) => (o === 'errors' ? 'Errors only' : o === 'fallbacks' ? 'Backup model only' : o)}
                onChange={(e) => updateParam('recent', e.currentTarget.value)}
              />
            }
          >
            {filteredRecent.length === 0 ? (
              <EmptyState
                icon={recentFilter || fnFilter ? <HeroSearch accent="text-fg-faint" /> : <HeroPulseHealth />}
                title={recentFilter || fnFilter ? 'No calls match these filters' : 'No recent calls'}
                description={recentFilter || fnFilter
                  ? 'Try clearing filters or widening the time window.'
                  : 'Once Mushi Mushi processes a report, every model call lands here with the full trace one click away in Langfuse.'}
              />
            ) : (
              // Grouped by what the calls share, named once in full; one header row (round 3).
              <ResponsiveTable className="panel-bleed min-w-0 px-4" ariaLabel="Newest AI calls">
                <table className="w-full text-sm" data-testid="health-recent-calls">
                  <caption className="sr-only">AI calls, newest first, grouped by function and model</caption>
                  <thead>
                    <tr className="text-left text-fg-muted">
                      <th scope="col" className="py-1 pr-3 font-medium">Time</th>
                      <th scope="col" className="py-1 pr-3 text-right font-medium">Time taken</th>
                      <th scope="col" className="py-1 pr-3 text-right font-medium">Tokens</th>
                      <th scope="col" className="py-1 font-medium">
                        <span className="sr-only">Links</span>
                      </th>
                    </tr>
                  </thead>
                  {groupRecentCalls(filteredRecent).map((g) => (
                    <tbody key={g.key} className="border-t border-edge-subtle">
                      <tr>
                        <th scope="rowgroup" colSpan={4} className="pt-2 pb-1 text-left font-normal">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <code className="break-all font-mono font-semibold text-fg">{g.fn}</code>
                            <code className="break-all text-xs text-fg-secondary">{g.model}</code>
                            {g.fallback && <Badge tone="warn">backup model</Badge>}
                            {g.status !== 'success' && <Badge tone="danger">{g.status}</Badge>}
                            {g.keySource && <Badge tone="info">{g.keySource}</Badge>}
                            <span className="text-fg-muted tabular-nums">
                              {g.rows.length} {g.rows.length === 1 ? 'call' : 'calls'}
                            </span>
                          </span>
                        </th>
                      </tr>
                      {g.rows.map((r, i) => {
                        const traceUrl = langfuseTraceUrl(r.langfuse_trace_id)
                        const tokens = (r.input_tokens ?? 0) + (r.output_tokens ?? 0)
                        return (
                          <tr key={`${r.created_at}-${i}`} className="hover:bg-surface-hover">
                            <td className="py-0.5 pr-3 text-fg-secondary tabular-nums whitespace-nowrap">{consoleDate(r.created_at, { time: true })}</td>
                            <td className="py-0.5 pr-3 text-right text-fg tabular-nums">{r.latency_ms != null ? seconds(r.latency_ms) : ''}</td>
                            <td className="py-0.5 pr-3 text-right text-fg tabular-nums">{tokens > 0 ? tokens.toLocaleString() : ''}</td>
                            <td className="py-0.5 whitespace-nowrap">
                              <span className="flex items-center gap-3">
                                {r.report_id && (
                                  <Link to={`/reports/${r.report_id}`} className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity" title="Open report">
                                    report
                                  </Link>
                                )}
                                {traceUrl && (
                                  <a
                                    href={traceUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
                                    title="Open Langfuse trace"
                                  >
                                    trace ↗
                                  </a>
                                )}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  ))}
                </table>
              </ResponsiveTable>
            )}
          </Section>
        </>
      )}

      {/* Super-admins only: the server doctor with the platform secrets. On the overview alone: it stood
          under every tab, below what the tab is for. */}
      {activeTab === 'overview' && <PlatformDoctorCard />}
      {/* Super-admins only: the help index every workspace's Cmd+K reads. It sat in one app's
          Settings (re-check 2026-12-01, U13); it belongs with the other whole-platform tools. */}
      {activeTab === 'overview' && <ConsoleHelpIndex />}
    </div>
  )
}

/** What a test call found, in words. */
const PROBE_WORD: Record<string, string> = { ok: 'Works', degraded: 'Slow', down: 'No answer' }

const NUMBER_CELL = 'py-2 pr-4 text-right text-sm tabular-nums whitespace-nowrap text-fg'

/** A table of AI calls that runs to its panel's edges: names on the left, numbers on the right. */
function CallsTable({ label, columns, children }: { label: string; columns: readonly string[]; children: ReactNode }) {
  return (
    <ResponsiveTable className="panel-bleed" ariaLabel={label}>
      <table className="w-full min-w-xl text-sm" aria-label={label}>
        <thead>
          <tr className="border-t border-rule-subtle bg-surface-root text-2xs text-fg-secondary">
            {columns.map((c, i) => (
              <th key={c || 'act'} scope="col" className={`py-1.5 font-semibold ${i === 0 ? 'pr-3 pl-4 text-left' : i >= columns.length - (columns.includes('') ? 2 : 1) ? 'pr-4 text-left' : 'pr-4 text-right'}`}>
                {c || <span className="sr-only">Filter</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ResponsiveTable>
  )
}

function ProblemMark({ tone, title, children }: { tone: 'warn' | 'danger'; title?: string; children: ReactNode }) {
  return (
    <span className={`mr-3 inline-flex items-center gap-1 whitespace-nowrap ${TONE_INK[tone]}`} title={title}>
      <StatusGlyph tone={tone} />
      {children}
    </span>
  )
}

/** On a phone a table of calls was cut after three columns: one row per name, its other numbers under it. */
function CallsList({ label, children }: { label: string; children: ReactNode }) {
  return <ul className="divide-y divide-rule-subtle" aria-label={label}>{children}</ul>
}

function CallsRow({ name, calls, max, facts, action, children }: { name: string; calls: number; max: number; facts: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <code className="min-w-0 break-words font-medium text-fg">{name}</code>
          <BarCell value={calls} max={max} tone="info" text={calls.toLocaleString('en-US')} />
        </div>
        <p className="text-fg-secondary tabular-nums">{facts}</p>
        {children ? <p>{children}</p> : null}
      </div>
      {action}
    </li>
  )
}

const cost = (usd: number) => `$${usd.toFixed(usd >= 1 ? 2 : 4)}`

/** AI calls by what they were for, most first, with a bar in the calls column (ADR 0147). */
function FunctionCallsTable({ byFunction, limit, filtered, onFilter }: { byFunction: LlmHealth['byFunction']; limit?: number; filtered?: string; onFilter?: (fn: string) => void }) {
  const rows = Object.entries(byFunction ?? {}).sort((a, b) => b[1].calls - a[1].calls)
  const max = Math.max(1, ...rows.map(([, f]) => f.calls))
  const phone = usePhone()
  const problems = (f: LlmHealth['byFunction'][string]) => (
    <>
      {f.errors > 0 ? (
        <ProblemMark tone="danger" title={f.lastFailureAt ? `Last failure ${consoleDate(f.lastFailureAt, { time: true })}` : undefined}>{`${f.errors} error${f.errors === 1 ? '' : 's'}`}</ProblemMark>
      ) : null}
      {f.fallbacks > 0 ? <ProblemMark tone="warn">{`${f.fallbacks} by the backup model`}</ProblemMark> : null}
      {(f.unpricedCalls ?? 0) > 0 ? (
        <ProblemMark tone="warn" title="No price in the price book for these calls; they are not in the cost.">{`${f.unpricedCalls} unpriced`}</ProblemMark>
      ) : null}
    </>
  )
  const filterButton = (fn: string) => {
    const isFiltered = filtered === fn
    return (
      <Btn kind="open" glyph="none" size="sm" variant="ghost" aria-pressed={isFiltered} onClick={() => onFilter?.(fn)}>
        {isFiltered ? 'Clear filter' : 'See calls'}
        <span className="sr-only">{`: ${fn}`}</span>
      </Btn>
    )
  }
  if (phone) {
    return (
      <CallsList label="AI calls by function">
        {rows.slice(0, limit).map(([fn, f]) => (
          <CallsRow
            key={fn}
            name={fn}
            calls={f.calls}
            max={max}
            facts={`${seconds(f.avgLatencyMs)}, slowest 5% ${seconds(f.p95LatencyMs ?? 0)} · ${cost(f.costUsd ?? 0)}`}
            action={onFilter ? filterButton(fn) : undefined}
          >
            {f.errors + f.fallbacks + (f.unpricedCalls ?? 0) > 0 ? problems(f) : null}
          </CallsRow>
        ))}
      </CallsList>
    )
  }
  return (
    <CallsTable label="AI calls by function" columns={['Function', 'Calls', 'Average', 'Slowest 5%', 'Cost', 'Problems', ...(onFilter ? [''] : [])]}>
      {rows.slice(0, limit).map(([fn, f]) => {
        return (
          <tr key={fn} className="border-t border-rule-subtle hover:bg-surface-hover">
            <th scope="row" className="py-2 pr-3 pl-4 text-left font-normal"><code className="break-all text-xs text-fg">{fn}</code></th>
            <td className={NUMBER_CELL}><BarCell value={f.calls} max={max} tone="info" text={f.calls.toLocaleString('en-US')} /></td>
            <td className={NUMBER_CELL}>{seconds(f.avgLatencyMs)}</td>
            <td className={NUMBER_CELL}>{seconds(f.p95LatencyMs ?? 0)}</td>
            <td className={NUMBER_CELL}>{cost(f.costUsd ?? 0)}</td>
            <td className="py-2 pr-4 text-sm">
              {problems(f)}
            </td>
            {onFilter ? (
              <td className="py-1 pr-4 text-right">
                {filterButton(fn)}
              </td>
            ) : null}
          </tr>
        )
      })}
    </CallsTable>
  )
}

/** "850 ms", "4.2 s": a person reads seconds, not 4200ms. */
function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}
