// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/ScreensPage.tsx
 * PURPOSE: Screens (/screens): one place to see every screen of an app and
 *          what Claude thinks of it. Built from the user's side (owner
 *          2026-11-30): the page answers, in order, "how do I add my
 *          screens?", "what do they look like?", "what is wrong?", "did my
 *          fix help?", with one main button for the next step.
 *
 *          Overview (default): the latest check's numbers, the screens laid
 *          out by section, a screen opened beside its review, download all.
 *          Every number comes from the server (ADR 0067 corrections,
 *          2026-11-30): duplicate screens set aside, a typical score (the
 *          median) and three bands, "serious" = high impact seen on the
 *          screen, causes in the order to fix them, and a comparison only
 *          with a like-for-like earlier check.
 *          Checks: every past check, to open one or compare.
 *          Add screens: drop a folder; the capture commands for a phone app.
 *
 *          Owner's re-check 2026-12-01: each finding takes a verdict
 *          (Confirm, Not a problem, Make it a bug), kept across checks, with
 *          an accuracy figure beside the typical score; a smaller check says
 *          so beside its score; a finished check waits for "Open" instead of
 *          swapping under the reader. Every screen and finding has an
 *          address: ?check=<id>&screen=<path>&finding=<cause key> (the older
 *          ?run=<id> still opens a check).
 *
 *          Owner 2026-12-04 ("why are all the screens still so low score?"):
 *          the only check was 12 days old with 48 fixes merged since, its age
 *          a muted line under the scores. Now an out-of-date check (3 days
 *          old, or one of its own problems fixed since) leads the page with
 *          "Check again" as its one main button, and its numbers say they are
 *          from before; a check
 *          taken where the app no longer runs says where it runs now, with a
 *          one-click "Check <there>"; a finding whose bug's fix shipped is
 *          "Fixed in PR #N" and not counted.
 *
 *          2026-12-23 (ADR 0153): the page fills the window, like Bugs and Fixes. The list side holds the
 *          numbers, the problems and the map; the problem or the screen in hand is read beside it. "This
 *          check" (what it covered, how it compares, the download) is the line at the list's foot. Where
 *          one pane fits, a screen's review opens above the map.
 *
 * Data: GET /v1/admin/projects/:pid/ux-scorecard?shots=1[&run=<id>] (the UX
 *       scorecard, ADR 0067/0073, plus a signed picture per screen).
 */

import { NoAppState } from '../components/NoAppState'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { Btn, Callout, Loading, SegmentedControl } from '../components/ui'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ScreensSetupDrawer } from '../components/screens/ScreensSetupDrawer'
import type { SiteRetry } from '../components/screens/ScreensSiteCheck'
import type { CaptureRetry } from '../components/screens/ScreensAutoCapture'
import { causeGroups, ScreensCauseRows, ScreensCauses } from '../components/screens/ScreensCauses'
import { ScreensCausePane } from '../components/screens/ScreensCausePane'
import { ScreensNumbers } from '../components/screens/ScreensNumbers'
import { ScreensRunningCheck } from '../components/screens/ScreensRunningCheck'
import { ScreensScoreAnyway, ScreensScoreTheRest } from '../components/screens/ScreensScoreTheRest'
import { ScreensStatusLine, statusLead } from '../components/screens/ScreensStatusLine'
import { failedNewestRun, failedRetryKind, ScreensFailedCheck, siteRetryViewport } from '../components/screens/ScreensFailedCheck'
import { labelOf, ScreenReview, ScreensMap } from '../components/screens/ScreensMap'
import { mapScreens, type ScreensData } from '../components/screens/mapScreens'
import { PastChecks } from '../components/screens/PastChecks'
import { ThisCheck } from '../components/screens/ThisCheck'
import { useHashPictures } from '../components/screens/useHashPictures'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { PANE_FROM_REM, TOP_LINE_CLASS } from '../lib/pageLayout'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { downloadScreensZip, lastAttemptFor } from '../lib/screens'
import { checkAgain, isUploadedCheck, launchOnly, stoppedEarly } from '../lib/screensProvenance'
import {
  accuracyLabel,
  causeCounted,
  causeFixedSince,
  causeIsSerious,
  compareSummary,
  downloadAllLabel,
  manyScreenCauses,
  pagesKnownLine,
  runTypical,
  screenProblems,
  screensDate,
  smallerThanLast,
  newerPartialCheck,
  type UxScorecardCause,
} from '../lib/uxScorecard'
import { HelpNote } from '../components/ui/HelpNote'

type View = 'overview' | 'checks' | 'add'
const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'checks', label: 'Past checks' },
  { id: 'add', label: 'Add screens' },
]

type ProjectsList = { projects?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>

/** The project's name from GET /v1/admin/projects (either envelope shape). */
function projectName(data: ProjectsList | null | undefined, id: string): string | null {
  const list = Array.isArray(data) ? data : (data?.projects ?? [])
  return list.find((p) => p.id === id)?.name?.trim() || null
}

export function ScreensPage() {
  const projectId = useActiveProjectId()
  if (!projectId) {
    return (
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
        <div className={TOP_LINE_CLASS.panes}>
          <PageHeaderBar title="Screen scores" strip={null} />
        </div>
        <NoAppState purpose="see its screens" />
      </div>
    )
  }
  return <ProjectScreens key={projectId} projectId={projectId} />
}

function ProjectScreens({ projectId }: { projectId: string }) {
  const [params, setParams] = useSearchParams()
  // ?check=<id> is a check's address (?run=<id> from before 2026-12-02 still works).
  const runId = params.get('check') ?? params.get('run')
  const view = (VIEWS.find((v) => v.id === params.get('view'))?.id ?? 'overview') as View
  // While a new check runs, the server's default is still the last finished check (live walk
  // 2026-12-01: the half-done check replaced it, "Screens 0"); the running one is `checking`.
  const q = usePageData<ScreensData>(`/v1/admin/projects/${projectId}/ux-scorecard?shots=1${runId ? `&run=${encodeURIComponent(runId)}` : ''}`)
  const causeFilter = (['serious', 'many'] as const).find((f) => f === params.get('causes')) ?? 'all'
  // The open screen and finding live in the address, so each has one to share (R5).
  const focus = params.get('screen')
  const focusFinding = params.get('finding')
  // A check that finished while you read this one: offered, never swapped in (R12).
  const [readyRun, setReadyRun] = useState<string | null>(null)
  const [zipping, setZipping] = useState<string | null>(null)
  // "Try again" really retries (live walk 2026-12-01: it only switched tabs).
  const [siteRetry, setSiteRetry] = useState<SiteRetry | null>(null)
  const [pickNonce, setPickNonce] = useState(0)
  // "Upload new screenshots" opens the folder picker itself, once per press (report a4076e99).
  const [openPicker, setOpenPicker] = useState(false)
  const [captureRetry, setCaptureRetry] = useState<(CaptureRetry & { forRun: string }) | null>(null)
  const [filesReady, setFilesReady] = useState(false)
  // Closing "Set up checks" on a first visit stays closed until they open it again.
  const [setupDismissed, setSetupDismissed] = useState(false)

  const { canEditProject } = useEntitlements()
  useHashPictures({ projectId, runId: q.data?.run?.local_run_id, left: q.data?.picturesLeft ?? 0, canEditProject, reload: q.reload })

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true })
  }
  /** Open a check: its own address, with no screen or finding of the last one. */
  const openCheck = (id: string | null, extra: Record<string, string | null> = {}) => set({ check: id, run: null, screen: null, finding: null, ...extra })
  const setFocus = (key: string | null) => set({ screen: key, finding: null, show: null })
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)

  // The last answer stays on screen while the next one loads (pinning a check changes the address).
  const [kept, setKept] = useState<ScreensData | null>(null)
  useEffect(() => {
    if (q.data) setKept(q.data)
  }, [q.data])
  const data = q.data ?? kept
  const run = data?.run ?? null
  const screens = useMemo(() => mapScreens(data), [data])
  // The app's own name, for Claude's review ("glot.it", not "this app") and the zip's
  // file name. A first upload has no earlier run to read it from (live test 2026-11-30).
  const projects = usePageData<ProjectsList>('/v1/admin/projects')
  const appName = projectName(projects.data, projectId) ?? 'this app'

  // A filter counts exactly what its list shows: both are read from the same causes, in the
  // server's order (serious first, then what one fix is worth on distinct screens). The
  // server's summary.serious counts the same causes.
  // A cause marked "not a problem" is listed greyed and never counted (R5).
  const causes = data?.causes ?? []
  const seriousCauses = causes.filter(causeIsSerious)
  const manyCauses = manyScreenCauses(causes, data?.rows ?? [])
  const listedCauses = causeFilter === 'serious' ? seriousCauses : causeFilter === 'many' ? manyCauses : causes
  const groups = causeGroups(listedCauses, run?.started_at ?? null)
  const inHand = usePaneList({
    rows: [...groups.live, ...groups.fixed, ...groups.setAside],
    idOf: (c) => c.patternKey,
    picked: focus ? null : focusFinding,
    scopeKey: `${projectId}:${run?.local_run_id ?? ''}:${causeFilter}`,
    onPick: (key) => set({ finding: key, screen: null, show: null }),
    wide,
    noun: 'problem',
  })

  /** The page's top line, and what is under it: the two panes, or one thing in the whole space. */
  const frame = (actions: ReactNode, body: { instead: ReactNode } | { list: ReactNode; foot: ReactNode; label: string; itemId: string | null; pane: ReactNode }) => (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-screens">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Screen scores"
          strip={
            <SegmentedControl<View>
              appearance="tabs"
              ariaLabel="Screens sections"
              value={view}
              options={VIEWS}
              onChange={(v) => set({ view: v === 'overview' ? null : v })}
            />
          }
          purpose="Your app's screens and what to fix first. Each check says what it covered."
          helpTitle="What is this page?"
          helpWhatIsIt="The screens each check took, in one place, laid out like a site map, each with Claude's review beside it: what is confusing, broken or inconsistent, and how to fix it. Each check says what it covered: your app signed out, your app signed in, or public pages. Each check is kept, so you can see whether a release made things better."
          helpHowToUse="Add screens: drop a folder of screenshots (from a phone, an emulator or a capture script). Claude reviews each one. Work down the problems with j and k; the one you pick opens beside the list. Click a screen to read its review. This check, at the foot of the list, says what it covered and downloads its pictures. After a fix, add the new screens again and compare."
          helpFlowPath="/screens"
        >
          {actions}
        </PageHeaderBar>
      </div>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        id="screens"
        listName="screens list"
        listRef={inHand.listRef}
        listTestId="screens-list"
        paneTestId="screens-side-pane"
        {...('instead' in body
          ? { instead: <div className="flex flex-col gap-4 [&>.layout-section:first-child]:border-t-0 [&>.layout-section:first-child]:pt-0">{body.instead}</div>, list: null, label: 'Screens', itemId: null, pane: null }
          : body)}
      />
    </div>
  )

  // A failed or empty newest check: one line with its reason, one "Try again" (never the default check).
  const failed = data ? failedNewestRun(data.runs) : null
  const retryFiles = lastAttemptFor(projectId)
  const retryKind = failed ? failedRetryKind(failed, !!retryFiles) : null
  const retry = () => {
    if (!failed) return
    openCheck(null, { view: 'add', retry: retryKind === 'files' ? '1' : null })
    if (retryKind === 'site' && failed.start_url) setSiteRetry({ url: failed.start_url, viewport: siteRetryViewport(failed), at: Date.now() })
    if (retryKind === 'pick') setPickNonce((n) => n + 1)
    if (retryKind === 'capture') setCaptureRetry({ nonce: Date.now(), platform: failed.platform === 'ios' ? 'ios' : 'android', forRun: failed.local_run_id })
  }
  // Retrying, the line has done its job: the check's own progress (or the files) take over.
  const retriedCapture = !!captureRetry && captureRetry.forRun === failed?.local_run_id
  const showFailed = !siteRetry && !retriedCapture && !(view === 'add' && params.get('retry'))
  const failedLine = failed && retryKind && showFailed ? <ScreensFailedCheck run={failed} kind={retryKind} onRetry={canEditProject ? retry : null} /> : null
  const newest = data?.runs[0] ?? null
  const setup = (open: boolean) => (
    <ScreensSetupDrawer
      open={open}
      onClose={() => { setSetupDismissed(true); set({ view: null, site: null, retry: null }) }}
      projectId={projectId}
      appName={appName}
      lead={!!failedLine}
      filesReady={filesReady}
      siteRetry={siteRetry}
      prefill={params.get('site')}
      pickNonce={pickNonce}
      openPicker={openPicker}
      onPickerOpened={() => setOpenPicker(false)}
      captureRetry={captureRetry}
      initial={params.get('retry') === '1' ? retryFiles : null}
      last={newest ? { appVersion: data?.runs.find((r) => r.app_version)?.app_version ?? null, platform: newest.platform ?? null, device: newest.device ?? null } : null}
      onUploaded={(id) => { openCheck(id, { view: null, retry: null }); q.reload() }}
      onUploadFailed={() => q.reload()}
      onReadyChange={setFilesReady}
      onSiteDone={(id) => { setSiteRetry(null); openCheck(id, { view: null, retry: null, site: null }); q.reload() }}
      onSiteFailed={() => { setSiteRetry(null); q.reload() }}
      onSignedIn={(id) => { openCheck(id, { view: null, retry: null, site: null }); q.reload() }}
      retryKey={params.get('retry') ?? 'new'}
    />
  )

  if (q.loading && !data) return frame(null, { instead: <Loading text="Loading screens…" /> })
  if (q.error && !data) return frame(null, { instead: <PageLoadError error={q.error} resource="screens" endpoint={`/v1/admin/projects/${projectId}/ux-scorecard`} onRetry={q.reload} /> })

  // First visit (or only checks that saved nothing): how to add screens, in the drawer.
  const noScreens = !run || (run.saved === 0 && !runId)
  // Every way to add screens is refused to a viewer (ux-site-check.ts, ux-capture-setup.ts, ux-scorecard.ts).
  if (noScreens && !canEditProject) {
    return frame(null, {
      instead: (
        <>
          {failedLine}
          <h2 className="text-lg font-semibold text-fg">No screens checked yet</h2>
          <ReadOnlyLine />
        </>
      ),
    })
  }
  if (noScreens || (view === 'add' && canEditProject)) {
    const setupOpen = view === 'add' || !setupDismissed
    return frame(setupOpen ? null : <Btn kind="open" size="sm" onClick={() => { setSetupDismissed(false); set({ view: 'add' }) }}>Set up checks</Btn>, {
      instead: (
      <>
        {failedLine}
        {!run || run.saved === 0 ? (
          <div>
            <h2 className="text-lg font-semibold text-fg">See your app's screens, and what to fix</h2>
            <HelpNote className="mt-1">Add your app's screenshots. Claude reviews each one, and you get a map of every screen with its problems and fixes beside it.</HelpNote>
          </div>
        ) : (
          <p className="max-w-reading text-sm text-fg-secondary">Set up checks opens the ways to add screens.</p>
        )}
        {setup(setupOpen)}
      </>
      ),
    })
  }

  const typical = runTypical(data!)
  const duplicates = data!.rows.filter((r) => r.sameAs).length
  const counted = data!.rows.filter((r) => !r.sameAs)
  // The legend counts the same scores the chart draws, never a second source.
  const bands = { needsWork: counted.filter((r) => r.overall <= 4).length, ok: counted.filter((r) => r.overall >= 5 && r.overall <= 6).length, good: counted.filter((r) => r.overall >= 7).length }
  const summary = data!.summary ?? {
    screens: counted.length,
    duplicates,
    typical,
    bands,
    serious: counted.reduce((n, r) => n + screenProblems(r).serious, 0),
    other: counted.reduce((n, r) => n + screenProblems(r).other, 0),
    manyScreens: manyScreenCauses(data!.causes, data!.rows).length,
    contradictions: data!.causes.filter((c) => c.kind === 'contradiction').length,
    notReached: screens.filter((s) => s.notReached != null).length,
  }
  const compare = data!.compare ?? null
  const compared = compare ? compareSummary(compare) : null
  // A cause whose bug's fix shipped since the check is listed apart and not counted either (owner 2026-12-04).
  const liveCount = (list: readonly UxScorecardCause[]) => list.filter((c) => causeCounted(c, run.started_at)).length
  const causeCounts = { all: liveCount(causes), serious: liveCount(seriousCauses), many: liveCount(manyCauses) }
  const accuracy = accuracyLabel(data!.accuracy)
  // R9: the newest check is the headline (it shows the newest build), and says when it covers less than the last one.
  const smaller = smallerThanLast(run, data!.runs)
  // A newer check with far fewer screens is partial: it never headlines, and the line below says it is there.
  const newerPartial = runId ? null : newerPartialCheck(run, data!.runs)
  // A verdict reloads the check you are reading, never the newest one (R12): pin it in the address first.
  const verdicts = {
    projectId,
    runId: run.local_run_id,
    checkedAt: run.started_at,
    onChanged: () => {
      if (runId) q.reload()
      else set({ check: run.local_run_id })
    },
  }
  const shotsWithUrl = screens.filter((s) => s.url).map((s) => ({ key: s.key, url: s.url! }))
  const pagesLine = pagesKnownLine(run, screens.filter((s) => s.notChecked).length)
  // The newest check only: an older one picked on purpose is already labelled with its date.
  // Out of date: 3 days old, or one of this check's own problems was fixed since (not any merged fix).
  const fixedFindings = data!.causes.filter((c) => causeFixedSince(c, run.started_at)).length
  const again = runId ? null : checkAgain(run.started_at, { fixes: data!.fixesSince?.count ?? 0, fixedFindings })
  // Where the app runs now, when this check looked where it used to (ADR 0091 moved the console).
  const moved = runId ? null : (data!.moved ?? null)
  // A check that finished but left pages or the grouping out says so (live re-score 2026-12-04).
  const early = stoppedEarly(run, screens.filter((s) => s.url && !s.row).length)
  // Screens the check's AI budget ran out before (g17): one line and "Score the rest", never automatic.
  const budgetLeft = screens.filter((s) => s.budgetLeft).length
  // Home's picture with no words to compare: a person can score them anyway.
  const alike = screens.filter((s) => s.looksLikeHome).map((s) => s.key)
  const scoreProps = { projectId, runId: run.local_run_id, appName, onDone: () => (runId ? q.reload() : set({ check: run.local_run_id })) }
  // A phone capture with only its launch screen says why, and what to do (live re-score 2026-12-04).
  const launch = launchOnly(run)
  // Not grouped, nothing to count: the problem tiles say so instead of 0 (hhtp 2026-12-05: "Serious
  // problems 0" above pages marked "2 serious").
  const notGrouped = !!early?.ungrouped && data!.causes.length === 0
  const checkThere = (to: string) => set({ view: 'add', site: to })
  // One status line, one main action. A launch-only capture has no filled button of its own.
  const noticeLead = statusLead({ stale: !!(again || moved), budget: budgetLeft > 0, early: !!early, alike: alike.length > 0, launch: !!launch })
  // A finished check is offered with "Open"; a stopped or failed one reloads so its line shows.
  const runningLine = (
    <ScreensRunningCheck
      projectId={projectId}
      checking={data!.checking ?? null}
      onFinished={(id, done) => {
        if (done) setReadyRun(id)
        else q.reload()
      }}
    />
  )
  const readyLine =
    readyRun && readyRun !== run.local_run_id ? (
      <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg" role="status" data-testid="screens-check-ready">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-ok" aria-hidden />
        <span className="font-medium">New check ready:</span>
        <Btn kind="open" size="sm" variant="primary" onClick={() => { openCheck(readyRun); setReadyRun(null); q.reload() }} data-testid="screens-check-ready-open">
          Open
        </Btn>
      </p>
    ) : null
  // A failed check, or a check that just finished, already has the page's filled button.
  const noticeQuiet = !!(failedLine || readyLine)

  const zip = async () => {
    setZipping('0')
    const day = (run.started_at ?? new Date().toISOString()).slice(0, 10)
    const name = `${appName.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'app'}-screens-${day}.zip`
    await downloadScreensZip(shotsWithUrl, name, (d, t) => setZipping(`${d}/${t}`))
    setZipping(null)
  }

  const lines = (
    <>
      <ReadOnlyLine />
      {failedLine}
      {runningLine}
      {readyLine}
    </>
  )
  // One dark button: the status line's action leads, then the verdict on the problem beside the list.
  const noticeLeads = noticeQuiet || (!!noticeLead && noticeLead !== 'launch')
  const checkNew = (quiet: boolean) => !canEditProject ? null : (
    <Btn kind="open" size="sm" variant={quiet ? 'ghost' : 'primary'} onClick={() => { setSetupDismissed(false); set({ view: 'add' }) }}>Check new screens</Btn>
  )
  if (view === 'checks') {
    return frame(checkNew(noticeLeads), {
      instead: (
        <>
          {lines}
          <PastChecks
            projectId={projectId}
            runs={data!.runs}
            current={run.local_run_id}
            appName={appName}
            onOpen={(id) => openCheck(id, { view: null })}
            onStalledChanged={(id, finished) => (finished ? openCheck(id, { view: null }) : q.reload())}
          />
        </>
      ),
    })
  }

  const focused = focus ? (screens.find((s) => s.key === focus) ?? null) : null
  const cause = inHand.row
  const paneShows = focused ? 'screen' : params.get('show') === 'check' || !cause ? 'check' : 'cause'
  const verdictLeads = !noticeLeads && !!wide && paneShows === 'cause' && !cause!.mark
  const thisCheck = (
    <ThisCheck
      projectId={projectId}
      run={run}
      appName={appName}
      pagesLine={pagesLine}
      compare={compare}
      compared={compared}
      oldRule={data!.oldRule}
      scores={counted.map((r) => r.overall)}
      accuracy={accuracy}
      outOfDate={!!again}
      downloadLabel={downloadAllLabel(screens, { notReached: summary.notReached, looksLikeHome: summary.looksLikeHome })}
      zipping={zipping}
      canDownload={shotsWithUrl.length > 0}
      onDownload={() => void zip()}
    />
  )
  const scoreAnyway = (key: string) => <ScreensScoreAnyway key={key} {...scoreProps} keys={[key]} />
  return frame(checkNew(noticeLeads || verdictLeads), {
    label: paneShows === 'screen' ? 'Screen review' : paneShows === 'cause' ? 'Problem' : 'This check',
    itemId: paneShows === 'screen' ? `screen:${focus}` : paneShows === 'cause' ? inHand.rowId : 'check',
    foot: (
      <PaneFoot
        title="This check"
        words={[screensDate(run.started_at, { time: true }), pagesLine, compare && compared && compare.compared > 0 ? compared.text : null].filter(Boolean).join(' · ')}
        shown={paneShows === 'check'}
        onShow={() => set({ show: 'check', screen: null, finding: null })}
        data-testid="screens-this-check"
      />
    ),
    pane:
      paneShows === 'screen' ? (
        <ScreenReview
          screen={focused!}
          sameAsLabel={labelOf(screens, focused!.row?.sameAs)}
          onClose={() => setFocus(null)}
          verdicts={{ ...verdicts, causes }}
          focusFinding={focusFinding}
          scoreAnyway={scoreAnyway}
        />
      ) : paneShows === 'cause' ? (
        <ScreensCausePane cause={cause!} screens={screens} verdicts={verdicts} lead={verdictLeads} fixed={groups.fixed.includes(cause!)} onOpenScreen={setFocus} />
      ) : (
        <section aria-label="This check" className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold tracking-tight text-fg">This check</h2>
          {thisCheck}
        </section>
      ),
    list: (
      // One sheet: the parts are split by hairlines, not boxes (a Card inside layout-nested draws nothing).
      <div className="layout-nested flex min-w-0 flex-col pb-20">
        <div className="flex flex-col gap-3 px-4 pt-3 empty:hidden">
          {lines}
          {/* A test account with no apps saw every page empty: say so before any score reads as the app's (review r4). */}
          {data!.emptyAccount ? (
            <Callout tone="warn" label="Checked empty" data-testid="screens-empty-account">
              {data!.emptyAccount}
            </Callout>
          ) : null}
        </div>
        <ScreensNumbers
          label={again ? `This check in numbers, from ${screensDate(run.started_at)}` : 'This check in numbers'}
          scored={summary.screens}
          ofWords={`${smaller ? `(${smaller.before} last time)` : `of ${screens.length} in this check`}${again ? `, from ${screensDate(run.started_at)}` : ''}`}
          help={[summary.duplicates ? `${summary.duplicates} ${summary.duplicates === 1 ? 'duplicate' : 'duplicates'} set aside` : 'No duplicates', summary.notReached ? `${summary.notReached} didn't reach` : null, 'Scores run from 1 to 10: 1–4 need work, 5–6 OK with problems, 7–10 good'].filter(Boolean).join('. ')}
          bands={bands}
          notGrouped={notGrouped}
        />
        {/* The one notice of the page, under the numbers it is about; they carry their own date (ADR 0147). */}
        <div className="flex flex-col gap-3 px-4 pb-3 empty:hidden">
          <ScreensStatusLine
            again={again}
            moved={moved}
            early={early}
            budgetLeft={budgetLeft}
            covered={screens.filter((s) => s.row).length}
            alike={alike}
            launch={launch}
            quiet={noticeQuiet}
            scoreProps={scoreProps}
            uploaded={isUploadedCheck(run)}
            onCheckAgain={() => {
              if (isUploadedCheck(run)) setOpenPicker(true)
              set({ view: 'add' })
            }}
            onCheckMoved={checkThere}
          />
          {newerPartial ? (
            <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg-secondary" data-testid="screens-newer-partial">
              A newer check from {screensDate(newerPartial.started_at, { time: true })} took only {newerPartial.saved ?? 0}{' '}
              {newerPartial.saved === 1 ? 'screen' : 'screens'}, so it is listed as partial and this fuller check stays the headline.
              <Btn kind="open" size="sm" variant="ghost" onClick={() => openCheck(newerPartial.local_run_id)}>
                Open it
              </Btn>
            </p>
          ) : null}
          {wide ? null : (
            <details data-testid="screens-this-check">
              <summary className="flex min-h-10 cursor-pointer items-center gap-1.5 text-sm text-fg-secondary">
                <span className="font-semibold text-fg">This check</span>
                {screensDate(run.started_at, { time: true })}
              </summary>
              {thisCheck}
            </details>
          )}
        </div>
        <div className={`border-t border-rule ${wide ? '' : 'px-4 py-3 [&>.layout-section]:border-t-0 [&>.layout-section]:pt-0'}`}>
          {wide ? (
            causes.length > 0 || causeFilter !== 'all' ? (
              <ScreensCauseRows
                groups={groups}
                rows={data!.rows}
                counts={causeCounts}
                filter={causeFilter}
                onFilter={(f) => set({ causes: f === 'all' ? null : f })}
                current={paneShows === 'cause' ? inHand.rowId : null}
                to={(key) => ({ search: withParam(withParam(withParam(params, 'screen', null), 'show', null), 'finding', key).toString() })}
                onPick={inHand.pick}
              />
            ) : null
          ) : (
            <ScreensCauses
              key={causeFilter}
              causes={listedCauses}
              rows={data!.rows}
              counts={causeCounts}
              filter={causeFilter}
              onFilter={(f) => set({ causes: f === 'all' ? null : f })}
              onOpenScreen={setFocus}
              verdicts={verdicts}
              focusFinding={focus ? null : focusFinding}
            />
          )}
        </div>
        <div className="border-t border-rule px-4 py-3 [&>.layout-section]:border-t-0 [&>.layout-section]:pt-0">
          <ScreensMap
            screens={screens}
            focusKey={focus}
            onFocus={setFocus}
            beside={!!wide}
            shape={!run.platform || run.platform === 'web' ? 'landscape' : 'portrait'}
            verdicts={{ ...verdicts, causes }}
            // Beside the pane the problem in hand is read there: it holds no group of the map open.
            focusFinding={wide && !focus ? null : focusFinding}
            scoreAnyway={scoreAnyway}
            // The status line has one action. When it leads with another notice, scoring the rest (or the
            // launch-lookalikes) stays one click away under that group's header (lead 2026-12-07).
            groupAction={(id) =>
              id === 'unscored' && budgetLeft > 0 && noticeLead !== 'budget' ? (
                <ScreensScoreTheRest {...scoreProps} left={budgetLeft} covered={screens.filter((s) => s.row).length} primary={false} inGroup />
              ) : id === 'launch' && alike.length > 0 && noticeLead !== 'alike' ? (
                <ScreensScoreAnyway {...scoreProps} keys={alike} testId="screens-group-score-anyway" />
              ) : null
            }
          />
        </div>
      </div>
    ),
  })
}
