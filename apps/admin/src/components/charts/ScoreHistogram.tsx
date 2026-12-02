/**
 * FILE: apps/admin/src/components/charts/ScoreHistogram.tsx
 * PURPOSE: How many items got each score from 1 to 10, as a small column
 *          chart with a labelled x axis (every score), a y tick at the
 *          tallest column and its count on top of each bar (ADR 0099: a
 *          distribution is a chart, not "11 need work · 31 OK · 31 good").
 *          Bars take the score's band: 1–4 needs work, 5–6 OK with problems,
 *          7–10 good. The aria-label lists every count.
 */

const W = 22
const GAP = 4
const PLOT_H = 44
const AXIS_W = 20
const LABEL_H = 14
const TOP = 12

export type ScoreBand = 'needsWork' | 'ok' | 'good'

export function scoreBand(score: number): ScoreBand {
  return score <= 4 ? 'needsWork' : score <= 6 ? 'ok' : 'good'
}

const BAND_FILL: Record<ScoreBand, string> = {
  needsWork: 'text-danger',
  ok: 'text-warn',
  good: 'text-ok',
}

/** @internal Exported for tests. Counts per score 1..10; scores outside are clamped. */
export function scoreCounts(scores: readonly number[]): number[] {
  const counts = Array.from({ length: 10 }, () => 0)
  for (const s of scores) {
    if (!Number.isFinite(s)) continue
    const i = Math.min(10, Math.max(1, Math.round(s))) - 1
    counts[i] = (counts[i] ?? 0) + 1
  }
  return counts
}

export function ScoreHistogram({ scores, label, className = '' }: { scores: readonly number[]; label: string; className?: string }) {
  const counts = scoreCounts(scores)
  const max = Math.max(1, ...counts)
  const width = AXIS_W + counts.length * (W + GAP) - GAP
  const height = TOP + PLOT_H + LABEL_H
  const aria = `${label}: ${counts.map((c, i) => `score ${i + 1}: ${c}`).join(', ')}`
  return (
    <svg
      role="img"
      aria-label={aria}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={`block max-w-full ${className}`}
      data-testid="score-histogram"
    >
      <text x={AXIS_W - 4} y={TOP + 4} textAnchor="end" fontSize={10} className="fill-fg-faint tabular-nums" aria-hidden="true">
        {max}
      </text>
      <line x1={AXIS_W - 2} x2={AXIS_W - 2} y1={TOP} y2={TOP + PLOT_H} stroke="currentColor" className="text-rule" aria-hidden="true" />
      <line x1={AXIS_W - 2} x2={width} y1={TOP + PLOT_H + 0.5} y2={TOP + PLOT_H + 0.5} stroke="currentColor" className="text-rule" aria-hidden="true" />
      {counts.map((c, i) => {
        const h = c === 0 ? 0 : Math.max(2, Math.round((c / max) * PLOT_H))
        const x = AXIS_W + i * (W + GAP)
        const band = scoreBand(i + 1)
        return (
          <g key={i} data-score={i + 1} data-count={c}>
            {h > 0 && <rect x={x} y={TOP + PLOT_H - h} width={W} height={h} fill="currentColor" className={BAND_FILL[band]} />}
            {c > 0 && (
              <text x={x + W / 2} y={TOP + PLOT_H - h - 2} textAnchor="middle" fontSize={10} className="fill-fg-secondary tabular-nums" aria-hidden="true">
                {c}
              </text>
            )}
            <text x={x + W / 2} y={height - 2} textAnchor="middle" fontSize={10} className="fill-fg-muted tabular-nums" aria-hidden="true">
              {i + 1}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
