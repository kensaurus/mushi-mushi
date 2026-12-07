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
 * Data: GET /v1/admin/projects/:pid/ux-scorecard?shots=1[&run=<id>] (the UX
 *       scorecard, ADR 0067/0073, plus a signed picture per screen).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, Card, EmptyState, Loading, SegmentedControl, StatLine, ScoreBadge } from '../components/ui'
import { ScoreHistogram } from '../components/charts/ScoreHistogram'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ScreensAdd } from '../components/screens/ScreensAdd'
import { ScreensSiteCheck, type SiteRetry } from '../components/screens/ScreensSiteCheck'
import { ScreensAutoCapture, type CaptureRetry } from '../components/screens/ScreensAutoCapture'
import { ScreensSignedInCheck } from '../components/screens/ScreensSignedInCheck'
import { ScreensCauses, type CauseFilter } from '../components/screens/ScreensCauses'
import { ScreensCompareChecks } from '../components/screens/ScreensCompareChecks'
import { ScreensRunningCheck } from '../components/screens/ScreensRunningCheck'
import { ScreensStalledReview } from '../components/screens/ScreensStalledReview'
import { ScreensScoreAnyway, ScreensScoreTheRest } from '../components/screens/ScreensScoreTheRest'
import { failedNewestRun, failedRetryKind, ScreensFailedCheck, siteRetryViewport } from '../components/screens/ScreensFailedCheck'
import { ScreensMap, type MapScreen } from '../components/screens/ScreensMap'
import { usePageData } from '../lib/usePageData'
import { apiFetchMutate } from '../lib/supabase'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { downloadScreensZip, lastAttemptFor } from '../lib/screens'
import { afterDeployOf, checkAgain, LAUNCH_ONLY_DOCS, launchOnly, runProvenance, stoppedEarly } from '../lib/screensProvenance'
import {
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
  runTypical,
  screenProblems,
  screensDate,
  smallerThanLast,
  newerPartialCheck,
  type UxScorecardCause,
  type UxScorecardData,
  type UxScorecardRun,
} from '../lib/uxScorecard'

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
      <div className="flex flex-1 flex-col">
        <PageHeaderBar title="Screens" />
        <EmptyState title="Pick an app" description="Choose an app at the top to see its screens." />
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
  const [captureRetry, setCaptureRetry] = useState<(CaptureRetry & { forRun: string }) | null>(null)
  const [filesReady, setFilesReady] = useState(false)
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
  const setFocus = (key: string | null) => set({ screen: key, finding: null })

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
    const keys = [...new Set([...data.rows.map((r) => r.key), ...(data.unscored ?? []).map((u) => u.key), ...Object.keys(data.shots ?? {})])]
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
        url: data.shots?.[key] ?? null,
        row: missed != null ? null : row,
        notReached: missed,
        looksLikeHome: missed == null && !row && unscored?.looksLikeHome === true,
        notLoaded: missed == null && !row && isNotLoaded(unscored),
        notFound: missed == null && !row && unscored?.notFound === true,
        notChecked: missed == null && !row && unscored?.notChecked ? notCheckedReason(unscored.note) : null,
        budgetLeft: missed == null && !row && unscored?.budgetLeft === true,
      }
    })
  }, [data])
  // The app's own name, for Claude's review ("glot.it", not "this app") and the zip's
  // file name. A first upload has no earlier run to read it from (live test 2026-11-30).
  const projects = usePageData<ProjectsList>('/v1/admin/projects')
  const appName = projectName(projects.data, projectId) ?? 'this app'

  // One header (ADR 0078): what the page is for in one line, and the view's one main action.
  const header = (actions?: ReactNode) => (
    <PageHeaderBar
      title="Screens"
      purpose="Every screen of your app with Claude's review: what is wrong, and what to fix first."
      helpTitle="What is this page?"
      helpWhatIsIt="Every screen of your app in one place, laid out like a site map, each with Claude's review beside it: what is confusing, broken or inconsistent, and how to fix it. Each check is kept, so you can see whether a release made things better."
      helpHowToUse="Add screens: drop a folder of screenshots (from a phone, an emulator or a capture script). Claude reviews each one. Click a screen to read its review. Download them all as a zip. After a fix, add the new screens again and compare."
      helpFlowPath="/screens"
    >
      {actions}
    </PageHeaderBar>
  )
  const tabs = (
    <SegmentedControl<View>
      ariaLabel="Screens view"
      size="sm"
      value={view}
      options={VIEWS}
      onChange={(v) => set({ view: v === 'overview' ? null : v })}
    />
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
  const add = (
    <ScreensAdd
      key={params.get('retry') ?? 'new'}
      projectId={projectId}
      appName={appName}
      initial={params.get('retry') === '1' ? retryFiles : null}
      last={newest ? { appVersion: data?.runs.find((r) => r.app_version)?.app_version ?? null, platform: newest.platform ?? null, device: newest.device ?? null } : null}
      onDone={(id) => { openCheck(id, { view: null, retry: null }); q.reload() }}
      onFailed={() => q.reload()}
      // One dark button per view: a failed check's retry leads, then Review once screens are in.
      primary={!failedLine}
      pickNonce={pickNonce}
      onReadyChange={setFilesReady}
    />
  )

  if (q.loading && !data) return <div className={PAGE_CONTENT_STACK}>{header()}<Loading text="Loading screens…" /></div>
  if (q.error && !data) return <div className={PAGE_CONTENT_STACK}>{header()}<PageLoadError error={q.error} resource="screens" endpoint={`/v1/admin/projects/${projectId}/ux-scorecard`} onRetry={q.reload} /></div>

  // First visit (or only checks that saved nothing): the only thing on the page is how to add screens.
  if (!run || view === 'add' || (run.saved === 0 && !runId)) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        {header()}
        {run ? tabs : null}
        {failedLine}
        <section className="flex flex-col gap-4" aria-label="Add screens">
          {!run || run.saved === 0 ? (
            <div>
              <h2 className="text-lg font-semibold text-fg">See every screen of your app, and what to fix</h2>
              <p className="mt-1 max-w-reading text-sm text-fg-secondary">Add your app's screenshots. Claude reviews each one, and you get a map of every screen with its problems and fixes beside it.</p>
            </div>
          ) : (
            <p className="max-w-reading text-sm text-fg-secondary">Four ways to add screens. Pick the one that fits your app.</p>
          )}
          <ScreensSiteCheck
            projectId={projectId}
            primary={!failedLine && !filesReady}
            retry={siteRetry}
            // "Check <where the app runs now>" on Overview: the address to check (and save) instead.
            prefill={params.get('site')}
            onDone={(id) => { setSiteRetry(null); openCheck(id, { view: null, retry: null, site: null }); q.reload() }}
            onFailed={() => { setSiteRetry(null); q.reload() }}
          />
          {/* Pages behind a sign-in, on a computer of the person's (ADR 0110). */}
          <ScreensSignedInCheck projectId={projectId} onOpen={(id) => { openCheck(id, { view: null, retry: null, site: null }); q.reload() }} />
          <ScreensAutoCapture projectId={projectId} retry={captureRetry} />
          <Card className="flex flex-col gap-4 p-4 sm:p-5">
            <div>
              <h3 className="text-base font-semibold text-fg">Add your own screenshots</h3>
              <p className="mt-0.5 max-w-reading text-sm text-fg-secondary">Drop a folder of pictures from a phone, an emulator or a capture script.</p>
            </div>
            {add}
            <CaptureHelp />
          </Card>
        </section>
      </div>
    )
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
  // A tile counts exactly what its list shows: both are read from the same causes, in the
  // server's order (serious first, then what one fix is worth on distinct screens). The
  // server's summary.serious counts the same causes.
  // A cause marked "not a problem" is listed greyed and never counted (R5).
  const seriousCauses = data!.causes.filter(causeIsSerious)
  const manyCauses = manyScreenCauses(data!.causes, data!.rows)
  const listedCauses = causeFilter === 'serious' ? seriousCauses : causeFilter === 'many' ? manyCauses : data!.causes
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
        <Btn size="sm" variant="primary" onClick={() => { openCheck(readyRun); setReadyRun(null); q.reload() }} data-testid="screens-check-ready-open">
          Open
        </Btn>
      </p>
    ) : null

  const zip = async () => {
    setZipping('0')
    const day = (run.started_at ?? new Date().toISOString()).slice(0, 10)
    const name = `${appName.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'app'}-screens-${day}.zip`
    await downloadScreensZip(shotsWithUrl, name, (d, t) => setZipping(`${d}/${t}`))
    setZipping(null)
  }

  return (
    <div className={PAGE_CONTENT_STACK}>
      {header(
        <>
          <Btn variant="ghost" size="sm" onClick={() => void zip()} loading={zipping != null} disabled={!shotsWithUrl.length}>
            {zipping ? `Zipping ${zipping}` : downloadAllLabel(screens, { notReached: summary.notReached, looksLikeHome: summary.looksLikeHome })}
          </Btn>
          {/* One dark button: an out-of-date check's own "Check again" leads instead. */}
          <Btn size="sm" variant={failedLine || readyLine || again || moved || early ? 'ghost' : 'primary'} onClick={() => set({ view: 'add' })}>Check new screens</Btn>
        </>,
      )}
      {tabs}
      {failedLine}
      {runningLine}
      {readyLine}
      {view === 'checks' ? (
        <PastChecks
          projectId={projectId}
          data={data!}
          current={run.local_run_id}
          appName={appName}
          onOpen={(id) => openCheck(id, { view: null })}
          onStalledChanged={(id, finished) => (finished ? openCheck(id, { view: null }) : q.reload())}
        />
      ) : (
        <>
          {/* A check that stopped early says what it left out and why, with one "Check again". */}
          {budgetLeft ? (
            <ScreensScoreTheRest {...scoreProps} left={budgetLeft} covered={screens.filter((s) => s.row).length} />
          ) : null}
          {alike.length ? <ScreensScoreAnyway {...scoreProps} keys={alike} line /> : null}
          {early && !budgetLeft ? (
            <div className="flex flex-col gap-1 border-l-2 border-warn py-0.5 pl-3" role="status" data-testid="screens-stopped-early">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg">
                <span className="font-medium" title={early.detail}>{early.line}</span>
                {again || moved ? null : (
                  <Btn size="sm" variant={failedLine || readyLine ? 'ghost' : 'primary'} onClick={() => set({ view: 'add' })} data-testid="screens-stopped-early-again">
                    Check again
                  </Btn>
                )}
              </p>
            </div>
          ) : null}
          {launch ? (
            <div className="flex flex-col gap-1 border-l-2 border-warn py-0.5 pl-3" role="status" data-testid="screens-launch-only">
              <p className="text-sm font-medium text-fg">{launch.line}</p>
              <p className="text-xs text-fg-secondary">
                {launch.next}{' '}
                <a href={LAUNCH_ONLY_DOCS} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
                  Show the steps
                </a>
              </p>
            </div>
          ) : null}
          {/* An out-of-date check leads (owner 2026-12-04): its age, the fixes since, one "Check again". */}
          {again || moved ? (
            <div className="flex flex-col gap-1 border-l-2 border-warn py-0.5 pl-3" role="status" data-testid="screens-stale">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg">
                <span className="font-medium">{moved ? `This check looked at ${plainAddress(moved.from)}. Your app runs at ${plainAddress(moved.to)} now.` : again!.line}</span>
                <Btn
                  size="sm"
                  variant={failedLine || readyLine ? 'ghost' : 'primary'}
                  onClick={() => (moved ? checkThere(moved.to) : set({ view: 'add' }))}
                  data-testid="screens-check-again"
                >
                  {moved ? `Check ${plainAddress(moved.to)}` : 'Check again'}
                </Btn>
              </p>
              <p className="text-xs text-fg-secondary">
                {[moved && again ? again.line : null, again?.scoresNote ?? null, moved ? `Mushi last heard from your app there on ${screensDate(moved.lastSeenTo)}, and at the old address on ${screensDate(moved.lastSeenFrom)}.` : null]
                  .filter(Boolean)
                  .join(' ')}
              </p>
            </div>
          ) : null}
          {/* Which check, its numbers and how it compares: one block, 4 px apart, not three sections 24 px apart. */}
          <div className="flex flex-col gap-1">
            {/* One muted line (ADR 0081): which check this is, cut at the edge, whole on hover. */}
            <p
              className="truncate text-xs text-fg-muted"
              title={[`Check from ${screensDate(run.started_at, { time: true })}`, afterDeployOf(run.detail), runProvenance(run, appName), pagesLine, run.status !== 'done' ? run.status : null].filter(Boolean).join(' · ')}
              data-testid="screens-check-line"
            >
              <span className="font-medium text-fg-secondary">Check from {screensDate(run.started_at, { time: true })}</span>
              {afterDeployOf(run.detail) ? ` · ${afterDeployOf(run.detail)}` : ''} · {runProvenance(run, appName)}
              {pagesLine ? (
                <>
                  {' · '}
                  <span title={run.siteCheck ? PAGES_KNOWN_HINT : undefined} data-testid="screens-coverage">{pagesLine}</span>
                </>
              ) : ''}
              {run.status !== 'done' ? ` · ${run.status}` : ''}
              {run.partial ? ` · partial (${run.saved ?? 0} ${run.saved === 1 ? 'screen' : 'screens'})` : ''}
            </p>
            {newerPartial ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary" data-testid="screens-newer-partial">
                A newer check from {screensDate(newerPartial.started_at, { time: true })} took only {newerPartial.saved ?? 0}{' '}
                {newerPartial.saved === 1 ? 'screen' : 'screens'}, so it is listed as partial and this fuller check stays the headline.
                <Btn size="sm" variant="ghost" onClick={() => openCheck(newerPartial.local_run_id)}>
                  Open it
                </Btn>
              </p>
            ) : null}
            {/* The check's numbers on one line (ADR 0081, owner 2026-12-02): they were five tiles
                100 px tall. Each tile's sub-line is the hover text and is read after the number;
                Serious and On many screens open the list below, filtered. */}
            <StatLine
              data-testid="screens-summary"
              label={again ? `This check in numbers, from ${screensDate(run.started_at)}` : 'This check in numbers'}
              // How it compares is a muted note after the numbers, not a paragraph of its own (ADR 0081).
              // The server's line names both builds ("1.116.0 → 1.117.0: …") or says the difference is the review's.
              suffixTitle={
                compare && compared && compare.compared > 0
                  ? `Compared ${compare.compared} ${compare.compared === 1 ? 'screen' : 'screens'} with the check on ${screensDate(compare.at, { time: true })}. ${compared.text}.`
                  : undefined
              }
              suffix={
                compare && compared && compare.compared > 0 ? (
                  <span data-testid="screens-compare">
                    Compared {compare.compared} {compare.compared === 1 ? 'screen' : 'screens'} with the check on {screensDate(compare.at, { time: true })}. {compared.text}.
                  </span>
                ) : null
              }
              items={[
                {
                  key: 'screens',
                  label: 'Screens',
                  value: summary.screens,
                  detail: [summary.duplicates ? `${summary.duplicates} ${summary.duplicates === 1 ? 'duplicate' : 'duplicates'} set aside` : 'No duplicates', summary.notReached ? `${summary.notReached} didn't reach` : null].filter(Boolean).join(' · '),
                },
                {
                  key: 'typical',
                  label: 'Typical score',
                  value: summary.typical != null ? `${summary.typical}/10` : '—',
                  detail: `${smaller ? `${smaller.now} ${smaller.now === 1 ? 'screen' : 'screens'} (${smaller.before} last time) · ` : ''}${bands.needsWork} need work · ${bands.ok} OK with problems · ${bands.good} good`,
                },
                // R6: how often the review was right, from your marks on every check.
                { key: 'accuracy', label: 'Marked findings that were real', value: accuracy.value, detail: accuracy.detail },
                // Problems to fix, counted once each (not once per screen): the list below, filtered. Marked "not a problem" is not counted.
                {
                  key: 'serious',
                  label: 'Serious problems',
                  value: notGrouped ? '—' : liveCount(seriousCauses),
                  dot: !notGrouped && liveCount(seriousCauses) > 0 ? 'danger' : undefined,
                  detail: notGrouped ? 'Not grouped: this check stopped early' : 'High impact, seen on the screen',
                  to: notGrouped ? undefined : filterLink('serious'),
                  linkText: notGrouped ? undefined : 'Show the serious problems',
                },
                {
                  key: 'many',
                  label: 'On many screens',
                  value: notGrouped ? '—' : liveCount(manyCauses),
                  detail: notGrouped ? 'Not grouped: this check stopped early' : contradictions ? `${contradictions} where screens disagree` : 'Problems seen on 2 or more screens',
                  to: notGrouped ? undefined : filterLink('many'),
                  linkText: notGrouped ? undefined : 'Show the problems on many screens',
                },
              ]}
            />
            {data!.oldRule ? <p className="text-xs text-fg-muted">Some screens were scored with the old rule and show their first score.</p> : null}
            {/* ADR 0099: the score spread as a chart with an axis, not "11 need work · 31 OK · 31 good". */}
            {counted.length > 1 ? (
              <figure className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-1" data-testid="screens-score-spread">
                <ScoreHistogram scores={counted.map((r) => r.overall)} label="Screens by score" />
                <figcaption className="text-2xs leading-relaxed text-fg-muted">
                  <span className="block font-medium text-fg-secondary">Screens by score{again ? `, ${screensDate(run.started_at)}` : ''}</span>
                  <span className="block">
                    <span className="text-danger-foreground">■</span> 1–4 need work {bands.needsWork}
                  </span>
                  <span className="block">
                    <span className="text-warn-foreground">■</span> 5–6 OK with problems {bands.ok}
                  </span>
                  <span className="block">
                    <span className="text-ok-foreground">■</span> 7–10 good {bands.good}
                  </span>
                </figcaption>
              </figure>
            ) : null}
          </div>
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
          <ScreensMap
            screens={screens}
            focusKey={focus}
            onFocus={setFocus}
            shape={!run.platform || run.platform === 'web' ? 'landscape' : 'portrait'}
            verdicts={{ ...verdicts, causes: data!.causes }}
            focusFinding={focusFinding}
            scoreAnyway={(key) => <ScreensScoreAnyway key={key} {...scoreProps} keys={[key]} />}
          />
        </>
      )}
    </div>
  )
}

/** "mushi.kensaur.us", "kensaur.us/mushi-mushi/admin": an address without its scheme or a trailing slash. */
function plainAddress(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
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
  /** A folder review that lost its page was finished (open it) or stopped (reload). */
  onStalledChanged: (id: string, finished: boolean) => void
}) {
  const [ticked, setTicked] = useState<string[]>([])
  const [comparing, setComparing] = useState<[UxScorecardRun, UxScorecardRun] | null>(null)
  // A third tick replaces the oldest of the two.
  const tick = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id].slice(-2)))
  const pair = ticked.map((id) => data.runs.find((r) => r.local_run_id === id)).filter((r): r is UxScorecardRun => !!r)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Btn size="sm" variant="ghost" disabled={pair.length !== 2} onClick={() => pair.length === 2 && setComparing([pair[0]!, pair[1]!])} data-testid="screens-compare-two">
          Compare
        </Btn>
        <span className="text-sm text-fg-secondary">{pair.length === 2 ? 'Compare the two ticked checks, screen by screen.' : `Tick two checks to compare (${pair.length} of 2 ticked).`}</span>
      </div>
      {comparing ? <ScreensCompareChecks key={comparing.map((r) => r.local_run_id).join('|')} projectId={projectId} runs={comparing} onClose={() => setComparing(null)} /> : null}
      <ol className="flex flex-col gap-1.5" data-testid="screens-checks">
        {data.runs.map((r) => {
          const typical = typeof r.counts?.typical === 'number' ? r.counts.typical : null
          const shown = r.local_run_id === current
          const canTick = comparable(r)
          const screensSaved = r.saved ?? r.counts?.pages ?? 0
          return (
            <li key={r.local_run_id} className={`flex flex-wrap items-center gap-3 rounded-card border px-4 py-3 shadow-card ${shown ? 'border-brand' : 'border-edge-subtle'} bg-surface-raised`}>
              <input
                type="checkbox"
                checked={ticked.includes(r.local_run_id)}
                disabled={!canTick}
                onChange={() => tick(r.local_run_id)}
                aria-label={`Compare the check from ${screensDate(r.started_at, { time: true })}`}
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
              {typical != null ? (
                <ScoreBadge score={typical} />
              ) : r.upload?.stalled ? (
                <Badge tone="warn">review stopped</Badge>
              ) : r.status !== 'done' ? (
                <Badge tone="neutral">{runInProgress(r) ? 'checking now' : r.status}</Badge>
              ) : null}
              {shown ? (
                <Badge tone="brand">Showing</Badge>
              ) : (
                <Btn variant="ghost" size="sm" onClick={() => onOpen(r.local_run_id)}>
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
    </div>
  )
}

/** By hand, folded away: the buttons above do this for you. */
function CaptureHelp() {
  return (
    <details className="rounded-lg border border-edge-subtle bg-surface px-4 py-3 text-sm text-fg-secondary">
      <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-semibold text-fg max-sm:min-h-10">Do it by hand</summary>
      <ol className="mt-2 flex max-w-reading list-decimal flex-col gap-2 pl-5">
        <li>
          <span className="font-medium text-fg">Android phone or emulator:</span> open each screen and run{' '}
          <code className="rounded-xs bg-surface-overlay px-1 font-mono">adb exec-out screencap -p &gt; home.png</code> in Git Bash. Name each file after the screen, then drop the folder above.
        </li>
        <li>
          <span className="font-medium text-fg">Every screen at once, with its version:</span> the capture scripts in Mushi's <code className="rounded-xs bg-surface-overlay px-1 font-mono">docs/templates/ux-native/</code> write a folder (with a build.json) you can drop above.
        </li>
      </ol>
    </details>
  )
}
