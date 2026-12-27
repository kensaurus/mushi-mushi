// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/FixesQueuePage.tsx
 * PURPOSE: The Fixes queue, the first view of /fixes (ADR 0075, batch 2):
 *          one page a solo builder reads top to bottom.
 *
 *            Needs you      a PR to review, a failed fix, a decision
 *            Working on it  a coding agent is drafting
 *            Done           merged in the last 30 days
 *
 *          Every row is one bug with its server status (bug_state): the
 *          state, the title on one line. Where two panes fit, the row picked
 *          (`?bug=`) opens beside the list (FixPane) with its one button, and
 *          Supervision is a line at the foot of the list. Where one fits, the
 *          button is on the row and the row opens in place. On a phone the row is
 *          one target that opens the bug, and the bugs that need you come one
 *          after the other from there (lib/needsYouRun). Rows are split by
 *          hairlines (ADR 0081): no card per row, no box inside a row.
 *          Pipeline, pull requests,
 *          the timeline and every attempt are the other views of the page.
 *          The "needs you" number here is the server's (GET /v1/admin/fixes/queue),
 *          the same one Home and the sidebar badge show.
 */

import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { NoAppState } from '../components/NoAppState'
import { DemoProjectHint } from '../components/DemoProjectHint'
import { appPresence } from '../lib/noAppCopy'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { usePagePurpose } from '../lib/pageNotes'
import { QueueGround } from '../components/ground/FixGround'
import { queueLead } from '../lib/queueLead'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { startRun } from '../lib/needsYouRun'
import { usePhone } from '../lib/phone'
import { useShowsAllApps } from '../lib/allAppsNeedYou'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, EmptySectionMessage, FreshnessPill, ListRow, ListRows, PageEmpty } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { PaneGroup, PaneRow } from '../components/split/PaneList'
import { AllAppsFixes } from '../components/fixes/AllAppsFixes'
import { FixWayMark } from '../components/fixes/FixWay'
import { FixPane } from '../components/fixes/FixPane'
import { PhoneFixRow } from '../components/fixes/PhoneFixRow'
import { FixRowLine } from '../components/fixes/FixRowLine'
import { FixRowAction } from '../components/fixes/FixRowParts'
import { ProposedFix, proposedFixContent } from '../components/fixes/ProposedFix'
import { TitleWithId } from '../components/TitleWithId'
import { bugTitle } from '../lib/plainTitle'
import { reportDetailPath } from '../lib/reportUrl'
import { fixQueueHeadline, queueRowLabel, queueRowsShown, showAllLabel, type FixQueueData, type FixQueueRow } from '../lib/fixQueue'
import { factWords, shippedBeforeRead } from '../lib/facts'
import { FIXED_NAMES, MUSHI_FIX_SCOPE } from '../lib/numberNames'
import { InfoHint } from '../components/ui/fields'
import { sinceOpenedLine } from '../lib/needsYouSeen'
import { BugStateBadge } from '../components/fixes/BugStateBadge'
import { FixSupervisionStrip, type FixSupervision } from '../components/fixes/FixSupervisionStrip'
import { FixStopsAndon, type HeldGroup, type OpenStopGroup } from '../components/fixes/FixStopsAndon'
import { RepoCheckBlockNote } from '../components/fixes/RepoCheckBlockNote'
import { repoCheckGroups } from '../lib/repoCheckGroups'

const SECTIONS = [
  { id: 'needs_you', title: 'Needs you', empty: 'Nothing needs you right now.' },
  { id: 'working', title: 'Working on it', empty: null },
  { id: 'done', title: FIXED_NAMES.mushiFix30d, empty: null },
] as const

export function FixesQueuePage() {
  return useShowsAllApps() ? <AllAppsFixes /> : <OneAppQueue />
}

function OneAppQueue() {
  const projectId = useActiveProjectId()
  const setup = useSetupStatus(projectId)
  const projectName = setup.activeProject?.project_name ?? null
  // ADR 0132: `supervision` rides on the same read (show only).
  const { data, loading, error, reload, lastFetchedAt, isValidating } = usePageData<FixQueueData & { supervision?: FixSupervision | null }>(
    projectId ? '/v1/admin/fixes/queue' : null,
  )
  const { channelState } = useRealtimeReload(['fix_attempts', 'fix_events', 'fix_dispatch_jobs', 'reports'], reload, {
    debounceMs: 1000,
    enabled: Boolean(projectId),
    // Only this app's rows (P1.10).
    projectId,
  })

  const headline = data ? fixQueueHeadline(data.counts) : null
  // The first Needs you count this page showed for this app; a realtime reload that moves it says so (U1).
  const [firstNeedsYou, setFirstNeedsYou] = useState<{ projectId: string | null; n: number } | null>(null)
  if (data && firstNeedsYou?.projectId !== projectId) setFirstNeedsYou({ projectId, n: data.counts.needs_you })
  const [doneOpen, setDoneOpen] = useState(false)
  const needsYouSince = sinceOpenedLine(firstNeedsYou?.projectId === projectId ? firstNeedsYou.n : null, data?.counts.needs_you ?? null)
  // Where the list has the page to itself, the picture over it says the first bug that waits, with its button
  // (ADR 0168). Not from a kept answer: after a failed read, or while another app's queue is still on its way, it
  // says only what the page is for.
  const lead = data && !error && (!data.projectId || data.projectId === projectId) ? queueLead(data, (r) => reportDetailPath(r.report_id, projectId, { from: 'fixes' })) : null
  const purpose = usePagePurpose() ?? 'Every repair in one list: waiting for you, being written, done.'
  usePublishPageContext({
    route: '/fixes',
    title: projectName ? `Fixes · ${projectName}` : 'Fixes',
    summary: headline ?? 'Loading fixes…',
    questions: ['Which fix should I review first?', 'Why did the last fix fail?'],
  })

  const phone = usePhone()
  const [bodyRef, roomForTwo] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  // A phone held sideways has the width, not the height: it keeps the list, and a bug has the screen to itself.
  const wide = phone ? false : roomForTwo
  const [params, setParams] = useSearchParams()
  const picked = params.get('bug')
  const buttonAbove = wide === false && Boolean(lead?.action)
  const supervisionShown = params.get('show') === 'supervision'
  const rowsOf = (id: SectionId) => (data ? queueRowsShown(id, data[id], doneOpen || (id === 'done' && data.done.some((r) => r.report_id === picked))) : [])
  const drawn = SECTIONS.flatMap((s) => rowsOf(s.id))
  const inHand = usePaneList({
    rows: drawn,
    idOf: (r) => r.report_id,
    picked,
    scopeKey: projectId,
    onPick: (id) => setParams((now) => withParam(withParam(now, 'show', null), 'bug', id), { replace: true }),
    wide,
    noun: 'fix',
  })
  const handId = inHand.rowId ?? ''
  const showSupervision = () => setParams((now) => withParam(now, 'show', 'supervision'), { replace: true })

  const none = !data || data.counts.needs_you + data.counts.working + data.counts.done === 0
  const supervision = data?.supervision ? (
    <FixSupervisionStrip data={data.supervision} />
  ) : (
    <section aria-label="Supervision" className="layout-section" data-testid="fix-supervision-unread">
      <h2 className="mb-1 text-sm font-semibold text-fg">Supervision</h2>
      <p className="text-xs text-fg-muted">Not checked yet.</p>
    </section>
  )

  const unread = data?.supervision ? shippedBeforeRead(data.supervision) : null

  /** `quiet`: also say that nothing is paused, with the way to pause. An app without fixes has nothing to pause. */
  const notices = (quiet: boolean) => (
    <>
      <ReadOnlyLine />
      {inHand.missing && picked ? (
        <p role="status" className="text-sm text-fg-secondary" data-testid="fixes-queue-not-here">
          The fix this address names is not in the list, so the first one is shown.{' '}
          <Link to={reportDetailPath(picked, projectId, { from: 'fixes' })} className="font-medium text-link underline-offset-2 hover:underline">Open its bug</Link>
        </p>
      ) : null}
      <FixStopsAndon
        // What was read about one app is never said about another.
        key={projectId}
        stops={(data as { stops?: OpenStopGroup[] | null } | null | undefined)?.stops}
        held={(data as { held?: HeldGroup[] | null } | null | undefined)?.held}
        projectId={projectId}
        onChanged={reload}
        quiet={quiet}
      />
      {/* One cause said once (ADR 0131 N3/N4): a repo check that refuses every fix push. */}
      <RepoCheckBlockNote groups={repoCheckGroups(data?.needs_you ?? [])} bugPath={(id) => reportDetailPath(id, projectId)} />
    </>
  )

  const list = data ? (
    <>
      {wide === false ? <QueueGround row={data.needs_you[0] ?? data.working[0] ?? null} lead={lead} reading={false} purpose={purpose} /> : null}
      {/* What the page has to say before the list. */}
      <div className="layout-nested flex flex-col gap-3 px-4 py-3 empty:hidden">{notices(true)}</div>
      {/* The section headings carry the same counts; the sentence is for screen readers (ADR 0081). */}
      <p className="sr-only" data-testid="fixes-queue-headline">{headline}</p>
      {SECTIONS.map((s) => {
        const rows = rowsOf(s.id)
        const count = data.counts[s.id]
        if (count === 0 && !s.empty) return null
        return (
          <PaneGroup
            key={s.id}
            title={s.title}
            count={count}
            data-testid={`fixes-queue-${s.id}`}
            after={
              <>
                {s.id === 'done' ? <InfoHint content={MUSHI_FIX_SCOPE} /> : null}
                {s.id === 'needs_you' && needsYouSince && (
                  <span className="text-2xs font-normal text-fg-muted" data-testid="fixes-needs-you-since">{needsYouSince}</span>
                )}
              </>
            }
          >
            {/* What "done" counts, read to screen readers; on screen it is the (i) beside the heading (owner, 2026-12-15). */}
            {s.id === 'done' && <p className="sr-only" data-testid="fixes-queue-done-scope">{MUSHI_FIX_SCOPE}</p>}
            {count === 0 ? (
              <div className="layout-nested px-4 py-3"><EmptySectionMessage text={wide === false && lead ? 'No bug waits here.' : (s.empty ?? '')} /></div>
            ) : wide ? (
              <ul aria-label={s.title}>
                {rows.map((row) => (
                  <PaneRow
                    key={row.report_id}
                    id={row.report_id}
                    data-testid="fixes-queue-row"
                    dataState={row.bug_state.state}
                    current={!supervisionShown && inHand.row?.report_id === row.report_id}
                    mark={<RowMark row={row} />}
                    title={<RowTitle row={row} />}
                    fullTitle={row.title ?? undefined}
                    to={{ search: withParam(withParam(params, 'show', null), 'bug', row.report_id).toString() }}
                    way={<FixWayMark row={row} />}
                    at={row.at}
                    onPick={() => inHand.pick(row.report_id)}
                  />
                ))}
              </ul>
            ) : phone ? (
              <ul aria-label={s.title}>
                {rows.map((row) => (
                  <PhoneFixRow
                    key={row.report_id}
                    row={row}
                    to={reportDetailPath(row.report_id, projectId, { from: 'fixes' })}
                    // From here they come one after the other, in the order on this screen.
                    onOpen={() => startRun(s.id === 'needs_you' ? rows.map((r) => ({ reportId: r.report_id, projectId })) : [])}
                  />
                ))}
              </ul>
            ) : (
              <div className="border-b border-rule-subtle px-4">
                <ListRows aria-label={s.title}>
                  {rows.map((row, i) => (
                    <QueueRow key={row.report_id} row={row} projectId={projectId} onChanged={reload} primary={s.id === 'needs_you' && i === 0 && !buttonAbove} defaultOpen={row.report_id === picked} />
                  ))}
                </ListRows>
              </div>
            )}
            {rows.length < data[s.id].length ? (
              <button
                type="button"
                onClick={() => setDoneOpen(true)}
                className="mx-4 inline-flex min-h-9 items-center text-sm font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10"
                data-testid="fixes-queue-show-all"
              >
                {showAllLabel(data[s.id].length, count)}
              </button>
            ) : data[s.id].length < count ? (
              <p className="px-4 py-2 text-xs text-fg-muted">
                Showing the newest {data[s.id].length} of {count}.{' '}
                <Link to="/fixes?view=attempts" className="text-link underline-offset-2 hover:underline">
                  See every attempt
                </Link>
              </p>
            ) : null}
          </PaneGroup>
        )
      })}
      {wide ? null : (
        <aside aria-label="Fixes: supervision" className={`layout-nested ${PANE_PAD}`}>{supervision}</aside>
      )}
    </>
  ) : null

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-fixes-queue">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Fixes"
          strip="hub"
          projectScope={projectName}
          helpTitle="About fixes"
          helpWhatIsIt="Every bug with a fix on the way, in one list: what needs you first, then what a coding agent is writing, then what merged."
          helpUseCases={['Review a fix and merge it', 'Try a failed fix again', 'See what merged this month']}
          helpHowToUse="Work down the list; j and k move. The fix you pick opens beside it with its usual next step; ⋯ holds the other ways to settle it. On a small screen each row opens in place; on a phone it opens the bug, and the next one comes after you decide. The other tabs hold every attempt, the pull requests, fix progress and the timeline."
        >
          <FreshnessPill at={lastFetchedAt} isValidating={isValidating} channel={channelState} className="@max-6xl:[&>span:last-child]:sr-only" />
        </PageHeaderBar>
      </div>
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={
          loading && !data ? (
            <TableSkeleton rows={5} columns={3} label="Loading fixes" />
          ) : error ? (
            <PageLoadError error={error} resource="the fixes" onRetry={reload} />
          ) : none ? (
            <div className="flex flex-col gap-3">
              {notices(false)}
              {appPresence(setup) === 'none' ? (
                // No app yet: the setup step leads, not "open a bug" (Screens 2026-12-10, review r4).
                <NoAppState purpose="get fixes for its bugs" />
              ) : (
                <PageEmpty
                  title="No fixes yet"
                  sentence="Open a bug and copy its fix prompt into your editor, or send it to a coding agent. Its fix shows up here."
                  action={<Btn kind="open" size="sm" variant="primary" to="/reports">Open Bugs</Btn>}
                />
              )}
              <DemoProjectHint />
            </div>
          ) : null
        }
        id="fixes"
        listName="fix list"
        listRef={inHand.listRef}
        list={list}
        listTestId="fixes-queue-list"
        foot={<PaneFoot title="Supervision" words={unread ? `${factWords('fixes.shipped_before_read_30d', unread)} went live before anyone read the change` : 'Not checked yet'} shown={supervisionShown} onShow={showSupervision} data-testid="fixes-supervision-line" />}
        label={supervisionShown ? 'Fixes: supervision' : 'The selected fix'}
        itemId={supervisionShown ? 'supervision' : inHand.rowId}
        paneTestId="fixes-side-pane"
        pane={supervisionShown || !inHand.row ? supervision : (
          <FixPane row={inHand.row} bugPath={reportDetailPath(inHand.row.report_id, projectId, { from: 'fixes' })} projectId={projectId} gone={inHand.gone} onChanged={() => { inHand.settled(handId); reload() }} />
        )}
      />
    </div>
  )
}

type SectionId = (typeof SECTIONS)[number]['id']

/** One pane: a row opens in place, with its button on it. */
function QueueRow({ row, projectId, onChanged, primary, defaultOpen }: { row: FixQueueRow; projectId: string | null; onChanged: () => void; primary: boolean; defaultOpen: boolean }) {
  const bugPath = reportDetailPath(row.report_id, projectId, { from: 'fixes' })
  const fix = row.attempt ? proposedFixContent(row.attempt) : null
  // One line a bug (2026-12-10): its state, its title, its one line, its next step at the row's right
  // edge. The proposed fix (or the agent log) opens with the row, and so does the whole line.
  return (
    <ListRow
      data-testid="fixes-queue-row"
      dataState={row.bug_state.state}
      defaultOpen={defaultOpen}
      toggleLabel={`${fix === 'fix' ? 'Proposed fix' : fix ? 'Agent log' : 'More'}: ${row.title ?? 'this bug'}`}
      mark={<RowMark row={row} />}
      title={
        // The whole title on hover; one plain line (lib/plainTitle), the bug's own long description stays in the bug.
        <Link to={bugPath} title={row.title ?? undefined} className="text-sm font-medium text-fg hover:underline">
          <RowTitle row={row} />
        </Link>
      }
      sub={<FixRowLine state={row.bug_state} repeats={row.repeats} combined={row.combined} />}
      actions={<FixRowAction row={row} bugPath={bugPath} projectId={projectId} onChanged={onChanged} primary={primary} />}
      detail={fix && row.attempt ? <ProposedFix attempt={row.attempt} bare /> : null}
    />
  )
}

function RowMark({ row }: { row: FixQueueRow }) {
  const state = row.bug_state
  return (
    <BugStateBadge state={state.state} label={queueRowLabel(state)} className="shrink-0 whitespace-nowrap font-semibold" />
  )
}

function RowTitle({ row }: { row: FixQueueRow }) {
  return row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'
}
