/**
 * FILE: apps/admin/src/lib/delegatedDecisions.ts
 * PURPOSE: Mushi Mushi's own product decisions that the lead took on the owner's delegation
 *          (docs/experience/delegated-decisions.md, D1…) wait for the owner's answer. A
 *          decision still "proposed" more than 14 days after its date comes back as one row in
 *          Home's Needs you, linking to the oldest entry on GitHub (review r4 R4-3, 2026-12-10:
 *          the owner is shown it again; nothing is reverted). Before 14 days, nothing shows.
 *
 *          These are the platform's decisions, not a customer's app: the row is for the platform
 *          operator only (entitlements `operator`, the gate OperatorRoute uses) and never reaches
 *          a customer. The list is generated from the markdown at build time
 *          (scripts/gen-delegated-decisions.mjs; `pnpm check:delegated-decisions` fails when stale).
 */
import generated from './delegatedDecisions.generated.json'
import type { HomeSection, NeedsYouItem } from './projectHome'

interface DelegatedDecision {
  id: string
  title: string
  /** YYYY-MM-DD: the day the decision was taken (heading date, else the Decision-makers date). */
  date: string
  status: string
  anchor: string
}

/** A decision older than this many whole days, still proposed, needs the owner. */
const STALE_AFTER_DAYS = 14
const DAY_MS = 86_400_000
const DOC_URL = 'https://github.com/kensaurus/mushi-mushi/blob/master/docs/experience/delegated-decisions.md'
/**
 * Below the bug rows and the release chores (lowest server row: an SDK update, 30, or 45 when
 * deprecated): an unanswered product decision never pushes a bug out of the five rows.
 */
const IMPACT = 28

/** Whole UTC days from the decision's date to `now`. */
function ageInDays(date: string, now: Date): number | null {
  const at = Date.parse(`${date}T00:00:00Z`)
  return Number.isNaN(at) ? null : Math.floor((now.getTime() - at) / DAY_MS)
}

/** Decision ids sort by number (D9 before D10). */
const idNumber = (id: string) => Number(id.replace(/\D/g, '')) || 0

function staleDecisionsRow(decisions: readonly DelegatedDecision[], now: Date): NeedsYouItem | null {
  const stale = decisions
    .filter((d) => d.status === 'proposed')
    .map((d) => ({ d, days: ageInDays(d.date, now) }))
    .filter((x): x is { d: DelegatedDecision; days: number } => x.days != null && x.days > STALE_AFTER_DAYS)
    .sort((a, b) => b.days - a.days || idNumber(a.d.id) - idNumber(b.d.id))
  const oldest = stale[0]
  if (!oldest) return null
  const n = stale.length
  const text =
    n === 1
      ? `1 decision made on your behalf is waiting for your answer (${oldest.d.id}, ${oldest.days} days).`
      : `${n} decisions made on your behalf are waiting for your answer (oldest ${oldest.d.id}, ${oldest.days} days).`
  return {
    id: 'delegated_decisions',
    impact: IMPACT,
    text,
    action: { label: 'Read and answer', to: `${DOC_URL}#${oldest.d.anchor}`, external: true },
  }
}

/**
 * Needs you with the stale-decisions row added, for the platform operator only. Anyone else, an
 * operator flag still loading, or a section that did not load: the section comes back unchanged.
 */
export function needsYouWithStaleDecisions(
  section: HomeSection<NeedsYouItem[]>,
  { isOperator, now = new Date(), decisions = generated }: { isOperator: boolean | undefined; now?: Date; decisions?: readonly DelegatedDecision[] },
): HomeSection<NeedsYouItem[]> {
  if (isOperator !== true || section.status !== 'ok') return section
  const row = staleDecisionsRow(decisions, now)
  if (!row) return section
  const items = [...(section.data ?? []).filter((i) => i.id !== row.id), row].sort((a, b) => b.impact - a.impact)
  return { ...section, data: items }
}
