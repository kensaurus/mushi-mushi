/**
 * FILE: apps/admin/src/components/charts/DayColumns.tsx
 * PURPOSE: A count per day over two weeks as columns from zero, as wide as its panel (ADR 0147): last week
 *          light, this week dark, the busiest day named on the chart, and a grid line at the top and the
 *          middle so a height can be read. Hovering a day says its date and count; the label lists them all.
 */

import { formatChartDayLabel } from './chartAxis'
import { Sign } from '../signal/Sign'

const DAY_MS = 86_400_000

/** The UTC days a series covers, oldest first, ending today: the server's buckets (WeekRow.daily). */
function daysEndingToday(count: number, now: number): string[] {
  return Array.from({ length: count }, (_, i) => new Date(now - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10))
}

/** The top of the axis: the next 1, 2, 5 or 10 step above the busiest day, and even, so the middle line is whole. */
function axisTop(max: number): number {
  if (max <= 2) return 2
  const p = 10 ** Math.floor(Math.log10(max))
  const top = [1, 2, 3, 4, 5, 6, 8, 10].map((s) => s * p).find((s) => s >= max) ?? 10 * p
  return top % 2 === 0 ? top : top + 1
}

/** One part of each day's count, drawn stacked (bottom first) with its key. */
export interface DayPart {
  key: string
  label: string
  values: readonly number[]
  barClass: string
  textClass: string
  glyph: string
}

export function DayColumns({ values, label, now = Date.now(), parts }: { values: readonly number[]; /** What is counted: "Bug reports". */ label: string; now?: number; /** Who filed each day's count, stacked; they add up to `values`. */ parts?: readonly DayPart[] }) {
  const days = daysEndingToday(values.length, now)
  const max = Math.max(0, ...values)
  const top = axisTop(max)
  const peak = values.indexOf(max)
  const split = Math.max(0, values.length - 7)
  const ticks = new Set([0, split, values.length - 1])
  const line = (v: number, at: string) => (
    <span aria-hidden="true" className={`absolute inset-x-0 flex items-center gap-2 ${at}`}>
      <span className="w-6 shrink-0 text-right text-2xs leading-none tabular-nums text-fg-faint">{v}</span>
      <span className="h-px flex-1 bg-rule-subtle" />
    </span>
  )
  return (
    <div role="img" aria-label={`${label} per day, oldest first: ${values.map((v, i) => `${formatChartDayLabel(days[i] ?? '')} ${v}${parts ? ` (${parts.map((p) => `${p.values[i] ?? 0} ${p.label}`).join(', ')})` : ''}`).join(', ')}`} data-testid="day-columns">
      <div className="relative h-28">
        {line(top, '-top-1')}
        {line(top / 2, 'top-1/2 -translate-y-1/2')}
        {line(0, '-bottom-1')}
        <div className="absolute inset-y-0 right-0 left-8 flex items-end gap-1">
          {values.map((v, i) => (
            // The whole column is the hover target, not only the bar.
            <span key={days[i]} title={`${formatChartDayLabel(days[i] ?? '')}: ${v.toLocaleString('en-US')}${parts && v > 0 ? ` (${parts.filter((p) => (p.values[i] ?? 0) > 0).map((p) => `${p.values[i]} ${p.label}`).join(', ')})` : ''}`} className="relative flex h-full min-w-0 flex-1 items-end justify-center hover:bg-surface-overlay/60" data-day={i}>
              {parts && v > 0 ? (
                // Stacked by who filed it, the people at the bottom; last week a step fainter.
                <span className={`flex w-full max-w-6 flex-col-reverse gap-px ${i >= split ? '' : 'opacity-60'}`} style={{ height: `max(3px, ${(v / top) * 100}%)` }} data-stack>
                  {parts.map((p) => ((p.values[i] ?? 0) > 0 ? <span key={p.key} className={`min-h-px w-full first:rounded-b-none last:rounded-t-xs ${p.barClass}`} style={{ flexGrow: p.values[i] }} data-part={p.key} /> : null))}
                </span>
              ) : (
                <span className={`w-full max-w-6 rounded-t-xs ${v === 0 ? 'bg-rule-subtle' : i >= split ? 'bg-part-teal-2' : 'bg-part-teal-3'}`} style={{ height: v === 0 ? 2 : `max(3px, ${(v / top) * 100}%)` }} />
              )}
              {i === peak && max > 0 ? (
                <span aria-hidden="true" className="absolute text-2xs font-semibold tabular-nums text-fg" style={{ bottom: `calc(${(v / top) * 100}% + 2px)` }}>
                  {v.toLocaleString('en-US')}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <div aria-hidden="true" className="mt-2 ml-8 flex gap-1 text-2xs text-fg-faint">
        {days.map((d, i) => (
          <span key={d} className="relative h-4 min-w-0 flex-1">
            {ticks.has(i) ? (
              <span className={`absolute whitespace-nowrap ${i === values.length - 1 ? 'right-0' : 'left-0'}`}>{formatChartDayLabel(d)}</span>
            ) : null}
          </span>
        ))}
      </div>
      {parts ? (
        <ul aria-hidden="true" className="mt-2 ml-8 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-secondary" data-testid="day-columns-key">
          {parts.map((p) => (
            <li key={p.key} className="inline-flex items-center gap-1">
              <Sign char={p.glyph} className={p.textClass} />
              <span className="font-semibold tabular-nums text-fg">{p.values.slice(split).reduce((a, b) => a + b, 0).toLocaleString('en-US')}</span>
              {p.label} this week
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
