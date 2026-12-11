/**
 * FILE: apps/admin/src/lib/delegatedDecisions.ts
 * PURPOSE: Mushi Mushi's own product decisions that the lead took on the owner's delegation
 *          (docs/experience/delegated-decisions.md, D1…) wait for the owner's answer. Home's
 *          Needs you leads with one row for them: how many wait, how many are over 14 days, and a
 *          link to the oldest entry on GitHub. Review r7 S5 (the lead, on the owner's delegation,
 *          2026-12-11) changed review r4 R4-3: the row counts every decision still waiting, not
 *          only those over 14 days, and it leads Needs you with the person's other gates instead
 *          of sitting below the bugs. Nothing is reverted by it.
 *
 *          These are the platform's decisions, not a customer's app: the row is for the platform
 *          operator only (entitlements `operator`, the gate OperatorRoute uses), on the Mushi
 *          Mushi app's own Home, and never reaches a customer. The list is generated from the
 *          markdown at build time (scripts/gen-delegated-decisions.mjs; `pnpm
 *          check:delegated-decisions` fails when stale).
 */
import generated from './delegatedDecisions.generated.json'
import type { NeedsYouItem } from './projectHome'

interface DelegatedDecision {
  id: string
  title: string
  /** YYYY-MM-DD: the day the decision was taken (heading date, else the Decision-makers date). */
  date: string
  status: string
  anchor: string
}

/** A decision older than this many whole days, still proposed, is named as overdue. */
const STALE_AFTER_DAYS = 14
const DAY_MS = 86_400_000
const DOC_URL = 'https://github.com/kensaurus/mushi-mushi/blob/master/docs/experience/delegated-decisions.md'

/** Whole UTC days from the decision's date to `now`. */
function ageInDays(date: string, now: Date): number | null {
  const at = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(at) ? null : Math.floor((now.getTime() - at) / DAY_MS)
}

/** Decision ids sort by number (D9 before D10). */
const idNumber = (id: string) => Number(id.replace(/\D/g, '')) || 0

function waitingRow(decisions: readonly DelegatedDecision[], now: Date): NeedsYouItem | null {
  const waiting = decisions
    .filter((d) => d.status === 'proposed')
    .map((d) => ({ d, days: ageInDays(d.date, now) }))
    .filter((x): x is { d: DelegatedDecision; days: number } => x.days != null)
    .sort((a, b) => b.days - a.days || idNumber(a.d.id) - idNumber(b.d.id))
  const oldest = waiting[0]
  if (!oldest) return null
  const n = waiting.length
  const overdue = waiting.filter((x) => x.days > STALE_AFTER_DAYS).length
  const age = `${oldest.days} ${oldest.days === 1 ? 'day' : 'days'}`
  const late = overdue === 0 ? '' : n === 1 ? ` It is over ${STALE_AFTER_DAYS} days old.` : ` ${overdue} of them ${overdue === 1 ? 'is' : 'are'} over ${STALE_AFTER_DAYS} days old.`
  const text =
    n === 1
      ? `1 decision made on your behalf is waiting for your answer (${oldest.d.id}, ${age}).${late}`
      : `${n} decisions made on your behalf are waiting for your answer (oldest ${oldest.d.id}, ${age}).${late}`
  return {
    id: 'delegated_decisions',
    impact: 0,
    count: n,
    text,
    // The answer is written on GitHub; the console has no place to answer (r8 walk #17).
    action: { label: 'Read on GitHub', to: `${DOC_URL}#${oldest.d.anchor}`, external: true },
  }
}

/**
 * The decisions row for Home's owner gates: every decision still waiting, for the platform
 * operator only. Anyone else, or an operator flag still loading, gets null.
 */
export function waitingDecisionsGate({
  isOperator,
  now = new Date(),
  decisions = generated,
}: {
  isOperator: boolean | undefined
  now?: Date
  decisions?: readonly DelegatedDecision[]
}): NeedsYouItem | null {
  if (isOperator !== true) return null
  return waitingRow(decisions, now)
}
