/**
 * FILE: apps/admin/src/components/promises/PromiseTrend.tsx
 * PURPOSE: A word-sized line of a promise number's last 30 days (console review 2026-12-18, G1), beside
 *          the number it ends on. The line is in a quiet ink; the last point carries the row's state
 *          colour; the target is a thin dotted rule. No axes: the number beside it is the value. Fewer
 *          than MIN_LINE_DAYS days: points only. The words (trendWords) are its accessible name and its
 *          tooltip, so nothing is in the picture alone. Data: lib/promiseTrend.ts.
 */

import { MIN_LINE_DAYS, trendValueWords, trendWords, type TrendPoint } from '../../lib/promiseTrend'
import type { PromiseHealthMetric } from '../../lib/promiseHealth'
import { ResponsiveTable } from '../ResponsiveTable'

const W = 64
const H = 20
const PAD = 3

export function PromiseTrend({ points, unit, bar, dotClass = 'fill-fg' }: { points: readonly TrendPoint[]; unit: PromiseHealthMetric['unit']; bar: number | null; dotClass?: string }) {
  const words = trendWords(points, unit)
  if (points.length < 2) {
    return (
      <span className="text-2xs text-fg-faint" data-testid="promise-trend-empty" title={words}>
        {points.length === 0 ? '—' : 'from today'}
        <span className="sr-only">{words}</span>
      </span>
    )
  }
  const values = points.map((p) => p.value)
  const lo = Math.min(...values, bar ?? Infinity)
  const hi = Math.max(...values, bar ?? -Infinity)
  const span = hi - lo || 1
  const x = (i: number) => PAD + (i * (W - 2 * PAD)) / (points.length - 1)
  const y = (v: number) => H - PAD - ((v - lo) / span) * (H - 2 * PAD)
  const line = points.length >= MIN_LINE_DAYS
  const last = points.length - 1
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={words} className="shrink-0 overflow-visible" data-testid="promise-trend" data-points={points.length} data-shape={line ? 'line' : 'points'}>
      <title>{words}</title>
      {bar != null ? <line x1={PAD} x2={W - PAD} y1={y(bar)} y2={y(bar)} className="stroke-fg-faint" strokeWidth={1} strokeDasharray="1 2" data-testid="promise-trend-bar" /> : null}
      {line ? (
        <polyline points={points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')} fill="none" className="stroke-fg-muted" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      ) : (
        points.slice(0, last).map((p, i) => <circle key={p.day} cx={x(i)} cy={y(p.value)} r={1.75} className="fill-fg-muted" />)
      )}
      <circle cx={x(last)} cy={y(points[last]!.value)} r={2.5} className={`${dotClass} stroke-surface`} strokeWidth={1} data-testid="promise-trend-now" />
    </svg>
  )
}

/** The trend and, under "Days", every kept day as a table: the values reachable without the picture. */
export function PromiseTrendWithDays({ points, unit, bar, dotClass }: { points: readonly TrendPoint[]; unit: PromiseHealthMetric['unit']; bar: number | null; dotClass?: string }) {
  return (
    <span className="mt-1 flex items-center gap-2" data-testid="promises-trend">
      <PromiseTrend points={points} unit={unit} bar={bar} dotClass={dotClass} />
      {points.length >= 2 ? (
        <details className="text-2xs text-fg-secondary">
          <summary className="cursor-pointer text-link hover:underline">Days</summary>
          <ResponsiveTable className="mt-1" ariaLabel={trendWords(points, unit)}>
          <table className="tabular-nums" data-testid="promises-trend-days">
            <caption className="sr-only">{trendWords(points, unit)}</caption>
            <tbody>
              {points.map((p) => (
                <tr key={p.day}>
                  <th scope="row" className="pr-3 text-left font-normal">{p.day}</th>
                  <td className="text-right text-fg">{trendValueWords(unit, p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </ResponsiveTable>
        </details>
      ) : null}
    </span>
  )
}
