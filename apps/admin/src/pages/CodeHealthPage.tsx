/**
 * CodeHealthPage — Bundle-size trends + god-file / refactor findings.
 *
 * Mirrors FullStackAuditPage structure: same PageHeader / Card / Badge /
 * Section primitives, same apiFetch + useActiveProjectId wiring, same
 * severity-badge vocabulary.
 *
 * Data is pushed from the host repo's CI (yen-yen bundle-budget.yml) via
 * POST /v1/ingest/metrics. This page only reads; it never triggers a scan.
 *
 * Sections:
 *  1. Summary scorecard — error/warn count, max LOC, latest bundle KB
 *  2. Bundle-size trends — bar sparkline per bundle.* metric
 *  3. God-file findings — list of files over the LOC budget
 *
 * The view leads with one status sentence and a bar chart of the oversized
 * files. Known holes in the dependencies (vuln-watch, ADR 0038) live on the
 * Full-stack audit; this view links there in one line instead of repeating
 * them (console journeys 2026-10-27).
 */

import { NoAppState } from '../components/NoAppState'
import { useMemo, useCallback, useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { PageLoadError } from '../components/PageLoadError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import {
  FindingSeverityBadge,
  Section,
  Btn,
} from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers'
import { usePageData } from '../lib/usePageData'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { BarSparkline } from '../components/charts'
import { formatChartDayLabel } from '../components/charts/chartAxis'
import {
  EMPTY_CODE_HEALTH_STATS,
  type CodeHealthStats,
} from '../components/code-health/CodeHealthStatsTypes'
import { CodeHealthReadout } from '../components/code-health/CodeHealthReadout'
import { CodeHealthGuide } from '../components/code-health/CodeHealthGuide'
import { OversizedFilesChart } from '../components/code-health/OversizedFilesChart'
import type { KnownHolesView } from '../components/code-health/KnownHolesCard'
import { PageStatus, type PageStatusMetrics, type PageStatusTone } from '../components/ui/page-status'
import { PageFirstStep } from '../components/ui/page-first-step'
import { codeHealthErrorsHint, codeHealthNoDataHint, codeHealthWarningsHint } from '../lib/humanPageHints'
import { pluralizeWithCount, consoleDate } from '../lib/format'
import { changeWords, unknownKnownRows } from '../lib/unknownKnowns'
import { LINK_ACCENT } from '../lib/chipTone'
import { BarCell } from '../components/signal/BarCell'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { holesSplit, holesSplitWords } from '../components/recipe/dependencyHoles'

// ── Types (mirrors code-health.ts response shapes) ────────────────────────────

interface TrendPoint {
  ts: string
  value: number
  dimension: string | null
}

interface BundleTrends {
  mobile: Record<string, TrendPoint[]>
  web: TrendPoint[]
  godFileCounts: Record<string, TrendPoint[]>
  maxFileLoc: Record<string, TrendPoint[]>
  /** Absent from servers older than 2026-12-12. */
  unknownKnowns?: Record<string, TrendPoint[]>
}

interface GodFileFinding {
  id: string
  rule_id: string
  severity: 'error' | 'warn' | 'info'
  file_path: string | null
  line: number | null
  message: string
  suggested_fix: Record<string, string | number | boolean | null> | null
}

interface CodeHealthSummary {
  error_count: number
  warn_count: number
  max_loc: number | null
  latest_bundle_kb: number | null
}

interface CodeHealthResponse {
  trends: BundleTrends
  godFiles: GodFileFinding[]
  latestRunAt: string | null
  latestRunStatus: string | null
  /** The newest size, also when it is older than the charts reach. Absent from older servers. */
  latestSizeAt?: string | null
  summary: CodeHealthSummary
}

// ── Direction-of-travel arrow + tone ─────────────────────────────────────────

function TrendArrow({ delta, higherIsBad }: { delta: number; higherIsBad: boolean }) {
  const bad = higherIsBad ? delta > 0 : delta < 0
  const neutral = delta === 0
  if (neutral) return <span className="text-fg-faint text-sm">→</span>
  return (
    <span
      className={`text-sm font-bold ${bad ? 'text-danger' : 'text-ok'}`}
      aria-label={delta > 0 ? 'increased' : 'decreased'}
    >
      {delta > 0 ? '↑' : '↓'}
    </span>
  )
}

// ── Status sentence ──────────────────────────────────────────────────────────

/** Exported for tests; page modules are knip entries, so it carries no tag. One sentence on file and bundle size, worst first. */
export function codeSizeStatus(summary: CodeHealthSummary): { tone: PageStatusTone; sentence: string } {
  const { error_count: errors, warn_count: warnings, max_loc: maxLoc, latest_bundle_kb: kb } = summary
  const bundle = kb != null ? ` Your latest bundle is ${kb.toFixed(1)} KB gzipped.` : ''
  if (errors > 0) {
    const largest = maxLoc != null ? ` The largest has ${maxLoc.toLocaleString()} lines.` : ''
    return { tone: 'danger', sentence: `${codeHealthErrorsHint(errors)}${largest}${bundle}` }
  }
  if (warnings > 0) return { tone: 'warn', sentence: `${codeHealthWarningsHint(warnings)}${bundle}` }
  return { tone: 'ok', sentence: `Every file is under the 2,000-line budget.${bundle}` }
}

/** When your CI last sent file or bundle sizes: the newest run or point, or null. The weekly lives-with counts are not sizes. */
export function newestSizeAt(data: Pick<CodeHealthResponse, 'latestRunAt' | 'latestSizeAt' | 'trends'>): string | null {
  const { web, mobile, godFileCounts, maxFileLoc } = data.trends
  const points = [web, ...Object.values(mobile), ...Object.values(godFileCounts), ...Object.values(maxFileLoc)].flat()
  const times = [data.latestRunAt, data.latestSizeAt, ...points.map((p) => p.ts)].filter((t): t is string => Boolean(t) && !Number.isNaN(Date.parse(t!)))
  return times.length > 0 ? times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null
}

const OLD_SIZES_DAYS = 30

/** Exported for tests. Sizes older than 30 days say so first, and never look all clear. */
export function withDataAge(
  status: ReturnType<typeof codeSizeStatus>,
  newestAt: string | null,
  now: Date = new Date(),
): ReturnType<typeof codeSizeStatus> {
  if (!newestAt || now.getTime() - Date.parse(newestAt) <= OLD_SIZES_DAYS * 86_400_000) return status
  return {
    tone: status.tone === 'ok' ? 'warn' : status.tone,
    sentence: `These sizes are from ${consoleDate(newestAt, { now })}, more than ${OLD_SIZES_DAYS} days ago. Your CI has sent nothing newer. At that time: ${status.sentence}`,
  }
}

/**
 * Exported for tests. The dependency-holes line: a problem (red, first on the page) when packages
 * have open holes, otherwise a plain line. "3 packages … have known security holes" sat grey in
 * the middle of the page, under an empty state (2026-11-18).
 */
export function dependencyHolesLine(view: Pick<KnownHolesView, 'available' | 'groups' | 'lastRun'> | null | undefined): { problem: boolean; text: string; link: string } | null {
  if (!view?.available) return null
  const openGroups = view.groups.filter((g) => g.status === 'open')
  const open = openGroups.length
  if (open > 0) {
    // Which of them ship, as App blueprint's tile counts them (review r8 #7: "1" there, "4" here).
    const split = holesSplitWords(holesSplit(openGroups))
    return { problem: true, text: `${pluralizeWithCount(open, 'package')} in your dependencies ${open === 1 ? 'has' : 'have'} known security holes${split ? ` (${split})` : ''}.`, link: 'Fix them on Full-stack audit' }
  }
  return {
    problem: false,
    text: view.lastRun ? 'No known security holes in your dependencies.' : 'Your dependencies have not been checked for known security holes yet.',
    link: 'Open Full-stack audit',
  }
}

/** One line to the audit, where the holes are listed and managed. */
function DependencyHolesLink({ projectId, problemsOnly }: { projectId: string; problemsOnly: boolean }) {
  const { data } = usePageData<KnownHolesView>(`/v1/admin/projects/${projectId}/vulnerabilities`)
  const line = dependencyHolesLine(data)
  if (!line || line.problem !== problemsOnly) return null
  if (line.problem) {
    return (
      // The mark stays on the sentence's first line: at 390 it sat alone above it (round 3).
      <p data-tone="danger" className="notice flex items-start gap-2 text-sm font-medium text-fg" data-testid="code-size-holes-link" data-problem="true">
        <StatusGlyph tone="danger" label="Problem" className="mt-0.5 shrink-0" />
        <span className="min-w-0">
          {line.text}{' '}
          <Link to="/fullstack-audit#dependency-holes" className={LINK_ACCENT}>
            {line.link} →
          </Link>
        </span>
      </p>
    )
  }
  return (
    <p className="text-sm text-fg-secondary" data-testid="code-size-holes-link">
      {line.text}{' '}
      <Link to="/fullstack-audit#dependency-holes" className={LINK_ACCENT}>
        {line.link} →
      </Link>
    </p>
  )
}

// ── Bundle trend chart ────────────────────────────────────────────────────────

interface BundleSeries {
  label: string
  points: TrendPoint[]
  accent: string
}

function LocTrendChart({ series }: { series: BundleSeries }) {
  const values = series.points.map((p) => p.value)
  const timestamps = series.points.map((p) => p.ts)
  const xLabels = timestamps.map((ts) =>
    formatChartDayLabel(ts.slice(0, 10)),
  )

  if (values.length === 0) return null

  const latestVal = values[values.length - 1] ?? 0
  const prevVal = values.length > 1 ? (values[values.length - 2] ?? 0) : null
  const delta = prevVal != null ? latestVal - prevVal : null
  const budget = 2000
  const overBudget = latestVal >= budget

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="text-xs text-fg-secondary font-semibold">{series.label}</p>
        <span
          className={`text-lg font-semibold tabular-nums ${overBudget ? 'text-danger' : 'text-fg'}`}
        >
          {Math.round(latestVal).toLocaleString()} lines
        </span>
        {delta != null && <TrendArrow delta={delta} higherIsBad />}
        {delta != null && (
          <span className={`text-xs tabular-nums ${delta > 0 ? 'text-danger' : delta < 0 ? 'text-ok' : 'text-fg-muted'}`}>
            {delta > 0 ? `+${Math.round(delta).toLocaleString()}` : Math.round(delta).toLocaleString()} since the last push
          </span>
        )}
        <span className={`text-xs ${overBudget ? 'text-danger font-medium' : 'text-fg-secondary'}`}>
          {overBudget ? 'over' : 'within'} the budget of {budget.toLocaleString()}
        </span>
      </div>
      <BarSparkline
        values={values}
        timestamps={timestamps}
        xLabels={xLabels}
        barTitles={xLabels.map((l, i) => `${l}: ${Math.round(values[i] ?? 0).toLocaleString()} lines`)}
        height={72}
        accent={series.accent}
        scaleToData
        showAxes
        yAxisCaption="lines"
        ariaLabel={`${series.label}, lines over time`}
      />
    </div>
  )
}

/** Bundle budget targets in gzip KB. Higher = worse, lower = better. */
const BUNDLE_TARGETS: Record<string, number> = {
  'Web bundle': 300,
  default: 500,
}

function BundleTrendChart({ series }: { series: BundleSeries }) {
  const values = series.points.map((p) => p.value)
  const timestamps = series.points.map((p) => p.ts)
  const xLabels = timestamps.map((ts) =>
    formatChartDayLabel(ts.slice(0, 10)),
  )

  if (values.length === 0) return null

  const latestVal = values[values.length - 1] ?? 0
  const prevVal = values.length > 1 ? (values[values.length - 2] ?? 0) : null
  const delta = prevVal != null ? latestVal - prevVal : null
  const target = BUNDLE_TARGETS[series.label] ?? BUNDLE_TARGETS.default
  const overTarget = latestVal > target
  const pctVsTarget = target > 0 ? ((latestVal / target - 1) * 100) : 0

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="text-xs text-fg-secondary font-semibold">{series.label}</p>
        <span className={`text-lg font-semibold tabular-nums ${overTarget ? 'text-warn' : 'text-brand'}`}>
          {latestVal.toFixed(1)} KB
        </span>
        {delta != null && <TrendArrow delta={delta} higherIsBad />}
        {delta != null && (
          <span className={`text-xs tabular-nums ${delta > 0 ? 'text-warn' : delta < 0 ? 'text-ok' : 'text-fg-muted'}`}>
            {delta > 0 ? '+' : ''}{delta.toFixed(1)} KB since the last push
          </span>
        )}
        <span className={`text-xs ${overTarget ? 'text-warn font-medium' : 'text-fg-secondary'}`}>
          {overTarget ? `${pctVsTarget.toFixed(0)}% over` : 'within'} the target of {target} KB
        </span>
      </div>
      <BarSparkline
        values={values}
        timestamps={timestamps}
        xLabels={xLabels}
        barTitles={xLabels.map((l, i) => `${l}: ${(values[i] ?? 0).toFixed(1)} KB`)}
        height={72}
        accent={series.accent}
        scaleToData
        showAxes
        yAxisCaption="gzip KB"
        ariaLabel={`${series.label} bundle size trend`}
      />
    </div>
  )
}

// ── God-file findings list ────────────────────────────────────────────────────

function GodFileList({ findings }: { findings: GodFileFinding[] }) {
  const sorted = useMemo(
    () =>
      [...findings].sort((a, b) => {
        const sev = (s: GodFileFinding['severity']) =>
          s === 'error' ? 0 : s === 'warn' ? 1 : 2
        const d = sev(a.severity) - sev(b.severity)
        if (d !== 0) return d
        return (b.line ?? 0) - (a.line ?? 0)
      }),
    [findings],
  )

  if (findings.length === 0) {
    return <p className="text-sm text-fg-secondary">No file is over its budget in the latest push.</p>
  }

  return (
    <ul className="divide-y divide-rule-subtle">
      {sorted.map((f) => (
        <li key={f.id} className="space-y-0.5 py-2 text-sm">
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-all font-medium text-fg">{f.file_path ?? f.rule_id}</span>
            <FindingSeverityBadge severity={f.severity} />
          </div>
          <p className="text-fg-secondary">
            {f.message}
            {f.suggested_fix?.hint != null ? <span className="block text-fg">{String(f.suggested_fix.hint)}</span> : null}
          </p>
        </li>
      ))}
    </ul>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export function CodeHealthPage() {
  const projectId = useActiveProjectId()
  const path = projectId ? `/v1/admin/code-health?project_id=${projectId}` : null

  const { data: codeHealth, loading, error, errorCode, reload } = usePageData<CodeHealthResponse>(path)
  // The status banner links to #god-files. React Router does not scroll to
  // hashes, so do it once the section exists (location.key re-runs it when
  // the link is clicked while already on this page).
  const location = useLocation()
  const godFilesReady = Boolean(codeHealth)
  useEffect(() => {
    if (location.hash !== '#god-files' || !godFilesReady) return
    document.getElementById('god-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [location.hash, location.key, godFilesReady])
  const {
    data: statsData,
    reload: reloadStats,
    isValidating: statsValidating,
    lastFetchedAt: statsFetchedAt,
  } = usePageData<CodeHealthStats>('/v1/admin/code-health/stats')
  const stats = statsData ?? EMPTY_CODE_HEALTH_STATS

  const handleReload = useCallback(() => {
    reload()
    reloadStats()
  }, [reload, reloadStats])

  // Compile all bundle series for the trend chart section.
  const bundleSeries = useMemo<BundleSeries[]>(() => {
    if (!codeHealth?.trends) return []
    const series: BundleSeries[] = []

    if (codeHealth.trends.web.length > 0) {
      series.push({ label: 'Web bundle', points: codeHealth.trends.web, accent: 'bg-brand' })
    }

    const MOBILE_LABELS: Record<string, string> = { combined: 'Mobile bundle', ios: 'iOS bundle', android: 'Android bundle' }
    const MOBILE_ACCENTS: Record<string, string> = {
      combined: 'bg-accent',
      ios: 'bg-info',
      android: 'bg-ok',
    }
    for (const [dim, points] of Object.entries(codeHealth.trends.mobile)) {
      series.push({
        label: MOBILE_LABELS[dim] ?? `Mobile, ${dim}`,
        points,
        accent: MOBILE_ACCENTS[dim] ?? 'bg-brand/70',
      })
    }
    return series
  }, [codeHealth])

  const locTrendSeries = useMemo<BundleSeries[]>(() => {
    if (!codeHealth?.trends) return []
    const series: BundleSeries[] = []
    for (const [dim, points] of Object.entries(codeHealth.trends.maxFileLoc)) {
      if (points.length > 0) {
        series.push({
          label: `Largest file in ${dim}`,
          points,
          accent: 'bg-warn',
        })
      }
    }
    return series
  }, [codeHealth])

  const livesWith = useMemo(() => unknownKnownRows(codeHealth?.trends?.unknownKnowns), [codeHealth])

  // File and bundle sizes from a CI push. The weekly lives-with counts alone are not size data:
  // with only those, the page says nothing about files being within budget.
  const hasSizeData = Boolean(
    codeHealth &&
      (codeHealth.latestRunAt ||
        codeHealth.godFiles.length > 0 ||
        bundleSeries.length > 0 ||
        locTrendSeries.length > 0 ||
        codeHealth.summary.latest_bundle_kb != null),
  )
  const hasAnyData = hasSizeData || livesWith.length > 0


  if (!projectId) {
    return (
      <div className="flex flex-1 flex-col">
        <PageHeaderBar
          title="Code size"
        />
        <div className="flex flex-1 items-center justify-center">
          <NoAppState purpose="see its code size" />
        </div>
      </div>
    )
  }

  const newestAt = codeHealth ? newestSizeAt(codeHealth) : null
  // Sizes were sent, but before the charts begin and without a file list: only their date is known.
  const onlyOldSizes = !hasSizeData && newestAt != null
  const status = !codeHealth
    ? null
    : hasSizeData
      ? withDataAge(codeSizeStatus(codeHealth.summary), newestAt)
      : newestAt
        ? { tone: 'warn' as const, sentence: `Your CI last sent sizes on ${consoleDate(newestAt)}. That is too long ago to show here. Run that CI step again to see them.` }
        : null
  const oversized = (codeHealth?.godFiles ?? [])
    .filter((f) => f.line != null && f.severity !== 'info')
    .map((f) => ({ id: f.id, path: f.file_path ?? f.rule_id, lines: f.line as number }))
  const projectLabel = stats.projectName ?? 'this app'
  const errorCount = codeHealth?.summary.error_count ?? 0
  const warnCount = codeHealth?.summary.warn_count ?? 0
  const bundleKb = codeHealth?.summary.latest_bundle_kb ?? null
  const fileMetrics = [
    { label: 'Files over budget', value: errorCount, tone: errorCount > 0 ? 'danger' : 'neutral' },
    { label: 'Close to budget', value: warnCount, tone: warnCount > 0 ? 'warn' : 'neutral' },
  ] as const
  const statusMetrics: PageStatusMetrics = onlyOldSizes
    ? []
    : bundleKb != null ? [...fileMetrics, { label: 'Bundle (gzip)', value: `${bundleKb.toFixed(1)} KB` }] : fileMetrics

  return (
    <div className={PAGE_CONTENT_STACK}>
      <PageHeaderBar
        title="Code size"
        helpTitle="About code size"
        helpWhatIsIt="How big your files and your app bundle are, sent from your CI after each push to your main branch. Very large files are hard for you and for AI agents to change safely."
        helpHowToUse="Mint an SDK ingest key under Projects, and add MUSHI_API_URL and MUSHI_INGEST_KEY to your CI secrets. In CI, build a JSON body of metrics and findings, then post it with the key to /v1/ingest/metrics; the docs show an example. Security holes in your dependencies are on Full-stack audit."
        helpFlowPath="/code-health"
      >
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={handleReload}>
          Refresh
        </Btn>
      </PageHeaderBar>

      {error && <PageLoadError error={error} code={errorCode} resource="code-size data" onRetry={reload} />}

      {/* Problems first: open dependency holes lead the page, above the empty state. */}
      <DependencyHolesLink projectId={projectId} problemsOnly />

      {loading && !codeHealth && (
        <div className="flex items-center justify-center py-12">
          <p className="text-sm text-fg-muted">Loading code size…</p>
        </div>
      )}

      {!loading && !error && codeHealth && !hasAnyData && !onlyOldSizes && (
        <PageFirstStep
          title="No code size data yet"
          sentence={codeHealthNoDataHint(projectLabel)}
          action={{ label: 'Mint ingest key', to: `/projects?tab=list&project=${projectId}` }}
          data-testid="code-size-first-step"
        />
      )}

      {status && (
        <PageStatus
          ariaLabel="Code size status"
          tone={status.tone}
          sentence={status.sentence}
          freshness={{ at: statsFetchedAt, isValidating: statsValidating }}
          metrics={statusMetrics}
          action={
            oversized.length > 0 ? (
              <Btn kind="open" size="sm" variant="primary" to={`${location.pathname}${location.search}#god-files`}>
                Review oversized files
              </Btn>
            ) : undefined
          }
          data-testid="code-size-status"
        />
      )}

      {status && newestAt && (
        <p className="text-sm text-fg-secondary" data-testid="code-size-newest">
          Newest sizes from your CI: {consoleDate(newestAt, { time: true })}
        </p>
      )}

      <DependencyHolesLink projectId={projectId} problemsOnly={false} />

      <div className="flex w-full min-w-0 flex-col gap-[var(--page-gap,1.5rem)] empty:hidden">
        {codeHealth && hasAnyData && (
          <>
            {oversized.length > 0 && (
              <Section
                title="Oversized files"
                action={
                  codeHealth.latestRunAt ? (
                    <span className="text-2xs text-fg-faint whitespace-nowrap">
                      From push on {consoleDate(codeHealth.latestRunAt, { time: true })}
                    </span>
                  ) : undefined
                }
              >
                <OversizedFilesChart files={oversized} />
              </Section>
            )}

            {bundleSeries.length > 0 && (
              <Section
                title="Bundle size over time"
                action={
                  <span className="text-2xs text-fg-faint whitespace-nowrap">
                    gzipped KB · last 90 days
                  </span>
                }
              >
                <div className="divide-y divide-edge-subtle/50">
                  {bundleSeries.map((s) => (
                    <div key={s.label} className="px-1 py-4 first:pt-2">
                      <BundleTrendChart series={s} />
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {locTrendSeries.length > 0 && (
              <Section
                title="Largest file over time"
                action={
                  <span className="text-2xs text-fg-faint whitespace-nowrap">
                    lines · last 90 days
                  </span>
                }
              >
                <div className="divide-y divide-edge-subtle/50">
                  {locTrendSeries.map((s) => (
                    <div key={s.label} className="px-1 py-4 first:pt-2">
                      <LocTrendChart series={s} />
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {hasSizeData && (
              <div id="god-files" className="scroll-mt-4">
                <Section title="How to split each file">
                  <GodFileList findings={codeHealth.godFiles} />
                </Section>
              </div>
            )}

            {/* Owner's review r7 Q10: the weekly unknown-knowns count, here and not only in the CI log. */}
            {livesWith.length > 0 && (
              <Section
                title="What the code lives with"
                action={
                  <span className="text-2xs text-fg-faint whitespace-nowrap">
                    weekly · {consoleDate(livesWith[0]!.at)}
                  </span>
                }
              >
                <ul className="divide-y divide-rule-subtle text-sm" data-testid="code-lives-with">
                  {livesWith.map((row) => (
                    <li key={row.kind} className="flex items-center gap-3 py-2">
                      <span className="min-w-0 flex-1 text-fg-secondary">{row.label}</span>{' '}
                      <BarCell value={row.value} max={Math.max(...livesWith.map((r) => r.value))} tone="neutral" text={<span className="text-sm">{row.value.toLocaleString('en-US')}</span>} widthClass="w-40 max-sm:w-16" />{' '}
                      <span className="w-20 text-right text-2xs tabular-nums text-fg-muted">
                        {changeWords(row.change) ?? 'first count'}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </>
        )}
      </div>

      <PagePosture
        slots={[
          {
            priority: POSTURE_PRIORITY.guide,
            show: !shouldHideGuideWhenBannerActive(false, COMMON_HEALTHY_PRIORITIES, stats.topPriority),
            children: <CodeHealthGuide topPriority={stats.topPriority} stats={stats} />,
          },
          {
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            children: (
              <CodeHealthReadout stats={stats} fetchedAt={statsFetchedAt} validating={statsValidating} />
            ),
          },
        ]}
      />
    </div>
  )
}
