/**
 * FILE: apps/admin/src/pages/UxRunsPage.tsx
 * PURPOSE: UX runs (Plan 021, ADR 0020). `mushi ux run --sync` runs a coding
 *          agent over every screen of the app on the developer's machine (or
 *          "Run in the cloud" on the repo's GitHub Actions) and mirrors the
 *          burndown here, live. The open run leads: what it did in one line,
 *          one mark per screen, and its pull request to read and merge; every
 *          other run has the same marks in the list.
 *
 * Data: GET /v1/admin/projects/:pid/ux-runs, GET …/ux-runs/:runId
 * Live: Realtime on ux_runs + ux_surfaces for the active project.
 *
 * The first-time user test (fresh-eyes runs) was a tab here; it has its own
 * page now (/first-user-test), and ?tab=fresh-eyes redirects there.
 *
 * ?view=scorecard shows the UX scorecard (ADR 0067): every page scored on a
 * written rubric, worst first, and the root causes across pages.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { Btn, Callout, Loading, SegmentedControl, PanelGroup } from '../components/ui'
import { formatRelative } from '../components/ui/metrics'
import { PageLoadError } from '../components/PageLoadError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StateMarks } from '../components/signal/StateMarks'
import { screenMark, UxRunState, UxScreenState } from '../components/ux-runs/UxScreenState'
import { UxStartRunCard } from '../components/ux-runs/UxStartRunCard'
import { UxRunProgress } from '../components/ux-runs/UxRunProgress'
import { UxRunPullRequest } from '../components/ux-runs/UxRunPullRequest'
import { UxSurfaceDetail } from '../components/ux-runs/UxSurfaceDetail'
import { UxScorecardView } from '../components/ux-runs/UxScorecardView'
import { useEntitlements } from '../lib/useEntitlements'
import { asUserRetry } from '../lib/userRetry'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useNow } from '../lib/useNow'
import { keepPictureLinks, sortSurfaces, statusesOf, uxKeptEdits, uxShownCounts, uxShownRun, uxShownStatus, type UxPictureLinks, type UxRunDetail, type UxRunListItem, type UxShownRun } from '../lib/uxRuns'
import { HelpNote } from '../components/ui/HelpNote'

export function UxRunsPage() {
  const projectId = useActiveProjectId()
  const [params] = useSearchParams()
  // Old links (the Home light, bookmarks) to the tab the first-time user test used to be.
  if (params.get('tab') === 'fresh-eyes') return <Navigate to="/first-user-test" replace />
  if (!projectId) {
    return (
      <div className="flex flex-1 flex-col">
        <PageHeaderBar title="Screen repairs" />
        <NoAppState purpose="see its screen repairs" />
      </div>
    )
  }
  if (params.get('view') === 'scorecard') return <ProjectUxScorecard key={projectId} projectId={projectId} />
  return <ProjectUxRuns key={projectId} projectId={projectId} />
}

/** Runs | Scorecard: two views of the same page, kept in ?view= so a link opens either. */
function UxViewSwitch({ view }: { view: 'runs' | 'scorecard' }) {
  const [params, setParams] = useSearchParams()
  return (
    <SegmentedControl
      appearance="tabs"
      ariaLabel="Screen repairs sections"
      value={view}
      options={[
        { id: 'runs', label: 'Agent runs' },
        { id: 'scorecard', label: 'Scorecard' },
      ]}
      onChange={(v) => {
        const next = new URLSearchParams(params)
        next.delete('run')
        if (v === 'scorecard') next.set('view', 'scorecard')
        else next.delete('view')
        setParams(next, { replace: true })
      }}
    />
  )
}

function ProjectUxScorecard({ projectId }: { projectId: string }) {
  const [params, setParams] = useSearchParams()
  return (
    <div className={PAGE_CONTENT_STACK}>
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={<UxViewSwitch view="scorecard" />}
        title="Screen repairs"
        helpTitle="What is the UX scorecard?"
        helpWhatIsIt="Every page of your app, scored 1 to 10 on a written rubric: clarity, hierarchy, consistency, loading/empty/error states, truthfulness, copy, accessibility and speed. A page's score follows its worst problem. Problems that repeat across pages are grouped into one root cause, so one fix lifts many pages."
        helpHowToUse="Run npx mushi-mushi ux scorecard --url <your app> --sync on your computer. For pages behind a sign-in, sign in once with npx mushi-mushi ux login --url <your app>, then add --signed-in. Read the root causes first; each says where to fix it. Add --file to file the top ones as bugs (one per cause, at most five a run). Run it again after a fix to see each page's trend."
        helpFlowPath="/ux-runs"
      />
      </div>
      <PanelGroup>
      <ReadOnlyLine />
      <UxScorecardView
        projectId={projectId}
        runId={params.get('run')}
        onPickRun={(id) => {
          const next = new URLSearchParams(params)
          next.set('run', id)
          setParams(next, { replace: true })
        }}
      />
      </PanelGroup>
    </div>
  )
}

function ProjectUxRuns({ projectId }: { projectId: string }) {
  const listPath = `/v1/admin/projects/${projectId}/ux-runs`
  // A viewer starts, mirrors, merges and files nothing (ux-runs.ts, ux-cloud.ts).
  const { canEditProject } = useEntitlements()
  const list = usePageData<{ runs: UxRunListItem[] }>(listPath)
  const runs = list.data?.runs ?? []
  // ?run=<local run id> opens that run; the studio links here with it.
  const [params, setParams] = useSearchParams()
  const chosen = params.get('run')
  const setChosen = (id: string) => {
    const next = new URLSearchParams(params)
    next.set('run', id)
    setParams(next, { replace: true })
  }
  const [showOlder, setShowOlder] = useState(false)
  const runId = chosen ?? runs[0]?.local_run_id ?? null
  const shownRuns = showOlder ? runs : runs.slice(0, RUN_LIST_LIMIT)
  const detail = usePageData<UxRunDetail>(runId ? `${listPath}/${runId}` : null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  useRealtimeReload(
    [
      { table: 'ux_runs', filter: `project_id=eq.${projectId}` },
      { table: 'ux_surfaces', filter: `project_id=eq.${projectId}` },
    ],
    () => {
      list.reload()
      detail.reload()
    },
  )

  const now = useNow(30_000, runs.some((r) => r.status === 'running'))
  const run = detail.data?.run
  const shownRun: UxShownRun = run ? uxShownRun(run, now) : 'done'
  const live = shownRun === 'running'
  const links = useRef<UxPictureLinks>(new Map())
  const read = useMemo(() => (detail.data ? keepPictureLinks(links.current, detail.data, Date.now()) : null), [detail.data])
  const surfaces = useMemo(() => sortSurfaces((read?.surfaces ?? []).map((s) => ({ ...s, status: uxShownStatus(s.status, shownRun) }))), [read, shownRun])
  // The links live an hour: a picture that does not load gets a new one, at most once a minute.
  const askedAgain = useRef(0)
  const reloadDetail = detail.reload
  const readPicturesAgain = useCallback(() => {
    if (Date.now() - askedAgain.current < 60_000) return
    askedAgain.current = Date.now()
    links.current.clear()
    reloadDetail()
  }, [reloadDetail])
  const currentKey = live ? (run?.current_surface ?? null) : null
  // Follow the screen the agent is on until someone picks one.
  const selected = surfaces.find((s) => s.surface_key === selectedKey) ?? surfaces.find((s) => s.surface_key === currentKey) ?? surfaces[0] ?? null
  const hasRuns = runs.length > 0
  const [starting, setStarting] = useState(false)
  // One filled button: the open pull request's, else "Start another run", else the one in the card it opens.
  const prWaits = Boolean(run?.pr_url) && run?.pr_state !== 'merged'
  const detailRef = useRef<HTMLDivElement>(null)
  const openScreen = (key: string) => {
    setSelectedKey(key)
    // Where the screen is under the list, it is out of sight: bring it up.
    const at = detailRef.current
    if (at && at.getBoundingClientRect().top > window.innerHeight - 160) at.scrollIntoView({ block: 'start' })
  }
  const keptEdits = uxKeptEdits(detail.data?.iterations ?? [])

  return (
    <div className={PAGE_CONTENT_STACK}>
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={<UxViewSwitch view="runs" />}
        title="Screen repairs"
        helpTitle="What is a UX run?"
        helpWhatIsIt="Your coding agent (Claude Code, Cursor, Codex) works through every page, tab and dialog of your app on your machine, or on your repo's GitHub Actions with a Cursor Cloud agent, one screen at a time, in a separate git branch. An edit is kept only if accessibility, layout and console measurements did not get worse. Screens a kept change moved elsewhere are flagged."
        helpHowToUse="Press Start another run: the studio (mushi ux ui) runs on your own computer, or start a cloud run. This page mirrors the run and merges its PR; it cannot open the studio for you. Start with screens marked Moved by another fix or Rolled back. File anything you want fixed as a bug. Review the branch, open it as a draft PR from the studio, and merge it here once its required checks pass. Nothing merges until you confirm."
        helpFlowPath="/ux-runs"
      />
      </div>
      <PanelGroup>

        <PagePosture
          slots={[
            {
              priority: POSTURE_PRIORITY.status,
              show: detail.data != null && run != null,
              children: run && detail.data ? (
                <div data-first-section="">
                  <UxRunProgress run={run} surfaces={surfaces} onOpen={openScreen}>
                    {run.pr_url && runId ? (
                      <UxRunPullRequest
                        key={runId}
                        projectId={projectId}
                        runId={runId}
                        run={run}
                        first={prWaits && !starting}
                        onMerged={() => {
                          detail.reload()
                          list.reload()
                        }}
                      />
                    ) : run.branch && (live || keptEdits > 0 || (run.counts?.accepted ?? 0) > 0) ? (
                      <HelpNote className="text-sm text-fg-secondary" label="How to open a draft PR" lead={keptEdits > 0 ? <>{keptEdits} {keptEdits === 1 ? 'edit is' : 'edits are'} kept on <code className="font-mono">{run.branch}</code>.</> : <>Kept changes are on <code className="font-mono">{run.branch}</code>.</>}>
                        When you are happy with them, open a draft PR with the Open draft PR button in the studio (<code className="font-mono">mushi ux ui</code>).
                      </HelpNote>
                    ) : null}
                    {canEditProject ? (
                      <Btn kind="run" size="md" variant={prWaits || starting || live ? 'ghost' : 'primary'} className="self-start" aria-expanded={starting} onClick={() => setStarting((v) => !v)}>
                        Start another run
                      </Btn>
                    ) : null}
                  </UxRunProgress>
                </div>
              ) : null,
            },
          ]}
        />

        {list.error && <PageLoadError error={list.error} resource="screen repairs" endpoint={listPath} onRetry={list.reload} />}
        {list.loading && !list.data && <Loading text="Loading screen repairs…" />}

        <ReadOnlyLine />
        {canEditProject && list.data && (!hasRuns || starting) && <UxStartRunCard hasRuns={hasRuns} projectId={projectId} newestRun={runs[0]?.local_run_id ?? null} onRead={list.reload} />}
        {!canEditProject && list.data && runs.length === 0 && <p className="text-sm text-fg-secondary">No runs yet.</p>}
        {canEditProject && list.data && runs.length === 0 && (
          <p className="text-sm text-fg-secondary">
            Exploring your app never sends a write request. Sign-in screens: run <code>mushi ux login --url http://localhost:5173</code> first.
          </p>
        )}

        {runs.length > 0 && (
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            <nav aria-label="Runs" className="layout-section flex shrink-0 flex-col gap-1 lg:w-72">
              {shownRuns.map((r) => {
                const as = uxShownRun(r, now)
                return (
                <div key={r.id} className={`relative rounded-sm px-3 py-2 text-sm ${r.local_run_id === runId ? 'bg-accent-muted' : 'hover:bg-surface-hover'}`} data-testid="ux-run-row">
                  <button
                    type="button"
                    onClick={() => {
                      setChosen(r.local_run_id)
                      setSelectedKey(null)
                    }}
                    aria-current={r.local_run_id === runId}
                    // The whole row opens the run; the marks under the words are a picture of it.
                    className="flex w-full flex-col gap-0.5 text-left after:absolute after:inset-0 after:rounded-sm focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand"
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="font-medium text-fg">{formatRelative(r.started_at)}</span>
                      <UxRunState status={as} />
                    </span>
                    <span className="text-fg-secondary">{runSummary(r, as)}</span>
                  </button>
                  <StateMarks label="Its screens" counts={false} className="-ml-1.5" marks={statusesOf(uxShownCounts(r.counts, as)).map((s, i) => screenMark(String(i), `Screen ${i + 1}`, s))} />
                </div>
                )
              })}
              {runs.length > RUN_LIST_LIMIT && (
                <button type="button" onClick={() => setShowOlder((v) => !v)} className="px-3 py-1 text-left text-xs text-fg-muted underline">
                  {showOlder ? 'Show fewer' : `Show ${runs.length - RUN_LIST_LIMIT} older`}
                </button>
              )}
            </nav>

            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {detail.error && <PageLoadError error={detail.error} resource="this run" endpoint={`${listPath}/${runId}`} onRetry={detail.reload} />}
              {detail.data?.pictures_unread ? (
                <Callout tone="warn">
                  <span className="flex flex-wrap items-center gap-2">
                    The pictures could not be read just now. The rest of this run is here.
                    <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => asUserRetry(detail.reload)}>Try again</Btn>
                  </span>
                </Callout>
              ) : null}
              <div className="flex flex-col gap-3 xl:flex-row xl:items-start">
                <ul aria-label="Screens" className="flex shrink-0 flex-col gap-1 xl:w-80">
                  {surfaces.map((s) => {
                                        const active = s.surface_key === selected?.surface_key
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => openScreen(s.surface_key)}
                          aria-current={active}
                          className={`flex w-full items-center justify-between gap-2 rounded-sm px-3 py-2 text-left text-sm ${active ? 'bg-accent-muted' : 'hover:bg-surface-hover'}`}
                        >
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 truncate font-medium text-fg">
                              <span className="truncate">{s.label}</span>
                            </span>
                            <span className="block truncate text-xs text-fg-muted">{s.path}</span>
                          </span>
                          <UxScreenState status={s.status} />
                        </button>
                      </li>
                    )
                  })}
                </ul>
                {selected && runId && (
                  <div ref={detailRef} className="min-w-0 flex-1">
                    <UxSurfaceDetail
                      key={selected.id}
                      projectId={projectId}
                      runId={runId}
                      surface={selected}
                      iterations={(read?.iterations ?? []).filter((i) => i.surface_id === selected.id)}
                      workingAttempt={selected.surface_key === currentKey ? (run?.current_attempt ?? null) : null}
                      picturesUnread={detail.data?.pictures_unread === true}
                      onPictureBroken={readPicturesAgain}
                      onFiled={detail.reload}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      <p className="text-sm text-fg-secondary">
        Want to know if a new user gets through your app? That is the <Link className="text-link underline underline-offset-2" to="/first-user-test">first-time user test</Link>.
      </p>
      </PanelGroup>
    </div>
  )
}

const RUN_LIST_LIMIT = 8

/** "3 screens · 2 improved" from a run's per-status counts; a run that reached no screen says so. */
function runSummary(r: UxRunListItem, as: UxShownRun): string {
  const screens = Object.values(r.counts ?? {}).reduce((n, c) => n + (c ?? 0), 0)
  const improved = r.counts?.accepted ?? 0
  if (screens === 0) return as === 'running' ? 'Starting' : as === 'done' ? 'No screens to work on' : 'Stopped before any screen'
  return `${screens} screen${screens === 1 ? '' : 's'} · ${improved} improved`
}
