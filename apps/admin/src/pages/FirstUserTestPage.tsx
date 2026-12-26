// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/FirstUserTestPage.tsx
 * PURPOSE: /first-user-test — "would a stranger get through my app?" A first-time user test (fresh-eyes
 *          runs, ADR 0053): an AI that has never seen the app tries one goal from its start page while
 *          Mushi Mushi times every step. The tests are a list beside the one being read; New test queues
 *          one for a computer of the user's (ADR 0053 amendment 2026-10-28). It used to be a tab of UX
 *          runs called "Fresh eyes", which people did not find; ?tab=fresh-eyes there redirects here.
 *
 * Data: GET /v1/admin/projects/:pid/fresh-eyes, GET …/fresh-eyes/:runId,
 *       POST …/fresh-eyes (Run now), POST …/fresh-eyes/:runId/cancel
 * Live: Realtime on ux_runs for the project.
 */

import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ComputerLine } from '../components/first-user-test/ComputerLine'
import { NewTestDrawer } from '../components/first-user-test/NewTestDrawer'
import { TestDetail } from '../components/first-user-test/TestDetail'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PersonaAvatar } from '../components/personas/PersonaAvatar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StatusMark } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneItem } from '../components/split/PaneItem'
import { BarCell } from '../components/signal/BarCell'
import { Btn, EmptyState, ErrorAlert } from '../components/ui'
import { formatSeconds, lastTestWords, runHeadline, runMark, runnerMessage, runWord, timeChange, type FreshEyesListData, type FreshEyesRunDetail, type FreshEyesRunListItem } from '../lib/freshEyes'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { formatUsd } from '../lib/personas'
import { useRealtimeReload } from '../lib/realtime'
import { useToast } from '../lib/toast'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'

/** How many tests the server sends (fresh-eyes.ts). */
const NEWEST = 30
const NO_RUNS: FreshEyesRunListItem[] = []

export function FirstUserTestPage() {
  const projectId = useActiveProjectId()
  if (projectId) return <FirstUserTests key={projectId} projectId={projectId} />
  return (
    <Frame>
      <div className={PANE_PAD}>
        <NoAppState purpose="run a first-time user test on it" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="fresh-eyes-panel">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="First-time user test"
          strip={null}
          helpTitle="What is a first-time user test?"
          helpWhatIsIt="An AI that has never seen your app opens your start page and tries to do one thing, like signing up and using the main feature. It reads only what is on screen, as a new user would. Mushi Mushi times how long your app makes it wait and read, and shows where it got stuck: an error, a dead end, a sign-up it could not pass, or a step that needs an inbox, a key or a terminal."
          helpHowToUse="Press New test, check the start page and the goal, and press Run now. Your own computer runs it; when it cannot, the page says why and gives the command that fixes it. Look around only files nothing. File what stops them turns each problem into a bug report. Pick a test in the list to see every step with its screenshot."
          helpFlowPath="/first-user-test"
        >
          {action}
        </PageHeaderBar>
      </div>
      {children}
    </div>
  )
}

function FirstUserTests({ projectId }: { projectId: string }) {
  const toast = useToast()
  const { canEditProject } = useEntitlements()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const askedPersonaId = params.get('persona')
  const [adding, setAdding] = useState(askedPersonaId !== null)
  /** A test started here; the list has it a moment later. */
  const [started, setStarted] = useState<string | null>(null)

  const path = `/v1/admin/projects/${projectId}/fresh-eyes`
  const { data, error, reload } = usePageData<FreshEyesListData>(path)
  const runs = data?.runs ?? NO_RUNS
  const picked = params.get('run')
  const show = (id: string | null) => setParams((now) => withParam(withParam(now, 'persona', null), 'run', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
  const inHand = usePaneList<FreshEyesRunListItem>({ rows: runs, idOf: (r) => r.local_run_id, picked, scopeKey: projectId, onPick: show, wide, noun: 'test' })
  // On a phone only the test that was opened is drawn, so only that one is read.
  const row = wide === false && picked === null ? null : inHand.row
  const detail = usePageData<FreshEyesRunDetail>(row ? `${path}/${row.local_run_id}` : null)
  const reloadAll = () => {
    reload()
    detail.reload()
  }
  useRealtimeReload([{ table: 'ux_runs', filter: `project_id=eq.${projectId}` }], reloadAll)

  const personaOf = (id: string | null | undefined) => (id ? (data?.personas?.find((p) => p.id === id) ?? null) : null)
  // A look around stops at sign-up on purpose, so it says nothing about the way to the goal (Home leaves it out too).
  const latest = runs.find((r) => r.status === 'done' && !r.dry_run) ?? null
  const change = latest?.ttfv_seconds != null ? timeChange(runs) : null
  // Every row's time on one scale: down the list, the tests are the chart.
  const slowest = Math.max(0, ...runs.map((r) => r.ttfv_seconds ?? 0))
  const canRun = runnerMessage(data?.runner).canRun
  const missing = inHand.missing && picked !== started

  const newTest = canEditProject ? (
    <Btn kind="save" glyph="plus" size="sm" variant="primary" className="whitespace-nowrap" onClick={() => setAdding(true)}>
      New test
    </Btn>
  ) : undefined
  const instead = !data ? (
    error ? <ErrorAlert message={error} onRetry={reload} /> : <PanelSkeleton rows={4} label="Loading first-time user tests" inCard={false} />
  ) : runs.length === 0 ? (
    <div className="flex flex-col gap-5" data-testid="fresh-eyes-none">
      <EmptyState
        title="No tests yet"
        description="An AI that has never seen your app tries one goal from your start page. You see every step, how long it took, and what stopped it."
        action={newTest}
      />
      <ReadOnlyLine />
      {canRun ? null : <ComputerLine runner={data.runner} />}
    </div>
  ) : null

  return (
    <Frame action={data && runs.length > 0 ? newTest : undefined}>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="first-user-test"
        listName="test list"
        listRef={inHand.listRef}
        listTestId="fresh-eyes-history"
        head={
          <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
            <div className="flex flex-col gap-1.5 border-b border-rule-subtle px-4 py-2.5 text-sm" data-testid="fresh-eyes-status">
              <p className="text-base font-semibold text-fg text-pretty">{lastTestWords(latest)}</p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fg-secondary empty:hidden">
                {latest?.ttfv_seconds != null ? (
                  <span title="App wait and reading time; the model's own thinking time is not counted.">
                    Time to the goal <span className="font-medium tabular-nums text-fg">{formatSeconds(latest.ttfv_seconds)}</span>
                    {change ? `, ${change}` : null}
                  </span>
                ) : null}
                {canRun ? <ComputerLine runner={data?.runner} /> : null}
              </div>
            </div>
            {canEditProject ? null : <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div>}
            {canRun ? null : <div className="border-b border-rule-subtle px-4 py-3"><ComputerLine runner={data?.runner} /></div>}
            {error ? <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert message={error} onRetry={reload} /></div> : null}
            {missing ? <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary" data-testid="fresh-eyes-missing">The test in this link is not among the newest {NEWEST}.</p> : null}
          </div>
        }
        list={
          <>
            <ul aria-label="First-time user tests">
              {runs.map((r) => {
                const persona = personaOf(r.persona_id)
                return (
                  <PaneItem
                    key={r.local_run_id}
                    id={r.local_run_id}
                    name={runHeadline(r)}
                    at={r.started_at}
                    current={wide === true && inHand.rowId === r.local_run_id}
                    to={{ search: withParam(params, 'run', r.local_run_id).toString() }}
                    onPick={() => inHand.pick(r.local_run_id)}
                    data-testid="fresh-eyes-test-row"
                  >
                    <StatusMark status={runMark(r)} label={runWord(r)} />
                    {r.goal ? <span className="min-w-0 flex-1 truncate" title={r.goal}>{r.goal}</span> : null}
                    {persona ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="fresh-eyes-history-persona">
                        <PersonaAvatar persona={persona} size="sm" decorative />
                        <span className="truncate">{persona.name}</span>
                      </span>
                    ) : null}
                    {r.dry_run ? <span>Look around</span> : null}
                    {r.ttfv_seconds != null ? <span className="ml-auto flex" aria-hidden="true" data-testid="fresh-eyes-row-time"><BarCell value={r.ttfv_seconds} max={slowest} tone="heat" widthClass="w-24 @xl:w-40" /></span> : null}
                  </PaneItem>
                )
              })}
            </ul>
            {runs.length === NEWEST ? <p className="px-4 py-3 text-sm text-fg-secondary">The newest {NEWEST} tests.</p> : null}
          </>
        }
        label="The selected test"
        itemId={inHand.rowId}
        pane={row ? (
          <TestDetail
            key={row.local_run_id}
            projectId={projectId}
            run={row}
            detail={detail.data?.run.local_run_id === row.local_run_id ? detail.data : null}
            error={detail.error}
            onRetry={detail.reload}
            persona={personaOf(row.persona_id)}
            runner={data?.runner ?? null}
            canCancel={canEditProject}
            onChanged={reloadAll}
          />
        ) : null}
        back={picked && !inHand.missing ? { label: 'Back to tests', noun: 'test', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
      />
      {adding && data && canEditProject ? (
        <NewTestDrawer
          projectId={projectId}
          data={data}
          askedPersonaId={askedPersonaId}
          onStarted={(id, reservedUsd) => {
            setAdding(false)
            setStarted(id)
            show(id)
            reload()
            toast.success('Test started', reservedUsd === null ? 'It is in the list and updates by itself.' : `It holds up to ${formatUsd(reservedUsd)} of AI budget. What it does not use comes back when it ends.`)
          }}
          onClose={() => {
            setAdding(false)
            if (askedPersonaId !== null) setParams((now) => withParam(now, 'persona', null), { replace: true })
          }}
        />
      ) : null}
    </Frame>
  )
}
