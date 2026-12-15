/**
 * FILE: apps/admin/src/components/reports/SignalHeatStrip.tsx
 * PURPOSE: The Signals tab's "Last 30 days, per screen" strip (owner's North Star UI spec,
 *          2026-12-14, §3.5, G4, G10, T10). One row per screen, one cell per day: dashed = not
 *          measured, grey = measured and none, light amber = 1–2 signals, dark amber = 3 or more.
 *          The right edge says "N of 30 days", never a percentage. A signal that left the list
 *          after 14 days keeps its day here.
 *
 *          Not measured and measured-zero differ in shape (an empty dashed outline against a solid
 *          fill), not only in colour; each cell names its state (title) and each row is one
 *          sentence for screen readers. Cells and words: lib/signalHeat.ts. Data: GET
 *          /v1/admin/signals/heat (_shared/signal-heat.ts).
 */

import { usePageData } from '../../lib/usePageData'
import { InfoHint } from '../ui/fields'
import { HEAT_CELL_WORDS, heatStripRows, type HeatCellState, type SignalHeatData } from '../../lib/signalHeat'

/** Each state's look. Dashed outline vs solid fill: not measured never looks like a quiet day (G4). */
const CELL_CLASS: Readonly<Record<HeatCellState, string>> = {
  not_measured: 'border border-dashed border-fg-faint',
  zero: 'bg-edge',
  low: 'border border-warn-edge bg-warn-muted',
  high: 'bg-warn',
}

const LEGEND: readonly HeatCellState[] = ['not_measured', 'zero', 'low', 'high']

function Cell({ state, title }: { state: HeatCellState; title?: string }) {
  return <span aria-hidden="true" title={title} data-state={state} className={`block h-5 min-w-0 rounded-sm ${CELL_CLASS[state]}`} />
}

function dayWords(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

interface Props {
  scope: 'enumeration' | 'project'
  enabled: boolean
}

export function SignalHeatStrip({ scope, enabled }: Props) {
  const q = usePageData<{ heat: SignalHeatData | null }>(enabled ? '/v1/admin/signals/heat' : null, { deps: [scope], scope })
  if (q.loading && !q.data) return null
  return <SignalHeatStripView heat={q.error || !q.data ? null : q.data.heat} />
}

/** @internal Exported for tests: the strip for a given answer at a given time. */
export function SignalHeatStripView({ heat, now, timeZone }: { heat: SignalHeatData | null; now?: number; timeZone?: string }) {
  const rows = heatStripRows(heat, { now, timeZone })
  return (
    <section aria-label="Days with a signal, per screen" className="mb-4 border-t border-edge-subtle pt-3" data-testid="mushi-signal-heat">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="flex items-center gap-1 text-sm font-semibold text-fg">
          Last 30 days, per screen
          {/* How a day counts, in its tooltip: a 51-word line sat under the strip (owner, 2026-12-15: text walls). */}
          <InfoHint content="A screen is measured on a day a visit started there in Mushi Mushi web SDK 1.47 or later, which counts rage clicks. A Sentry signal marks its day, but a quiet Sentry day is not counted as measured. A signal leaves the list after 14 days; its day stays here." />
        </h3>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-fg-secondary" aria-label="What the cells mean">
          {LEGEND.map((s) => (
            <li key={s} className="flex items-center gap-1.5">
              <span className="w-3.5">
                <Cell state={s} />
              </span>
              {HEAT_CELL_WORDS[s]}
            </li>
          ))}
        </ul>
      </div>
      {!heat ? (
        <p className="text-xs text-fg-secondary" data-testid="mushi-signal-heat-unread">
          Could not read the last 30 days. This does not mean nothing happened. Try again in a moment.
        </p>
      ) : rows.length === 0 ? (
        // An empty state with its next step: one visible line (text walls round 3, regression fix).
        <p className="text-xs text-fg-secondary" data-testid="mushi-signal-heat-empty">
          Nothing watched in 30 days. Watching needs Mushi Mushi web SDK 1.47 or later.
        </p>
      ) : (
        <>
          <ul className="space-y-2 sm:space-y-1.5">
            {rows.map((r) => (
              <li
                key={r.key}
                // mushi-mushi-allowlist: the screen name shrinks, the 30-day strip and the day count keep their width
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_7rem]"
                data-testid="mushi-signal-heat-row"
                data-kind={r.kind}
                data-days-seen={r.daysSeen}
              >
                <span className={`truncate text-xs ${r.kind === 'screen' ? 'text-fg' : 'text-fg-secondary'}`} title={r.label}>
                  {r.label}
                </span>
                <span className="text-right text-xs tabular-nums text-fg-secondary sm:order-last" data-testid="mushi-signal-heat-sum">
                  {r.sum}
                </span>
                <div role="img" aria-label={r.summary} className="col-span-2 grid grid-cols-30 gap-0.5 sm:col-span-1">
                  {r.cells.map((c) => (
                    <Cell key={c.day} state={c.state} title={`${dayWords(c.day)}: ${c.signals > 0 ? `${c.signals} signal${c.signals === 1 ? '' : 's'}` : HEAT_CELL_WORDS[c.state]}`} />
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {heat.moreScreens > 0 || heat.capped ? (
            <p className="mt-2 text-2xs text-fg-secondary" data-testid="mushi-signal-heat-more">
              {[
                heat.moreScreens > 0 ? `${heat.moreScreens} more ${heat.moreScreens === 1 ? 'screen' : 'screens'} with fewer days are not shown` : null,
                heat.capped ? 'too many rows to read them all, so some days may be missing' : null,
              ]
                .filter(Boolean)
                .join('; ')}
              .
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}
