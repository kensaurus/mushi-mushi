/**
 * FILE: apps/admin/src/components/query/AnswerBarsChart.tsx
 * PURPOSE: The answer of a question as bars, over its table, when it has one column of names or days and one
 *          of amounts (lib/answerBars.ts decides). Every bar starts at zero and has its number beside it.
 */

import { answerBars } from '../../lib/answerBars'
import { barPct } from '../signal/BarCell'

/** Name, bar, number: the bar takes what the other two leave. */
const COLUMNS = 'minmax(4rem, max-content) minmax(0, 1fr) max-content'

const words = (column: string) => column.replace(/_/g, ' ')

export function AnswerBarsChart({ rows, className = '' }: { rows: readonly unknown[]; className?: string }) {
  const drawn = answerBars(rows)
  if (!drawn) return null
  const { bars, max, labelColumn, valueColumn } = drawn
  return (
    <figure className={`min-w-0 max-w-3xl ${className}`} data-testid="answer-bars">
      <figcaption className="mb-1.5 text-sm text-fg-secondary">
        <span className="inline-block font-semibold text-fg first-letter:uppercase">{words(valueColumn)}</span> per {words(labelColumn)}
      </figcaption>
      {/* The table under the picture has the same rows for a screen reader. */}
      <ul aria-hidden="true" className="grid items-center gap-x-3 gap-y-1 text-sm" style={{ gridTemplateColumns: COLUMNS }}>
        {bars.map((b) => (
          <li key={b.label} className="col-span-3 grid grid-cols-subgrid items-center">
            <span className="max-w-48 truncate text-fg-secondary" title={b.label}>{b.label}</span>
            <span className="h-4 min-w-0">
              <span className="ci-grow-x block h-full rounded-r-xs bg-fg" style={{ width: `${barPct(b.value, max)}%` }} data-testid="answer-bar" />
            </span>
            <span className="text-right font-semibold tabular-nums text-fg">{b.value.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </figure>
  )
}
