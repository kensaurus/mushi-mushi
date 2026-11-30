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

import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Badge, Btn, EmptyState, Loading, SegmentedControl, StatCard } from '../components/ui'
import { formatRelative } from '../components/ui/metrics'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { ScreensAdd } from '../components/screens/ScreensAdd'
import { ScreensSiteCheck, type SiteRetry } from '../components/screens/ScreensSiteCheck'
import { ScreensAutoCapture } from '../components/screens/ScreensAutoCapture'
import { failedNewestRun, failedRetryKind, ScreensFailedCheck, siteRetryViewport } from '../components/screens/ScreensFailedCheck'
import { ScreensMap, type MapScreen } from '../components/screens/ScreensMap'
import { usePageData } from '../lib/usePageData'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { downloadScreensZip, lastAttemptFor } from '../lib/screens'
import { compareBuilds, runProvenance } from '../lib/screensProvenance'
import { comparisonLine, runPlatformLabel, runTypical, scoreTone, screenProblems, type UxScorecardData } from '../lib/uxScorecard'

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
  const q = usePageData<ScreensData>(`/v1/admin/projects/${projectId}/ux-scorecard?shots=1${runId ? `&run=${encodeURIComponent(runId)}` : ''}`)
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

  if (q.loading && !data) return <div className={PAGE_CONTENT_STACK}>{header}<Loading text="Loading screens…" /></div>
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
  const counted = data!.rows.filter((r) => !r.sameAs)
  const summary = data!.summary ?? {
    screens: counted.length,
    duplicates: data!.rows.length - counted.length,
    typical,
    bands: { needsWork: counted.filter((r) => r.overall <= 4).length, ok: counted.filter((r) => r.overall >= 5 && r.overall <= 6).length, good: counted.filter((r) => r.overall >= 7).length },
    serious: counted.reduce((n, r) => n + screenProblems(r).serious, 0),
    other: counted.reduce((n, r) => n + screenProblems(r).other, 0),
    manyScreens: data!.causes.filter((c) => c.kind === 'shared' && c.pages.length > 1).length,
    contradictions: data!.causes.filter((c) => c.kind === 'contradiction').length,
  }
  const compare = data!.compare ?? null
  // The server's order: serious first, then what one fix is worth on distinct screens.
  const topCauses = data!.causes.slice(0, 5)
  const shotsWithUrl = screens.filter((s) => s.url).map((s) => ({ key: s.key, url: s.url! }))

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
      {view === 'checks' ? (
        <PastChecks data={data!} current={run.local_run_id} appName={appName} onOpen={(id) => set({ run: id, view: null })} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-fg-muted" data-testid="screens-check-line">
              Check from {formatRelative(run.started_at)} · {runProvenance(run, appName)}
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
            <StatCard label="Serious problems" value={summary.serious} detail="High impact, seen on the screen" />
            <StatCard
              label="On many screens"
              value={summary.manyScreens}
              detail={summary.contradictions ? `${summary.contradictions} where screens disagree` : 'Problems seen on 2 or more screens'}
            />
          </div>
          {compare && compare.compared > 0 ? (
            <p className="text-xs text-fg-secondary" data-testid="screens-compare">
              Compared {compare.compared} {compare.compared === 1 ? 'screen' : 'screens'} with the check on {new Date(compare.at).toLocaleDateString()}
              {/* Which builds are compared: "1.116.0 (build 1116) → 1.117.0 (build 1117)". */}
              {compareBuilds(data!.runs.find((r) => r.local_run_id === compare.runId) ?? null, run)}: {comparisonLine(compare)}.
            </p>
          ) : null}
          {data!.oldRule ? <p className="text-2xs text-fg-muted">Some screens were scored with the old rule and show their first score.</p> : null}
          {topCauses.length ? (
            <section aria-label="Fix these first" className="rounded-md border border-edge-subtle bg-surface p-3">
              <h2 className="mb-2 text-sm font-semibold text-fg">Fix these first</h2>
              <ol className="flex flex-col gap-1.5">
                {topCauses.map((c) => (
                  <li key={c.patternKey} className="flex flex-wrap items-start gap-2 text-xs">
                    <Badge tone={c.serious ? 'danger' : 'neutral'}>{c.serious ? 'Serious' : 'Other'}</Badge>
                    <span className="min-w-0 flex-1 text-fg">
                      <span className="font-semibold">{c.title}</span>
                      <span className="text-fg-secondary"> · {c.fix}</span>
                    </span>
                    <Btn variant="ghost" size="sm" onClick={() => setFocus(c.pages[0]?.key ?? null)}>
                      Seen on {c.screens ?? c.pages.length} {(c.screens ?? c.pages.length) === 1 ? 'screen' : 'screens'}
                    </Btn>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          <ScreensMap screens={screens} focusKey={focus} onFocus={setFocus} />
        </>
      )}
    </div>
  )
}

function PastChecks({ data, current, appName, onOpen }: { data: ScreensData; current: string; appName: string; onOpen: (id: string) => void }) {
  return (
    <ol className="flex flex-col gap-1.5" data-testid="screens-checks">
      {data.runs.map((r) => {
        const typical = typeof r.counts?.typical === 'number' ? r.counts.typical : null
        return (
          <li key={r.local_run_id} className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 ${r.local_run_id === current ? 'border-brand' : 'border-edge-subtle'} bg-surface`}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-fg">{formatRelative(r.started_at)}{runPlatformLabel(r) ? ` · ${runPlatformLabel(r)}` : ''}</span>
              <span className="block truncate text-2xs text-fg-muted">{runProvenance(r, appName)}</span>
            </span>
            {/* What was saved, not what was sent: a refused upload of 24 saved 0. */}
            <span className="text-xs text-fg-secondary">{r.saved ?? r.counts?.pages ?? 0} {(r.saved ?? r.counts?.pages ?? 0) === 1 ? 'screen' : 'screens'}</span>
            {typical != null ? <Badge tone={scoreTone(typical)}>{typical}/10</Badge> : r.status !== 'done' ? <Badge tone="neutral">{r.status}</Badge> : null}
            <Btn variant="ghost" size="sm" onClick={() => onOpen(r.local_run_id)} disabled={r.local_run_id === current}>
              {r.local_run_id === current ? 'Open now' : 'Open'}
            </Btn>
          </li>
        )
      })}
    </ol>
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
