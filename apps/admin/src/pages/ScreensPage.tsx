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
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, Callout, Card, Loading, SegmentedControl } from '../components/ui'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { ScoreHistogram } from '../components/charts/ScoreHistogram'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ScreensSetupDrawer } from '../components/screens/ScreensSetupDrawer'
import { ScreensDownload } from '../components/screens/ScreensDownload'
import type { SiteRetry } from '../components/screens/ScreensSiteCheck'
import type { CaptureRetry } from '../components/screens/ScreensAutoCapture'
import { causeGroups, ScreensCauseRows, ScreensCauses, type CauseFilter } from '../components/screens/ScreensCauses'
import { ScreensCausePane } from '../components/screens/ScreensCausePane'
import { ScreensNumbers } from '../components/screens/ScreensNumbers'
import { ScreensCompareChecks } from '../components/screens/ScreensCompareChecks'
import { ScreensRunningCheck } from '../components/screens/ScreensRunningCheck'
import { ScreensStalledReview } from '../components/screens/ScreensStalledReview'
import { ScreensScoreAnyway, ScreensScoreTheRest } from '../components/screens/ScreensScoreTheRest'
import { ScreensStatusLine, statusLead } from '../components/screens/ScreensStatusLine'
import { failedNewestRun, failedRetryKind, ScreensFailedCheck, siteRetryViewport } from '../components/screens/ScreensFailedCheck'
import { labelOf, ScreenReview, ScreensMap, type MapScreen } from '../components/screens/ScreensMap'
import { ScreensCoverage } from '../components/screens/ScreensCoverage'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { PANE_FROM_REM, TOP_LINE_CLASS } from '../lib/pageLayout'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { downloadScreensZip, keepShotUrls, lastAttemptFor } from '../lib/screens'
import { afterDeployOf, checkAgain, isUploadedCheck, launchOnly, runProvenance, stoppedEarly } from '../lib/screensProvenance'
import { screensBandsLine,
  accuracyLabel,
  causeCounted,
  causeFixedSince,
  causeIsSerious,
  compareSummary,
  downloadAllLabel,
  isNotLoaded,
  manyScreenCauses,
  PAGES_KNOWN_HINT,
  notCheckedReason,
  notReachedLink,
  pagesKnownLine,
  runInProgress,
  runPlatformLabel,
  runStateWord,
  runTypical,
  screenProblems,
  screensDate,
  smallerThanLast,
  newerPartialCheck,
  type UxScorecardCause,
  type UxScorecardData,
  type UxScorecardRun,
} from '../lib/uxScorecard'
import { HelpNote } from '../components/ui/HelpNote'

type View = 'overview' | 'checks' | 'add'
const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'checks', label: 'Past checks' },
  { id: 'add', label: 'Add screens' },
]

type ScreensData = UxScorecardData & { shots?: Record<string, string> }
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
          <PageHeaderBar title="Screens" strip={null} />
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
  // An older phone check has screenshots and no picture hash. The page read never hashes; this
  // calls the small hashing route until none is left, then reads once (Mushi's review of #1415:
  // one batch left the rest unchecked). One retry for a failed call; a viewer is refused and stops.
  const hashedRuns = useRef(new Set<string>())
  useEffect(() => {
    const id = q.data?.run?.local_run_id
    const left = q.data?.picturesLeft ?? 0
    if (!id || left <= 0 || hashedRuns.current.has(id)) return
    hashedRuns.current.add(id)
    let cancelled = false
    void (async () => {
      const path = `/v1/admin/projects/${projectId}/ux-scorecard/${encodeURIComponent(id)}/pictures`
      let hashed = 0
      let retried = false
      // At most 200 screens a check, a batch of 1 or more each call: 200 calls is the ceiling.
      for (let i = 0; i < 200 && !cancelled; i++) {
        const r = await apiFetchMutate<{ hashed: number; remaining: number }>(path, { method: 'POST', body: '{}' })
        if (!r.ok) {
          if (retried || r.error?.code === 'FORBIDDEN') break
          retried = true
          continue
        }
        hashed += r.data?.hashed ?? 0
        if ((r.data?.remaining ?? 0) <= 0) break
      }
      if (!cancelled && hashed > 0) q.reload()
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, q.data?.run?.local_run_id, q.data?.picturesLeft, q.reload])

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
  const screens: MapScreen[] = useMemo(() => {
    if (!data) return []
    const rows = new Map(data.rows.map((r) => [r.key, r]))
    // A reload keeps each picture's URL while it lives, so the browser does not download it again (an ended check only).
    const shots = keepShotUrls(data.shots, { ended: !runInProgress(data.run) })
    const keys = [...new Set([...data.rows.map((r) => r.key), ...(data.unscored ?? []).map((u) => u.key), ...Object.keys(shots ?? {})])]
    return keys.map((key) => {
      const row = rows.get(key) ?? null
      const unscored = data.unscored?.find((u) => u.key === key)
      const label = row?.label ?? unscored?.label ?? key
      // A capture that landed on another screen is shown, never scored as the page it was asked for.
      const missed = notReachedLink(unscored)
      // A page that did not finish loading is shown, never scored or counted (batch 4).
      // An address that showed the site's not-found page is shown the same way (live re-score 2026-12-04).
      return {
        key,
        label,
        url: shots?.[key] ?? null,
        row: missed != null ? null : row,
        notReached: missed,
        looksLikeHome: missed == null && !row && unscored?.looksLikeHome === true,
        notLoaded: missed == null && !row && isNotLoaded(unscored),
        notFound: missed == null && !row && unscored?.notFound === true,
        notChecked: missed == null && !row && unscored?.notChecked ? notCheckedReason(unscored.note) : null,
        budgetLeft: missed == null && !row && unscored?.budgetLeft === true,
        // A website check's tag: a public page, signed out, a redirect, look-alikes (glot.it 2026-12-09).
        site: data.run?.siteCheck?.pages?.[key] ?? null,
      }
    })
  }, [data])
  // The app's own name, for Claude's review ("glot.it", not "this app") and the zip's
  // file name. A first upload has no earlier run to read it from (live test 2026-11-30).
  const projects = usePageData<ProjectsList>('/v1/admin/projects')
  const appName = projectName(projects.data, projectId) ?? 'this app'

  // A tile counts exactly what its list shows: both are read from the same causes, in the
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
          title="Screens"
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
  const failedLine = failed && retryKind && showFailed ? <ScreensFailedCheck run={failed} kind={retryKind} onRetry={retry} /> : null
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
  if (noScreens || view === 'add') {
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
  // The tile's detail counts only rows its list shows.
  const contradictions = manyCauses.filter((c) => c.kind === 'contradiction' && causeCounted(c, run.started_at)).length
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
  const filterLink = (f: CauseFilter) => {
    const next = new URLSearchParams(params)
    if (f === 'all') next.delete('causes')
    else next.set('causes', f)
    const s = next.toString()
    return `/screens${s ? `?${s}` : ''}`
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
      {failedLine}
      {runningLine}
      {readyLine}
    </>
  )
  // One dark button: the status line's action leads instead.
  const checkNew = (
    <Btn kind="open" size="sm" variant={noticeQuiet || (noticeLead && noticeLead !== 'launch') ? 'ghost' : 'primary'} onClick={() => { setSetupDismissed(false); set({ view: 'add' }) }}>Check new screens</Btn>
  )
  if (view === 'checks') {
    return frame(checkNew, {
      instead: (
        <>
          {lines}
          <PastChecks
            projectId={projectId}
            data={data!}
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
  const scoreAnyway = (key: string) => <ScreensScoreAnyway key={key} {...scoreProps} keys={[key]} />
  // Which check this is, what it covered and how it compares; its pictures to download.
  const thisCheck = (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Which check this is, whole (it was one line cut at the edge). */}
      <p
        className="text-sm text-fg-secondary wrap-break-word"
        title={[`Check from ${screensDate(run.started_at, { time: true })}`, afterDeployOf(run.detail), runProvenance(run, appName), pagesLine, run.status !== 'done' ? runStateWord(run) : null].filter(Boolean).join(' · ')}
        data-testid="screens-check-line"
      >
        <span className="font-medium text-fg">Check from {screensDate(run.started_at, { time: true })}</span>
        {afterDeployOf(run.detail) ? ` · ${afterDeployOf(run.detail)}` : ''} · {runProvenance(run, appName)}
        {pagesLine ? (
          <>
            {' · '}
            <span title={run.siteCheck ? PAGES_KNOWN_HINT : undefined} data-testid="screens-coverage">{pagesLine}</span>
          </>
        ) : ''}
        {run.status !== 'done' ? ` · ${runStateWord(run)}` : ''}
        {run.partial ? ` · partial (${run.saved ?? 0} ${run.saved === 1 ? 'screen' : 'screens'})` : ''}
      </p>
      {compare && compared && compare.compared > 0 ? (
        <p className="text-sm text-fg-secondary" data-testid="screens-compare">
          Compared {compare.compared} {compare.compared === 1 ? 'screen' : 'screens'} with the check on {screensDate(compare.at, { time: true })}. {compared.text}.
        </p>
      ) : null}
      {data!.oldRule ? <p className="text-sm text-fg-secondary">Some screens were scored with the old rule and show their first score.</p> : null}
      <ScreensDownload
        label={downloadAllLabel(screens, { notReached: summary.notReached, looksLikeHome: summary.looksLikeHome })}
        busy={zipping}
        disabled={!shotsWithUrl.length}
        onDownload={() => void zip()}
      />
      {counted.length > 1 ? (
        // The bar above the list carries the three bands and their counts; this is each score on its own.
        <figure className="max-w-md" data-testid="screens-score-spread">
          <figcaption className="text-sm text-fg-secondary">Screens by score{again ? `, ${screensDate(run.started_at)}` : ''}</figcaption>
          <ScoreHistogram scores={counted.map((r) => r.overall)} label="Screens by score" />
        </figure>
      ) : null}
      {/* ADR 0137: how much of the app the newest explore run reached; nothing while the flag is off. */}
      <ScreensCoverage projectId={projectId} />
    </div>
  )

  return frame(checkNew, {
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
        <ScreensCausePane cause={cause!} screens={screens} verdicts={verdicts} fixed={groups.fixed.includes(cause!)} onOpenScreen={setFocus} />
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
          serious={liveCount(seriousCauses)}
          many={liveCount(manyCauses)}
          contradictions={contradictions}
          accuracy={accuracy}
          seriousTo={filterLink('serious')}
          manyTo={filterLink('many')}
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

/** A check that can be compared: finished, with screens. */
function comparable(r: UxScorecardRun): boolean {
  return r.status === 'done' && (r.saved ?? r.counts?.pages ?? 0) > 0
}

/**
 * Every past check, each told apart by its date and time, version, address
 * and score (live walk 2026-12-01: rows read the same except their age).
 * Tick two to compare them side by side.
 */
function PastChecks({
  projectId,
  data,
  current,
  appName,
  onOpen,
  onStalledChanged,
}: {
  projectId: string
  data: ScreensData
  current: string
  appName: string
  onOpen: (id: string) => void
  /** A folder review that lost its page was finished (open it), or started on the server or stopped (reload). */
  onStalledChanged: (id: string, finished: boolean) => void
}) {
  const [ticked, setTicked] = useState<string[]>([])
  const [comparing, setComparing] = useState<[UxScorecardRun, UxScorecardRun] | null>(null)
  // A third tick replaces the oldest of the two.
  const tick = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id].slice(-2)))
  const pair = ticked.map((id) => data.runs.find((r) => r.local_run_id === id)).filter((r): r is UxScorecardRun => !!r)
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Btn kind="open" size="sm" variant="ghost" disabled={pair.length !== 2} onClick={() => pair.length === 2 && setComparing([pair[0]!, pair[1]!])} data-testid="screens-compare-two">
          Compare
        </Btn>
        <span className="text-sm text-fg-secondary">{pair.length === 2 ? 'Compare the two ticked checks, screen by screen.' : `Tick two checks to compare (${pair.length} of 2 ticked).`}</span>
      </div>
      {comparing ? <ScreensCompareChecks key={comparing.map((r) => r.local_run_id).join('|')} projectId={projectId} runs={comparing} onClose={() => setComparing(null)} /> : null}
      <ol className="panel-bleed divide-y divide-rule-subtle border-t border-rule-subtle" data-testid="screens-checks">
        {data.runs.map((r) => {
          // ADR 0133 / P2-12: a past check says how its screens spread over the bands, never one typical number.
          const bands = r.counts?.bands ?? null
          const shown = r.local_run_id === current
          const canTick = comparable(r)
          const screensSaved = r.saved ?? r.counts?.pages ?? 0
          return (
            <li key={r.local_run_id} className={`flex flex-wrap items-center gap-3 px-4 py-2 ${shown ? 'bg-surface-overlay' : 'hover:bg-surface-hover'}`}>
              <input
                type="checkbox"
                checked={ticked.includes(r.local_run_id)}
                disabled={!canTick}
                onChange={() => tick(r.local_run_id)}
                aria-label={`Select: compare the check from ${screensDate(r.started_at, { time: true })}`}
                title={canTick ? undefined : 'Only a finished check with screens can be compared'}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-fg">
                  {screensDate(r.started_at, { time: true })}
                  {runPlatformLabel(r) ? ` · ${runPlatformLabel(r)}` : ''}
                </span>
                <span className="block truncate text-xs text-fg-muted">
                  {runProvenance(r, appName)}
                  {pagesKnownLine(r) ? ` · ${pagesKnownLine(r)}` : ''}
                </span>
              </span>
              {/* What was saved, not what was sent: a refused upload of 24 saved 0. */}
              <span className="text-sm text-fg-secondary">
                {r.partial ? 'partial (' : ''}
                {screensSaved} {screensSaved === 1 ? 'screen' : 'screens'}
                {r.partial ? ')' : ''}
              </span>
              {bands ? (
                <span className="text-xs text-fg-secondary" data-testid="screens-check-bands">{screensBandsLine(bands)}</span>
              ) : r.upload?.stalled ? (
                <Badge tone="warn">review stopped</Badge>
              ) : r.status !== 'done' ? (
                <Badge tone="neutral">{r.upload?.sending ? 'receiving pictures' : runInProgress(r) ? 'checking now' : runStateWord(r)}</Badge>
              ) : null}
              {shown ? (
                <Badge tone="brand">Showing</Badge>
              ) : (
                <Btn kind="open" variant="ghost" size="sm" onClick={() => onOpen(r.local_run_id)}>
                  Open
                </Btn>
              )}
              {r.upload?.stalled ? (
                <ScreensStalledReview projectId={projectId} runId={r.local_run_id} startedAt={r.started_at} appName={appName} upload={r.upload} onChanged={onStalledChanged} />
              ) : null}
            </li>
          )
        })}
      </ol>
    </Card>
  )
}

