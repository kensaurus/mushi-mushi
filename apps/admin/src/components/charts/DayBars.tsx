/**
 * FILE: apps/admin/src/components/charts/DayBars.tsx
 * PURPOSE: A count per day as a small column chart that can be read, not a
 *          bare squiggle (ADR 0099: "tiny sparklines with no axis"). It has a
 *          y tick with the busiest day's count, a baseline, an empty day as a
 *          1 px tick so the baseline reads, and the last day (today) in full
 *          ink with earlier days lighter. The aria-label names every day; the
 *          caller's own number and words stay the source of truth.
 */

const BAR_GAP = 1

export function DayBars({
  values,
  label,
  barWidth = 3,
  height = 16,
  className = '',
  'data-testid': testId,
}: {
  values: readonly number[]
  /** What is counted, for the aria-label ("High bugs per day"). */
  label: string
  barWidth?: number
  height?: number
  className?: string
  'data-testid'?: string
}) {
  if (values.length === 0) return null
  const max = Math.max(1, ...values)
  const tickW = String(max).length * 6 + 4
  const width = tickW + values.length * (barWidth + BAR_GAP) - BAR_GAP
  const days = values.length
  const aria = `${label}, last ${days} days, oldest first: ${values.join(', ')}. Busiest day ${max}.`
  return (
    <svg
      role="img"
      aria-label={aria}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={`inline-block shrink-0 align-middle ${className}`}
      data-testid={testId}
    >
      <text x={tickW - 3} y={7} textAnchor="end" fontSize={9} className="fill-fg-faint tabular-nums" aria-hidden="true">
        {max}
      </text>
      <line x1={tickW - 1} x2={width} y1={height - 0.5} y2={height - 0.5} stroke="currentColor" strokeOpacity={0.45} aria-hidden="true" />
      {values.map((v, i) => {
        const h = v <= 0 ? 1 : Math.max(2, Math.round((v / max) * (height - 1)))
        const last = i === values.length - 1
        return (
          <rect
            key={i}
            x={tickW + i * (barWidth + BAR_GAP)}
            y={height - h}
            width={barWidth}
            height={h}
            fill="currentColor"
            fillOpacity={last ? 1 : 0.55}
            data-day={i}
          />
        )
      })}
    </svg>
  )
}
