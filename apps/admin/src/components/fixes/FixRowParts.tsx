/**
 * FILE: apps/admin/src/components/fixes/FixRowParts.tsx
 * PURPOSE: The one button a fix in the queue offers, the same on its row (one pane) and in the pane beside
 *          the list (two). What it says is FixRowLine.
 */

import { Btn } from '../ui'
import { usePhone } from '../../lib/phone'
import { CopyPromptButton } from '../reports/CopyPromptButton'
import { AgentVerdictChoices } from './AgentVerdictChoices'
import { agentQuestion, bugActionWords, connectKeyHref, type BugState } from '../../lib/bugState'
import { agentSaysFixed, sentryQuietClose, type FixQueueRow } from '../../lib/fixQueue'

/** The agent answered: the decision sits here (item 28), so the bug need not be opened. */
export function FixRowAction({ row, bugPath, projectId, onChanged, primary, inPane = false }: { row: FixQueueRow; bugPath: string; projectId: string | null; onChanged: () => void; primary: boolean; inPane?: boolean }) {
  const phone = usePhone()
  const state = row.bug_state
  return state.agent_verdict ? (
    <AgentVerdictChoices reportId={row.report_id} projectId={projectId} verdict={state.agent_verdict} saysFixed={agentSaysFixed(state)} quietClose={sentryQuietClose(state)} onDone={onChanged} lead={primary} question={agentQuestion(state)} />
  ) : (
    <MainAction state={state} bugPath={bugPath} primary={primary} promptOf={inPane && !phone ? row.report_id : null} />
  )
}

/**
 * The row's one button. A PR and a key open where they live; everything that
 * runs a coding agent or reads evidence opens the bug, whose header has the
 * same button behind its confirm and preflight (BugStateBar).
 */
function MainAction({ state, bugPath, primary, promptOf }: { state: BugState; bugPath: string; primary: boolean; promptOf: string | null }) {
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
          {bugActionWords(action)}
        </Btn>
      )
    case 'fix':
      // In the pane, on a wide screen, its next step is the prompt, as in the Bugs panel (ADR 0163); the link
      // under the facts opens the bug, where "Fix it" stands behind its question.
      return promptOf ? <CopyPromptButton reportId={promptOf} lead={primary} /> : (
        <Btn kind="open" {...common} variant="ghost" to={bugPath}>
          Open the bug
        </Btn>
      )
    default:
      return null
  }
}
