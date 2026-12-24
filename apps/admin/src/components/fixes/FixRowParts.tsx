/**
 * FILE: apps/admin/src/components/fixes/FixRowParts.tsx
 * PURPOSE: What a fix in the queue says and the one button it offers, the same on its row (one pane) and
 *          in the pane beside the list (two).
 */

import { Btn, ROW_SUB_CUT } from '../ui'
import { AgentVerdictChoices } from './AgentVerdictChoices'
import { AgentQuestion, agentQuestionParts, RepeatedAnswer, repeatedAnswerText } from './AgentQuestion'
import { agentQuestion, connectKeyHref, type BugState } from '../../lib/bugState'
import { agentSaysFixed, sentryQuietClose, type FixQueueRow } from '../../lib/fixQueue'
import { repoCheckRowLine } from '../../lib/repoCheckGroups'

/** What happened and what to do next: a sentence to read, so body size (ADR 0078). `whole`: never cut. `repeats`: so many reports of this bug. */
export function FixRowLine({ state, whole = false, repeats, combined }: { state: BugState; whole?: boolean; repeats?: number; combined?: FixQueueRow['combined'] }) {
  const question = !state.repo_check ? agentQuestionParts(state) : null
  // The agent's question, drawn: its words as a quote and a Paused mark (owner 2026-12-08, "text wall").
  if (question) return <AgentQuestion {...question} fullLine={state.line} />
  return (
    <p className={whole ? 'max-w-reading text-sm text-fg-secondary text-pretty wrap-break-word' : `text-sm ${ROW_SUB_CUT}`} title={whole ? undefined : state.line}>
      {/* A row a repo check stopped points at the note above it instead of repeating it (ADR 0131 N3/N4). */}
      {state.repo_check ? (
        repoCheckRowLine(state.repo_check)
      ) : repeatedAnswerText(state) ? (
        <RepeatedAnswer text={repeatedAnswerText(state)!} fullLine={state.line} />
      ) : repeats ? (
        `Reported ${repeats} times. ${state.line}`
      ) : combined ? (
        `${combined.line}. ${state.line}`
      ) : (
        state.line
      )}
    </p>
  )
}

/** The agent answered: the decision sits here (item 28), so the bug need not be opened. */
export function FixRowAction({ row, bugPath, projectId, onChanged, primary }: { row: FixQueueRow; bugPath: string; projectId: string | null; onChanged: () => void; primary: boolean }) {
  const state = row.bug_state
  return state.agent_verdict ? (
    <AgentVerdictChoices reportId={row.report_id} projectId={projectId} verdict={state.agent_verdict} saysFixed={agentSaysFixed(state)} quietClose={sentryQuietClose(state)} onDone={onChanged} lead={primary} question={agentQuestion(state)} />
  ) : (
    <MainAction state={state} bugPath={bugPath} primary={primary} />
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
