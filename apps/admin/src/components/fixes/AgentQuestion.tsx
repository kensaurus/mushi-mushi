/**
 * FILE: apps/admin/src/components/fixes/AgentQuestion.tsx
 * PURPOSE: The coding agent's question to a person, drawn instead of wrapped in a stock sentence.
 *          The server line reads 'The coding agent needs your decision: "…" It gave the same answer
 *          twice in a row, so Mushi Mushi will not run it again on its own.' on every such row; the
 *          Fixes queue showed it eight times in one screen (owner 2026-12-08: "text wall").
 *          Now: a speech mark, the agent's own words as a quote, and a "Paused" mark when Mushi
 *          Mushi stopped retrying. The full sentence stays as the hover and the accessible name.
 */

import { agentQuestion, type BugState } from '../../lib/bugState'
import { IconChat, IconPause } from '../icons'

/**
 * Server repeated-verdict.ts REPEATED_VERDICT_NOTE; agentQuestionParts strips it when the flag is set.
 * @internal Exported for tests.
 */
export const REPEATED_NOTE = 'It gave the same answer twice in a row, so Mushi Mushi will not run it again on its own.'

/**
 * The parts to draw, or null when the line is not a plain agent question (an "already fixed" or
 * "wrong repo" answer keeps its own sentence, which says what to do).
 */
export function agentQuestionParts(state: Pick<BugState, 'line' | 'agent_verdict' | 'agent_reason' | 'agent_repeated'>): { quote: string; paused: boolean } | null {
  const core = state.agent_repeated && state.line.endsWith(REPEATED_NOTE) ? state.line.slice(0, -REPEATED_NOTE.length).trim() : state.line
  const quote = agentQuestion({ ...state, line: core })
  return quote ? { quote, paused: Boolean(state.agent_repeated) } : null
}

/**
 * Any other agent answer the agent gave twice ("already done", "wrong repo", …): its own sentence,
 * which says what to do, without the stock repeat note, which the Paused mark replaces. Null when
 * the answer was not repeated or an older server sent no flag.
 */
export function repeatedAnswerText(state: Pick<BugState, 'line' | 'agent_verdict' | 'agent_repeated'>): string | null {
  if (!state.agent_verdict || !state.agent_repeated || !state.line.endsWith(REPEATED_NOTE)) return null
  return state.line.slice(0, -REPEATED_NOTE.length).trim()
}

/** The "Paused · same answer twice" mark; decorative, the sentence it replaces stays for screen readers. */
function PausedMark({ asked = false }: { asked?: boolean }) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5 rounded-sm border border-edge px-1 py-px align-middle text-3xs font-semibold text-fg-secondary not-italic"
      aria-hidden="true"
      data-testid="agent-question-paused"
      title={`The agent gave the same answer twice in a row, so Mushi Mushi stopped retrying. ${asked ? 'Answer' : 'Add what you know'} to run it again.`}
    >
      <IconPause size={10} />
      Paused · same answer twice
    </span>
  )
}

/** An agent answer that says what to do, drawn with the Paused mark instead of the repeat sentence. */
export function RepeatedAnswer({ text, fullLine }: { text: string; fullLine: string }) {
  return (
    <>
      <span className="sr-only">{fullLine}</span>
      <span aria-hidden="true">{text} </span>
      <PausedMark />
    </>
  )
}

export function AgentQuestion({ quote, paused, fullLine, className = '' }: { quote: string; paused: boolean; fullLine: string; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-start gap-1.5 max-sm:max-w-full max-sm:whitespace-normal ${className}`} title={fullLine} data-testid="agent-question">
      <span className="sr-only">{fullLine}</span>
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
        <IconChat size={12} />
      </span>
      <q className="min-w-0 line-clamp-2 wrap-break-word text-xs text-fg-secondary italic" aria-hidden="true">
        {quote}
      </q>
      {paused ? <PausedMark asked /> : null}
    </span>
  )
}
