/**
 * FILE: apps/admin/src/components/screens/ScreensNumbers.tsx
 * PURPOSE: A check's numbers above its problems (ADR 0147: numbers first, in fixed places): how the
 *          screens did as one bar, then the counts on one line. Serious and On many screens filter the
 *          list below them. What was not read says why, never 0.
 */

import { StackedShareBar } from '../charts/StackedShareBar'
import { StatusGlyph } from '../signal/StatusGlyph'
import { InfoHint, StatLine } from '../ui'
import type { ScoreBands } from '../../lib/uxScorecard'

const NOT_GROUPED = 'Not grouped: this check stopped early'

export function ScreensNumbers({ label, scored, ofWords, help, bands, notGrouped, serious, many, contradictions, accuracy, seriousTo, manyTo }: {
  label: string
  scored: number
  /** "of 18 in this check, from 22 Dec". */
  ofWords: string
  help: string
  bands: ScoreBands
  /** The check stopped before its problems were grouped: there is nothing to count. */
  notGrouped: boolean
  serious: number
  many: number
  contradictions: number
  accuracy: { value: string; detail: string }
  seriousTo: string
  manyTo: string
}) {
  return (
    <section aria-label={label} className="@container flex flex-col gap-2 px-4 py-3" data-testid="screens-summary">
      <div className="flex flex-col gap-1" data-testid="screens-bands">
        <p className="flex shrink-0 items-center gap-1.5 text-sm text-fg-secondary">
          <span>
            <span className="font-semibold tabular-nums text-fg">{scored}</span> screens scored {ofWords}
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
      <StatLine
        className="-mx-1.5"
        label="Problems in this check"
        items={[
          ...(notGrouped
            ? [{ key: 'none', mark: <StatusGlyph tone="off" />, label: 'Problems', value: NOT_GROUPED }]
            : [
                { key: 'serious', mark: <StatusGlyph tone={serious > 0 ? 'danger' : 'ok'} />, label: 'Serious problems', value: serious, detail: 'High impact, seen on the screen', to: seriousTo, linkText: 'Show the serious problems' },
                { key: 'many', label: 'On many screens', value: many, detail: contradictions ? `${contradictions} where screens disagree` : 'Problems seen on 2 or more screens', to: manyTo, linkText: 'Show the problems on many screens' },
              ]),
          { key: 'accuracy', label: 'Marked findings that were real', value: accuracy.value, detail: accuracy.detail },
        ]}
      />
    </section>
  )
}
