// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/QaCoveragePage.tsx
 * PURPOSE: /qa-coverage — the scheduled tests: a user flow in plain words that runs on a timer. The list
 *          has the worst first and stays beside the test being read (ADR 0153): why it failed or was
 *          skipped, its runs and its set-up. Tests Mushi Mushi wrote wait in the same list for a person.
 *          The tabs are the address's `?tab=`; `?story=` and `?run=` open one test and one of its runs.
 *
 * Data: GET /v1/admin/projects/:pid/qa-coverage (and /stats for the runs in progress),
 *       GET /v1/admin/inventory/:pid/stories/pending-review (only with user stories in the plan)
 * Writes: POST …/qa-stories/:id/run, PATCH …/qa-stories/:id, PATCH …/stories/:id/approval
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { NoAppState } from '../components/NoAppState'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { CreateStoryModal } from '../components/qa-coverage/CreateStoryModal'
import { QaProviderGuideCard } from '../components/qa-coverage/QaProviderGuideCard'
import type { QaCoverageStats } from '../components/qa-coverage/QaCoverageStatsTypes'
import { RunStrip } from '../components/qa-coverage/RunStrip'
import { ReviewPane, TestPane } from '../components/qa-coverage/TestPane'
import type { PendingReviewStory, QaTest, QaTestDay } from '../components/qa-coverage/types'
import { useVerifyItsYou } from '../components/security/VerifyItsYouDialog'
import { StatusPill } from '../components/signal/StatusMark'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { PaneBody } from '../components/split/PaneBody'
import { PaneItem } from '../components/split/PaneItem'
import { Btn, CodeValue, ErrorAlert, PageEmpty, SegmentedControl } from '../components/ui'
import { apiErrorText } from '../lib/apiErrorText'
import { apiFetch } from '../lib/supabase'
import { automationField } from '../lib/automatedBrowser'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { withPersonProof } from '../lib/personProof'
import { readRememberedProjectName } from '../lib/projectPresence'
import { QA_COVERAGE_FILTERS, matchesQaCoverageFilter, resolveQaCoverageFilter, type QaCoverageFilter } from '../lib/qaCoverageFilter'
import { addKeyHref, byUrgency, cliRunCommand, cloudCanRunScript, qaPageStatus, storyRunStatus } from '../lib/qaSkipReason'
import { sayOutcome } from '../lib/sayOutcome'
import { useToast } from '../lib/toast'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { useEntitlements } from '../lib/useEntitlements'
import { LIVE_RUN_POLL_MS, useFocusRefresh } from '../lib/useFocusRefresh'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useWideBody } from '../lib/useWideBody'

/** One row of the list: a test, or one Mushi Mushi wrote that waits for a person. */
type Row = { id: string; test: QaTestDay; review?: undefined } | { id: string; review: PendingReviewStory; test?: undefined }

const NO_TESTS: readonly QaTestDay[] = []
const NO_REVIEWS: readonly PendingReviewStory[] = []

export function QaCoveragePage() {
  const projectId = useActiveProjectId()
  if (projectId) return <ScheduledTests key={projectId} projectId={projectId} />
  return (
    <Frame tabs={null} appName={null}>
      <div className={PANE_PAD}>
        <NoAppState purpose="see its scheduled tests" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ tabs, appName, action, dialogs, children }: { tabs: ReactNode; appName: string | null; action?: ReactNode; /** Beside the body, never in it: the body is measured. */ dialogs?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-qa-coverage">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Robot tests"
          projectScope={appName}
          strip={tabs}
          helpTitle="About Robot tests"
          helpWhatIsIt="A scheduled test walks through one flow of your app on a timer and tells you when it breaks. You write what must be true in plain words, or bring a Playwright script. It runs in the cloud with Firecrawl or Browserbase, or on your computer with the command line."
          helpUseCases={[
            'Hear that login or checkout broke before a user tells you',
            'Run a test right after a deploy to see that the fix landed',
            'Read tests Mushi Mushi wrote from your user stories, and add the good ones',
          ]}
          helpHowToUse="Press New test to add one. Pick a test in the list to see why it failed, its runs and its set-up. Run now starts it at once; a test must be on for that."
          helpExtra={<QaProviderGuideCard />}
        >
          {action ? <PhoneLead>{action}</PhoneLead> : null}
        </PageHeaderBar>
      </div>
      {children}
      {dialogs}
    </div>
  )
}

/** A run asked for with Run now. */
interface AskedRun {
  /** '' when the server named none. */
  runId: string
  before: string | null
  /** No result in time. */
  late: boolean
}

/** Longer than one cloud run can take. */
const RUN_LIMIT_MS = 10 * 60_000

function ScheduledTests({ projectId }: { projectId: string }) {
  const setup = useSetupStatus(projectId)
  // One app's tests, also while All apps is selected: the header names that app, from the last
  // setup list until this one has answered.
  const appName = setup.data ? (setup.activeProject?.project_name?.trim() || null) : readRememberedProjectName(projectId)
  const { has, canEditProject } = useEntitlements()
  const toast = useToast()
  const { success: toastSuccess, error: toastError } = toast
  const proof = useVerifyItsYou()
  const [params, setParams] = useSearchParams()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [showCreate, setShowCreate] = useState(false)
  /** Tests asked to run now: the run the server started, and the newest run there was before it. */
  const [asked, setAsked] = useState<ReadonlyMap<string, AskedRun>>(new Map())
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set())
  const queued = (id: string) => asked.has(id) && !asked.get(id)!.late
  const [deciding, setDeciding] = useState<string | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [rejecting, setRejecting] = useState<PendingReviewStory | null>(null)

  const { data, error, reload } = usePageData<{ coverage: QaTestDay[] }>(`/v1/admin/projects/${projectId}/qa-coverage`, { deps: [projectId] })
  const { data: stats, reload: reloadStats } = usePageData<QaCoverageStats>(`/v1/admin/projects/${projectId}/qa-coverage/stats`, { deps: [projectId] })
  // Asked only with user stories in the plan: the API refuses it on Free and Builder.
  const reviewsPath = has('inventory_v2') ? `/v1/admin/inventory/${projectId}/stories/pending-review` : null
  const { data: pending, reload: reloadPending } = usePageData<{ stories: PendingReviewStory[] }>(reviewsPath, { deps: [projectId, reviewsPath] })
  const reloadAll = useCallback(() => {
    reload()
    reloadStats()
    reloadPending()
  }, [reload, reloadStats, reloadPending])
  useFocusRefresh(reloadAll, { intervalMs: 60_000 })

  const waiting = pending?.stories ?? NO_REVIEWS
  const reviews = useMemo(() => waiting.filter((s) => !hidden.has(s.id)), [waiting, hidden])
  const tests = useMemo(() => {
    // A test that waits for a person is a stored test too: it stands in the list once.
    const waits = new Set(waiting.map((s) => s.id))
    return [...(data?.coverage ?? NO_TESTS)].filter((c) => !waits.has(c.story_id)).sort(byUrgency)
  }, [data, waiting])
  const filter = resolveQaCoverageFilter(params)
  const rows = useMemo<Row[]>(() => {
    const shown: Row[] = tests.filter((c) => matchesQaCoverageFilter(c, filter)).map((test) => ({ id: test.story_id, test }))
    if (filter !== 'all' && filter !== 'review') return shown
    // What is broken comes before what waits, and that before what is fine.
    const broken = shown.filter((r) => r.test && matchesQaCoverageFilter(r.test, 'failing'))
    return [...broken, ...reviews.map((review) => ({ id: review.id, review })), ...shown.slice(broken.length)]
  }, [tests, reviews, filter])
  const none = data != null && tests.length === 0 && reviews.length === 0
  const lead = qaPageStatus(tests, { pendingRuns: stats?.pendingRuns, canEdit: canEditProject })

  // Older links name the test as `highlight`; one press later the address says `story`.
  const picked = params.get('story') ?? params.get('highlight')
  const show = useCallback(
    (id: string | null) => {
      // On a phone the test has the page, so the browser's Back returns to the list.
      setParams((now) => withParam(withParam(withParam(now, 'highlight', null), 'run', null), 'story', id), { replace: wide !== false || id === null || picked !== null, preventScrollReset: true })
    },
    [setParams, wide, picked],
  )
  const setFilter = (next: QaCoverageFilter) => setParams((now) => withParam(['status', 'story', 'highlight', 'run'].reduce((p, key) => withParam(p, key, null), now), 'tab', next === 'all' ? null : next), { replace: true, preventScrollReset: true })
  const inHand = usePaneList<Row>({ rows, idOf: (r) => r.id, picked, scopeKey: `${projectId}:${filter}`, onPick: show, wide, noun: 'test' })
  const { settled, listRef } = inHand

  // A link to one test: its row can be far down the list.
  const arrived = useRef(picked)
  useEffect(() => {
    if (!arrived.current || !data || wide === null) return
    listRef.current?.querySelector(`[data-pane-row="${CSS.escape(arrived.current)}"]`)?.scrollIntoView?.({ block: 'nearest' })
    arrived.current = null
  }, [data, wide, listRef])

  const runEnded = useCallback((id: string) => {
    setAsked((prev) => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })
    reloadAll()
  }, [reloadAll])
  const handleRunNow = useCallback(async (id: string) => {
    if (starting.has(id) || (asked.has(id) && !asked.get(id)!.late)) return
    const before = data?.coverage.find((c) => c.story_id === id)?.last_run_at ?? null
    setStarting((prev) => new Set(prev).add(id))
    const res = await apiFetch<{ run_id?: string }>(`/v1/admin/projects/${projectId}/qa-stories/${id}/run`, { method: 'POST' })
    setStarting((prev) => new Set([...prev].filter((x) => x !== id)))
    if (!res.ok) {
      toastError(res.error?.message?.includes('disabled') ? 'This test is turned off. Turn it on, then run it.' : (res.error?.message ?? 'The run did not start. Try again.'))
      return
    }
    toastSuccess('Run queued')
    const run: AskedRun = { runId: res.data?.run_id ?? '', before, late: false }
    setAsked((prev) => new Map(prev).set(id, run))
    // No answer in time: the button comes back and the test says so.
    setTimeout(() => {
      setAsked((prev) => (prev.get(id) === run ? new Map(prev).set(id, { ...run, late: true }) : prev))
      reloadAll()
    }, RUN_LIMIT_MS)
  }, [projectId, asked, starting, data, reloadAll, toastSuccess, toastError])
  // The test in hand reads its own runs; any other one ends when the list has a newer run for it.
  const askedAny = [...asked.values()].some((run) => !run.late)
  useFocusRefresh(reload, { enabled: askedAny, intervalMs: LIVE_RUN_POLL_MS, live: true })
  useEffect(() => {
    for (const [id, run] of asked) {
      const test = data?.coverage.find((c) => c.story_id === id)
      if (test?.last_run_at && test.last_run_at !== run.before && test.last_run_status !== 'pending' && test.last_run_status !== 'running') runEnded(id)
    }
  }, [asked, data, runEnded])

  // "Run in the cloud": the story moves to the Firecrawl runner, so its schedule runs it
  // (a story set to run on your computer is skipped by every tick, qa-story-runner).
  const [switchingIds, setSwitchingIds] = useState<Set<string>>(new Set())
  const handleRunInCloud = useCallback(async function switchToCloud(storyIds: readonly string[]): Promise<void> {
    if (storyIds.length === 0) return
    setSwitchingIds((prev) => new Set([...prev, ...storyIds]))
    // Read each story first: one holding a Playwright script stays on your computer, because the
    // cloud runner would ignore the script and could pass without running the test.
    const stories = await Promise.all(
      storyIds.map((sid) => apiFetch<QaTest>(`/v1/admin/projects/${projectId}/qa-stories/${sid}`)),
    )
    const switchable = storyIds.filter((_, i) => stories[i]!.ok && cloudCanRunScript(stories[i]!.data?.script))
    const scripted = storyIds.filter((_, i) => stories[i]!.ok && !cloudCanRunScript(stories[i]!.data?.script))
    const results = await Promise.all(
      switchable.map((sid) =>
        apiFetch(`/v1/admin/projects/${projectId}/qa-stories/${sid}`, {
          method: 'PATCH',
          body: JSON.stringify({ browser_provider: 'firecrawl_actions' }),
        }),
      ),
    )
    setSwitchingIds((prev) => { const n = new Set(prev); for (const sid of storyIds) n.delete(sid); return n })
    const refused = switchable.filter((_, i) => !results[i]!.ok)
    const again = storyIds.filter((sid, i) => !stories[i]!.ok || refused.includes(sid))
    const moved = storyIds.length - scripted.length - again.length
    const total = storyIds.length
    const why = apiErrorText([...stories, ...results].find((r) => !r.ok)?.error, 'Try again in a moment.')
    sayOutcome(toast, {
      total,
      left: total - moved,
      done: total === 1 ? 'It now runs in the cloud on its schedule' : `${total} tests now run in the cloud on their schedule`,
      part: `${moved} of ${total} tests now run in the cloud`,
      none: total === 1 ? 'It still runs on your computer' : 'No test was switched to the cloud',
      why: [
        scripted.length === 0
          ? ''
          : total === 1
            ? 'This test is a Playwright script, which only runs on your computer. Copy its command and run it there.'
            : `${scripted.length} ${scripted.length === 1 ? 'is a Playwright script' : 'are Playwright scripts'}, which only run on your computer: open each one and copy its command.`,
        again.length === 0 ? '' : `${again.length} could not be switched. ${why}`,
      ].filter(Boolean).join(' '),
      retry: again.length > 0 ? () => void switchToCloud(again) : undefined,
    })
    reloadAll()
  }, [projectId, reloadAll, toast])

  const decide = useCallback(async (story: PendingReviewStory, status: 'approved' | 'rejected') => {
    setDeciding(story.id)
    // Approving an acceptance check is its approval (D20): the server then asks for "Verify it's
    // you", and only then. Cancelled: nothing changed.
    const res = await withPersonProof(
      proof.ask,
      { title: "Verify it's you: approve the acceptance check", action: 'approve an acceptance check', items: [story.name], gate: true },
      (withProof) => apiFetch(`/v1/admin/inventory/${projectId}/stories/${story.id}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ status, ...(withProof ? { personProof: true } : {}), ...automationField() }),
      }),
      { upfront: false },
    )
    setDeciding(null)
    if (!res) return
    if (!res.ok) {
      toastError(res.error?.message ?? 'The test was not changed. Try again.')
      return
    }
    toastSuccess(status === 'approved' ? 'Test approved and turned on' : 'Test rejected and turned off')
    // It leaves the list now, not when the next answer arrives; the next row takes its place.
    settled(story.id)
    setHidden((prev) => new Set(prev).add(story.id))
    show(null)
    reloadPending()
    reload()
  }, [projectId, proof.ask, settled, show, reload, reloadPending, toastSuccess, toastError])

  // One filled button (2026-12-25): the test in hand has it when it asks for something, then the line above
  // the list, and only then New test.
  const act = lead.action
  const inPane = wide === true || picked !== null ? inHand.row : null
  const paneLeads = canEditProject && inPane != null && (inPane.review != null || !inPane.test.enabled || matchesQaCoverageFilter(inPane.test, 'failing'))
  const openWorst = act.kind === 'open_failing' && inPane?.id !== act.storyId ? act : null
  const headLeads = !paneLeads && (openWorst != null || act.kind === 'run_in_cloud' || act.kind === 'add_key')
  const newTest = canEditProject ? (
    <Btn kind="save" glyph="plus" size="sm" variant={paneLeads || headLeads ? 'ghost' : 'primary'} className="whitespace-nowrap" onClick={() => setShowCreate(true)}>
      New test
    </Btn>
  ) : undefined
  const count = (id: QaCoverageFilter) => (id === 'all' ? tests.length + reviews.length : id === 'review' ? reviews.length : tests.filter((c) => matchesQaCoverageFilter(c, id)).length)
  const tabs = data && !none ? (
    <SegmentedControl<QaCoverageFilter>
      appearance="tabs"
      size="sm"
      scrollable
      ariaLabel="Which tests"
      value={filter}
      options={QA_COVERAGE_FILTERS.filter((f) => f.id !== 'review' || reviews.length > 0 || filter === 'review').map((f) => ({ ...f, count: count(f.id) }))}
      onChange={setFilter}
    />
  ) : null

  const instead = !data ? (
    error ? <ErrorAlert message={error} onRetry={reloadAll} /> : <PanelSkeleton rows={4} label="Loading scheduled tests" inCard={false} />
  ) : none ? (
    <div className="flex flex-col gap-4">
      <ReadOnlyLine />
      <PageEmpty
        title="No scheduled tests yet"
        sentence="A test walks through one flow of your app on a timer and says when it breaks."
        action={newTest}
      />
      <QaProviderGuideCard />
    </div>
  ) : null

  const head = (
    <div className="layout-nested flex shrink-0 flex-col bg-surface-raised">
      {tests.length > 0 && (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-rule-subtle px-4 py-1.5 text-sm" data-testid="qa-status">
          <p className="min-w-0 flex-1 basis-64 text-fg">{lead.sentence}</p>
          {act.kind === 'run_in_cloud' ? (
            <Btn
              kind="run"
              size="sm"
              variant={headLeads ? 'primary' : 'ghost'}
              loading={act.storyIds.some((id) => switchingIds.has(id))}
              onClick={() => void handleRunInCloud(act.storyIds)}
              title="Switch these tests to the Firecrawl cloud runner, so their schedule runs them"
              data-testid="qa-run-all-in-cloud"
            >
              {act.storyIds.length === 1 ? 'Run it in the cloud' : `Run all ${act.storyIds.length} in the cloud`}
            </Btn>
          ) : openWorst ? (
            <Btn kind="open" size="sm" variant={headLeads ? 'primary' : 'ghost'} onClick={() => (rows.some((r) => r.id === openWorst.storyId) ? inHand.pick(openWorst.storyId) : setParams((now) => withParam(withParam(withParam(now, 'tab', null), 'run', null), 'story', openWorst.storyId), { preventScrollReset: true }))} title={openWorst.name} data-testid="qa-open-worst">
              Open the failed test
            </Btn>
          ) : act.kind === 'add_key' ? (
            <Btn kind="open" size="sm" variant={headLeads ? 'primary' : 'ghost'} to={addKeyHref(act.service)}>
              Add a {act.service} key
            </Btn>
          ) : act.kind === 'copy_cli' ? (
            <CodeValue inline value={cliRunCommand(act.storyId)} />
          ) : null}
        </div>
      )}
      {canEditProject ? null : <div className="border-b border-rule-subtle px-4 py-2"><ReadOnlyLine /></div>}
      {error && <div className="border-b border-rule-subtle px-4 py-3"><ErrorAlert message={error} onRetry={reloadAll} /></div>}
      {inHand.missing && <p className="border-b border-rule-subtle px-4 py-3 text-sm text-fg-secondary" data-testid="qa-test-missing">The test in this link is not on this list. It may be deleted, or under another tab.</p>}
    </div>
  )

  const list = rows.length === 0 ? (
    <p className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-fg-secondary">
      {filter === 'failing' ? 'No test is failing.' : 'No tests here.'}
      <Btn kind="open" size="sm" variant="ghost" onClick={() => setFilter('all')}>
        Show all tests
      </Btn>
    </p>
  ) : (
    <ul aria-label="Robot tests">
      {rows.map(({ id, test, review }) => (
        <PaneItem
          data-testid="qa-test-row"
          key={id}
          id={id}
          name={test?.name ?? review?.name ?? ''}
          at={test ? test.last_run_at : (review?.created_at ?? null)}
          current={wide === true && inHand.rowId === id}
          to={{ search: withParam(params, 'story', id).toString() }}
          onPick={() => inHand.pick(id)}
        >
          {test ? <TestStandingWords test={test} queued={queued(id)} /> : <StatusPill status="waiting" label="To review" />}
        </PaneItem>
      ))}
    </ul>
  )

  const row = inHand.row
  const pane = row?.test ? (
    <TestPane
      key={row.id}
      test={row.test}
      projectId={projectId}
      gone={inHand.gone}
      canEdit={canEditProject}
      askedRunId={queued(row.id) ? asked.get(row.id)!.runId : null}
      starting={starting.has(row.id)}
      late={asked.get(row.id)?.late === true}
      initialRunId={row.id === picked ? params.get('run') : null}
      switching={switchingIds.has(row.id)}
      onRunNow={(id) => void handleRunNow(id)}
      onRunInCloud={(id) => void handleRunInCloud([id])}
      onRunEnded={runEnded}
      onChanged={reloadAll}
      onDeleted={(id) => {
        settled(id)
        show(null)
        reloadAll()
      }}
    />
  ) : row?.review ? (
    <ReviewPane
      key={row.id}
      story={row.review}
      projectId={projectId}
      gone={inHand.gone}
      canEdit={canEditProject}
      busy={deciding === row.id}
      onApprove={() => void decide(row.review, 'approved')}
      onReject={() => setRejecting(row.review)}
    />
  ) : null

  return (
    <Frame
      tabs={tabs}
      appName={appName}
      action={none ? undefined : newTest}
      dialogs={
        <>
          {proof.dialog}
          {rejecting && (
            <ConfirmDialog
              confirmKind="destructive"
              title={`Reject "${rejecting.name}"?`}
              body="The test is turned off and no longer waits for you. You can turn it on later: it is under Turned off."
              confirmLabel="Reject test"
              tone="danger"
              loading={deciding === rejecting.id}
              onCancel={() => setRejecting(null)}
              onConfirm={async () => {
                await decide(rejecting, 'rejected')
                setRejecting(null)
              }}
            />
          )}
          {showCreate && <CreateStoryModal projectId={projectId} onClose={() => setShowCreate(false)} onCreated={reloadAll} />}
        </>
      }
    >
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="qa-coverage"
        listName="test list"
        listRef={listRef}
        listTestId="qa-test-list"
        head={head}
        list={list}
        label="The selected test"
        itemId={inHand.rowId}
        pane={pane}
        back={picked && !inHand.missing ? { label: 'Back to tests', noun: 'test', onBack: () => show(null), onPrevious: inHand.onPrevious, onNext: inHand.onNext } : null}
      />
    </Frame>
  )
}

/** The second line of a test's row: its newest result, the day's rate and the week. */
function TestStandingWords({ test, queued }: { test: QaTestDay; queued: boolean }) {
  const state = queued ? { status: 'waiting' as const, label: 'Queued' } : storyRunStatus(test)
  const finished = test.passed_24h + test.failed_24h + test.error_24h
  return (
    <>
      <StatusPill status={state.status} label={state.label} strike={false} />
      {test.pass_rate_pct !== null && test.pass_rate_pct < 100 && <span className="tabular-nums">{test.passed_24h} of {finished} runs passed</span>}
      {test.last_7d && test.enabled ? <span className="ml-auto"><RunStrip days={test.last_7d} /></span> : null}
    </>
  )
}
