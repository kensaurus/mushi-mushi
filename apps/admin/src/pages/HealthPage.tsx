/**
 * FILE: apps/admin/src/pages/HealthPage.tsx
 * PURPOSE: Is Mushi Mushi itself working? Its AI calls and its scheduled jobs. The overview leads with
 *          what is wrong, worst first (healthProblems.ts), beside one bar per job. One row of sections
 *          (components/health/HealthSectionsBar): Overview | AI calls | Scheduled jobs |
 *          Recent traces | Code size | Schema changes | Unusual spikes, under the page title
 *          (ADR 0066). Two stacked bars
 *          (the hub's views, then this view's tabs) were flattened into one (2026-11-18).
 */

import { HealthGround, healthLamps, failedCallLamps, healthTitle } from '../components/ground/places/HealthGround'
import { Suspense, useCallback, useEffect, useMemo, useState, lazy, type ReactNode } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useRealtime } from '../lib/realtime'
import { useVisiblePolling } from '../lib/useVisiblePolling'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useToast } from '../lib/toast'
import {
  Section,
  Btn,
  SelectField,
  Loading,
} from '../components/ui'
import { NoAppState } from '../components/NoAppState'
import { AiCallFigures, aiCallsTitle } from '../components/health/AiCallFigures'
import { BACKUP_LIMIT_PCT, healthProblems, healthVerdict, jobName } from '../components/health/healthProblems'
import { HealthNeedsYou } from '../components/health/HealthNeedsYou'
import { JobBars } from '../components/health/JobBars'
import { StuckReportsRow } from '../components/health/StuckReportsRow'
import { useStuckReports } from '../components/health/stuckReports'
import { HealthProbesGuide } from '../components/health/HealthProbesGuide'
import {
  EMPTY_HEALTH_STATS,
  type HealthStats,
  type HealthTabId,
} from '../components/health/HealthStatsTypes'
import { HealthSkeleton } from '../components/skeletons/HealthSkeleton'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageCopy } from '../lib/copy'
import { describeApiFailure } from '../lib/humanizeApiError'
import { useEntitlements } from '../lib/useEntitlements'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { markJudgeBatchSeen } from '../lib/judgeFreshness'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { PageColumns } from '../components/ui/page-layout'
import { CheckVerificationHub } from '../components/check/CheckVerificationHub'
import { HealthSectionsBar, isAppView, resolveHealthView, type HealthSection } from '../components/health/HealthSectionsBar'
import { PageHeaderTabsProvider } from '../components/PageHeaderTabs'
import { useReadTimedOut } from '../lib/ciReadTimeout'
import { CiNotChecked } from '../components/ci/CiNotChecked'
import { cronJobState } from '../components/health/cronJobState'
import { PageLoadError } from '../components/PageLoadError'
import { PlatformDoctorCard } from '../components/health/PlatformDoctorCard'
import { KNOWN_JOBS, summarizeScheduledJobs, type RunnableJob, type ScheduledJobRow } from '../components/health/scheduledJobs'
import { ScheduledJobList } from '../components/health/ScheduledJobList'
import { AiCallsSection } from '../components/health/AiCallsSection'
import { FunctionCallsTable } from '../components/health/AiCallTables'
import { KnownJobList, type CronJobHealth } from '../components/health/KnownJobList'
import type { LlmHealth } from '../components/health/llmHealth'
import { NewestCallsSection } from '../components/health/NewestCallsSection'
import { useProviderTests } from '../components/health/useProviderTests'
import { ConsoleHelpIndex } from '../components/ConsoleHelpPanel'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'

const CodeHealthPage = lazy(() => import('./CodeHealthPage').then((m) => ({ default: m.CodeHealthPage })))
const DriftPage = lazy(() => import('./DriftPage').then((m) => ({ default: m.DriftPage })))
const AnomaliesPage = lazy(() => import('./AnomaliesPage').then((m) => ({ default: m.AnomaliesPage })))
const SafetyStopsPage = lazy(() => import('./SafetyStopsPage').then((m) => ({ default: m.SafetyStopsPage })))
const CheckTimePage = lazy(() => import('./CheckTimePage').then((m) => ({ default: m.CheckTimePage })))
const UpkeepPage = lazy(() => import('./UpkeepPage').then((m) => ({ default: m.UpkeepPage })))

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

const WINDOW_OPTIONS = [
  { value: '1h', label: 'Last hour' },
  { value: '24h', label: 'Last 24h' },
  { value: '7d', label: 'Last 7 days' },
]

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
      {/* The one bar sits under the view's page title (ADR 0066); a page about the reader's app has none (ADR 0166). */}
      <PageHeaderTabsProvider tabs={isAppView(view) ? null : <HealthSectionsBar tabLabels={HEALTH_TAB_LABELS} />}>
        <Suspense fallback={<Loading text="Loading…" />}>
          {view === 'code' ? <CodeHealthPage /> : view === 'schema' ? <DriftPage /> : view === 'safety' ? <SafetyStopsPage /> : view === 'upkeep' ? <UpkeepPage /> : view === 'checks' ? <CheckTimePage /> : <AnomaliesPage />}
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
  // The server runs a job by hand for owners and admins only.
  const mayRunJobs = stats.canRunJobs !== false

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
  const probes = useProviderTests()
  const stuck = useStuckReports()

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

  // One write for both: two in a row lost the first, and the newest calls came up unfiltered.
  const seeCallsOf = (fn: string) =>
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (next.get('fn') === fn) next.delete('fn')
      else {
        next.set('fn', fn)
        next.set('tab', 'activity')
      }
      return next
    })

  async function triggerJob(job: RunnableJob) {
    setTriggering(job)
    try {
      const res = await apiFetch<{ message?: string }>(`/v1/admin/health/cron/${job}/trigger`, { method: 'POST' })
      if (!res.ok) {
        const t = describeApiFailure(res.error, `Could not run ${jobName(job)}`)
        toast.error(t.title, t.description)
        return
      }
      // The job's own words when it has some ("3 reports sent on again").
      toast.success(`Ran ${jobName(job)}`, typeof res.data?.message === 'string' ? res.data.message : 'Its time and result are in the list of jobs.')
      reloadAll()
    } catch {
      toast.error(`Could not run ${jobName(job)}`, 'Could not reach Mushi Mushi. Check your connection and retry.')
    } finally {
      setTriggering(null)
    }
  }

  // One count of the jobs for the rows, the problem list, the bar and the tab's title, so the page is never
  // calm beside "1 job is overdue" (2026-11-18), nor over a job that never ran (review §4.11).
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
  const known = healthProblems({
    stats,
    stuck: stuck.stats,
    failing: failingCron,
    overdue: overdueCron,
    neverRun: neverRunCron,
    jobCount: jobSummary ? jobSummary.total : KNOWN_JOBS.length,
    jobsUnread: !cron,
    window,
  })
  const lamps = healthLamps(allJobs, cron?.byJob, llm?.byFunction ?? {})
  // A red lamp has its row in the list under the picture; beside one, a share under its limit is no news.
  const failedCalls = failedCallLamps(lamps, window, llm?.breakdownCalls != null && llm.breakdownCalls < llm.totalCalls ? llm.breakdownCalls : undefined)
  // A person's report that nobody will see stays first (healthProblems), and one failed call never leads a failed job.
  const act = known.filter((p) => !p.noAct)
  const problems = failedCalls.length > 0 ? [...act.filter((p) => p.id === 'stuck'), ...failedCalls.filter((p) => p.tone === 'danger'), ...act.filter((p) => p.id !== 'stuck'), ...failedCalls.filter((p) => p.tone !== 'danger')] : known
  const verdict = healthVerdict(stats, problems)
  const jobsWaiting = failingCron.length + overdueCron.length + neverRunCron.length

  const healthRed = stats.redCount
  const healthAmber = stats.amberCount

  usePublishPageContext({
    route: '/health',
    title: projectName ? `Mushi Mushi health · ${projectName}` : 'Mushi Mushi health',
    summary: !statsData
      // Not read (yet): nothing is known, and "none" would be a claim.
      ? statsLoading ? 'Loading health metrics…' : undefined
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
          stats.fallbackRatePct > BACKUP_LIMIT_PCT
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
      cron: jobsWaiting > 0 ? jobsWaiting : undefined,
      llm: stats.errorRatePct > 5 ? 1 : undefined,
    }),
    [jobsWaiting, stats.errorRatePct],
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
    return withBar(<PanelSkeleton label="Loading the health numbers" inCard={false} />)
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

  const byFunction = llm.byFunction ?? {}
  const freshness = { at: statsFetchedAt, isValidating: statsValidating }
  const jobsTitle = jobSummary ? `Scheduled jobs · ${jobSummary.ok} of ${jobSummary.total} OK` : 'Scheduled jobs'
  const runJob = (job: RunnableJob) => void triggerJob(job)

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
        helpExtra={<HealthProbesGuide topPriority={stats.topPriority} stats={stats} />}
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

      <ReadOnlyLine />
      <PagePosture
        slots={[{ priority: POSTURE_PRIORITY.status, show: !stats.hasAnyProject, children: <NoAppState layout="banner" fallback="none" purpose="see how the pipeline runs for it" /> }]}
      />

      {activeTab === 'overview' && lamps.length > 0 ? <HealthGround lamps={lamps} title={healthTitle(lamps, problems.filter((p) => !p.noAct).length, !cron)} /> : null}
      {activeTab === 'overview' && (
        <div data-first-section="">
          <PageColumns
            asideLabel="Scheduled jobs"
            aside={
              <Section
                title={jobsTitle}
                action={
                  <Btn kind="open" size="sm" variant="link" onClick={() => setActiveTab('cron')}>
                    All jobs
                  </Btn>
                }
              >
                {!cron ? (
                  <p className="text-sm text-fg-secondary">Not checked.</p>
                ) : (
                  allJobs ? <JobBars jobs={allJobs} /> : <KnownJobList byJob={cron.byJob} canRun={false} running={null} onRun={runJob} />
                )}
              </Section>
            }
          >
            {stats.hasAnyProject && (
              <HealthNeedsYou
                problems={problems}
                hasJobs={jobSummary ? jobSummary.total > 0 : true}
                stuck={stuck}
                canRunJobs={mayRunJobs}
                canSetUp={canEditProject}
                running={triggering}
                onRunJob={runJob}
                onTab={setActiveTab}
                onReload={reloadAll}
                freshness={freshness}
              />
            )}
            {Object.keys(byFunction).length > 0 && (
              <Section
                title={aiCallsTitle(stats.totalCalls, window)}
                action={
                  <Btn kind="open" size="sm" variant="link" onClick={() => setActiveTab('llm')}>
                    All AI calls
                  </Btn>
                }
              >
                <AiCallFigures stats={stats} llm={llm} />
                <FunctionCallsTable byFunction={byFunction} limit={6} />
              </Section>
            )}
          </PageColumns>
        </div>
      )}

      {activeTab === 'llm' && <AiCallsSection stats={stats} llm={llm} window={window} fnFilter={fnFilter} onFilter={seeCallsOf} freshness={freshness} />}

      {activeTab === 'cron' && (
        // One status per job from its last run AND its schedule (cronJobState): a job that ran
        // fine 9 days ago on a weekly schedule is "overdue 9d", never a green "success" (round 3).
        <>
        <Section title="Stuck reports" freshness={freshness}>
          <StuckReportsRow stuck={stuck} canRun={mayRunJobs} />
        </Section>
        <Section title={jobsTitle}>
          {allJobs ? (
            <ScheduledJobList jobs={allJobs} canRun={mayRunJobs} running={triggering} onRun={runJob} />
          ) : (
            <KnownJobList byJob={cron?.byJob} canRun={mayRunJobs} running={triggering} onRun={runJob} />
          )}
        </Section>
        </>
      )}

      {activeTab === 'activity' && (
        <NewestCallsSection recent={llm.recent ?? []} recentFilter={recentFilter} fnFilter={fnFilter} onRecentFilter={(v) => updateParam('recent', v)} probes={probes} canTest={canEditProject} />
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
