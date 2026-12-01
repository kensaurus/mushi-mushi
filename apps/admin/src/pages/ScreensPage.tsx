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
 * Data: GET /v1/admin/projects/:pid/ux-scorecard?shots=1[&run=<id>] (the UX
 *       scorecard, ADR 0067/0073, plus a signed picture per screen).
 */

import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, EmptyState, Loading, SegmentedControl, StatCard } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ScreensAdd } from '../components/screens/ScreensAdd'
import { ScreensSiteCheck, type SiteRetry } from '../components/screens/ScreensSiteCheck'
import { ScreensAutoCapture } from '../components/screens/ScreensAutoCapture'
import { ScreensCauses, type CauseFilter } from '../components/screens/ScreensCauses'
import { ScreensCompareChecks } from '../components/screens/ScreensCompareChecks'
import { ScreensRunningCheck } from '../components/screens/ScreensRunningCheck'
import { failedNewestRun, failedRetryKind, ScreensFailedCheck, siteRetryViewport } from '../components/screens/ScreensFailedCheck'
import { ScreensMap, type MapScreen } from '../components/screens/ScreensMap'
import { usePageData } from '../lib/usePageData'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { downloadScreensZip, lastAttemptFor } from '../lib/screens'
import { compareBuilds, runProvenance } from '../lib/screensProvenance'
import {
  causeIsSerious,
  compareSummary,
  isNotReady,
  latestFinishedRun,
  manyScreenCauses,
  pagesKnownLine,
  runInProgress,
  runPlatformLabel,
  runTypical,
  scoreTone,
  screenProblems,
  screensDate,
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
  const runId = params.get('run')
  const view = (VIEWS.find((v) => v.id === params.get('view'))?.id ?? 'overview') as View
  // While a new check runs, Overview keeps the last finished one (live walk 2026-12-01: the
  // half-done check replaced it, "Screens 0"). Kept in state, not the address, so the page
  // moves to the new check by itself once it finishes.
  const [finishedRun, setFinishedRun] = useState<string | null>(null)
  const shownRunId = runId ?? finishedRun
  const q = usePageData<ScreensData>(`/v1/admin/projects/${projectId}/ux-scorecard?shots=1${shownRunId ? `&run=${encodeURIComponent(shownRunId)}` : ''}`)
  const fallbackRun = !runId && !finishedRun && q.data?.run && runInProgress(q.data.run) ? latestFinishedRun(q.data.runs) : null
  useEffect(() => {
    if (fallbackRun && fallbackRun.local_run_id !== q.data?.run?.local_run_id) setFinishedRun(fallbackRun.local_run_id)
  }, [fallbackRun?.local_run_id])
  // Nothing runs any more (it finished while this page looked elsewhere): back to the newest check.
  const stillRunning = q.data ? q.data.runs.some((r) => runInProgress(r)) : true
  useEffect(() => {
    if (finishedRun && !stillRunning) setFinishedRun(null)
  }, [finishedRun, stillRunning])
  const causeFilter = (['serious', 'many'] as const).find((f) => f === params.get('causes')) ?? 'all'
  const [focus, setFocus] = useState<string | null>(null)
  const [zipping, setZipping] = useState<string | null>(null)
  // "Try again" really retries (live walk 2026-12-01: it only switched tabs).
  const [siteRetry, setSiteRetry] = useState<SiteRetry | null>(null)
  const [pickNonce, setPickNonce] = useState(0)
  const [filesReady, setFilesReady] = useState(false)

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v == null) next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace: true })
  }

  const data = q.data
  const run = data?.run ?? null
  const screens: MapScreen[] = useMemo(() => {
    if (!data) return []
    const rows = new Map(data.rows.map((r) => [r.key, r]))
    const keys = [...new Set([...data.rows.map((r) => r.key), ...(data.unscored ?? []).map((u) => u.key), ...Object.keys(data.shots ?? {})])]
    return keys.map((key) => {
      const row = rows.get(key) ?? null
      const label = row?.label ?? data.unscored?.find((u) => u.key === key)?.label ?? key
      return { key, label, url: data.shots?.[key] ?? null, row }
    })
  }, [data])
  // The app's own name, for Claude's review ("glot.it", not "this app") and the zip's
  // file name. A first upload has no earlier run to read it from (live test 2026-11-30).
  const projects = usePageData<ProjectsList>('/v1/admin/projects')
  const appName = projectName(projects.data, projectId) ?? 'this app'

  const header = (
    <PageHeaderBar
      title="Screens"
      helpTitle="What is this page?"
      helpWhatIsIt="Every screen of your app in one place, laid out like a site map, each with Claude's review beside it: what is confusing, broken or inconsistent, and how to fix it. Each check is kept, so you can see whether a release made things better."
      helpHowToUse="Add screens: drop a folder of screenshots (from a phone, an emulator or a capture script). Claude reviews each one. Click a screen to read its review. Download them all as a zip. After a fix, add the new screens again and compare."
      helpFlowPath="/screens"
    />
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
    set({ view: 'add', run: null, retry: retryKind === 'files' ? '1' : null })
    if (retryKind === 'site' && failed.start_url) setSiteRetry({ url: failed.start_url, viewport: siteRetryViewport(failed), at: Date.now() })
    if (retryKind === 'pick') setPickNonce((n) => n + 1)
  }
  // Retrying, the line has done its job: the check's own progress (or the files) take over.
  const showFailed = !siteRetry && !(view === 'add' && params.get('retry'))
  const failedLine = failed && retryKind && showFailed ? <ScreensFailedCheck run={failed} kind={retryKind} onRetry={retry} /> : null
  const newest = data?.runs[0] ?? null
  const add = (
    <ScreensAdd
      key={params.get('retry') ?? 'new'}
      projectId={projectId}
      appName={appName}
      initial={params.get('retry') === '1' ? retryFiles : null}
      last={newest ? { appVersion: data?.runs.find((r) => r.app_version)?.app_version ?? null, platform: newest.platform ?? null, device: newest.device ?? null } : null}
      onDone={(id) => { set({ run: id, view: null, retry: null }); q.reload() }}
      onFailed={() => q.reload()}
      // One dark button per view: a failed check's retry leads, then Review once screens are in.
      primary={!failedLine}
      pickNonce={pickNonce}
      onReadyChange={setFilesReady}
    />
  )

  // Swapping a running check for the last finished one: wait for it rather than flash the half-done one.
  const switching = !q.error && (!!fallbackRun || (!!shownRunId && !!data?.run && data.run.local_run_id !== shownRunId))
  if ((q.loading && !data) || switching) return <div className={PAGE_CONTENT_STACK}>{header}<Loading text="Loading screens…" /></div>
  if (q.error && !data) return <div className={PAGE_CONTENT_STACK}>{header}<PageLoadError error={q.error} resource="screens" endpoint={`/v1/admin/projects/${projectId}/ux-scorecard`} onRetry={q.reload} /></div>

  // First visit (or only checks that saved nothing): the only thing on the page is how to add screens.
  if (!run || view === 'add' || (run.saved === 0 && !runId)) {
    return (
      <div className={PAGE_CONTENT_STACK}>
        {header}
        {run ? tabs : null}
        {failedLine}
        <section className="flex flex-col gap-3">
          {!run || run.saved === 0 ? (
            <div>
              <h2 className="text-base font-semibold text-fg">See every screen of your app, and what to fix</h2>
              <p className="text-sm text-fg-secondary">Add your app's screenshots. Claude reviews each one, and you get a map of every screen with its problems and fixes beside it.</p>
            </div>
          ) : null}
          <ScreensSiteCheck
            projectId={projectId}
            primary={!failedLine && !filesReady}
            retry={siteRetry}
            onDone={(id) => { setSiteRetry(null); set({ run: id, view: null, retry: null }); q.reload() }}
            onFailed={() => { setSiteRetry(null); q.reload() }}
          />
          <ScreensAutoCapture projectId={projectId} />
          <h3 className="text-sm font-semibold text-fg">Or add your own screenshots</h3>
          {add}
          <CaptureHelp />
        </section>
      </div>
    )
  }

  const typical = runTypical(data!)
  const duplicates = data!.rows.filter((r) => r.sameAs).length
  const counted = data!.rows.filter((r) => !r.sameAs && !isNotReady(r))
  const summary = data!.summary ?? {
    screens: counted.length,
    duplicates,
    typical,
    bands: { needsWork: counted.filter((r) => r.overall <= 4).length, ok: counted.filter((r) => r.overall >= 5 && r.overall <= 6).length, good: counted.filter((r) => r.overall >= 7).length },
    serious: counted.reduce((n, r) => n + screenProblems(r).serious, 0),
    other: counted.reduce((n, r) => n + screenProblems(r).other, 0),
    manyScreens: manyScreenCauses(data!.causes, data!.rows).length,
    contradictions: data!.causes.filter((c) => c.kind === 'contradiction').length,
  }
  const compare = data!.compare ?? null
  const compareRun = compare ? (data!.runs.find((r) => r.local_run_id === compare.runId) ?? null) : null
  const compared = compare ? compareSummary(compare, compareRun, run) : null
  // A tile counts exactly what its list shows: both are read from the same causes, in the
  // server's order (serious first, then what one fix is worth on distinct screens).
  const seriousCauses = data!.causes.filter(causeIsSerious)
  const manyCauses = manyScreenCauses(data!.causes, data!.rows)
  const listedCauses = causeFilter === 'serious' ? seriousCauses : causeFilter === 'many' ? manyCauses : data!.causes
  const filterLink = (f: CauseFilter) => {
    const next = new URLSearchParams(params)
    if (f === 'all') next.delete('causes')
    else next.set('causes', f)
    const s = next.toString()
    return `/screens${s ? `?${s}` : ''}`
  }
  const shotsWithUrl = screens.filter((s) => s.url).map((s) => ({ key: s.key, url: s.url! }))
  const pagesLine = pagesKnownLine(run)
  const runningLine = (
    <ScreensRunningCheck
      projectId={projectId}
      runs={data!.runs}
      onFinished={() => {
        // The new check is done: show it (the default check again), or reload when it already is.
        if (finishedRun) setFinishedRun(null)
        else q.reload()
      }}
    />
  )

  const zip = async () => {
    setZipping('0')
    const day = (run.started_at ?? new Date().toISOString()).slice(0, 10)
    const name = `${appName.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'app'}-screens-${day}.zip`
    await downloadScreensZip(shotsWithUrl, name, (d, t) => setZipping(`${d}/${t}`))
    setZipping(null)
  }

  return (
    <div className={PAGE_CONTENT_STACK}>
      {header}
      {tabs}
      {failedLine}
      {runningLine}
      {view === 'checks' ? (
        <PastChecks projectId={projectId} data={data!} current={run.local_run_id} appName={appName} onOpen={(id) => set({ run: id, view: null })} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-fg-muted" data-testid="screens-check-line">
              Check from {screensDate(run.started_at, { time: true })} · {runProvenance(run, appName)}
              {pagesLine ? ` · ${pagesLine}` : ''}
              {run.status !== 'done' ? ` · ${run.status}` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <Btn variant="ghost" size="sm" onClick={() => void zip()} loading={zipping != null} disabled={!shotsWithUrl.length}>
                {zipping ? `Zipping ${zipping}` : shotsWithUrl.length ? `Download all ${shotsWithUrl.length} (.zip)` : 'Download all (.zip)'}
              </Btn>
              <Btn size="sm" variant={failedLine ? 'ghost' : 'primary'} onClick={() => set({ view: 'add' })}>Check new screens</Btn>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4" data-testid="screens-summary">
            <StatCard label="Screens" value={summary.screens} detail={summary.duplicates ? `${summary.duplicates} ${summary.duplicates === 1 ? 'duplicate' : 'duplicates'} set aside` : 'No duplicates'} />
            <StatCard
              label="Typical score"
              value={summary.typical != null ? `${summary.typical}/10` : '—'}
              detail={`${summary.bands.needsWork} need work · ${summary.bands.ok} OK with problems · ${summary.bands.good} good`}
            />
            {/* Problems to fix, counted once each (not once per screen): the list below, filtered. */}
            <StatCard label="Serious problems" value={seriousCauses.length} detail="High impact, seen on the screen" to={filterLink('serious')} />
            <StatCard
              label="On many screens"
              value={manyCauses.length}
              detail={summary.contradictions ? `${summary.contradictions} where screens disagree` : 'Problems seen on 2 or more screens'}
              to={filterLink('many')}
            />
          </div>
          {compare && compared && compare.compared > 0 ? (
            <p className="text-xs text-fg-secondary" data-testid="screens-compare">
              Compared {compare.compared} {compare.compared === 1 ? 'screen' : 'screens'} with the check on {screensDate(compare.at, { time: true })}
              {/* Which builds are compared: "1.116.0 (build 1116) → 1.117.0 (build 1117)". The same version: no build pair, the note says why. */}
              {compared.noise ? '. ' : `${compareBuilds(compareRun, run)}: `}
              {compared.text}.
            </p>
          ) : null}
          {data!.oldRule ? <p className="text-2xs text-fg-muted">Some screens were scored with the old rule and show their first score.</p> : null}
          <ScreensCauses
            key={causeFilter}
            causes={listedCauses}
            rows={data!.rows}
            filter={causeFilter}
            onFilter={(f) => set({ causes: f === 'all' ? null : f })}
            onOpenScreen={setFocus}
          />
          <ScreensMap screens={screens} focusKey={focus} onFocus={setFocus} />
        </>
      )}
    </div>
  )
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
function PastChecks({ projectId, data, current, appName, onOpen }: { projectId: string; data: ScreensData; current: string; appName: string; onOpen: (id: string) => void }) {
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
        <span className="text-2xs text-fg-muted">{pair.length === 2 ? 'Compare the two ticked checks, screen by screen.' : `Tick two checks to compare (${pair.length} of 2 ticked).`}</span>
      </div>
      {comparing ? <ScreensCompareChecks key={comparing.map((r) => r.local_run_id).join('|')} projectId={projectId} runs={comparing} onClose={() => setComparing(null)} /> : null}
      <ol className="flex flex-col gap-1.5" data-testid="screens-checks">
        {data.runs.map((r) => {
          const typical = typeof r.counts?.typical === 'number' ? r.counts.typical : null
          const shown = r.local_run_id === current
          const canTick = comparable(r)
          const screensSaved = r.saved ?? r.counts?.pages ?? 0
          return (
            <li key={r.local_run_id} className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 ${shown ? 'border-brand' : 'border-edge-subtle'} bg-surface`}>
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
                <span className="block truncate text-2xs text-fg-muted">
                  {runProvenance(r, appName)}
                  {pagesKnownLine(r) ? ` · ${pagesKnownLine(r)}` : ''}
                </span>
              </span>
              {/* What was saved, not what was sent: a refused upload of 24 saved 0. */}
              <span className="text-xs text-fg-secondary">
                {screensSaved} {screensSaved === 1 ? 'screen' : 'screens'}
              </span>
              {typical != null ? <Badge tone={scoreTone(typical)}>{typical}/10</Badge> : r.status !== 'done' ? <Badge tone="neutral">{runInProgress(r) ? 'checking now' : r.status}</Badge> : null}
              {shown ? (
                <Badge tone="brand">Showing</Badge>
              ) : (
                <Btn variant="ghost" size="sm" onClick={() => onOpen(r.local_run_id)}>
                  Open
                </Btn>
              )}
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
    <details className="rounded-md border border-edge-subtle bg-surface p-3 text-xs text-fg-secondary">
      <summary className="cursor-pointer text-sm font-semibold text-fg">Do it by hand</summary>
      <ol className="mt-2 flex list-decimal flex-col gap-2 pl-4">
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
