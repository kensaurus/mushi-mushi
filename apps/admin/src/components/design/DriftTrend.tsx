/**
 * FILE: apps/admin/src/components/design/DriftTrend.tsx
 * PURPOSE: The drift score over the last checks, one place per check, oldest first. A check that ended
 *          without a score leaves a gap in the line and a cross at the foot, never a 0: that would claim
 *          a codebase that follows its design. A check still running is not drawn.
 *
 *   <DriftTrend checks={trend} />         with its scale and the dates, for the pane
 *   <DriftTrend checks={trend} small />   the line alone, for a row
 */

import { consoleDate } from '../../lib/format'
import type { DesignPlaneResponse } from '../../lib/recipeTypes'
import { Sign } from '../signal/Sign'

type Check = DesignPlaneResponse['deviance']['trend'][number]

const isScore = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v)

/** @internal Exported for tests. The checks in their order, without one still running. */
export function driftChecks(trend: readonly Check[]): Check[] {
  return trend.filter((c) => c.status !== 'running').sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** @internal Exported for tests. Runs of neighbouring scored checks: each is one stroke, so a failed check breaks the line. */
export function driftStrokes(checks: readonly Check[]): number[][] {
  const strokes: number[][] = []
  let last = -2
  checks.forEach((c, i) => {
    if (!isScore(c.score)) return
    if (last === i - 1) strokes[strokes.length - 1]!.push(i)
    else strokes.push([i])
    last = i
  })
  return strokes
}

const wordOf = (c: Check) => `${consoleDate(c.at)}: ${isScore(c.score) ? Math.round(c.score) : 'no score'}`

/** Nothing is drawn for fewer than two checks: one is the score itself again. */
export function DriftTrend({ checks: trend, small = false }: { checks: readonly Check[]; small?: boolean }) {
  const checks = driftChecks(trend)
  const scores = checks.map((c) => c.score).filter(isScore)
  if (checks.length < 2 || scores.length === 0) return null
  const top = Math.max(10, Math.ceil(Math.max(...scores) / 10) * 10)
  const x = (i: number) => ((i + 0.5) / checks.length) * 100
  const y = (v: number) => 100 - (v / top) * 100
  const newest = checks.map((c) => isScore(c.score)).lastIndexOf(true)
  const plot = (
    <>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        {driftStrokes(checks).filter((s) => s.length > 1).map((s) => (
          <polyline key={s[0]} points={s.map((i) => `${x(i)},${y(checks[i]!.score!)}`).join(' ')} fill="none" className="stroke-fg-secondary" strokeWidth={small ? 1.5 : 2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" data-stroke />
        ))}
      </svg>
      {checks.map((c, i) =>
        isScore(c.score) ? (
          // On a row only the newest has a dot; a score between two failed checks has no line, so it keeps its own.
          !small || i === newest || !driftStrokes(checks).some((s) => s.length > 1 && s.includes(i)) ? (
            <span key={c.at} aria-hidden="true" className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${small ? 'size-1.5' : 'size-2'} ${i === newest ? 'bg-accent' : 'bg-fg-secondary'}`} style={{ left: `${x(i)}%`, top: `${y(c.score)}%` }} data-check="scored" />
          ) : null
        ) : (
          <span key={c.at} aria-hidden="true" className="absolute bottom-0 -translate-x-1/2 text-xs leading-none text-fg-secondary" style={{ left: `${x(i)}%` }} data-check="none">
            <Sign char="✕" />
          </span>
        ),
      )}
    </>
  )
  const label = `Drift score of the last ${checks.length} checks, lower is better. ${checks.map(wordOf).join(', ')}`
  if (small) {
    return <span role="img" aria-label={label} title={checks.map(wordOf).join('\n')} className="relative inline-block h-4 w-16 shrink-0" data-testid="drift-trend">{plot}</span>
  }
  const failed = checks.length - scores.length
  return (
    <figure className="m-0 min-w-0" data-testid="drift-trend">
      <div className="flex min-w-0 gap-2">
        <div aria-hidden="true" className="flex w-6 shrink-0 flex-col justify-between text-right text-xs leading-none tabular-nums text-fg-secondary">
          <span>{top}</span>
          <span>0</span>
        </div>
        <div role="img" aria-label={label} className="relative h-24 min-w-0 flex-1 border-b border-edge">
          {plot}
          <span className="absolute inset-0 flex" aria-hidden="true">
            {/* The whole width of a check answers the pointer, not only its dot. */}
            {checks.map((c) => <span key={c.at} className="min-w-0 flex-1" title={wordOf(c)} />)}
          </span>
        </div>
      </div>
      <figcaption className="mt-1.5 ml-8 flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-sm text-fg-secondary">
        <span>{consoleDate(checks[0]!.at)}</span>
        {failed > 0 ? <span className="inline-flex items-center gap-1"><Sign char="✕" /> {failed === 1 ? '1 check' : `${failed} checks`} without a score</span> : null}
        <span>{consoleDate(checks[checks.length - 1]!.at)}</span>
      </figcaption>
    </figure>
  )
}
