/**
 * FILE: apps/admin/src/components/screens/ScreensNumbers.tsx
 * PURPOSE: How the screens of a check did, as one bar in three bands above its problems (ADR 0147). The
 *          counts of the problems stand on their list (CauseFilterTabs). Not grouped says why, never 0.
 */

import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { InfoHint } from '../ui'
import type { ScoreBands } from '../../lib/uxScorecardRun'

export function ScreensNumbers({ label, scored, ofWords, help, bands, notGrouped }: {
  label: string
  scored: number
  /** "of 18 in this check, from 22 Dec". */
  ofWords: string
  help: string
  bands: ScoreBands
  /** The check stopped before its problems were grouped: there is nothing to count. */
  notGrouped: boolean
}) {
  return (
    <section aria-label={label} className="@container flex flex-col gap-2 px-4 py-3" data-testid="screens-summary">
      <div className="flex flex-col gap-1" data-testid="screens-bands">
        <p className="flex shrink-0 items-center gap-1.5 text-sm text-fg-secondary">
          <span>
            <span className="font-semibold tabular-nums text-fg">{scored}</span> {scored === 1 ? 'screen' : 'screens'} scored {ofWords}
          </span>
          <InfoHint content={help} />
        </p>
        <StackedShareBar
          ariaLabel="Screens by score"
          segments={[
            { key: 'need-work', label: 'need work', value: bands.needsWork, barClass: 'bg-danger', textClass: 'text-danger', glyph: '▲' },
            { key: 'ok', label: 'OK with problems', value: bands.ok, barClass: 'bg-warn', textClass: 'text-warn', glyph: '◆' },
            { key: 'good', label: 'good', value: bands.good, barClass: 'bg-ok', textClass: 'text-ok', glyph: '●' },
          ]}
        />
      </div>
      {notGrouped ? (
        <p className="flex items-center gap-1.5 text-sm text-fg-secondary">
          <StatusGlyph tone="off" /> Not grouped: this check stopped early
        </p>
      ) : null}
    </section>
  )
}
