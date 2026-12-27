/**
 * FILE: apps/admin/src/lib/queueLead.ts
 * PURPOSE: What is said first on the Fixes queue (ADR 0167, 0168): the bug that waits, in one sentence, with its
 *          button when that button is a link. A decision that needs a form, and "Copy the fix prompt", stay with
 *          the bug: he then speaks without a button.
 */

import { agentQuestion, bugActionWords, connectKeyHref } from './bugState'
import { agentSaysFixed, type FixQueueData, type FixQueueRow } from './fixQueue'
import { mushiFixedLine } from './numberNames'
import type { PageLead } from './pageContext'
import { bugTitle } from './plainTitle'

/** The one link this row's next step is, or none. */
function rowLink(row: FixQueueRow, bugPath: string): PageLead['action'] | undefined {
  const { action, agent_verdict } = row.bug_state
  if (agent_verdict) return undefined
  switch (action.kind) {
    case 'review_pr':
      return action.url ? { label: action.label, to: action.url, external: true } : undefined
    case 'connect_key':
      return { label: action.label, to: connectKeyHref(action.provider) }
    case 'retry':
    case 'triage':
    case 'retry_diagnosis':
    case 'link_shipped':
      return { label: bugActionWords(action), to: bugPath }
    default:
      return undefined
  }
}

/** One bug that waits, by what it waits for. */
function oneWaits(row: FixQueueRow): string {
  const state = row.bug_state
  if (state.state === 'ready_to_review') return 'One fix waits for your review.'
  if (state.state === 'fix_failed') return 'One fix failed and waits for you.'
  if (state.state === 'diagnosed') return 'One serious bug waits for your decision.'
  if (agentSaysFixed(state)) return 'One bug may be fixed already. Check it and close it.'
  if (agentQuestion(state)) return 'Your coding agent has a question about one bug.'
  return 'One bug waits for your decision.'
}

type Queue = Pick<FixQueueData, 'needs_you' | 'counts'> & { stops?: readonly unknown[] | null; held?: readonly unknown[] | null }

export function queueLead(data: Queue, bugPath: (row: FixQueueRow) => string): PageLead | null {
  const { needs_you: n, working, done } = data.counts
  if (n + working + done === 0) return null
  const shipped = done > 0 ? mushiFixedLine(done) : null
  const row = data.needs_you[0]
  if (n === 0 || !row) {
    // A count with no row behind it: say nothing rather than guess which one.
    if (n > 0) return null
    // Fixes that stopped, or are held, ask for a person in the strip over the list: that is not nothing.
    if (data.stops?.length || data.held?.length) return null
    const writing = working > 0 ? `${working} ${working === 1 ? 'fix is' : 'fixes are'} being written.` : null
    return { headline: 'Nothing needs you right now.', facts: [writing, shipped].filter(Boolean).join(' ') }
  }
  // One bug: why it waits, then what went well, as drawn. Else its title, alone: a cut title runs into what follows.
  const why = n === 1 && !row.bug_state.repo_check && !agentQuestion(row.bug_state) ? (row.bug_state.line.split(/(?<=[.!?])\s/)[0] ?? '') : ''
  const facts = why && why.length <= 120 ? [why, shipped].filter(Boolean).join(' ') : row.title ? `“${bugTitle(row.title, 90)}”` : undefined
  return {
    headline: n === 1 ? oneWaits(row) : `${n} bugs need you. Start with the first one.`,
    facts,
    action: rowLink(row, bugPath(row)),
  }
}
