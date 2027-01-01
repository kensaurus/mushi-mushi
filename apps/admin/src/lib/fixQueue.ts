/**
 * FILE: apps/admin/src/lib/fixQueue.ts
 * PURPOSE: The console's view of the Fixes queue (GET /v1/admin/fixes/queue,
 *          server `_shared/fix-queue.ts`). The server sorts the bugs and
 *          counts them; this file types the answer and says it in words.
 *
 * One number, one name (ADR 0075 batch 2, review §4.11):
 *   - "N bugs need your decision"  counts.needs_you: bugs whose status is Needs you, Ready to
 *                 review or Fix failed, and serious bugs a person reported that wait for a decision. Home, the Fixes queue and the sidebar
 *                 badge all show this number.
 *   - "bugs fixed by a Mushi Mushi fix in the last 30 days"  counts.done: bugs whose
 *                 Mushi Mushi fix PR merged in the shared 30-day fix window. Not
 *                 "bugs fixed": the Timeline and Releases count bugs marked
 *                 fixed however they were fixed (lib/numberNames.ts).
 */

import { bugLook, type BugLook } from './bugLook'
import { agentQuestion, type BugState } from './bugState'
import type { ProposedFixSource } from './proposedFix'
import { CAME_BACK_WORD } from './doneWords'
import { consoleDate } from './format'
import { mushiFixedLine } from './numberNames'

export interface FixQueueRow {
  report_id: string
  title: string | null
  severity?: string | null
  bug_state: BugState
  attempt: (ProposedFixSource & { id: string; error?: string | null; pr_url?: string | null; pr_number?: number | null; merged_at?: string | null }) | null
  at: string | null
  /** A person wrote the report (an end user or the team), not a check or an agent. */
  from_person?: boolean
  /** On a serious bug that several reports describe: how many. */
  repeats?: number
  /** On the one row that stands for a combined pull request. */
  combined?: { count: number; report_ids: string[]; line: string } | null
}

interface FixQueueCounts {
  needs_you: number
  working: number
  done: number
}

export interface FixQueueData {
  projectId: string | null
  needs_you: FixQueueRow[]
  working: FixQueueRow[]
  done: FixQueueRow[]
  counts: FixQueueCounts
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** "2 bugs need your decision. 1 fix is being written. 6 bugs with a Mushi Mushi fix merged or live in the last 30 days." Zero parts are left out. */
export function fixQueueHeadline(counts: FixQueueCounts): string {
  const parts: string[] = []
  parts.push(counts.needs_you > 0 ? `${plural(counts.needs_you, 'bug needs', 'bugs need')} your decision.` : 'Nothing needs you.')
  if (counts.working > 0) parts.push(`${plural(counts.working, 'fix is', 'fixes are')} being written.`)
  if (counts.done > 0) parts.push(mushiFixedLine(counts.done))
  return parts.join(' ')
}

/**
 * The status the row's bug is drawn with (lib/bugState wayOfBug). The queue sends no stored one, so a decision
 * stands where the agent left the bug: at Fixing when it tried, else at Sorted.
 */
export function queueStatus(row: Pick<FixQueueRow, 'bug_state'> & Partial<Pick<FixQueueRow, 'attempt'>>): string {
  const state = row.bug_state
  return state.state !== 'needs_you' ? '' : row.attempt || state.agent_verdict ? 'fixing' : 'classified'
}

/** The picture and the word of a row: the Bugs list's (lib/bugLook), and the queue's own where it says more. A serious bug is here because nobody has decided: that is what its picture says. */
export function queueLook(row: Pick<FixQueueRow, 'bug_state'>): BugLook {
  const { place, mine, word } = bugLook({ status: '', bug_state: row.bug_state.state === 'diagnosed' ? { ...row.bug_state, state: 'needs_you' } : row.bug_state })
  const own = queueRowLabel(row.bug_state)
  // Its fix was live and the bug is open again: the row says so unless it asks something of its own.
  if (row.bug_state.reopened && place === 'you' && (own === row.bug_state.label || own === 'Serious bug')) return { place, mine, word: CAME_BACK_WORD }
  return { place, mine, word: own === row.bug_state.label ? word : own }
}

/** Shipped rows shown before "Show all", where nothing scrolls beside them: done work is proof, not a to-do list. */
const DONE_PREVIEW = 3

/**
 * The rows a Queue section lists. Fixed bugs show the newest three until opened: twelve
 * equal "Live" rows pushed what needs you off the screen (scorecard 2026-12-02).
 */
export function queueRowsShown<T>(section: 'needs_you' | 'working' | 'done', rows: readonly T[], expanded: boolean): readonly T[] {
  return section === 'done' && !expanded ? rows.slice(0, DONE_PREVIEW) : rows
}

/**
 * The button that opens a section's hidden rows. The server lists at most `limit` rows but counts
 * them all, so "Show all 50" under "74" read as the whole list (console walk r8, 2026-12-11, #1).
 * It names the total and, when the list is cut, how many of them it shows.
 */
export function showAllLabel(listed: number, count: number): string {
  return listed < count ? `Show the newest ${listed} of ${count}` : `Show all ${count}`
}

/**
 * The agent says the bug is already fixed: its verdict, or a question whose notes say the default
 * branch already handles it (server bug-state sets close_offered). Its row leads with "It is fixed:
 * close", never "Answer and retry" (owner walk 2026-12-09, F10/F17).
 */
/**
 * The row's one recommended close when Sentry settled the bug (F8): resolved there reads as fixed,
 * archived as not a code bug. Null when it did not.
 */
export function sentryQuietClose(state: Pick<BugState, 'agent_verdict' | 'sentry_quiet'>): SentryQuietClose | null {
  if (!state.agent_verdict || !state.sentry_quiet) return null
  return { as: state.sentry_quiet.state === 'resolved' ? 'fixed' : 'dismissed', since: consoleDate(state.sentry_quiet.since) }
}

/** The status that close gives the bug, and the day Sentry settled it ("20 Dec"). */
export interface SentryQuietClose {
  as: 'fixed' | 'dismissed'
  since: string
}

export function agentSaysFixed(state: Pick<BugState, 'agent_verdict' | 'close_offered'>): boolean {
  return state.agent_verdict === 'already_fixed' || (!!state.agent_verdict && state.close_offered === true)
}

/**
 * A Needs-you row says what kind of decision it is, not "Needs you" again under the "Needs you"
 * heading (lead review 2026-12-06): the agent asked a question, stopped without one ("Your call", as on Bugs), thinks it is already fixed, or
 * found no code bug. Other rows keep the server's state label.
 *
 * @internal `queueLook` is what the screens use; exported for its test.
 */
export function queueRowLabel(state: Pick<BugState, 'state' | 'label' | 'line' | 'agent_verdict' | 'agent_reason' | 'agent_repeated' | 'close_offered' | 'sentry_quiet'>): string {
  // The server puts a Diagnosed bug here when its fix was closed and nothing will try again, or when it
  // is critical or high and nobody has decided.
  if (state.state === 'diagnosed') return state.close_offered ? 'Fix closed' : 'Serious bug'
  if (state.state !== 'needs_you' || !state.agent_verdict) return state.label
  // Sentry settled it and has not seen it since (F8): a close to confirm.
  if (state.sentry_quiet) return state.sentry_quiet.state === 'resolved' ? 'Resolved in Sentry' : 'Archived in Sentry'
  // The agent's notes say the default branch already has it (bug-state close_offered): a close to confirm, not a question (F10).
  if (agentSaysFixed(state)) return 'Maybe fixed'
  if (state.agent_verdict === 'needs_human' || state.agent_verdict === 'not_actionable') return agentQuestion(state) ? 'Question' : 'Your call'
  return 'No code bug'
}
