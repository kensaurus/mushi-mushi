import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { usePageData } from '../lib/usePageData'
import { useMergedErrors } from '../lib/useMergedErrors'
import { usePublishPageContext } from '../lib/pageContext'
import {
  EmptyState,
  Btn,
  Section,
  RelativeTime,
  Tooltip,
  ResultChip,
  type ResultChipTone,
  DisclosurePanel,
  SegmentedControl, } from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { JudgeStatusBanner, isJudgeStatusBannerCritical } from '../components/judge/JudgeStatusBanner'
import { JudgeAgreementOverview } from '../components/judge/JudgeAgreementOverview'
import { JudgeSnapshotStrip } from '../components/judge/JudgeSnapshotStrip'
import { JudgePipelineGuide } from '../components/judge/JudgePipelineGuide'
import {
  ActionPill,
  ActionPillRow,
  InlineProof,
  SignalChip,
} from '../components/report-detail/ReportSurface'
import { EmptySectionMessage } from '../components/report-detail/ReportClassification'
import {
  EMPTY_JUDGE_STATS,
  type JudgeStats,
  type JudgeTabId,
} from '../components/judge/JudgeStatsTypes'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { ResponsiveTable } from '../components/ResponsiveTable'
import {
  LineSparkline,
  Histogram,
} from '../components/charts'
import { useToast } from '../lib/toast'
import { useEntitlements } from '../lib/useEntitlements'
import { agreementSummary, type GraderPatch } from '../lib/judgeReview'
import { JudgeReviewRows } from '../components/judge/JudgeReviewRows'
import { describeJudgeRun, useJudgeRunPrefill, type JudgeRunResponse } from '../lib/judgeRun'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { usePageCopy } from '../lib/copy'
import { useJudgeUx, resolveQuickJudgeTab } from '../lib/judgeModeUx'
import { useQuickstartLandingTab } from '../lib/useQuickstartTab'
import { HeroJudgeScale } from '../components/illustrations/HeroIllustrations'
import { PageHero } from '../components/PageHero'
import { useNextBestAction } from '../lib/useNextBestAction'
import { ChartActionsMenu } from '../components/ChartActionsMenu'
import { ChartAnnotations } from '../components/charts/ChartAnnotations'
import type { ChartEvent } from '../lib/apiSchemas'
import { CHIP_TONE, LINK_ACCENT } from '../lib/chipTone'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ListPager } from '../components/ListPager'
import { judgeEvaluationsPath, judgeRunConfirmBody } from '../lib/judgeFilters'
import { PageLoadError } from '../components/PageLoadError'
import { BarCell } from '../components/signal/BarCell'
import { useMediaQuery } from '../lib/useMediaQuery'
import { VersionStateMark } from '../components/prompt-lab/VersionStateMark'
import { PromptDriftCard } from '../components/prompt-lab/PromptDriftCard'
import {
  canDrawTrend,
  groupJudgePrompts,
  judgeChartEventsPath,
  judgeTrendWindow,
  promptGradesLinked,
  type JudgePromptRow,
} from '../components/judge/judgePrompts'
import { consoleDate } from '../lib/format'

interface WeekData {
  week_start: string
  avg_score: number
  avg_accuracy: number
  avg_severity: number
  avg_component: number
  avg_repro: number
  eval_count: number
}

interface EvalRow {
  id: string
  report_id: string
  judge_model: string | null
  judge_score: number | null
  accuracy_score: number | null
  severity_score: number | null
  component_score: number | null
  repro_score: number | null
  classification_agreed: boolean | null
  judge_reasoning: string | null
  prompt_version: string | null
  created_at: string
  judge_fallback_used: boolean | null
  report_summary: string | null
  report_severity: string | null
  report_component?: string | null
  report_status: string | null
  /** Review step fields (server 2026-11-19); absent on an older server. */
  report_category?: string | null
  grader_patch?: GraderPatch | null
  reviewed?: boolean
}

/**
 * Glossary for the judge score columns. Drives both the score-trend legend
 * and the column-header tooltips so the same explanation appears wherever
 * the dimension is referenced — single source of truth.
 */
const SCORE_DIMENSIONS = [
  {
    key: 'overall',
    label: 'Overall',
    short: 'Score',
    description: 'Weighted average of accuracy, severity, component, and repro. Headline judge grade.',
  },
  {
    key: 'accuracy',
    label: 'Accuracy',
    short: 'Acc',
    description: 'Did the classifier pick the right category for what the user actually reported?',
  },
  {
    key: 'severity',
    label: 'Severity',
    short: 'Sev',
    description: 'Did the assigned severity (critical/high/medium/low) match real impact?',
  },
  {
    key: 'component',
    label: 'Component',
    short: 'Comp',
    description: "Did the classifier identify the correct affected component or page?",
  },
  {
    key: 'repro',
    label: 'Repro',
    short: 'Repro',
    description: 'How well does the report capture steps to reproduce — useful for the auto-fix agent?',
  },
] as const

const DIMENSION_TOOLTIPS = Object.fromEntries(
  SCORE_DIMENSIONS.map((d) => [d.short, d.description] as const),
) as Record<string, string>

type PromptRow = JudgePromptRow

interface Distribution {
  buckets: number[]
  total: number
}

const JUDGE_TABS: Array<{ id: JudgeTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Posture banner, workflow, and run-judge CTA.',
  },
  {
    id: 'trend',
    label: 'Trend',
    description: '12-week score sparkline, dimension bars, and distribution histogram.',
  },
  {
    id: 'evaluations',
    label: 'Evaluations',
    description: 'Per-report judge grades — filter disagreements or lowest scores.',
  },
  {
    id: 'prompts',
    label: 'Prompts',
    description: 'Prompt-version leaderboard ranked by mean judge score.',
  },
]

function resolveJudgeTab(value: string | null): JudgeTabId {
  if (value === 'trend' || value === 'evaluations' || value === 'prompts') return value
  return 'overview'
}

/**
 * One dimension of the latest week's grade: full name, a bar on a 0–100% scale, the number.
 * The old chip-in-a-box layout cut "Component" to "Compone…" and needed a colour legend to
 * be read (round-2 review, 2026-11-18); the name is written out, so no legend is needed.
 */
function ScoreBar({
  label,
  value,
  description,
}: {
  label: string
  value: number
  description?: string
}) {
  const pct = Math.round(value * 100)
  const name = (
    <span className={`text-fg-secondary ${description ? 'cursor-help underline decoration-dotted decoration-fg-faint/40 underline-offset-2' : ''}`}>
      {label}
    </span>
  )
  // The tooltip wraps the name only: wrapped around the row, its inline-flex span set the
  // five rows side by side ("Overall 67%Accuracy 95%Severity…", 2026-11-19).
  return (
    // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas): name | bar | number
    <div className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)_3rem] items-center gap-2 py-1 text-xs" data-testid="judge-score-bar">
      {description ? <Tooltip content={description}>{name}</Tooltip> : name}
      <BarCell value={pct} max={100} label={`${label} ${pct}%`} widthClass="w-full" className="w-full" />
      <span className="text-right tabular-nums text-fg">{pct}%</span>
    </div>
  )
}

/**
 * Adds a help cursor + dotted underline + hover tooltip to a column-header
 * label. Most of the recent-evaluations columns are 3-character abbreviations
 * (Acc, Sev, Comp, Repro) so the tooltip is the only place users learn what
 * they actually mean.
 */
function HeaderTip({ short, full }: { short: string; full?: string }) {
  const description = full ?? DIMENSION_TOOLTIPS[short]
  if (!description) return <>{short}</>
  return (
    <Tooltip content={description}>
      <span className="cursor-help underline decoration-dotted decoration-fg-faint/40 underline-offset-2">
        {short}
      </span>
    </Tooltip>
  )
}

function ScorePill({ value }: { value: number | null }) {
  if (value == null) return <span className="text-fg-faint text-2xs" title="Not graded">–</span>
  // Judge scores calibrate differently to operational rates. The PM
  // baseline is "≥0.80 agrees with humans (green), ≥0.60 borderline
  // (amber), <0.60 regression (red)". Delegating to <Pct>/pctToneClass
  // (90/70 thresholds, tuned for success/uptime) recoloured every
  // 0.80–0.89 row from green → amber and every 0.60–0.69 row from
  // amber → red across the leaderboard + weekly trend + per-eval tables,
  // silently shifting the visual definition of "good". Keep the
  // judge-specific ramp local to the domain rather than polluting the
  // shared higher-better tone ramp with a "sometimes-80-is-fine" knob.
  const tone = value >= 0.8 ? 'text-ok' : value >= 0.6 ? 'text-warn' : 'text-danger'
  return (
    <span className={`tabular-nums ${tone}`}>{(value * 100).toFixed(0)}%</span>
  )
}

/**
 * Severity is a property of the report, not a problem with the grade: "low" in amber read as a
 * warning (round-2 review, 2026-11-18). Only high and critical keep the warning colour.
 */
function severityChipTone(severity: string): 'warn' | 'neutral' {
  const v = severity.toLowerCase()
  return v === 'critical' || v === 'high' || v === 'p0' || v === 'p1' ? 'warn' : 'neutral'
}

/** "2026-11-09" → "9 Nov" (the console's date format). */
function shortWeek(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? iso : consoleDate(d, { timeZone: 'UTC' })
}

const JUDGE_RUN_BUTTON_ID = 'judge-run-now'
/** Evaluations per page on the Evaluations tab. */
const EVAL_PAGE_SIZE = 50

export function JudgePage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab = resolveJudgeTab(tabParam)
  const disagreementOnly = searchParams.get('filter') === 'disagreement'
  // Trend brush range (QA 107) and sort live in the URL so a banner or tile
  // link can open the exact view it names (QA 248: "Review evaluations").
  const rangeFrom = searchParams.get('from')
  const rangeTo = searchParams.get('to')
  const sort: 'recent' | 'score_asc' = searchParams.get('sort') === 'score_asc' ? 'score_asc' : 'recent'
  const toast = useToast()
  const { canEditProject } = useEntitlements()

  const {
    data: statsData,
    loading: statsLoading,
    error: statsError,
    reload: reloadStats,
    lastFetchedAt: statsFetchedAt,
    isValidating: statsValidating,
  } = usePageData<JudgeStats>('/v1/admin/judge/stats')
  const stats = { ...EMPTY_JUDGE_STATS, ...statsData }

  const setActiveTab = useCallback(
    (tab: JudgeTabId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev)
        if (tab === 'overview') next.delete('tab')
        else next.set('tab', tab)
        return next
      })
    },
    [setSearchParams],
  )
  // "Review N" counts the recent window, so the list it opens covers the same days (a count and
  // its list agree); an older server without the window opens all time.
  const recentDays = stats.recentEvaluations != null ? (stats.recentWindowDays ?? 14) : null
  const seeDisagreements = useCallback(() => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('tab', 'evaluations')
      next.set('filter', 'disagreement')
      if (recentDays != null) {
        const now = Date.now()
        next.set('from', new Date(now - recentDays * 86_400_000).toISOString())
        next.set('to', new Date(now).toISOString())
      }
      return next
    })
  }, [setSearchParams, recentDays])
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const copy = usePageCopy('/judge')
  const ux = useJudgeUx()

  // Quick mode opens the posture tab once; links and clicks then win.
  useQuickstartLandingTab({
    enabled: ux.isQuickstart,
    ready: !statsLoading,
    tabParam: tabParam,
    activeTab: activeTab,
    quickTab: resolveQuickJudgeTab(stats),
    setActiveTab: setActiveTab,
  })
  const setSort = useCallback(
    (next: 'recent' | 'score_asc') => {
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev)
        if (next === 'recent') params.delete('sort')
        else params.set('sort', next)
        return params
      }, { replace: true })
    },
    [setSearchParams],
  )
  const clearRange = useCallback(() => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev)
      params.delete('from')
      params.delete('to')
      return params
    }, { replace: true })
  }, [setSearchParams])
  const [evalPage, setEvalPage] = useState(1)
  // Run judge spends LLM budget: it goes through a confirm (QA 248).
  const [runConfirmOpen, setRunConfirmOpen] = useState(false)
  const [running, setRunning] = useState(false)
  // Sticky inline receipt for "Run judge now" — toast disappears, this stays
  // on screen until the next run so the user can see the pending refresh
  // countdown and the dispatched count without scrolling back up.
  const [runResult, setRunResult] = useState<
    | { tone: ResultChipTone; message: string; at: string | null }
    | null
  >(null)
  // Drives both the leaderboard-row "selected" highlight and the
  // /evaluations query filter. fixes the inert leaderboard rows
  // the PageHelp claimed were clickable.
  const [promptFilter, setPromptFilter] = useState<{ version: string; stage: string } | null>(null)
  // Phone: grades as stacked rows, not a ten-column table that scrolls sideways (2026-11-19).
  const wide = useMediaQuery('(min-width: 640px)', true)

  const weeksQuery = usePageData<{ weeks: WeekData[] }>('/v1/admin/judge-scores')
  // Wave T.5.8b: deploys and AI-key changes over the weekly score trend, fetched for the chart's
  // own window and app once the weeks are known. Failures are silent: annotations are a garnish,
  // not a load-blocking dependency.
  const trendWindow = judgeTrendWindow(weeksQuery.data?.weeks ?? [])
  const chartEventsQuery = usePageData<{ events: ChartEvent[] }>(
    trendWindow ? judgeChartEventsPath(trendWindow, activeProjectId) : null,
  )
  const chartEvents = chartEventsQuery.data?.events ?? []
  const evalFilterKey = [sort, disagreementOnly, promptFilter?.version, promptFilter?.stage, rangeFrom, rangeTo].join('|')
  useEffect(() => {
    setEvalPage(1)
  }, [evalFilterKey])
  // Every filter runs on the server over all evaluations, so the list agrees
  // with the "N disagree" badge and a prompt row's stage (QA 247).
  const evalsQuery = usePageData<{ evaluations: EvalRow[]; total?: number }>(
    judgeEvaluationsPath({
      sort,
      page: evalPage,
      pageSize: EVAL_PAGE_SIZE,
      disagreementOnly,
      prompt: promptFilter,
      from: rangeFrom,
      to: rangeTo,
    }),
  )
  const promptsQuery = usePageData<{ prompts: PromptRow[] }>('/v1/admin/judge/prompts')
  const distQuery = usePageData<Distribution>('/v1/admin/judge/distribution')

  const weeks = weeksQuery.data?.weeks ?? []
  const evals = evalsQuery.data?.evaluations ?? []
  const evalsTotal = evalsQuery.data?.total ?? evals.length
  const prompts = promptsQuery.data?.prompts ?? []

  const dist = distQuery.data ?? null
  // Single source of truth for first-paint loading + error gating across
  // the four panels of this page Background refetches
  // (e.g. after `runNow`) no longer flash a skeleton because `merged.loading`
  // only blocks until each query has resolved at least once.
  const merged = useMergedErrors([
    { ...weeksQuery, label: 'weekly trend' },
    { ...evalsQuery, label: 'recent evaluations' },
    { ...promptsQuery, label: 'prompt leaderboard' },
    { ...distQuery, label: 'score distribution' },
  ])
  const loading = merged.loading
  const error = merged.error

  const loadAll = useCallback(() => {
    reloadStats()
    weeksQuery.reload()
    evalsQuery.reload()
    promptsQuery.reload()
    distQuery.reload()
  }, [reloadStats, weeksQuery, evalsQuery, promptsQuery, distQuery])

  // Post-dispatch refresh timer — cleared on unmount so navigating away
  // doesn't fire reloads against unmounted queries.
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
    }
  }, [])

  async function runNow() {
    setRunning(true)
    setRunResult({ tone: 'running', message: 'Starting the judge batch…', at: null })
    const res = await apiFetch<JudgeRunResponse>('/v1/admin/judge/run', { method: 'POST' })
    setRunning(false)
    const at = new Date().toISOString()
    if (res.ok) {
      const outcome = describeJudgeRun(res.data)
      if (outcome.kind === 'nothing') {
        // Nothing eligible: the server skipped the paid batch. Say so instead
        // of a green "dispatched" that silently grades 0 reports.
        toast.info(outcome.title, outcome.description)
        setRunResult({ tone: 'info', message: outcome.receipt, at })
        reloadStats()
        return
      }
      toast.success(outcome.title, outcome.description)
      setRunResult({ tone: 'success', message: outcome.receipt, at })
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = setTimeout(loadAll, 30_000)
    } else {
      const message = res.error?.message ?? 'Judge batch failed'
      toast.error('Failed to run judge batch', message)
      setRunResult({ tone: 'error', message, at })
    }
  }

  // `/judge?action=run` (inbox, banners, Prompt Lab) used to POST the paid
  // judge batch on page load. It now only points at the Run button.
  const runPrefilled = useJudgeRunPrefill(JUDGE_RUN_BUTTON_ID)

  // Publish page context so the browser tab says the headline agreement
  // ("10% agreed · last 14 days (5 of 51)", agreementSummary) and the
  // Ask Mushi / palette pick up the same summary. Called before the
  // loading / error early-returns so hook order stays stable.
  const latestWeek = weeksQuery.data?.weeks?.[0]
  usePublishPageContext({
    route: '/judge',
    title: projectName ? `Triage grading · ${projectName}` : 'Triage grading',
    // The headline's agreement over the same window, never a week's average score (agreementSummary).
    summary: loading ? 'Loading Review scores…' : agreementSummary(stats),
    questions: latestWeek
      ? [
          'Why did the judge score change week-over-week?',
          'Which evaluation criteria are dragging the score down?',
          'Show me the worst-scoring evaluations from this week.',
        ]
      : [
          'How do I run the first judge evaluation?',
          'What does the judge actually measure?',
        ],
  })

  // From the stats route, over every evaluation: the list below is filtered
  // and paged, so it is not a sample of anything.
  const disagreementRate = stats.disagreementRatePct != null ? stats.disagreementRatePct / 100 : null
  // Age only matters while something is waiting to be graded; otherwise the
  // "re-check" nudge asks for a run that evaluates nothing.
  const staleHoursAgo = stats.ungradedReports > 0 ? stats.staleHours : null
  const heroAction = useNextBestAction({
    scope: 'judge',
    disagreementRate,
    sampledCount: stats.totalEvaluations,
    staleHoursAgo,
  })

  const tabOptions = useMemo(
    () =>
      JUDGE_TABS.map((t) => ({
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        count:
          t.id === 'evaluations' && stats.disagreementCount > 0
            ? stats.disagreementCount
            : t.id === 'prompts' && stats.promptVersionCount > 0
              ? stats.promptVersionCount
              : undefined,
      })),
    [stats.disagreementCount, stats.promptVersionCount, copy?.tabLabels],
  )

  if (statsLoading && !statsData) {
    return (
      <div className="space-y-4 animate-pulse" aria-hidden role="status" aria-label="Loading judge">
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
    return <PageLoadError error={statsError} resource="judge stats" onRetry={reloadStats} />
  }

  if (loading) return <TableSkeleton rows={6} columns={5} showFilters showKpiStrip label="Loading judge" />
  if (error) return <PageLoadError error={error} resource={merged.failedLabel ?? 'judge data'} onRetry={loadAll} />

  const latest = weeks[0]
  const previous = weeks[1]
  const drift =
    latest && previous && previous.avg_score > 0
      ? (previous.avg_score - latest.avg_score) / previous.avg_score
      : 0

  const totalEvals = weeks.reduce((s, w) => s + w.eval_count, 0)
  const drawTrend = canDrawTrend(weeks.length)
  const trendValues = [...weeks].reverse().map((w) => w.avg_score)
  // Wave T.4.7b: each weekly bucket's `week_start`, aligned with `trendValues`, so brushing the
  // sparkline emits concrete fromIso/toIso bounds and the annotations get their window. (This
  // read a `week` field the API never sends, so the annotations never drew; found by e2e.)
  const trendTimestamps = [...weeks].reverse().map((w) => w.week_start ?? '')

  const overallScore = latest?.avg_score
  const heroSeverity: 'ok' | 'warn' | 'crit' | 'neutral' =
    overallScore == null
      ? 'neutral'
      : overallScore >= 0.8
        ? 'ok'
        : overallScore >= 0.6
          ? 'warn'
          : 'crit'
  const lastEval = evals[0]

  const trendPanel = (
    <>
      {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
      <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
        <Section
          title={drawTrend ? 'Grade by week (12 weeks)' : 'Latest grade'}
          action={
            <ChartActionsMenu
              label="Score trend"
              exportFilename={`judge-score-trend-${new Date().toISOString().slice(0, 10)}.csv`}
              onExportCsv={() => {
                const header = 'week_start,avg_score,avg_accuracy,avg_severity,avg_component,avg_repro,eval_count'
                const rows = weeks.map((w) =>
                  [w.week_start, w.avg_score, w.avg_accuracy, w.avg_severity, w.avg_component, w.avg_repro, w.eval_count].join(','),
                )
                return [header, ...rows].join('\n')
              }}
              openFilterTo="/judge?tab=evaluations&filter=disagreement"
              openFilterLabel="Browse disagreements"
            />
          }
        >
          {weeks.length === 0 ? (
            <EmptyState
              icon={<HeroJudgeScale />}
              title="No evaluations yet"
              description="Run judge now to score classified reports. Weekly trend and dimension bars appear here after the first batch."
              hints={[
                'Run judge now scores the most recent reports against the active prompt.',
                'Aim for ≥80% mean score before promoting a candidate prompt.',
              ]}
            />
          ) : (
            <>
              {drawTrend ? (
                <div className="relative">
                  <LineSparkline
                    values={trendValues}
                    timestamps={trendTimestamps.every(Boolean) ? trendTimestamps : undefined}
                    onRangeSelect={
                      trendTimestamps.every(Boolean)
                        ? ({ fromIso, toIso }) => {
                            // Drill into the evaluations graded in the selected
                            // weeks, through the router (QA 107).
                            setSearchParams((prev) => {
                              const next = new URLSearchParams(prev)
                              next.set('tab', 'evaluations')
                              next.set('from', fromIso)
                              next.set('to', toIso)
                              return next
                            })
                          }
                        : undefined
                    }
                    accent="text-brand"
                    height={72}
                    showAxes
                    scaleToData
                    valueFormat="percent"
                    yAxisCaption="Score"
                    xAxisCaption="Week"
                    showPeakLabel
                    ariaLabel="Weekly judge score trend"
                  />
                  {trendWindow && chartEvents.length > 0 && (
                    <ChartAnnotations
                      events={chartEvents}
                      fromIso={trendWindow.fromIso}
                      toIso={trendWindow.lastPointIso}
                      lastBucketEndIso={trendWindow.toIso}
                      ariaLabel="Judge score annotations"
                    />
                  )}
                </div>
              ) : latest ? (
                // One week drew a single dot at the top edge of an empty 12-week chart
                // (round-2 review, 2026-11-18): under two weeks, say the number.
                // The average is the status tile's number; said again here it made 67% three times
                // on one tab (2026-11-19).
                <p className="text-xs text-fg-secondary" data-testid="judge-trend-single">
                  {latest.eval_count} grade{latest.eval_count === 1 ? '' : 's'} in the week of {shortWeek(latest.week_start)}.{' '}
                  <span className="text-2xs text-fg-faint">The trend shows after 2 weeks of grades.</span>
                </p>
              ) : null}
              {latest && (
                <div className="mt-3" aria-label={drawTrend ? 'Latest week by dimension' : 'By dimension'}>
                  <ScoreBar label="Accuracy" value={latest.avg_accuracy} description={DIMENSION_TOOLTIPS.Acc} />
                  <ScoreBar label="Severity" value={latest.avg_severity} description={DIMENSION_TOOLTIPS.Sev} />
                  <ScoreBar label="Component" value={latest.avg_component} description={DIMENSION_TOOLTIPS.Comp} />
                  <ScoreBar label="Repro steps" value={latest.avg_repro} description={DIMENSION_TOOLTIPS.Repro} />
                </div>
              )}
            </>
          )}
        </Section>

        <Section title="Score distribution">
          {dist && dist.total > 0 ? (
            <>
              <Histogram
                buckets={dist.buckets}
                // One scale: the grade in percent, one bar per 10 points (2026-11-19: the axis said
                // a 0 to 10 score while the chip said 0 to 100).
                labels={['0', '10', '20', '30', '40', '50', '60', '70', '80', '90']}
                accent="bg-brand/70"
                height={100}
                showAxes
                valueFormat="count"
                yAxisCaption="Evals"
                xAxisCaption="Grade (%)"
              />
              <InlineProof className="mt-2">
                {dist.total} grade{dist.total === 1 ? '' : 's'}
              </InlineProof>
            </>
          ) : (
            <EmptySectionMessage
              text="No scored evaluations yet."
              hint="Run judge now or wait for the nightly cron — distribution bars appear after the first batch."
            />
          )}
        </Section>
      </div>

      {/* One week is already the number and bars above; the table starts at two. */}
      {drawTrend && (
        <Section title="Weekly history">
          <ResponsiveTable className="-mx-3">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-fg-muted text-left border-b border-edge">
                  <th className="py-1.5 px-3 font-medium">Week</th>
                  <th className="py-1.5 px-3 font-medium text-right"><HeaderTip short="Score" /></th>
                  <th className="py-1.5 px-3 font-medium text-right"><HeaderTip short="Accuracy" full={DIMENSION_TOOLTIPS.Acc} /></th>
                  <th className="py-1.5 px-3 font-medium text-right"><HeaderTip short="Severity" full={DIMENSION_TOOLTIPS.Sev} /></th>
                  <th className="py-1.5 px-3 font-medium text-right"><HeaderTip short="Component" full={DIMENSION_TOOLTIPS.Comp} /></th>
                  <th className="py-1.5 px-3 font-medium text-right"><HeaderTip short="Repro" /></th>
                  <th className="py-1.5 px-3 font-medium text-right">Evals</th>
                </tr>
              </thead>
              <tbody>
                {weeks.map((w) => (
                  <tr key={w.week_start} className="border-b border-edge-subtle text-fg-secondary">
                    <td className="py-1.5 px-3">{w.week_start}</td>
                    <td className="py-1.5 px-3 text-right"><ScorePill value={w.avg_score} /></td>
                    <td className="py-1.5 px-3 text-right"><ScorePill value={w.avg_accuracy} /></td>
                    <td className="py-1.5 px-3 text-right"><ScorePill value={w.avg_severity} /></td>
                    <td className="py-1.5 px-3 text-right"><ScorePill value={w.avg_component} /></td>
                    <td className="py-1.5 px-3 text-right"><ScorePill value={w.avg_repro} /></td>
                    <td className="py-1.5 px-3 text-right tabular-nums">{w.eval_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
        </Section>
      )}
    </>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-judge">
      <PageHeaderBar
        title={copy?.title ?? 'Triage grading'}
        projectScope={stats.projectName ?? projectName ?? undefined}
        withPageHero={!ux.hideOverviewChrome}

        helpTitle={copy?.help?.title ?? 'About triage grading'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? "A second LLM that grades the classifier's output on every report — accuracy, severity, component, and reproduction quality. Scores feed both the weekly aggregate and the per-prompt leaderboard."}
        helpUseCases={copy?.help?.useCases ?? [
          'Detect when the classifier silently degrades after a model or prompt change',
          'Compare prompt versions head-to-head on real reports',
          'Decide whether to roll back, fork, or promote a prompt',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Click "Run judge now" to score recent unjudged reports immediately. The leaderboard ranks prompt versions by mean judge score; click a row to see the evaluations that drove it.'}
      >
        <Btn size="sm" variant="ghost" onClick={loadAll} loading={statsValidating || evalsQuery.isValidating || weeksQuery.isValidating}>
          Refresh
        </Btn>
        <Btn
          size="sm"
          variant={stats.totalEvaluations > 0 ? 'ghost' : 'primary'}
          id={JUDGE_RUN_BUTTON_ID}
          onClick={() => setRunConfirmOpen(true)}
          disabled={running}
          loading={running}
          leadingIcon={<PlayIcon />}
          data-dav-anchor="judge:act"
          className={runPrefilled ? 'ring-2 ring-brand ring-offset-2 ring-offset-surface' : ''}
        >
          Run judge now
        </Btn>
        {runResult && (
          <ResultChip tone={runResult.tone} at={runResult.at}>
            {runResult.message}
          </ResultChip>
        )}
      </PageHeaderBar>

      {/* Tabs sit under the title, above what they switch (2026-11-18 sweep:
          they were below the overview, so they read as part of it). */}
      {!ux.hideTabs && (
      <SegmentedControl<JudgeTabId> appearance="tabs"
        size="sm"
        ariaLabel="Judge sections"
        value={activeTab}
        options={tabOptions}
        onChange={setActiveTab}
        // Compact like every other sub-tab strip: the flex-column page stack stretched it.
        className="self-start"
      />
      )}

      {/* Once grades exist the page leads with one status sentence and its
          "See disagreements" action; the banner and the pipeline guide are
          for an empty or broken page only (console journeys 2026-10-27). */}
      {isJudgeStatusBannerCritical(stats) && stats.totalEvaluations === 0 ? (
        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.status,
              children: (
                <JudgeStatusBanner
                  stats={stats}
                  onTab={setActiveTab}
                  onRefresh={loadAll}
                  refreshing={statsValidating || evalsQuery.isValidating || weeksQuery.isValidating}
                  onRunJudge={() => setRunConfirmOpen(true)}
                  running={running}
                  plainBanner={ux.plainBanner}
                />
              ),
            },
            {
              priority: POSTURE_PRIORITY.guide,
              children: <JudgePipelineGuide topPriority={stats.topPriority} stats={stats} />,
            },
            {
              priority: POSTURE_PRIORITY.heroOrSnapshot,
              show: !ux.hideJudgeSnapshot,
              children: (
                <JudgeSnapshotStrip
                  stats={stats}
                  statsFetchedAt={statsFetchedAt}
                  statsValidating={statsValidating}
                  statLabels={copy?.statLabels}
                />
              ),
            },
          ]}
        />
      ) : (
        !ux.hideJudgeSnapshot && (
          <JudgeSnapshotStrip
            stats={stats}
            statsFetchedAt={statsFetchedAt}
            statsValidating={statsValidating}
            statLabels={copy?.statLabels}
            onSeeDisagreements={seeDisagreements}
            // The verdict sentence once, on Overview; other tabs keep the numbers (2026-11-19).
            showSentence={activeTab === 'overview'}
          />
        )
      )}

      {activeTab === 'overview' && stats.totalEvaluations > 0 ? (
        <JudgeAgreementOverview
          weeks={stats.agreementWeeks ?? []}
          windowDays={stats.recentWindowDays ?? 14}
          capped={stats.agreementCapped}
          canEdit={canEditProject}
          onChanged={loadAll}
        />
      ) : null}

      {/* The score summary repeats the banner and snapshot, so it stays closed until asked for. */}
      {activeTab === 'overview' && !ux.hideOverviewChrome && (
        <DisclosurePanel title="Score summary: decide, act, verify">
      <PageHero
        scope="judge"
        title={copy?.title ?? 'Triage grading'}
        kicker="Independent grading"
        decide={{
          label: overallScore == null ? 'No evaluations yet' : `Overall score ${Math.round(overallScore * 100)}%`,
          metric: overallScore == null ? '—' : `${Math.round(overallScore * 100)}%`,
          summary: overallScore == null
            ? 'Run a judge batch to populate scores. Fresh runs every Mon/Thu are recommended.'
            : drift >= 0.05
              ? `Down ${(drift * 100).toFixed(1)}% week-over-week — investigate before shipping prompt changes.`
              : `Stable across ${totalEvals} evaluations over ${weeks.length} weeks.`,
          severity: heroSeverity,
          anchor: 'judge:decide',
          evidence: overallScore != null ? {
            kind: 'metric-breakdown',
            items: [
              { label: 'Avg score', value: `${Math.round(overallScore * 100)}%`, tone: overallScore >= 0.8 ? 'ok' : overallScore >= 0.6 ? 'warn' : 'crit' },
              { label: 'Evaluations', value: totalEvals, tone: 'neutral' },
              { label: 'Weeks tracked', value: weeks.length, tone: 'neutral' },
              ...(disagreementRate != null ? [{ label: 'Disagreement', value: `${(disagreementRate * 100).toFixed(1)}%`, tone: disagreementRate > 0.2 ? 'warn' as const : 'ok' as const }] : []),
            ],
          } : undefined,
        }}
        act={heroAction}
        actAnchor="judge:act"
        actEvidence={heroAction ? { kind: 'rule-trace', why: heroAction.reason ?? heroAction.title, threshold: drift >= 0.05 ? `drift ${(drift * 100).toFixed(1)}%` : undefined } : undefined}
        verify={{
          label: lastEval ? `Last eval · ${lastEval.judge_model ?? 'model'}` : 'Awaiting first eval',
          detail: lastEval
            ? `${lastEval.id.slice(0, 8)} · ${new Date(lastEval.created_at).toISOString().slice(0, 16).replace('T', ' ')}`
            : '—',
          to: lastEval ? `/reports/${lastEval.report_id}` : '/reports',
          secondaryTo: '/prompt-lab',
          secondaryLabel: 'Open AI prompts',
          anchor: 'judge:verify',
          evidence: lastEval ? {
            kind: 'last-event',
            at: lastEval.created_at,
            by: lastEval.judge_model ?? 'judge',
            payloadSummary: `eval ${lastEval.id.slice(0, 8)} · ${lastEval.classification_agreed === false ? 'disagreement' : 'agreement'}`,
            status: lastEval.classification_agreed === false ? 'warn' : 'ok',
          } : undefined,
        }}
      />
        </DisclosurePanel>
      )}

      {/* Said once, on Overview: it repeated under every tab (round-2 review, 2026-11-18). */}
      {activeTab === 'overview' && (
      <p className="text-xs text-fg-muted">
        Grading scores one report at a time. A bug pattern that keeps coming back across reports becomes a rule under{' '}
        <Link to="/lessons" className={LINK_ACCENT}>Lessons</Link>.
      </p>
      )}

      {activeTab === 'trend' && trendPanel}

      {activeTab === 'prompts' && (
      <Section title="Prompt versions by step">
        {prompts.length === 0 ? (
          <div className="space-y-2">
            <EmptySectionMessage
              text="No prompt versions registered yet."
              hint="AI prompts can create test versions to run against the prompt in use."
            />
            <ActionPillRow>
              <ActionPill to="/prompt-lab" tone="brand">
                Open AI prompts →
              </ActionPill>
            </ActionPillRow>
          </div>
        ) : (
          <JudgePromptTable
            prompts={prompts}
            totalEvaluations={stats.totalEvaluations}
            selected={promptFilter}
            onToggle={(p) => {
              const isSelected = promptFilter?.version === p.version && promptFilter?.stage === p.stage
              const next = isSelected ? null : { version: p.version, stage: p.stage }
              setPromptFilter(next)
              if (next) setActiveTab('evaluations')
            }}
            onOpenGrades={() => setActiveTab('evaluations')}
          />
        )}
      </Section>
      )}

      {/* Weekly grade per prompt version and model, with drops named (ADR 0089). */}
      {activeTab === 'prompts' && <PromptDriftCard />}

      {activeTab === 'evaluations' && (
      <Section
        title={disagreementOnly ? 'Disagreements to review' : 'Recent evaluations'}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            {disagreementOnly && (
              <Btn
                variant="ghost"
                size="sm"
                onClick={() => {
                  const next = new URLSearchParams(searchParams)
                  next.delete('filter')
                  setSearchParams(next, { replace: true })
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 text-2xs ${CHIP_TONE.warn} hover:bg-warn/20 focus-visible:ring-1 focus-visible:ring-warn/60`}
                aria-label="Clear disagreement filter"
              >
                <span>Disagreements only</span>
                <span aria-hidden="true">×</span>
              </Btn>
            )}
            {rangeFrom && rangeTo && (
              <Btn
                variant="ghost"
                size="sm"
                onClick={clearRange}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-2xs bg-brand/12 text-brand border border-brand/28 hover:bg-brand/20 focus-visible:ring-1 focus-visible:ring-brand/60"
                aria-label="Clear the date range"
              >
                <span>
                  {consoleDate(rangeFrom)} – {consoleDate(rangeTo)}
                </span>
                <span aria-hidden="true">×</span>
              </Btn>
            )}
            {promptFilter && (
              <Btn
                variant="ghost"
                size="sm"
                onClick={() => setPromptFilter(null)}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-2xs bg-brand/12 text-brand border border-brand/28 hover:bg-brand/20 focus-visible:ring-1 focus-visible:ring-brand/60"
                aria-label={`Clear filter on prompt ${promptFilter.version}`}
                title="Clear prompt filter"
              >
                <span>Filtered: {promptFilter.version} ({promptFilter.stage})</span>
                <span aria-hidden="true">×</span>
              </Btn>
            )}
            <Btn
              variant="ghost"
              size="sm"
              onClick={() => setSort('recent')}
              className={`px-2 py-0.5 text-2xs ${sort === 'recent' ? 'border-edge bg-surface-raised text-fg' : 'border-edge-subtle text-fg-faint'}`}
            >
              Recent
            </Btn>
            <Btn
              variant="ghost"
              size="sm"
              onClick={() => setSort('score_asc')}
              className={`px-2 py-0.5 text-2xs ${sort === 'score_asc' ? 'border-edge bg-surface-raised text-fg' : 'border-edge-subtle text-fg-faint'}`}
            >
              Lowest score
            </Btn>
          </div>
        }
      >
        {evals.length === 0 ? (
          <EmptySectionMessage
            text="No evaluations match."
            hint={
              disagreementOnly || promptFilter || (rangeFrom && rangeTo)
                ? 'Clear the active filter or run judge now to seed fresh evaluations.'
                : 'Run judge now or wait for the nightly cron to score classified reports.'
            }
          />
        ) : disagreementOnly ? (
          // "Review N" lands here: the decision sits in each row (console-first, 2026-11-19).
          <JudgeReviewRows rows={evals} canEdit={canEditProject} onChanged={loadAll} />
        ) : !wide ? (
          <JudgeGradeRows evals={evals} />
        ) : (
          <ResponsiveTable className="-mx-3">
            <table className="w-full text-xs" data-dav-anchor="judge:verify">
              <thead>
                <tr className="text-fg-muted text-left border-b border-edge">
                  <th className="py-1.5 px-3 font-medium">Report</th>
                  {/* Grades first, so a phone sees them before the table scrolls; the
                      dimensions are written out (round-2 review: "Acc/Sev/Comp" read as code). */}
                  <th className="py-1.5 px-3 font-medium text-right">
                    <HeaderTip short="Score" />
                  </th>
                  <th className="py-1.5 px-3 font-medium">
                    <Tooltip content="Did the grader agree with the diagnosis? ✓ agreed, ✗ it would have diagnosed the report differently.">
                      <span className="cursor-help underline decoration-dotted decoration-fg-faint/40 underline-offset-2">Agreed</span>
                    </Tooltip>
                  </th>
                  <th className="py-1.5 px-3 font-medium text-right">
                    <HeaderTip short="Category" full={DIMENSION_TOOLTIPS.Acc} />
                  </th>
                  <th className="py-1.5 px-3 font-medium text-right">
                    <HeaderTip short="Severity" full={DIMENSION_TOOLTIPS.Sev} />
                  </th>
                  <th className="py-1.5 px-3 font-medium text-right">
                    <HeaderTip short="Component" full={DIMENSION_TOOLTIPS.Comp} />
                  </th>
                  <th className="py-1.5 px-3 font-medium text-right">
                    <HeaderTip short="Repro steps" full={DIMENSION_TOOLTIPS.Repro} />
                  </th>
                  <th className="py-1.5 px-3 font-medium">Prompt</th>
                  <th className="py-1.5 px-3 font-medium">Model</th>
                  <th className="py-1.5 px-3 font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {evals.map((e) => {
                  const summary = e.report_summary?.trim()
                  const display = summary && summary.length > 0
                    ? summary
                    : `Report ${e.report_id.slice(0, 8)}…`
                  // Surface the judge's disagreement reasoning inline so
                  // operators don't have to click into the report to see why
                  // the classifier and judge diverged. Tooltip carries the
                  // full text. .
                  const disagreementReason =
                    e.classification_agreed === false ? e.judge_reasoning?.trim() : null
                  return (
                    <tr key={e.id} className="border-b border-edge-subtle text-fg-secondary hover:bg-surface-overlay/30">
                      {/* mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas) */}
                      <td className="py-1.5 px-3 min-w-[11rem] max-w-[14rem] sm:max-w-[22rem]">
                        <Link
                          to={`/reports/${e.report_id}`}
                          className="text-accent-foreground hover:text-accent line-clamp-2 break-words leading-snug"
                          title={summary ?? undefined}
                        >
                          {display}
                        </Link>
                        <InlineProof className="mt-0.5 border-0 bg-transparent px-0 py-0 font-mono text-3xs">
                          {e.report_id.slice(0, 8)}
                          {e.report_severity && (
                            <>
                              {' '}
                              <SignalChip tone={severityChipTone(e.report_severity)} className="ml-1 normal-case font-sans">
                                {e.report_severity}
                              </SignalChip>
                            </>
                          )}
                        </InlineProof>
                        {disagreementReason && (
                          // A note, not a warning: grey, no glyph (2026-11-19: amber italic "⚠").
                          <Tooltip content={disagreementReason}>
                            <p className="mt-1 text-3xs text-fg-muted line-clamp-2 cursor-help" data-testid="judge-note">
                              {disagreementReason}
                            </p>
                          </Tooltip>
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-right"><ScorePill value={e.judge_score} /></td>
                      <td className="py-1.5 px-3">
                        {e.classification_agreed === true && (
                          <span className="text-ok text-xs">✓</span>
                        )}
                        {e.classification_agreed === false && (
                          <span className="text-warn-foreground text-xs" title="The grader would have diagnosed this report differently">✗</span>
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-right"><ScorePill value={e.accuracy_score} /></td>
                      <td className="py-1.5 px-3 text-right"><ScorePill value={e.severity_score} /></td>
                      <td className="py-1.5 px-3 text-right"><ScorePill value={e.component_score} /></td>
                      <td className="py-1.5 px-3 text-right"><ScorePill value={e.repro_score} /></td>
                      <td className="py-1.5 px-3">
                        <SignalChip tone="neutral" className="font-mono">
                          {e.prompt_version ?? '—'}
                        </SignalChip>
                      </td>
                      <td className="py-1.5 px-3 truncate max-w-48">
                        <SignalChip tone="neutral" className="font-mono">
                          {e.judge_model ?? '—'}
                        </SignalChip>
                        {e.judge_fallback_used && (
                          <Tooltip content="Primary judge model failed; fallback model graded this report.">
                            <SignalChip tone="warn" className="ml-1 cursor-help">
                              fallback
                            </SignalChip>
                          </Tooltip>
                        )}
                      </td>
                      <td className="py-1.5 px-3 text-fg-faint text-2xs">
                        <RelativeTime value={e.created_at} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ResponsiveTable>
        )}
        <ListPager
          page={evalPage}
          pageSize={EVAL_PAGE_SIZE}
          total={evalsTotal}
          noun="evaluations"
          onPage={setEvalPage}
          busy={evalsQuery.isValidating}
        />
      </Section>
      )}

      {runConfirmOpen && (
        <ConfirmDialog
          title="Run the judge now?"
          body={judgeRunConfirmBody(stats.ungradedReports)}
          confirmLabel="Run judge"
          loading={running}
          onConfirm={() => {
            setRunConfirmOpen(false)
            void runNow()
          }}
          onCancel={() => setRunConfirmOpen(false)}
        />
      )}
    </div>
  )
}

/**
 * Grades on a phone (2026-11-19): the ten-column table scrolled sideways and hid Category to
 * When. One stacked row each: the report (two lines, then clamped), grade and agreement, the
 * four dimensions on one line, the grader's note in grey, and the age.
 */
function JudgeGradeRows({ evals }: { evals: readonly EvalRow[] }) {
  return (
    <ul className="-mx-3 divide-y divide-edge-subtle" data-testid="judge-grade-rows">
      {evals.map((e) => {
        const summary = e.report_summary?.trim()
        const note = e.classification_agreed === false ? e.judge_reasoning?.trim() : null
        const dims: Array<[string, number | null]> = [
          ['Category', e.accuracy_score],
          ['Severity', e.severity_score],
          ['Component', e.component_score],
          ['Repro', e.repro_score],
        ]
        return (
          <li key={e.id} className="space-y-1 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <Link
                to={`/reports/${e.report_id}`}
                className="min-w-0 line-clamp-2 break-words leading-snug text-accent-foreground hover:text-accent"
                title={summary ?? undefined}
              >
                {summary && summary.length > 0 ? summary : `Report ${e.report_id.slice(0, 8)}…`}
              </Link>
              <span className="flex shrink-0 items-center gap-1.5">
                <ScorePill value={e.judge_score} />
                {e.classification_agreed === true && <span className="text-ok" aria-label="Agreed">✓</span>}
                {e.classification_agreed === false && <span className="text-warn-foreground" aria-label="Disagreed">✗</span>}
              </span>
            </div>
            <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-fg-muted">
              {dims.map(([label, v]) => (
                <span key={label} className="whitespace-nowrap">
                  {label} <ScorePill value={v} />
                </span>
              ))}
            </p>
            {note ? <p className="line-clamp-2 text-2xs text-fg-muted">{note}</p> : null}
            <p className="flex flex-wrap items-center gap-x-2 text-2xs text-fg-faint">
              {e.report_severity ? <SignalChip tone={severityChipTone(e.report_severity)}>{e.report_severity}</SignalChip> : null}
              {e.prompt_version ? <span className="font-mono">{e.prompt_version}</span> : null}
              <RelativeTime value={e.created_at} />
            </p>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Prompt versions grouped by step (round-2 review, 2026-11-18): the step is named once, the
 * version in use shows the share the tests leave it, and when grades exist but none is linked
 * to a version the Score and Grades columns give way to one line instead of fifteen false
 * zeros. Score and Grades sit right after the version so a phone sees them without scrolling.
 */
function JudgePromptTable({
  prompts,
  totalEvaluations,
  selected,
  onToggle,
  onOpenGrades,
}: {
  prompts: readonly PromptRow[]
  totalEvaluations: number
  selected: { version: string; stage: string } | null
  onToggle: (p: PromptRow) => void
  onOpenGrades: () => void
}) {
  const { steps, baselineOnly } = groupJudgePrompts(prompts)
  const linked = promptGradesLinked(prompts, totalEvaluations)
  const colCount = linked ? 5 : 3
  const renderRow = (p: PromptRow & { share: number }, label: string) => {
    const isSelected = selected?.version === p.version && selected?.stage === p.stage
    return (
      <tr
        key={p.id}
        onClick={() => onToggle(p)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle(p)
          }
        }}
        tabIndex={0}
        role="button"
        aria-pressed={isSelected}
        aria-label={`Filter grades by ${label} ${p.version}`}
        title={isSelected ? 'Click to clear the filter' : `Show the grades for ${label} ${p.version}`}
        className={`cursor-pointer border-b border-edge-subtle text-fg-secondary outline-none transition-opacity hover:bg-surface-overlay/40 focus-visible:bg-surface-overlay/60 focus-visible:ring-1 focus-visible:ring-brand/60 ${
          isSelected ? 'bg-brand/10 text-fg' : ''
        }`}
      >
        <td className="whitespace-nowrap py-1.5 px-3 font-mono text-fg">{p.version}</td>
        {linked && (
          <>
            <td className="py-1.5 px-3 text-right"><ScorePill value={p.avg_judge_score} /></td>
            <td className="py-1.5 px-3 text-right tabular-nums">{p.total_evaluations}</td>
          </>
        )}
        <td
          className="py-1.5 px-3 text-right tabular-nums text-fg-secondary"
          title={p.is_active ? 'What the tests in this step leave it.' : 'Share of reports routed to this test.'}
        >
          {p.share}%
        </td>
        <td className="whitespace-nowrap py-1.5 px-3">
          {/* One word and mark with AI prompts (2026-11-19: "testing" here, "Candidate" there). */}
          <VersionStateMark version={p} />
        </td>
      </tr>
    )
  }
  return (
    <div className="space-y-2" data-testid="judge-prompt-table">
      {!linked && (
        <p className="text-xs text-fg-secondary" data-testid="judge-prompt-unlinked">
          {totalEvaluations} grade{totalEvaluations === 1 ? ' is' : 's are'} not linked to a prompt version yet, so per-version scores are not shown.{' '}
          <button type="button" onClick={onOpenGrades} className={`${LINK_ACCENT} underline-offset-2 hover:underline`}>
            Open the grades
          </button>
        </p>
      )}
      <ResponsiveTable className="-mx-3">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-fg-muted text-left border-b border-edge">
              <th className="py-1.5 px-3 font-medium">Version</th>
              {linked && (
                <>
                  <th className="py-1.5 px-3 font-medium text-right">Score</th>
                  <th className="py-1.5 px-3 font-medium text-right">Grades</th>
                </>
              )}
              <th className="py-1.5 px-3 font-medium text-right">Traffic</th>
              <th className="py-1.5 px-3 font-medium">Status</th>
            </tr>
          </thead>
          {steps.map((step) => (
            <tbody key={step.stage} data-testid="judge-prompt-step">
              <tr className="border-b border-edge-subtle bg-surface-overlay/30">
                <th scope="rowgroup" colSpan={colCount} className="py-1 px-3 text-left text-2xs font-semibold text-fg">
                  {step.label}
                </th>
              </tr>
              {step.rows.map((p) => renderRow(p, step.label))}
            </tbody>
          ))}
          {baselineOnly.length > 0 && (
            <tbody data-testid="judge-prompt-baseline">
              <tr className="text-fg-secondary">
                <td colSpan={colCount} className="py-1.5 px-3">
                  <details>
                    <summary className="cursor-pointer text-xs">
                      <span className="font-medium text-fg">{baselineOnly.length} steps</span> run one version each, nothing being tested
                    </summary>
                    <p className="mt-1 text-2xs leading-relaxed text-fg-secondary">
                      {baselineOnly.map((st) => `${st.label} (${st.rows.map((r) => r.version).join(', ')})`).join(' · ')}
                    </p>
                  </details>
                </td>
              </tr>
            </tbody>
          )}
        </table>
      </ResponsiveTable>
    </div>
  )
}

function PlayIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="11"
      height="11"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M3.5 2.6v10.8c0 .9 1 1.4 1.7.9l8.3-5.4a1.1 1.1 0 0 0 0-1.8L5.2 1.7a1.1 1.1 0 0 0-1.7.9z" />
    </svg>
  )
}
