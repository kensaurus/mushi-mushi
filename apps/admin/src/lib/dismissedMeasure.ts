/**
 * FILE: apps/admin/src/lib/dismissedMeasure.ts
 * PURPOSE: Progress's dismissed measure as three figures (owner's re-check,
 *          night of 1 Dec 2026, R7). glot.it read "dismissed 131 (28%)",
 *          and 63 of those were set aside after 30 days with no progress.
 *          Now: dismissed by a person one at a time, cleared in bulk, and set
 *          aside, each counted apart. The goal ("bugs dismissed under 10%",
 *          docs/execplans/trust-and-focus-2026-q4.md) counts only the first.
 *
 * Server: GET /v1/admin/bug-trail/dismissals (api/routes/bug-trail.ts, SQL
 * report_dismissal_breakdown). Its base is the Bugs page's All chip, so the
 * three figures add up to its Dismissed chip.
 */

export interface DismissalBreakdown {
  /** Bugs, any age (the Bugs page's All chip). */
  bugs: number
  /** Dismissed bugs (its Dismissed chip): byPerson + inBulk + setAside. */
  dismissed: number
  byPerson: number
  inBulk: number
  setAside: number
  /** Closes made before closes were recorded (2 Dec 2026), split by time. */
  estimated: number
}

/** The goal: under this share of bugs dismissed one at a time by a person. */
const DISMISSED_GOAL_PCT = 10

function pct(part: number, whole: number): string {
  if (whole <= 0) return '0%'
  const p = (part / whole) * 100
  return `${p < 10 && p > 0 ? p.toFixed(1) : Math.round(p)}%`
}

interface DismissedLine {
  key: 'person' | 'bulk' | 'aside'
  count: number
  label: string
  hint: string
}

/** The headline and the three lines, or null for an older API (no numbers) or no bugs yet. */
export function dismissedMeasure(b: DismissalBreakdown | null | undefined): {
  headline: string
  goal: string
  goalMet: boolean
  lines: DismissedLine[]
  estimateNote: string | null
} | null {
  if (!b || typeof b.bugs !== 'number' || b.bugs <= 0) return null
  const personShare = (b.byPerson / b.bugs) * 100
  return {
    headline: `${b.dismissed} of ${b.bugs} bugs dismissed (${pct(b.dismissed, b.bugs)})`,
    goal: `Dismissed by a person, one at a time: ${pct(b.byPerson, b.bugs)}. Goal: under ${DISMISSED_GOAL_PCT}%.`,
    goalMet: personShare < DISMISSED_GOAL_PCT,
    lines: [
      { key: 'person', count: b.byPerson, label: 'dismissed by a person, one at a time', hint: 'Someone read the bug and closed it: the bug page, its row, or Slack.' },
      { key: 'bulk', count: b.inBulk, label: 'cleared in bulk', hint: "Closed many at once: the What's stuck buttons, the Bugs list's bulk bar, a coding agent, or Mushi Mushi's own clean-up of duplicates." },
      { key: 'aside', count: b.setAside, label: 'set aside after 30 days with no progress', hint: "Nothing moved on them for 30 days. Put them back from What's stuck." },
    ],
    estimateNote:
      b.estimated > 0
        ? `${b.estimated} of them were closed before Mushi Mushi recorded how. Those are split by time: three or more closed in the same minute count as bulk.`
        : null,
  }
}
