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
 *          state, the title on one line, one main button at the row's end,
 *          and one plain line under it with the proposed fix (and the agent
 *          log) behind its toggle. A section is one surface whose rows are
 *          split by hairlines (ADR 0081, owner 2026-12-02: "so much floating
 *          elements and containers"): no card per row, no box inside a row.
 *          Pipeline, pull requests,
 *          the timeline and every attempt are the other views of the page.
 *          The "needs you" number here is the server's (GET /v1/admin/fixes/queue),
 *          the same one Home and the sidebar badge show.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext } from '../lib/pageContext'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, EmptySectionMessage, FreshnessPill, Badge, PageColumns, PageEmpty } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { ProposedFix, proposedFixContent } from '../components/fixes/ProposedFix'
import { AgentVerdictChoices } from '../components/fixes/AgentVerdictChoices'
import { TitleWithId } from '../components/TitleWithId'
import { bugTitle } from '../lib/plainTitle'
import { BUG_STATE_TONE, connectKeyHref, type BugState } from '../lib/bugState'
import { reportDetailPath } from '../lib/reportUrl'
import { agentSaysFixed, fixQueueHeadline, sentryQuietClose, queueRowLabel, queueRowsShown, type FixQueueData, type FixQueueRow } from '../lib/fixQueue'
import { FIXED_NAMES } from '../lib/numberNames'
import { sinceOpenedLine } from '../lib/needsYouSeen'
import { chipToneKeyOf } from '../lib/chipTone'
import { FixSupervisionStrip, type FixSupervision } from '../components/fixes/FixSupervisionStrip'
import { FixStopsAndon, type HeldGroup, type OpenStopGroup } from '../components/fixes/FixStopsAndon'
import { RepoCheckBlockNote } from '../components/fixes/RepoCheckBlockNote'
import { repoCheckGroups, repoCheckRowLine } from '../lib/repoCheckGroups'
import { AgentQuestion, agentQuestionParts, RepeatedAnswer, repeatedAnswerText } from '../components/fixes/AgentQuestion'

const SECTIONS = [
  { id: 'needs_you', title: 'Needs you', empty: 'Nothing needs you right now.' },
  { id: 'working', title: 'Working on it', empty: null },
  { id: 'done', title: FIXED_NAMES.mushiFix30d, empty: null },
] as const

export function FixesQueuePage() {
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
  usePublishPageContext({
    route: '/fixes',
    title: projectName ? `Fixes · ${projectName}` : 'Fixes',
    summary: headline ?? 'Loading fixes…',
    questions: ['Which fix should I review first?', 'Why did the last fix fail?'],
  })

  if (loading && !data) return <TableSkeleton rows={5} columns={3} label="Loading fixes" />
  if (error) return <PageLoadError error={error} resource="the fixes" onRetry={reload} />

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-fixes-queue">
      <PageHeaderBar
        title="Fixes"
        projectScope={projectName}
        purpose="Fixes that need you come first."
        // No "Fix" section chip: the sidebar already says where you are (lead review 2026-12-06).
        contextChip={null}
        helpTitle="About fixes"
        helpWhatIsIt="Every bug with a fix on the way, in one list: what needs you first, then what a coding agent is writing, then what merged."
        helpUseCases={['Review a fix and merge it', 'Try a failed fix again', 'See what merged this month']}
        helpHowToUse="Work down the list. Each row shows its usual next step; ⋯ holds the other ways to settle it. The other tabs hold every attempt, the pull requests, fix progress and the timeline."
      >
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} channel={channelState} />
      </PageHeaderBar>

      <FixStopsAndon
        stops={(data as { stops?: OpenStopGroup[] | null } | null | undefined)?.stops}
        held={(data as { held?: HeldGroup[] | null } | null | undefined)?.held}
        projectId={projectId}
        onChanged={reload}
      />
      {!data || data.counts.needs_you + data.counts.working + data.counts.done === 0 ? (
        <PageEmpty
          title="No fixes yet"
          sentence="Open a bug and copy its fix prompt into your editor, or send it to a coding agent. Its fix shows up here."
          action={<Btn kind="open" size="sm" variant="primary" to="/reports">Open Bugs</Btn>}
        />
      ) : (
        // Desktop (2026-12-10): the queue in the main column, how fixes were supervised beside it.
        <PageColumns asideLabel="Fixes: supervision" aside={data.supervision ? <FixSupervisionStrip data={data.supervision} /> : null}>
          {/* The section headings carry the same counts; the sentence is for screen readers (ADR 0081). */}
          <p className="sr-only" data-testid="fixes-queue-headline">{headline}</p>
          {/* One cause said once (ADR 0131 N3/N4): a repo check that refuses every fix push. */}
          <RepoCheckBlockNote groups={repoCheckGroups(data.needs_you)} bugPath={(id) => reportDetailPath(id, projectId)} />
          {SECTIONS.map((s) => {
            const allRows = data[s.id]
            const rows = queueRowsShown(s.id, allRows, doneOpen)
            const count = data.counts[s.id]
            if (count === 0 && !s.empty) return null
            return (
              // ADR 0099: the section is its heading on a rule and a list of hairline rows; no card around the list.
              <section key={s.id} aria-label={s.title} className="layout-section" data-testid={`fixes-queue-${s.id}`}>
                <h2 className="mb-1 flex flex-wrap items-baseline gap-2 text-sm font-semibold text-fg">
                  {s.title}
                  <span className="text-xs font-normal tabular-nums text-fg-muted">{count}</span>
                  {s.id === 'needs_you' && needsYouSince && (
                    <span className="text-2xs font-normal text-fg-muted" data-testid="fixes-needs-you-since">
                      {needsYouSince}
                    </span>
                  )}
                </h2>
                {count === 0 ? (
                  <EmptySectionMessage text={s.empty ?? ''} />
                ) : (
                  <ul className="divide-y divide-rule-subtle">
                    {rows.map((row, i) => (
                      <QueueRow key={row.report_id} row={row} projectId={projectId} onChanged={reload} primary={i === 0} />
                    ))}
                  </ul>
                )}
                {rows.length < allRows.length ? (
                  <button
                    type="button"
                    onClick={() => setDoneOpen(true)}
                    className="mt-1 inline-flex min-h-8 items-center text-xs font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10"
                    data-testid="fixes-queue-show-all"
                  >
                    Show all {allRows.length}
                  </button>
                ) : allRows.length < count ? (
                  <p className="text-2xs text-fg-muted">
                    Showing the newest {allRows.length} of {count}.{' '}
                    <Link to="/fixes?view=attempts" className="text-link underline-offset-2 hover:underline">
                      See every attempt
                    </Link>
                  </p>
                ) : null}
              </section>
            )
          })}
        </PageColumns>
      )}
    </div>
  )
}

function QueueRow({ row, projectId, onChanged, primary }: { row: FixQueueRow; projectId: string | null; onChanged: () => void; primary: boolean }) {
  const bugPath = reportDetailPath(row.report_id, projectId, { from: 'fixes' })
  const state = row.bug_state
  const fix = row.attempt ? proposedFixContent(row.attempt) : null
  const [open, setOpen] = useState(false)
  const detailId = `fixes-queue-fix-${row.report_id}`
  return (
    <li className="py-1.5" data-testid="fixes-queue-row" data-state={state.state}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
        {/* A fixed column as wide as the widest label ("Writing the fix"), so every title starts at
            the same x at 1024+ (lead 2026-12-06); on a phone the label sits on its own line. */}
        <Badge tone={chipToneKeyOf(BUG_STATE_TONE[state.state] ?? BUG_STATE_TONE.new)} className="shrink-0 whitespace-nowrap font-semibold max-sm:basis-full sm:w-30">
          {queueRowLabel(state)}
        </Badge>
        {/* Up to two lines, the whole title on hover; never cut to one line beside the buttons (Screens check 2026-12-05). */}
        <Link
          to={bugPath}
          title={row.title ?? undefined}
          className="min-w-0 flex-1 basis-48 line-clamp-2 wrap-break-word text-sm font-medium text-fg hover:underline"
        >
          {/* One plain line (lib/plainTitle): the bug's own long description stays on hover and in the bug. */}
          {row.title ? <TitleWithId text={bugTitle(row.title, Number.POSITIVE_INFINITY)} /> : 'Untitled bug'}
        </Link>
        {/* The agent answered: the decision sits on the row (item 28), so the bug need not be opened. */}
        <div className="flex shrink-0 items-center gap-1.5 max-sm:w-full">
          {state.agent_verdict ? (
            <AgentVerdictChoices reportId={row.report_id} projectId={projectId} verdict={state.agent_verdict} saysFixed={agentSaysFixed(state)} quietClose={sentryQuietClose(state)} onDone={onChanged} lead={primary} question={state.agent_reason ?? null} />
          ) : (
            <MainAction state={state} bugPath={bugPath} primary={primary} />
          )}
        </div>
      </div>
      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 sm:flex-nowrap sm:pl-33">
        {/* Two lines, never cut mid-sentence on one (Screens check 2026-12-05: "Decision text is cut off"). */}
        {!state.repo_check && agentQuestionParts(state) ? (
          // The agent's question, drawn: its words as a quote and a Paused mark (owner 2026-12-08, "text wall").
          <AgentQuestion {...agentQuestionParts(state)!} fullLine={state.line} className="flex-1" />
        ) : (
          <p className="min-w-0 flex-1 wrap-break-word text-xs text-fg-secondary text-pretty line-clamp-2" title={state.line}>
            {/* A row a repo check stopped points at the note above it instead of repeating it (ADR 0131 N3/N4). */}
            {state.repo_check ? (
              repoCheckRowLine(state.repo_check)
            ) : repeatedAnswerText(state) ? (
              <RepeatedAnswer text={repeatedAnswerText(state)!} fullLine={state.line} />
            ) : (
              state.line
            )}
          </p>
        )}
        {fix ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((v) => !v)}
            // A 32 px target that does not grow the line (-my-1.5); 40 px on a phone.
            className="-my-1.5 inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm text-xs font-medium text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:my-0 max-sm:min-h-10"
            data-testid="fixes-queue-fix-toggle"
          >
            <span aria-hidden="true" className={`inline-block motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}>
              ▸
            </span>
            {fix === 'fix' ? 'Proposed fix' : 'Agent log'}
          </button>
        ) : null}
      </div>
      {open && row.attempt ? (
        <div id={detailId} className="pb-1 sm:pl-33">
          <ProposedFix attempt={row.attempt} bare />
        </div>
      ) : null}
    </li>
  )
}

/**
 * The row's one button. A PR and a key open where they live; everything that
 * runs a coding agent or reads evidence opens the bug, whose header has the
 * same button behind its confirm and preflight (BugStateBar).
 */
function MainAction({ state, bugPath, primary }: { state: BugState; bugPath: string; primary: boolean }) {
  const { action } = state
  // One primary action per section (ADR 0099): the first row's; the rest read as bordered controls.
  const lead = primary ? ('primary' as const) : ('ghost' as const)
  const common = { size: 'sm' as const, className: 'shrink-0', 'data-testid': 'fixes-queue-action' }
  switch (action.kind) {
    case 'review_pr':
      return action.url ? (
        <Btn kind="open" {...common} variant={lead} href={action.url}>
          {action.label} ↗
        </Btn>
      ) : (
        <Btn kind="open" {...common} variant="ghost" to={bugPath}>Open the bug</Btn>
      )
    case 'connect_key':
      return (
        <Btn kind="open" {...common} variant={lead} to={connectKeyHref(action.provider)}>
          {action.label}
        </Btn>
      )
    case 'retry':
    case 'triage':
    case 'retry_diagnosis':
    // R11: "Say if #N shipped it" is answered on the bug page (its Shipped in form).
    case 'link_shipped':
      return (
        <Btn kind="open" {...common} variant={action.kind === 'retry' ? lead : 'ghost'} to={bugPath}>
          {action.label}
        </Btn>
      )
    case 'fix':
      return (
        <Btn kind="open" {...common} variant="ghost" to={bugPath}>
          Open the bug
        </Btn>
      )
    default:
      return null
  }
}
