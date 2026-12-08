/**
 * FILE: apps/admin/src/components/fixes/FixStopsAndon.tsx
 * PURPOSE: The Fixes queue's andon (ADR 0092, ADR 0131 N3): when Mushi paused its own automatic
 *          fixes for this app, the queue says so first, one line per cause: why, how many stops,
 *          since when. One link to Health > Safety stops, where a person reads the stop and
 *          resets it with a reason. Nothing when no stop is open.
 *          Data: `stops` on GET /v1/admin/fixes/queue (_shared/fix-queue-stops.ts).
 */

import { Link } from 'react-router-dom'
import { StatusWord } from '../ui/StatusWord'
import { consoleDate } from '../../lib/format'

export interface OpenStopGroup {
  cause: string
  count: number
  since: string
}

/** What paused the fixes, in plain words (safety_stops.cause, migration 20261202230000). */
const STOP_CAUSE_LABEL: Readonly<Record<string, string>> = {
  regressions: 'Merged fixes broke things',
  spend_spike: 'AI spend jumped far above usual',
  spend_ceiling: 'AI spend reached its ceiling',
  failure_streak: 'Fixes failed many times in a row',
}

/** @internal Exported for tests. */
export function stopCauseLabel(cause: string): string {
  return STOP_CAUSE_LABEL[cause] ?? 'Paused for safety'
}

export function FixStopsAndon({ stops, now }: { stops: readonly OpenStopGroup[] | null | undefined; now?: Date }) {
  if (!stops || stops.length === 0) return null
  return (
    <section aria-label="Automatic fixes paused" className="layout-section" data-testid="fix-stops-andon">
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
        <StatusWord state="blocks" />
        Automatic fixes are paused
        <Link to="/health?view=safety" className="ml-auto text-xs font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10" data-testid="fix-stops-andon-link">
          Review and reset in Safety stops
        </Link>
      </h2>
      <ul className="divide-y divide-rule-subtle text-xs">
        {stops.map((s) => (
          <li key={s.cause} className="flex flex-wrap items-baseline gap-x-3 py-1" data-testid="fix-stops-andon-row">
            <span className="min-w-0 flex-1 font-medium text-fg">{stopCauseLabel(s.cause)}</span>
            <span className="tabular-nums text-fg-secondary">
              {s.count} {s.count === 1 ? 'stop' : 'stops'}
            </span>
            <span className="text-fg-secondary">since {consoleDate(s.since, { time: true, now })}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
