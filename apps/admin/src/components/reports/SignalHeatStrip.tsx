/**
 * FILE: apps/admin/src/components/reports/SignalHeatStrip.tsx
 * PURPOSE: The Signals tab's "Last 30 days, per screen" strip (owner's North Star UI spec,
 *          2026-12-14, §3.5, G4, G10, T10). One row per screen, one cell per day: a short dash = not
 *          measured, grey = measured and none, light amber = 1–2 signals, dark amber = 3 or more.
 *          The right edge says "N of 30 days", never a percentage. A signal that left the list
 *          after 14 days keeps its day here.
 *
 *          Not measured and measured-zero differ in shape (a short dash against a solid
 *          fill), not only in colour; each cell names its state (title) and each row is one
 *          sentence for screen readers. Cells and words: lib/signalHeat.ts. Data: GET
 *          /v1/admin/signals/heat (_shared/signal-heat.ts).
 */

import { useState } from 'react'
import { usePageData } from '../../lib/usePageData'
import { InfoHint } from '../ui/fields'
import { HEAT_CELL_WORDS, heatStripRows, type HeatCellState, type SignalHeatData } from '../../lib/signalHeat'

/**
 * Each state's look. A short dash vs a solid cell: not measured never looks like a quiet day (G4), and a
 * strip of days nobody watched no longer draws more than the days somebody did (ADR 0147).
 */
const CELL_CLASS: Readonly<Record<HeatCellState, string>> = {
  not_measured: 'mx-auto h-px w-2 bg-fg-faint',
  zero: 'h-5 bg-part-grey-3',
  low: 'h-5 border border-warn-edge bg-warn-muted',
  high: 'h-5 bg-warn',
}

/** Quiet screens listed before the rest are counted. */
const QUIET_ROWS = 6

const LEGEND: readonly HeatCellState[] = ['not_measured', 'zero', 'low', 'high']

function Cell({ state, title }: { state: HeatCellState; title?: string }) {
  return <span aria-hidden="true" title={title} data-state={state} className={`block min-w-0 rounded-xs ${CELL_CLASS[state]}`} />
}

function dayWords(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

interface Props {
  scope: 'enumeration' | 'project'
  enabled: boolean
  /** "Count visits" is off for every app in view, so no visit can watch a screen. */
  visitsOff?: boolean
}

export function SignalHeatStrip({ scope, enabled, visitsOff }: Props) {
  const q = usePageData<{ heat: SignalHeatData | null }>(enabled ? '/v1/admin/signals/heat' : null, { deps: [scope], scope })
  if (q.loading && !q.data) return null
  return <SignalHeatStripView heat={q.error || !q.data ? null : q.data.heat} visitsOff={visitsOff} />
}

/** @internal Exported for tests: the strip for a given answer at a given time. */
export function SignalHeatStripView({ heat, now, timeZone, visitsOff = false }: { heat: SignalHeatData | null; now?: number; timeZone?: string; visitsOff?: boolean }) {
  const all = heatStripRows(heat, { now, timeZone })
  const [showQuiet, setShowQuiet] = useState(false)
  // Only the days somebody watched: the days before the first watched one are said once, not drawn 12 times.
  const from = Math.max(0, Math.min(...all.map((r) => r.cells.findIndex((c) => c.state !== 'not_measured')).map((i) => (i < 0 ? Number.POSITIVE_INFINITY : i)), (all[0]?.cells.length ?? 1) - 1))
  const days = (all[0]?.cells.length ?? 0) - from
  const firstDay = from > 0 ? all[0]?.cells[from]?.day : undefined
  // A screen with a signal is always listed; past a few, the quiet ones are counted.
  const loud = all.filter((r) => r.daysSeen > 0)
  const quiet = all.filter((r) => r.daysSeen === 0)
  const rows = [...loud, ...(showQuiet ? quiet : quiet.slice(0, QUIET_ROWS))]
  const hidden = all.length - rows.length
  return (
    <section aria-label="Days with a guess, per screen" className="layout-section" data-testid="mushi-signal-heat">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="section-title flex items-center gap-1">
          Last 30 days, per screen
          {/* How a day counts, in its tooltip: a 51-word line sat under the strip (owner, 2026-12-15: text walls). */}
          <InfoHint content="A screen is measured on a day a visit started there in Mushi Mushi web SDK 1.47 or later, which counts rage clicks. A guess from Sentry marks its day, but a quiet Sentry day is not counted as measured. A guess leaves the list after 14 days; its day stays here." />
        </h2>
        {firstDay ? <span className="text-xs text-fg-secondary" data-testid="mushi-signal-heat-from">{`Nothing was watched before ${dayWords(firstDay)}`}</span> : null}
      </div>
      {!heat ? (
        <p className="text-xs text-fg-secondary" data-testid="mushi-signal-heat-unread">
          Could not read the last 30 days. This does not mean nothing happened. Try again in a moment.
        </p>
      ) : all.length === 0 ? (
        // An empty state with its next step: one visible line (text walls round 3, regression fix).
        <p className="text-xs text-fg-secondary" data-testid="mushi-signal-heat-empty">
          {visitsOff ? 'Not measured: Count visits is switched off.' : 'Nothing watched in 30 days. A website is watched when it counts visits and runs Mushi Mushi web SDK 1.47 or later.'}
        </p>
      ) : (
        <>
          <ul className="space-y-2.5 @2xl:space-y-1.5">
            {rows.map((r) => (
              <li
                key={r.key}
                // mushi-mushi-allowlist: the screen name shrinks, the 30-day strip and the day count keep their width
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @2xl:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_9rem] @3xl:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_10rem]"
                data-testid="mushi-signal-heat-row"
                data-kind={r.kind}
                data-days-seen={r.daysSeen}
              >
                <span className={`min-w-0 text-sm wrap-anywhere @2xl:truncate ${r.kind === 'screen' ? 'text-fg' : 'text-fg-secondary'}`} title={r.label}>
                  {r.label}
                </span>
                <span className="text-right text-sm tabular-nums whitespace-nowrap text-fg-secondary @2xl:order-last" data-testid="mushi-signal-heat-sum">
                  {r.sum}
                </span>
                <div role="img" aria-label={r.summary} className="col-span-2 grid h-5 items-center gap-0.5 @2xl:col-span-1" style={{ gridTemplateColumns: `repeat(${days}, minmax(0, 2rem))` }}>
                  {r.cells.slice(from).map((c) => (
                    <Cell key={c.day} state={c.state} title={`${dayWords(c.day)}: ${c.signals > 0 ? `${c.signals} ${c.signals === 1 ? 'guess' : 'guesses'}` : HEAT_CELL_WORDS[c.state]}`} />
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {hidden > 0 || showQuiet ? (
            <button
              type="button"
              aria-expanded={showQuiet}
              onClick={() => setShowQuiet((o) => !o)}
              className="mt-2 inline-flex min-h-6 items-center text-xs font-medium text-link underline-offset-2 hover:underline max-sm:min-h-10"
              data-testid="mushi-signal-heat-quiet"
            >
              {showQuiet ? 'Show fewer screens' : `${hidden} more ${hidden === 1 ? 'screen' : 'screens'} watched, no guess`}
            </button>
          ) : null}
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary" aria-label="What the cells mean">
            {LEGEND.map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <span className="w-3.5">
                  <Cell state={s} />
                </span>
                {HEAT_CELL_WORDS[s]}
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
