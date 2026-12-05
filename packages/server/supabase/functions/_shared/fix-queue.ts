/**
 * FILE: packages/server/supabase/functions/_shared/fix-queue.ts
 * PURPOSE: The Fixes queue (ADR 0075, trust-and-focus batch 2): every bug
 *          with a fix under way or waiting on a person, sorted into three
 *          sections a solo builder reads top to bottom:
 *
 *            Needs you      Ready to review, Fix failed, Needs you
 *            Working on it  Drafting
 *            Done           Merged, Live (merged in the last 30 days)
 *
 *          The section comes from the bug's one server status (bug-state.ts),
 *          never from a second rule. `needs_you` here is THE count of
 *          "things that need you": Home, the Fixes queue and the sidebar
 *          badge all read it from GET /v1/admin/fixes/queue.
 *
 * Pure (no env, no db): vitest imports it directly.
 */

/** Same names as bug-state.ts; repeated as a string union to keep this file import-free. */
type BugStateName =
  | 'new'
  | 'diagnosed'
  | 'needs_you'
  | 'drafting'
  | 'ready_to_review'
  | 'fix_failed'
  | 'merged'
  | 'live'
  | 'closed'

export type FixQueueSection = 'needs_you' | 'working' | 'done'

/**
 * The section of each state; null means the bug is not in the queue.
 * New and Diagnosed bugs are on Bugs (a machine guess stays Diagnosed and
 * never needs you); Closed is finished without a Mushi PR.
 */
const SECTION_OF: Readonly<Record<BugStateName, FixQueueSection | null>> = {
  new: null,
  diagnosed: null,
  needs_you: 'needs_you',
  ready_to_review: 'needs_you',
  fix_failed: 'needs_you',
  drafting: 'working',
  merged: 'done',
  live: 'done',
  closed: null,
}

/** Inside "Needs you": a PR to review first, then a failed fix, then a decision. */
const NEEDS_YOU_ORDER: Readonly<Record<string, number>> = { ready_to_review: 0, fix_failed: 1, needs_you: 2 }

export function fixQueueSectionOf(state: string | null | undefined): FixQueueSection | null {
  return state ? (SECTION_OF[state as BugStateName] ?? null) : null
}

export interface FixQueueAttempt {
  id: string
  summary?: string | null
  rationale?: string | null
  files_changed?: string[] | null
  lines_changed?: number | null
  error?: string | null
  pr_url?: string | null
  pr_number?: number | null
  merged_at?: string | null
  /** Its change reached the default branch (own merge or a batch). */
  shipped_at?: string | null
  created_at?: string | null
}

export interface FixQueueRow {
  report_id: string
  title: string | null
  severity?: string | null
  bug_state: { state: string; label: string; line: string; action: { kind: string; label: string; url?: string | null; provider?: string }; fix_offered: boolean; agent_verdict?: string }
  /** The latest attempt (the merged one for Done), for "Proposed fix". */
  attempt: FixQueueAttempt | null
  /** When the row last moved: the attempt's time, else the report's. */
  at: string | null
}

export interface FixQueue {
  needs_you: FixQueueRow[]
  working: FixQueueRow[]
  done: FixQueueRow[]
  counts: { needs_you: number; working: number; done: number }
}

function time(v: string | null | undefined): number {
  const t = Date.parse(v ?? '')
  return Number.isFinite(t) ? t : 0
}

/**
 * Sort rows into the three sections. Done keeps only fixes merged on or
 * after `doneSince` (the 30-day fix window), so "Done" and "fixed in the
 * last 30 days" are one number. `limit` caps each list, never its count.
 */
export function buildFixQueue(rows: FixQueueRow[], opts: { doneSince: string; limit?: number }): FixQueue {
  const since = time(opts.doneSince)
  const needsYou: FixQueueRow[] = []
  const working: FixQueueRow[] = []
  const done: FixQueueRow[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.report_id)) continue
    seen.add(row.report_id)
    const section = fixQueueSectionOf(row.bug_state.state)
    if (section === 'needs_you') needsYou.push(row)
    else if (section === 'working') working.push(row)
    else if (section === 'done' && time((row.attempt?.shipped_at ?? row.attempt?.merged_at) ?? row.at) >= since) done.push(row)
  }
  needsYou.sort(
    (a, b) => (NEEDS_YOU_ORDER[a.bug_state.state] ?? 9) - (NEEDS_YOU_ORDER[b.bug_state.state] ?? 9) || time(b.at) - time(a.at),
  )
  working.sort((a, b) => time(b.at) - time(a.at))
  done.sort((a, b) => time((b.attempt?.shipped_at ?? b.attempt?.merged_at) ?? b.at) - time((a.attempt?.shipped_at ?? a.attempt?.merged_at) ?? a.at))
  const cap = opts.limit ?? Number.POSITIVE_INFINITY
  return {
    needs_you: needsYou.slice(0, cap),
    working: working.slice(0, cap),
    done: done.slice(0, cap),
    counts: { needs_you: needsYou.length, working: working.length, done: done.length },
  }
}
