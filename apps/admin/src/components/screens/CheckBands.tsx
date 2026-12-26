/**
 * FILE: apps/admin/src/components/screens/CheckBands.tsx
 * PURPOSE: One past check as a strip in the three bands, with its counts in columns, so the checks can be
 *          read down the list (2026-12-25; it was a sentence per row).
 */

import { Sign } from '../signal/Sign'
import { screensBandsLine } from '../../lib/uxScorecard'
import type { ScoreBands } from '../../lib/uxScorecardRun'

const BANDS = [
  { id: 'needsWork', char: '▲', bar: 'bg-danger', text: 'text-danger' },
  { id: 'ok', char: '◆', bar: 'bg-warn', text: 'text-warn' },
  { id: 'good', char: '●', bar: 'bg-ok', text: 'text-ok' },
] as const

export function CheckBands({ bands }: { bands: ScoreBands }) {
  const total = bands.needsWork + bands.ok + bands.good
  const words = screensBandsLine(bands)
  return (
    <span role="img" aria-label={words} title={words} className="inline-flex shrink-0 items-center gap-3" data-testid="screens-check-bands">
      <span className="flex h-2 w-40 gap-0.5 max-sm:w-24">
        {BANDS.map((b) => (bands[b.id] > 0 ? <span key={b.id} className={`h-full min-w-1 rounded-xs ${b.bar}`} style={{ width: `${(bands[b.id] / total) * 100}%` }} /> : null))}
      </span>
      {BANDS.map((b) => (
        <span key={b.id} className="inline-flex w-8 items-center gap-1 text-sm tabular-nums text-fg">
          <Sign char={b.char} className={b.text} />
          {bands[b.id]}
        </span>
      ))}
    </span>
  )
}
