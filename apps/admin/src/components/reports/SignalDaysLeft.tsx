/**
 * FILE: apps/admin/src/components/reports/SignalDaysLeft.tsx
 * PURPOSE: The 14 days of a signal as a bar that runs out (2026-12-25). Neutral to the end: a guess
 *          that leaves by itself is not a fault. With no date to count from there is no bar. In a list it
 *          stands only in the last days: "14 days left" on every row said nothing.
 */

import { TargetMeter } from '../ui'
import { leavesIn } from '../../lib/signalLeaves'

const DAY_MS = 86_400_000
/** How long a signal stays on the list (ADR 0075 §7). */
const STAYS_DAYS = 14
/** From here on a row of the list says it. */
const SOON_DAYS = 3

/** "Leaves in 3 days" in a narrow column: "3 days left". */
function shortLeaves(leaves: string): string {
  if (leaves === 'Leaves tomorrow') return '1 day left'
  const m = /^Leaves in (\d+) days$/.exec(leaves)
  return m ? `${m[1]} days left` : leaves
}

/** `list`: the end of a one-line row, the last days only. `row`: always in words, the bar in the last days. */
export function SignalDaysLeft({ expiresAt, where }: { expiresAt: string | null | undefined; where: 'list' | 'row' | 'pane' }) {
  const now = Date.now()
  const leaves = leavesIn(expiresAt, now)
  if (!leaves) return null
  const daysLeft = (Date.parse(expiresAt!) - now) / DAY_MS
  const soon = daysLeft <= SOON_DAYS
  if (where === 'list' && !soon) return null
  return (
    <span className="inline-flex items-center gap-2" title={leaves} data-testid="signal-days-left">
      {soon || where === 'pane' ? (
        <span className="w-16 shrink-0">
          <TargetMeter value={daysLeft / STAYS_DAYS} barClass="bg-part-grey-2" label={`${leaves}, of ${STAYS_DAYS} days`} />
        </span>
      ) : null}
      {where === 'list' ? <span className="w-20 text-right">{shortLeaves(leaves)}</span> : leaves}
    </span>
  )
}
