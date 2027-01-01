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
 * The view leads with one status sentence, whose button opens the largest file,
 * then the large files as bars against the line budget (components/code-health/
 * LargeFiles.tsx), then each bundle and the largest files over time. Known holes in the dependencies (vuln-watch, ADR 0038) live on the
 * Full-stack audit; this view links there in one line instead of repeating
 * them (console journeys 2026-10-27).
 */

import { NoAppState } from '../components/NoAppState'
import { useMemo, useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { PageLoadError } from '../components/PageLoadError'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import {
  Section,
  Btn,
  PageEmpty,
} from '../components/ui'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { shouldHideGuideWhenBannerActive, COMMON_HEALTHY_PRIORITIES } from '../lib/pagePostureHelpers'
import { usePageData } from '../lib/usePageData'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import {
  EMPTY_CODE_HEALTH_STATS,
  type CodeHealthStats,
} from '../components/code-health/CodeHealthStatsTypes'
import { bundleSizeSeries, largestFileSeries, sizeWords, type CodeHealthResponse, type CodeHealthSummary, type SizeSeries } from '../components/code-health/codeSizes'
import { LargeFiles, largestFirst } from '../components/code-health/LargeFiles'
import { BundleTrendChart, LocTrendChart } from '../components/code-health/SizeTrendCharts'
import { CodeHealthReadout } from '../components/code-health/CodeHealthReadout'
import { CodeHealthGuide } from '../components/code-health/CodeHealthGuide'
import type { KnownHolesView } from '../components/code-health/KnownHolesPane'
import { PageStatus, type PageStatusTone } from '../components/ui/page-status'
import { codeHealthErrorsHint, codeHealthNoDataHint, codeHealthWarningsHint } from '../lib/humanPageHints'
import { pluralizeWithCount, consoleDate } from '../lib/format'
import { changeWords, unknownKnownRows } from '../lib/unknownKnowns'
import { LINK_ACCENT } from '../lib/chipTone'
import { BarCell } from '../components/signal/BarCell'
import { StatusGlyph } from '../components/signal/StatusGlyph'
import { holesSplit, holesSplitWords } from '../components/recipe/dependencyHoles'

// ── Status sentence ──────────────────────────────────────────────────────────

/** Exported for tests; page modules are knip entries, so it carries no tag. One sentence on file and bundle size, worst first; its numbers are the ones drawn below it. */
export function codeSizeStatus(summary: CodeHealthSummary, bundles: readonly SizeSeries[] = []): { tone: PageStatusTone; sentence: string } {
  const { error_count: errors, warn_count: warnings, max_loc: maxLoc, latest_bundle_kb: kb } = summary
  const named = bundles.find((s) => s.points.at(-1)?.value === kb)?.label
  const bundle = kb != null ? ` ${named ? `The ${named.replace(/^[WM]/, (c) => c.toLowerCase())}` : 'Your latest bundle'} is ${sizeWords(kb)} gzipped.` : ''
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
    return { problem: true, text: `${pluralizeWithCount(open, 'package')} in your dependencies ${open === 1 ? 'has' : 'have'} known security holes${split ? ` (${split})` : ''}.`, link: 'Fix them on Front to back check' }
  }
  return {
    problem: false,
    text: view.lastRun ? 'No known security holes in your dependencies.' : 'Your dependencies have not been checked for known security holes yet.',
    link: 'Open Front to back check',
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

// ── Page ──────────────────────────────────────────────────────────────────────

export function CodeHealthPage() {
  const projectId = useActiveProjectId()
  const path = projectId ? `/v1/admin/code-health?project_id=${projectId}` : null

  const { data: codeHealth, loading, error, errorCode, reload } = usePageData<CodeHealthResponse>(path)
  const [openFile, setOpenFile] = useState<string | null>(null)
  // Links from elsewhere end in #god-files. React Router does not scroll to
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

  const bundleSeries = useMemo(() => bundleSizeSeries(codeHealth?.trends), [codeHealth])
  const locTrendSeries = useMemo(() => largestFileSeries(codeHealth?.trends), [codeHealth])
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
          title="App weight"
        />
        <div className="flex flex-1 items-center justify-center">
          <NoAppState purpose="see its weight" />
        </div>
      </div>
    )
  }

  const newestAt = codeHealth ? newestSizeAt(codeHealth) : null
  // Sizes were sent, but before the charts begin and without a file list: only their date is known.
  const onlyOldSizes = !hasSizeData && newestAt != null
  const largest = largestFirst(codeHealth?.godFiles ?? []).find((f) => f.severity !== 'info') ?? null
  const status = !codeHealth
    ? null
    : hasSizeData
      ? // The longest file of the list below: `max_loc` is the newest number, of whichever part of the code sent it last.
        withDataAge(codeSizeStatus({ ...codeHealth.summary, max_loc: largest?.line ?? codeHealth.summary.max_loc }, bundleSeries), newestAt)
      : newestAt
        ? { tone: 'warn' as const, sentence: `Your CI last sent sizes on ${consoleDate(newestAt)}. That is too long ago to show here. Run that CI step again to see them.` }
        : null
  const projectLabel = stats.projectName ?? 'this app'
  const openLargest = () => {
    if (!largest) return
    setOpenFile(largest.id)
    document.getElementById('god-files')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className={PAGE_CONTENT_STACK}>
      <PageHeaderBar
        title="App weight"
        helpTitle="About App weight"
        helpWhatIsIt="How big your files and your app bundle are, sent from your CI after each push to your main branch. Very large files are hard for you and for AI agents to change safely."
        helpHowToUse="Create an SDK ingest key under Manage apps, and add MUSHI_API_URL and MUSHI_INGEST_KEY to your CI secrets. In CI, build a JSON body of metrics and findings, then post it with the key to /v1/ingest/metrics; the docs show an example. Security holes in your dependencies are on Front to back check."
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
          <p className="text-sm text-fg-muted">Loading the numbers…</p>
        </div>
      )}

      {!loading && !error && codeHealth && !hasAnyData && !onlyOldSizes && (
        <PageEmpty
          title="No numbers yet"
          sentence={codeHealthNoDataHint(projectLabel)}
          action={
            <Btn kind="open" size="sm" variant="primary" to={`/projects?tab=list&project=${projectId}`}>
              Mint ingest key
            </Btn>
          }
          data-testid="code-size-first-step"
        />
      )}

      {status && (
        <PageStatus
          ariaLabel="App weight status"
          tone={status.tone}
          sentence={status.sentence}
          action={
            largest && openFile !== largest.id ? (
              <Btn kind="open" size="sm" variant="primary" onClick={openLargest}>
                Open the largest
              </Btn>
            ) : undefined
          }
          data-testid="code-size-status"
        />
      )}

      <div className="flex flex-wrap gap-x-6 gap-y-1 empty:hidden">
        {status && newestAt && (
          <p className="text-sm text-fg-secondary" data-testid="code-size-newest">
            Newest sizes from your CI: {consoleDate(newestAt, { time: true })}
          </p>
        )}
        <DependencyHolesLink projectId={projectId} problemsOnly={false} />
      </div>

      <div className="flex w-full min-w-0 flex-col gap-[var(--page-gap,1.5rem)] empty:hidden">
        {codeHealth && hasAnyData && (
          <>
            {hasSizeData && (
              <Section id="god-files" title="Large files" icon={null}>
                <LargeFiles files={codeHealth.godFiles} openId={openFile} onOpen={setOpenFile} />
              </Section>
            )}

            {bundleSeries.length > 0 && (
              <Section
                title="Bundle size over time"
                icon={null}
                action={
                  <span className="text-xs text-fg-secondary whitespace-nowrap">
                    gzipped · last 90 days
                  </span>
                }
              >
                <div className="grid gap-x-10 gap-y-6 xl:grid-cols-2">
                  {bundleSeries.map((s) => (
                    <div key={s.label} className="min-w-0">
                      <BundleTrendChart series={s} />
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {locTrendSeries.length > 0 && (
              <Section
                title="Largest file over time"
                icon={null}
                action={
                  <span className="text-xs text-fg-secondary whitespace-nowrap">
                    lines · last 90 days
                  </span>
                }
              >
                <div className="grid gap-x-10 gap-y-6 xl:grid-cols-2">
                  {locTrendSeries.map((s) => (
                    <div key={s.label} className="min-w-0">
                      <LocTrendChart series={s} />
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {/* Owner's review r7 Q10: the weekly unknown-knowns count, here and not only in the CI log. */}
            {livesWith.length > 0 && (
              <Section
                title="What the code lives with"
                icon={null}
                action={
                  <span className="text-xs text-fg-secondary whitespace-nowrap">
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
