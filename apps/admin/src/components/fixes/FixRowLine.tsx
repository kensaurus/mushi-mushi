/**
 * FILE: apps/admin/src/components/fixes/FixRowLine.tsx
 * PURPOSE: What a fix in the queue says, the same on its row, in the pane beside the list and in the list of
 *          all apps. Apart from its button (FixRowParts), so a page that only lists bugs loads no form.
 */

import { ROW_SUB_CUT } from '../ui'
import { AgentQuestion, agentQuestionParts, RepeatedAnswer, repeatedAnswerText } from './AgentQuestion'
import type { BugState } from '../../lib/bugState'
import type { FixQueueRow } from '../../lib/fixQueue'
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
