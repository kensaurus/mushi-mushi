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

/**
 * Then the more severe bug first, then a person's report above an automated
 * one (signal audit 2026-12-05: 15 critical and high bugs people reported sat
 * under newer screen-score drafts, because the order was newest first only).
 */
const SEVERITY_ORDER: Readonly<Record<string, number>> = { critical: 0, high: 1, medium: 2, low: 3 }

function severityRank(v: string | null | undefined): number {
  return SEVERITY_ORDER[(v ?? '').toLowerCase()] ?? 4
}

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
  /** A combined fix (ADR 0111): the lead attempt that owns the pull request; null on the lead. */
  combined_into?: string | null
}

/** One Sentry link of a report, as report_external_issues stores it. */
export interface SentryLinkState {
  archived_at: string | null
  resolved_at: string | null
  /** When Sentry last saw the issue (every repeat the alert, poll or import sees records it). */
  last_seen_at: string | null
}

/** Every linked Sentry issue is archived or resolved, and Sentry has not seen any of them since. */
export interface SentryQuiet {
  /** 'resolved' only when every link is resolved. */
  state: 'archived' | 'resolved'
  /** The latest archive or resolve. */
  since: string
}

/**
 * Whether a report's Sentry issues went quiet: each archived or resolved, none seen after that
 * (owner walk 2026-12-09, F8: MUSHI-MUSHI-ADMIN-8, ADMIN-9, SERVER-4H and SERVER-4E were archived
 * after the agent's "not actionable", and their reports sat in Needs you as questions). Under ADR
 * 0076 (not_actionable leaves the report unchanged) and ADR 0082 (a person confirms), nothing
 * closes on its own: the row says it is quiet in Sentry and leads with the close. A repeat Sentry
 * sees after it records a later last_seen_at, so the row turns back into the agent's question.
 */
export function sentryQuiet(links: readonly SentryLinkState[]): SentryQuiet | null {
  if (links.length === 0) return null
  let state: SentryQuiet['state'] = 'resolved'
  let since = ''
  for (const l of links) {
    const closedAt = l.resolved_at ?? l.archived_at
    const at = closedAt ? Date.parse(closedAt) : NaN
    if (!closedAt || !Number.isFinite(at)) return null
    if (l.last_seen_at && Date.parse(l.last_seen_at) > at) return null
    if (!l.resolved_at) state = 'archived'
    if (closedAt > since) since = closedAt
  }
  return { state, since }
}

export interface FixQueueRow {
  report_id: string
  title: string | null
  severity?: string | null
  bug_state: { state: string; label: string; line: string; action: { kind: string; label: string; url?: string | null; provider?: string }; fix_offered: boolean; agent_verdict?: string; sentry_quiet?: SentryQuiet | null }
  /** The latest attempt (the merged one for Done), for "Proposed fix". */
  attempt: FixQueueAttempt | null
  /** When the row last moved: the attempt's time, else the report's. */
  at: string | null
  /** A person wrote the report (reporter-kind.ts reportedByPerson); false for agents and machines. */
  from_person?: boolean
  /**
   * Set on the one row that stands for a combined pull request (ADR 0111),
   * with every report it fixes, this row's first (release flag
   * needs_you_one_row_per_pr).
   */
  combined?: { count: number; report_ids: string[]; line: string } | null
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
 * Reports fixed by one combined pull request become one row: the lead
 * attempt's report, with the others listed. Signal audit 2026-12-05: 83
 * member rows of 19 combined drafts made 102 "needs you" rows for 38 PRs.
 * The row takes the most severe member's severity and counts as a person's
 * report when any member is one, so a combined PR never sorts lower than its
 * most important bug.
 */
function oneRowPerPullRequest(rows: FixQueueRow[]): FixQueueRow[] {
  const groups = new Map<string, FixQueueRow[]>()
  const order: string[] = []
  for (const row of rows) {
    const key = row.attempt?.combined_into ?? row.attempt?.id ?? `report:${row.report_id}`
    const list = groups.get(key)
    if (list) list.push(row)
    else {
      groups.set(key, [row])
      order.push(key)
    }
  }
  return order.map((key) => {
    const members = groups.get(key)!
    if (members.length === 1) return members[0]!
    const lead = members.find((r) => r.attempt?.id === key) ?? members[0]!
    const others = members.filter((r) => r !== lead)
    const severity = members.reduce<string | null | undefined>(
      (best, r) => (severityRank(r.severity) < severityRank(best) ? r.severity : best),
      lead.severity,
    )
    return {
      ...lead,
      severity: severity ?? null,
      from_person: members.some((r) => r.from_person === true),
      combined: { count: members.length, report_ids: [lead.report_id, ...others.map((r) => r.report_id)], line: `${members.length} fixes in this PR` },
    }
  })
}

/**
 * Sort rows into the three sections. Done keeps only fixes merged on or
 * after `doneSince` (the 30-day fix window), so "Done" and "fixed in the
 * last 30 days" are one number. `limit` caps each list, never its count.
 * `oneRowPerPr`: Needs you shows a combined pull request once (and counts it once).
 */
export function buildFixQueue(rows: FixQueueRow[], opts: { doneSince: string; limit?: number; oneRowPerPr?: boolean }): FixQueue {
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
  const needs = opts.oneRowPerPr ? oneRowPerPullRequest(needsYou) : needsYou
  needs.sort(
    (a, b) =>
      (NEEDS_YOU_ORDER[a.bug_state.state] ?? 9) - (NEEDS_YOU_ORDER[b.bug_state.state] ?? 9) ||
      severityRank(a.severity) - severityRank(b.severity) ||
      Number(b.from_person === true) - Number(a.from_person === true) ||
      time(b.at) - time(a.at),
  )
  working.sort((a, b) => time(b.at) - time(a.at))
  done.sort((a, b) => time((b.attempt?.shipped_at ?? b.attempt?.merged_at) ?? b.at) - time((a.attempt?.shipped_at ?? a.attempt?.merged_at) ?? a.at))
  const cap = opts.limit ?? Number.POSITIVE_INFINITY
  return {
    needs_you: needs.slice(0, cap),
    working: working.slice(0, cap),
    done: done.slice(0, cap),
    counts: { needs_you: needs.length, working: working.length, done: done.length },
  }
}
