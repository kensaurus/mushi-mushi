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
 *          state, one plain line, one main button and the proposed fix with
 *          the agent log behind "Show agent log". Pipeline, pull requests,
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
import { Btn, Card, EmptySectionMessage, EmptyState, FreshnessPill, Badge } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { TableSkeleton } from '../components/skeletons/TableSkeleton'
import { ProposedFix } from '../components/fixes/ProposedFix'
import { AgentVerdictChoices } from '../components/fixes/AgentVerdictChoices'
import { TitleWithId } from '../components/TitleWithId'
import { BUG_STATE_TONE, connectKeyHref, type BugState } from '../lib/bugState'
import { reportDetailPath } from '../lib/reportUrl'
import { fixQueueHeadline, type FixQueueData, type FixQueueRow } from '../lib/fixQueue'
import { FIXED_NAMES } from '../lib/numberNames'
import { sinceOpenedLine } from '../lib/needsYouSeen'
import { chipToneKeyOf } from '../lib/chipTone'

const SECTIONS = [
  { id: 'needs_you', title: 'Needs you', empty: 'Nothing needs you right now.' },
  { id: 'working', title: 'Working on it', empty: null },
  { id: 'done', title: FIXED_NAMES.mushiFix30d, empty: null },
] as const

export function FixesQueuePage() {
  const projectId = useActiveProjectId()
  const setup = useSetupStatus(projectId)
  const projectName = setup.activeProject?.project_name ?? null
  const { data, loading, error, reload, lastFetchedAt, isValidating } = usePageData<FixQueueData>(
    projectId ? '/v1/admin/fixes/queue' : null,
  )
  const { channelState } = useRealtimeReload(['fix_attempts', 'fix_events', 'fix_dispatch_jobs', 'reports'], reload, {
    debounceMs: 1000,
    enabled: Boolean(projectId),
  })

  const headline = data ? fixQueueHeadline(data.counts) : null
  // The first Needs you count this page showed for this app; a realtime reload that moves it says so (U1).
  const [firstNeedsYou, setFirstNeedsYou] = useState<{ projectId: string | null; n: number } | null>(null)
  if (data && firstNeedsYou?.projectId !== projectId) setFirstNeedsYou({ projectId, n: data.counts.needs_you })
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
        purpose="Fixes that need you come first. Each row has one button for the next step."
        helpTitle="About fixes"
        helpWhatIsIt="Every bug with a fix on the way, in one list: what needs you first, then what a coding agent is writing, then what merged."
        helpUseCases={['Review a fix and merge it', 'Try a failed fix again', 'See what merged this month']}
        helpHowToUse="Work down the list. Each row has one main button. The other tabs hold every attempt, the pull requests, fix progress and the timeline."
      >
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} channel={channelState} />
      </PageHeaderBar>

      {!data || data.counts.needs_you + data.counts.working + data.counts.done === 0 ? (
        <EmptyState
          title="No fixes yet"
          description="Open a bug and copy its fix prompt into your editor, or send it to a coding agent. Its fix shows up here."
          action={<Btn size="sm" to="/reports">Open Bugs</Btn>}
        />
      ) : (
        <>
          <p className="text-sm text-fg-secondary" data-testid="fixes-queue-headline">{headline}</p>
          {SECTIONS.map((s) => {
            const rows = data[s.id]
            const count = data.counts[s.id]
            if (count === 0 && !s.empty) return null
            return (
              <section key={s.id} aria-label={s.title} className="space-y-2" data-testid={`fixes-queue-${s.id}`}>
                <h2 className="flex flex-wrap items-baseline gap-2 text-sm font-semibold text-fg">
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
                  <ul className="space-y-2">
                    {rows.map((row) => (
                      <QueueRow key={row.report_id} row={row} projectId={projectId} onChanged={reload} />
                    ))}
                  </ul>
                )}
                {rows.length < count ? (
                  <p className="text-2xs text-fg-muted">
                    Showing the newest {rows.length} of {count}.{' '}
                    <Link to="/fixes?view=attempts" className="text-link underline-offset-2 hover:underline">
                      See every attempt
                    </Link>
                  </p>
                ) : null}
              </section>
            )
          })}
        </>
      )}
    </div>
  )
}

function QueueRow({ row, projectId, onChanged }: { row: FixQueueRow; projectId: string | null; onChanged: () => void }) {
  const bugPath = reportDetailPath(row.report_id, projectId)
  const state = row.bug_state
  return (
    <li data-testid="fixes-queue-row" data-state={state.state}>
      <Card className="space-y-1.5 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={chipToneKeyOf(BUG_STATE_TONE[state.state] ?? BUG_STATE_TONE.new)} className="shrink-0 font-semibold">
            {state.label}
          </Badge>
          {/* Two lines, never cut to ~10 characters at 390 px (live walk 2026-12-01, N4); the button wraps below. */}
          <Link to={bugPath} title={row.title ?? undefined} className="min-w-0 flex-1 basis-48 line-clamp-2 wrap-break-word text-sm font-medium text-fg hover:underline">
            {row.title ? <TitleWithId text={row.title} /> : 'Untitled bug'}
          </Link>
          {/* The agent answered: the decision sits on the row (item 28), so the bug need not be opened. */}
          {state.agent_verdict ? null : <MainAction state={state} bugPath={bugPath} />}
        </div>
        <p className="text-xs text-fg-secondary text-pretty">{state.line}</p>
        {state.agent_verdict && <AgentVerdictChoices reportId={row.report_id} projectId={projectId} verdict={state.agent_verdict} onDone={onChanged} />}
        {row.attempt ? <ProposedFix attempt={row.attempt} /> : null}
      </Card>
    </li>
  )
}

/**
 * The row's one button. A PR and a key open where they live; everything that
 * runs a coding agent or reads evidence opens the bug, whose header has the
 * same button behind its confirm and preflight (BugStateBar).
 */
function MainAction({ state, bugPath }: { state: BugState; bugPath: string }) {
  const { action } = state
  const common = { size: 'sm' as const, className: 'shrink-0', 'data-testid': 'fixes-queue-action' }
  switch (action.kind) {
    case 'review_pr':
      return action.url ? (
        <Btn {...common} variant="primary" href={action.url}>
          {action.label} ↗
        </Btn>
      ) : (
        <Btn {...common} variant="ghost" to={bugPath}>Open the bug</Btn>
      )
    case 'connect_key':
      return (
        <Btn {...common} variant="primary" to={connectKeyHref(action.provider)}>
          {action.label}
        </Btn>
      )
    case 'retry':
    case 'triage':
    case 'retry_diagnosis':
      return (
        <Btn {...common} variant={action.kind === 'retry' ? 'primary' : 'ghost'} to={bugPath}>
          {action.label}
        </Btn>
      )
    case 'fix':
      return (
        <Btn {...common} variant="ghost" to={bugPath}>
          Open the bug
        </Btn>
      )
    default:
      return null
  }
}
