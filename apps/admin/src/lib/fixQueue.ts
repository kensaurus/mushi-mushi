/**
 * FILE: apps/admin/src/lib/fixQueue.ts
 * PURPOSE: The console's view of the Fixes queue (GET /v1/admin/fixes/queue,
 *          server `_shared/fix-queue.ts`). The server sorts the bugs and
 *          counts them; this file types the answer and says it in words.
 *
 * One number, one name (ADR 0075 batch 2, review §4.11):
 *   - "N bugs need you"  counts.needs_you: bugs whose status is Needs you, Ready to
 *                 review or Fix failed. Home, the Fixes queue and the sidebar
 *                 badge all show this number.
 *   - "bugs fixed by a Mushi fix in the last 30 days"  counts.done: bugs whose
 *                 Mushi fix PR merged in the shared 30-day fix window. Not
 *                 "bugs fixed": the Timeline and Releases count bugs marked
 *                 fixed however they were fixed (lib/numberNames.ts).
 */

import type { BugState } from './bugState'
import type { ProposedFixSource } from './proposedFix'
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
  /** On the one row that stands for a combined pull request (release flag needs_you_one_row_per_pr). */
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

/** "2 bugs need you. 1 fix is being written. 6 bugs fixed by a Mushi fix in the last 30 days." Zero parts are left out. */
export function fixQueueHeadline(counts: FixQueueCounts): string {
  const parts: string[] = []
  parts.push(counts.needs_you > 0 ? `${plural(counts.needs_you, 'bug needs', 'bugs need')} you.` : 'Nothing needs you.')
  if (counts.working > 0) parts.push(`${plural(counts.working, 'fix is', 'fixes are')} being written.`)
  if (counts.done > 0) parts.push(mushiFixedLine(counts.done))
  return parts.join(' ')
}

/** Fixed rows shown before "Show all": done work is proof, not a to-do list. */
const DONE_PREVIEW = 3

/**
 * The rows a Queue section lists. Fixed bugs show the newest three until opened: twelve
 * equal "Live" rows pushed what needs you off the screen (scorecard 2026-12-02).
 */
export function queueRowsShown<T>(section: 'needs_you' | 'working' | 'done', rows: readonly T[], expanded: boolean): readonly T[] {
  return section === 'done' && !expanded ? rows.slice(0, DONE_PREVIEW) : rows
}

/**
 * A Needs-you row says what kind of decision it is, not "Needs you" again under the "Needs you"
 * heading (lead review 2026-12-06): the agent asked a question, thinks it is already fixed, or
 * found no code bug. Other rows keep the server's state label.
 */
export function queueRowLabel(state: Pick<BugState, 'state' | 'label' | 'agent_verdict'>): string {
  if (state.state !== 'needs_you' || !state.agent_verdict) return state.label
  if (state.agent_verdict === 'needs_human' || state.agent_verdict === 'not_actionable') return 'Question'
  if (state.agent_verdict === 'already_fixed') return 'Maybe fixed'
  return 'No code bug'
}
