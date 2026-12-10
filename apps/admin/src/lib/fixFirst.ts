/**
 * FILE: apps/admin/src/lib/fixFirst.ts
 * PURPOSE: "Which bug do I fix first?" (console journeys 2026-10-27, Bugs).
 *          The list sorted newest first; a solo developer wants the bug that
 *          hurts most: the worst severity, hitting the most people, with no
 *          fix on the way yet. A report whose fix is already running or open
 *          (status `fixing`) waits for that fix instead.
 *
 * Live walk 2026-12-01: code-audit findings read "High · 4 people" and topped
 * the list. A check, an alarm, a setup task or a guess reached nobody: it
 * counts 0 people, says "Found by a check", and ranks below every bug a
 * person (or Sentry, on a person's device) ran into.
 *
 * ADR 0139 §5 (owner review 2026-12-09, P1-6): the order follows how the
 * experience broke and what it puts at risk, then people reached; severity is
 * shown beside it for reference and only breaks ties. "Numbers don't agree"
 * (`mis`) goes first: a display that lies hides every other bug. "It went back"
 * or "It happened twice" (`reg`, `dup`) that touch money or data are at least
 * "fix next" (confidence.md: rare and costly beats frequent and cheap). A report
 * not diagnosed yet sits in the middle, never last: most reports have no
 * breakdown yet (P0-1). "No experience impact" (`none`) goes last.
 *
 * P1-B.1 (owner review 2026-12-09): a first read (Stage 1's quick sort, not checked by the
 * diagnosis or a person yet) counts as not diagnosed here. It is still shown, marked as a first
 * read. Measured on 50 real reports against four models' consensus, the first reads in the
 * database (almost all written by the backfill, from the extract) agreed at Cohen's kappa 0.52,
 * below the 0.6 bar; so a first read never moves a bug up or down. Stage 2 now checks every first
 * read of `mis`, `reg` or `dup` (server experience-breakdown.ts firstReadNeedsCheck), so a real
 * one is ranked as soon as it is confirmed.
 */

import { reportSourceKind, type ReportSourceInput } from './reportSourceKind'
import { ebLabel } from './experienceBreakdown'
import { isFirstRead } from './experienceView'

export interface FixFirstInput {
  id: string
  status: string
  severity: string | null
  created_at: string
  unique_users?: number
  dedup_count?: number
  /** Duplicates share a group; the queue shows one row per group. */
  report_group_id?: string | null
  /** Where it came from (reportSourceKind). */
  source?: string | null
  metadata_source?: string | null
  environment?: unknown
  /** 'signal' is a machine guess (ADR 0075 §7). */
  lane?: string | null
  /** How the experience broke (ADR 0131); null when not diagnosed yet. */
  eb_primary?: string | null
  /** The stored breakdown; its `harmed` says whether money or data is at risk. */
  experience?: unknown
}

/**
 * The action gate (ADR 0139 §5), the first key after "a person ran into it":
 *   now       — `mis`: numbers or status words that contradict reality;
 *   next      — `reg` or `dup` that harmed money or data;
 *   default   — every other breakdown, a report not diagnosed yet, and a first read of any code;
 *   no_impact — `none`: no experience impact (clean-ups, bumps).
 */
type FixGate = 'now' | 'next' | 'default' | 'no_impact'

const GATE_ORDER: Readonly<Record<FixGate, number>> = { now: 0, next: 1, default: 2, no_impact: 3 }

/** The stored breakdown says money or data was harmed. */
function touchesMoneyOrData(experience: unknown): boolean {
  const harmed = experience && typeof experience === 'object' ? (experience as { harmed?: unknown }).harmed : null
  return Array.isArray(harmed) && harmed.some((h) => h === 'money' || h === 'data')
}

/** @internal Exported for tests. */
export function fixGate(r: Pick<FixFirstInput, 'eb_primary' | 'experience'>): FixGate {
  // A first read is not a diagnosis: it ranks as not diagnosed yet, whatever its code.
  if (isFirstRead(r)) return 'default'
  const code = r.eb_primary
  if (code === 'mis') return 'now'
  if ((code === 'reg' || code === 'dup') && touchesMoneyOrData(r.experience)) return 'next'
  if (code === 'none') return 'no_impact'
  return 'default'
}

/** Why a row sits above the rest, in a few words; null for the default and last gates. */
export function fixGateReason(r: Pick<FixFirstInput, 'eb_primary' | 'experience'>): string | null {
  const gate = fixGate(r)
  if (gate === 'now') return ebLabel('mis')
  if (gate === 'next') return r.eb_primary === 'dup' ? 'Money or data, twice' : 'Money or data went back'
  return null
}

const SEVERITY_WEIGHT: Record<string, number> = { critical: 8, high: 4, medium: 2, low: 1 }

/**
 * A finding no person ran into: a check, an alarm, a setup task, a test
 * sample, a backlog item or an unpromoted guess.
 */
function isMachineFinding(r: ReportSourceInput & { lane?: string | null }): boolean {
  if (r.lane === 'signal') return true
  const kind = reportSourceKind(r)
  return kind === 'check' || kind === 'alarm' || kind === 'task' || kind === 'test' || kind === 'backlog'
}

/** What a machine finding's row says instead of a head count; null for a person's bug. */
export function machineFindingLabel(r: ReportSourceInput & { lane?: string | null }): string | null {
  if (!isMachineFinding(r)) return null
  const kind = reportSourceKind(r)
  if (kind === 'alarm') return 'Found by an alarm'
  if (kind === 'task') return 'A setup task'
  if (kind === 'test') return 'A test sample'
  // Re-check 2026-12-01 night: "Fix first" #5 was BL-116, shown as "1 person".
  if (kind === 'backlog') return 'From the backlog'
  return 'Found by a check'
}

/** People a report reached: distinct users, else its duplicates, at least one. A machine finding reached nobody. */
export function peopleHit(r: Pick<FixFirstInput, 'unique_users' | 'dedup_count' | 'source' | 'metadata_source' | 'environment' | 'lane'>): number {
  if (isMachineFinding(r)) return 0
  return Math.max(1, r.unique_users ?? 0, r.dedup_count ?? 0)
}

function severityWeight(r: FixFirstInput): number {
  return SEVERITY_WEIGHT[(r.severity ?? '').toLowerCase()] ?? 0
}

/**
 * Bugs people ran into first, machine findings after them. Within each: the
 * action gate (fixGate), then the most people reached, then severity, then the
 * newest (ADR 0139 §5). Severity led until 2026-12-09 (fresh-eyes sweep
 * 2026-11-18); it is a guess about the code, while the gate says what the
 * person lost, so severity now only breaks ties and is shown beside the row.
 * @internal Exported for tests.
 */
export function compareFixFirst(a: FixFirstInput, b: FixFirstInput): number {
  return (
    Number(isMachineFinding(a)) - Number(isMachineFinding(b)) ||
    GATE_ORDER[fixGate(a)] - GATE_ORDER[fixGate(b)] ||
    peopleHit(b) - peopleHit(a) ||
    severityWeight(b) - severityWeight(a) ||
    b.created_at.localeCompare(a.created_at)
  )
}

/**
 * Open reports with no fix on the way, best to fix first; newest wins a tie.
 * One per duplicate group: three Sentry imports of the same timeout filled
 * the top three rows (sweep 2026-10-29).
 * @internal Exported for tests.
 */
export function fixFirstOrder<T extends FixFirstInput>(reports: readonly T[], max = 5): T[] {
  const seen = new Set<string>()
  return reports
    .filter((r) => r.status !== 'fixing')
    .slice()
    .sort(compareFixFirst)
    .filter((r) => {
      if (!r.report_group_id) return true
      if (seen.has(r.report_group_id)) return false
      seen.add(r.report_group_id)
      return true
    })
    .slice(0, max)
}

export interface FixFirstGroup<T> {
  /** The best report of the group (opened by its row). */
  lead: T
  /** Every open report with this title, the lead included. */
  members: T[]
  /** Distinct apps among the members (1 outside All apps). */
  apps: number
}

/**
 * Fix-first rows with one row per title: "Known security hole in next 16.4.2"
 * from three apps was three identical rows (fresh-eyes sweep 2026-11-18); it
 * is one row that says "3 apps".
 */
export function fixFirstGroups<T extends FixFirstInput & { title?: string | null; summary?: string | null; project_id?: string | null }>(
  reports: readonly T[],
  max = 5,
): FixFirstGroup<T>[] {
  const byTitle = new Map<string, FixFirstGroup<T>>()
  const out: FixFirstGroup<T>[] = []
  for (const r of fixFirstOrder(reports, reports.length)) {
    const key = (r.title ?? r.summary ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
    const existing = key ? byTitle.get(key) : undefined
    if (existing) {
      existing.members.push(r)
      continue
    }
    const group: FixFirstGroup<T> = { lead: r, members: [r], apps: 1 }
    if (key) byTitle.set(key, group)
    out.push(group)
  }
  for (const g of out) g.apps = new Set(g.members.map((m) => m.project_id ?? '')).size
  return out.slice(0, max)
}

/**
 * "Where in the code does <bug> come from?" for the top open bugs: Code map's
 * suggested questions. Bugs that share a title ask once (three "DbError:
 * canceling statement…" reports made three identical chips, 2026-10-28).
 */
export function bugQuestions(reports: ReadonlyArray<FixFirstInput & { title?: string | null; summary?: string | null }>, max = 3): string[] {
  const questions = fixFirstOrder(reports, reports.length)
    .map((r) => (r.title ?? r.summary ?? '').trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .map((t) => `Where in the code does "${t.length > 70 ? `${t.slice(0, 69)}…` : t}" come from?`)
  return [...new Set(questions)].slice(0, max)
}
