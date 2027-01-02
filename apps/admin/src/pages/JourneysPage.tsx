/**
 * FILE: apps/admin/src/pages/JourneysPage.tsx
 * PURPOSE: /journeys — the Journey optimizer (ADR 0058). How people move
 *          through the app and what in the site map gets in their way:
 *          a flow map from real visits and a scan of the live site, with
 *          findings (dead ends, back-and-forth, pages people leave from,
 *          duplicates, orphan and deep pages), each with a suggestion and a
 *          prompt to paste into the coding agent.
 *
 * Data: GET /v1/admin/projects/:id/journeys?days=, POST …/journeys/scan
 *       (api/routes/journeys.ts, served by api-ext).
 *
 * 2026-12-25: the page starts with the worst problem and the one button to act on it, then the map; the
 * numbers stand under the map.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { CountVisitsLink, CountVisitsOffNotice } from '../components/CountVisitsOffNotice'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { JourneyCanvas } from '../components/journeys/JourneyCanvas'
import { MAP_MIN_MOVES, movesInMap } from '../components/journeys/journeyLayout'
import { RecordingCard, ScanBar } from '../components/journeys/JourneyControls'
import { InfoHint } from '../components/ui/fields'
import { StatusMark } from '../components/signal/StatusMark'
import { FindingsSection, FirstPagesSection, FlowsSection, WorstFinding } from '../components/journeys/JourneyFindings'
import { Btn, Callout, Card, PageColumns, PanelGroup, Section, SegmentedControl, Skeleton } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { useCountVisitsOff } from '../lib/countVisits'
import { useSetupStatus } from '../lib/useSetupStatus'
import { usePageData } from '../lib/usePageData'
import { docsUrl } from '../lib/docsUrl'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { JOURNEY_DAYS, journeyScoreStat, journeySdkState, journeyStartSteps, journeysPath, pageChangesNote, percent, worstFinding, type JourneyDays, type JourneysData } from '../lib/journeys'
import { OFF_ON_PURPOSE_HOW } from '../lib/signalHistory'
import { journeyVisitsDetail, VISIT_NAMES } from '../lib/numberNames'
import { LIVE_RUN_POLL_MS, tabVisible } from '../lib/useFocusRefresh'

const SCAN_POLL_MS = LIVE_RUN_POLL_MS
const SCORE_ACCENT = { ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', off: 'text-fg-secondary' } as const
/** Keep checking a scan this long after starting it, even if a refresh fails. */
const SCAN_WATCH_MS = 25 * 60_000

export function JourneysPage() {
  const projectId = useActiveProjectId()
  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-journeys">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="Where people get stuck"
        helpTitle="About Where people get stuck"
        helpWhatIsIt="A map of how people move through your app, built from real visits (the Mushi Mushi SDK) and a scan of your live site. It points out where people get stuck or leave, pages that say the same thing twice, pages nothing links to and pages buried too deep, and tells you what to change."
        helpUseCases={[
          'See the paths people really take from your start page',
          'Find dead ends and pages people leave from',
          'Find duplicate pages and pages nothing links to',
          'Hand each fix to your coding agent as a ready prompt',
        ]}
        helpHowToUse="Install the SDK to see where real people go: that map needs no key. Press Scan my site to also map pages nobody has visited yet (this one needs your own Firecrawl key). Pick a page on the map to see every way in and out, and its problems. Copy a prompt into Cursor, Claude Code, Lovable or Bolt, or copy them all at once."
        helpFlowPath="/journeys"
      />
      </div>
      {projectId ? <PanelGroup><JourneysBody key={projectId} projectId={projectId} /></PanelGroup> : <NoAppState purpose="see its journeys" />}
    </div>
  )
}

function JourneysBody({ projectId }: { projectId: string }) {
  const { canEditProject } = useEntitlements()
  const [days, setDays] = useState<JourneyDays>('30')
  const { data, loading, error, reload } = usePageData<JourneysData>(journeysPath(projectId, days), { deps: [days] })
  const [selected, setSelected] = useState<string | null>(null)
  // Whether the SDK is installed, and where it checks in from (shared /setup read).
  const setup = useSetupStatus(projectId)
  const sdk = journeySdkState(setup.data?.projects.find((p) => p.project_id === projectId)?.steps)
  const { visitsOff } = useCountVisitsOff(projectId)
  const scanRunning = data?.scan?.status === 'running'
  // When this tab started a scan: polling continues until a scan created
  // after that time has finished, so one failed refresh (which keeps the old
  // data, scan 'done') cannot stop it (seen on Solo Boss Cloud, 2026-11-13).
  const [watchingSince, setWatchingSince] = useState<number | null>(null)
  const ownScanDone =
    watchingSince != null && data?.scan != null && data.scan.status !== 'running' && Date.parse(data.scan.createdAt) >= watchingSince - 60_000
  const watching = watchingSince != null && !ownScanDone
  const onScanStarted = useCallback(() => {
    setWatchingSince(Date.now())
    reload()
  }, [reload])
  useEffect(() => {
    if (watchingSince == null) return
    const t = setTimeout(() => setWatchingSince(null), SCAN_WATCH_MS)
    return () => clearTimeout(t)
  }, [watchingSince])

  // While a scan runs, refresh until it lands.
  useEffect(() => {
    if (!scanRunning && !watching) return
    const t = setInterval(() => {
      if (tabVisible()) reload()
    }, SCAN_POLL_MS)
    return () => clearInterval(t)
  }, [scanRunning, watching, reload])

  if (loading && !data) return <JourneysSkeleton />
  if (error && !data) return <PageLoadError resource="journeys" error={error} onRetry={reload} />
  if (!data) return null

  const { map } = data
  const hasVisits = map.stats.sessions > 0
  /** Switched off, and no visits from before to show. */
  const notCounted = visitsOff && !hasVisits
  const hasScan = data.mapScan != null
  const hasAnything = map.nodes.length > 0
  const score = journeyScoreStat(map.score, map.findings.length, hasScan)
  const pagesNote = pageChangesNote(data, visitsOff)
  // The map leaves older visits out then; the number of visits still covers the whole period.
  const allVisits = pagesNote?.kind === 'counted' ? data.visits : null
  const movesMeasured = pagesNote?.kind !== 'missing'
  // Visits arrive, and none names a page: a phone app names its screens itself.
  const screensUnnamed = !visitsOff && !hasVisits && (data.visits ?? 0) > 0

  const worst = worstFinding(map.findings)
  const controls = !canEditProject ? <ReadOnlyLine /> : (
    <>
      <ScanBar data={data} projectId={projectId} onStarted={onScanStarted} fallbackUrl={sdk.origin} lead={!worst && !hasScan} />
      {!visitsOff && <RecordingCard data={data} projectId={projectId} onChanged={reload} />}
    </>
  )
  // The map draws people's ways only from enough page changes, and only while they arrive. Without
  // them a scanned site shows its own hierarchy, and an unscanned one shows where visits start.
  const moves = movesInMap(map)
  const flow = movesMeasured && moves >= MAP_MIN_MOVES
  const drawsMap = flow || hasScan
  const noMapNote = `${moves} page ${moves === 1 ? 'change' : 'changes'} recorded so far. The map of ways between pages draws from ${MAP_MIN_MOVES}.`
  const figures: Figure[] = [
    // Every visit with its first page: the app sessions Home and User activity count (review r8 #13: "21" beside 750 and 1.1k).
    {
      label: VISIT_NAMES.journeyVisits,
      value: notCounted ? '—' : (allVisits ?? map.stats.sessions).toLocaleString('en-US'),
      detail: allVisits != null ? `last ${data.days} days` : hasVisits ? journeyVisitsDetail({ drawn: map.stats.sessions, all: data.visits, days: data.days, sampled: map.stats.sampled }) : notCounted ? 'switched off' : screensUnnamed ? 'no screen named' : 'SDK not sending visits',
      hint: 'App sessions in the window, as Home and User activity count them, each with the first page it opened.',
    },
    ...(movesMeasured
      ? [
          { label: 'Pages per visit', value: notCounted ? '—' : String(map.stats.avgPagesPerSession ?? '—'), detail: notCounted ? 'switched off' : `${map.stats.pageViews.toLocaleString('en-US')} page views` },
          { label: 'Leave after one page', value: notCounted ? '—' : percent(map.stats.bounceRate), detail: notCounted ? 'switched off' : 'visits that saw one page' },
        ]
      : []),
    { label: 'Pages', value: String(map.stats.pages), detail: hasScan ? `${data.mapScan!.pageCount} scanned` : 'from visits only' },
    { label: 'Journey score', value: score.value, detail: score.detail, ink: SCORE_ACCENT[score.tone], hint: '100 means no problems found. Each problem lowers it: fix-first ones the most. It needs a site scan first.' },
  ]
  const period = <SegmentedControl<JourneyDays> size="sm" value={days} onChange={setDays} ariaLabel="Period" options={JOURNEY_DAYS.map((d) => ({ id: d, label: `${d} days` }))} />
  return (
    <>
      {visitsOff && <CountVisitsOffNotice projectId={projectId} hasOlder={hasVisits} />}
      {!hasAnything ? (
        <>
          {screensUnnamed && <ScreensUnnamed />}
          {/* grid-cols-1 + min-w-0 cards: at 390 the one-line hints sized the implicit column to their full width. */}
          <div className="grid min-w-0 grid-cols-1 items-start gap-[var(--page-gap,0.75rem)] lg:grid-cols-2">{controls}</div>
          {!visitsOff && !screensUnnamed && <GettingStarted hasVisits={hasVisits} hasScan={hasScan} sdkInstalled={sdk.installed} projectId={projectId} />}
        </>
      ) : (
        <>
          {pagesNote && (
            <Callout tone={pagesNote.kind === 'missing' ? 'warn' : 'info'} label={pagesNote.label} data-testid="journeys-pages-note">
              <p className="max-w-prose text-sm">
                {pagesNote.sentence} {pagesNote.hint && <InfoHint content={pagesNote.hint} />}
              </p>
            </Callout>
          )}
          {screensUnnamed ? <ScreensUnnamed /> : !hasVisits && !visitsOff && (
            <Callout tone="info" label="Map from the site scan only">
              {sdk.installed ? (
                <>
                  Without visits the map shows your links, not what people do. Your SDK is installed: turn on session tracking (trackSessions: true) to see real paths, dead ends and pages people leave from. {OFF_ON_PURPOSE_HOW} <CountVisitsLink projectId={projectId} />
                </>
              ) : (
                <>
                  Without visits the map shows your links, not what people do. Install the SDK with session tracking on to see real paths, dead ends and pages people leave from.{' '}
                  <Link className="text-link underline" to="/connect">Set up the SDK</Link>
                </>
              )}
            </Callout>
          )}
          {worst && <WorstFinding finding={worst} onShow={drawsMap ? () => setSelected(worst.pages[0] ?? null) : undefined} />}
          {drawsMap && (
            <Section title={flow ? 'Flow map' : 'Site map from the scan'} action={hasVisits ? period : undefined}>
              <JourneyCanvas map={map} mode={flow ? 'flow' : 'sitemap'} hasScan={hasScan} findings={map.findings} selected={selected} onSelect={setSelected} counted={!notCounted} />
            </Section>
          )}
          {drawsMap && <Figures items={figures} />}
          <PageColumns
            asideLabel="Journeys: paths, scan and recording"
            aside={
              <>
                {flow && <FlowsSection flows={map.flows} totalSessions={map.stats.sessions} />}
                {controls}
              </>
            }
          >
            {!flow && hasVisits && <FirstPagesSection map={map} action={drawsMap ? undefined : period} note={noMapNote} />}
            <FindingsSection findings={map.findings} worstId={worst?.id ?? null} selected={selected} appUrl={data.liveUrl} hasScan={hasScan} movesMeasured={movesMeasured} counted={!notCounted} />
          </PageColumns>
          {!drawsMap && <Figures items={figures} />}
        </>
      )}
    </>
  )
}

interface Figure {
  label: string
  value: string | number
  detail: string
  hint?: string
  ink?: string
}

/** The page's numbers in one row, split by hairlines; on a phone two to a line, an odd count with the visits on a line of their own. */
function Figures({ items }: { items: Figure[] }) {
  return (
    <dl
      className={`layout-nested grid grid-cols-2 gap-x-4 gap-y-4 pt-1 sm:gap-x-0 sm:divide-x sm:divide-rule-subtle ${items.length > 3 ? 'sm:grid-cols-5' : 'sm:grid-cols-3'}`}
      aria-label="Journey numbers"
      data-testid="journeys-figures"
    >
      {items.map((f) => (
        <div key={f.label} className={`flex min-w-0 flex-col gap-1 sm:px-4 sm:first:pl-0 ${items.length % 2 ? 'max-sm:first:col-span-2' : ''}`}>
          <dt className="flex items-center gap-1 text-sm text-fg-secondary">
            <span className="min-w-0">{f.label}</span>
            {f.hint ? <InfoHint content={f.hint} /> : null}
          </dt>
          <dd className={`m-0 text-lg leading-none font-semibold tabular-nums ${f.ink ?? 'text-fg'}`}>{f.value}</dd>
          <dd className="m-0 text-sm text-fg-secondary">{f.detail}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Visits without a page: a React Native app has to say which screen is open. */
function ScreensUnnamed() {
  return (
    <Callout tone="info" label="Ways between screens: not measured" data-testid="journeys-screens-unnamed">
      <p className="max-w-prose text-sm">
        This app does not say which screen is open. Next step: call <code className="font-mono">setScreen()</code> on every screen change.{' '}
        <a className="text-link underline" href={docsUrl('/sdks/react-native#wiring-screen-tracking')} target="_blank" rel="noopener noreferrer">
          How to wire it
        </a>
      </p>
    </Callout>
  )
}

/**
 * One plain card (round-2 review): the editorial EmptyState drew a dashed box
 * with a monospace "/"-slash list, and told an app whose SDK was installed to
 * install it.
 */
function GettingStarted({ hasVisits, hasScan, sdkInstalled, projectId }: { hasVisits: boolean; hasScan: boolean; sdkInstalled: boolean; projectId: string }) {
  return (
    <Card className="min-w-0 p-4" data-testid="journeys-getting-started">
      <h2 className="section-title">No journeys to show yet</h2>
      <p className="mt-1 text-sm text-fg-secondary">The map needs real visits, a site scan, or both.</p>
      <ul className="mt-3 max-w-reading divide-y divide-rule-subtle border-y border-rule-subtle">
        {journeyStartSteps({ hasScan, hasVisits, sdkInstalled }).map((step) => (
          <li key={step.id} className="flex min-w-0 items-start gap-2.5 py-3">
            <StatusMark status={step.done ? 'passed' : 'idle'} className="mt-1 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-fg-secondary">
              <h3 className="text-base font-semibold text-fg">{step.title}</h3>
              {step.how ? <p>{step.how}</p> : null}
              {step.id === 'visits' && !step.done ? (
                sdkInstalled ? (
                  <p>
                    {OFF_ON_PURPOSE_HOW} <CountVisitsLink projectId={projectId} />
                  </p>
                ) : (
                  <Btn kind="open" variant="ghost" size="sm" className="mt-1 self-start" to="/connect">
                    Set up the SDK
                  </Btn>
                )
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function JourneysSkeleton() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading journeys">
      <Skeleton className="h-20 w-full" />
      <div className="grid grid-cols-2 gap-[var(--page-gap,0.5rem)] lg:grid-cols-5">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-16" />
        ))}
      </div>
      <Skeleton className="h-80 w-full" />
    </div>
  )
}
