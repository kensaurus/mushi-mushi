/**
 * FILE: apps/admin/src/components/charts/ChartInlineDataLabels.tsx
 * PURPOSE: Peak / today / low values anchored to data points on the plot —
 *          replaces verbose chip rows above charts (NN/g #8 Minimalist).
 */

import { formatChartCount, formatChartDayLabel, formatChartUsd } from './chartAxis'
import { clampPlotTopPercent, summarizeSeriesValues, type ChartValueFormat } from './ChartSeriesSummary'

function formatInlineLabelValue(n: number, format: ChartValueFormat = 'count'): string {
  if (format === 'usd') return formatChartUsd(n)
  if (format === 'percent') return `${(n * 100).toFixed(0)}%`
  if (format === 'count') return formatChartCount(n)
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '—'
}

const KIND_ACCENT: Record<'peak' | 'today' | 'low', string> = {
  peak: 'text-brand border-brand/30',
  today: 'text-info-foreground border-info/30',
  low: 'text-fg-muted',
}

const LABEL_LOOK =
  'pointer-events-none absolute z-10 whitespace-nowrap rounded-sm bg-surface/95 px-1 py-px text-2xs font-mono font-semibold tabular-nums leading-none shadow-sm'
const LABEL_CLASS = `left-1/2 -translate-x-1/2 ${LABEL_LOOK}`

/** On axes a label stands beside its mark, at the mark's own height: to its left near the right edge. */
const standsLeft = (x: number) => x > 80

interface LineLabelProps {
  mode: 'line'
  values: number[]
  timestamps?: string[]
  valueFormat?: ChartValueFormat
  xAt: (i: number) => number
  yAt: (v: number) => number
  activeIdx: number | null
  /** The chart has a y-axis, so a label must read at its value's height. */
  onAxes?: boolean
}

export type ChartInlineDataLabelsProps = LineLabelProps

function buildInlineLabelPoints(
  values: number[],
  activeIdx: number | null,
  onAxes: boolean,
): Array<{ idx: number; value: number; kind: 'peak' | 'today' | 'low' }> {
  const summary = summarizeSeriesValues(values)
  if (!summary) return []

  const candidates: Array<{ idx: number; value: number; kind: 'peak' | 'today' | 'low'; priority: number }> = []

  const push = (idx: number, value: number, kind: 'peak' | 'today' | 'low', priority: number) => {
    if (activeIdx === idx) return
    if (candidates.some((c) => c.idx === idx)) return
    candidates.push({ idx, value, kind, priority })
  }

  push(summary.peakIdx, summary.peak, 'peak', 0)
  if (summary.currentIdx !== summary.peakIdx) {
    push(summary.currentIdx, summary.current, 'today', 1)
  }
  if (summary.minIdx !== summary.peakIdx && summary.minIdx !== summary.currentIdx) {
    push(summary.minIdx, summary.min, 'low', 2)
  } else if (summary.min !== summary.peak && summary.minIdx !== summary.peakIdx) {
    push(summary.minIdx, summary.min, 'low', 2)
  }

  candidates.sort((a, b) => a.priority - b.priority)

  const kept: typeof candidates = []
  for (const c of candidates) {
    const x = values.length <= 1 ? 0 : (c.idx / (values.length - 1)) * 100
    const overlaps = kept.some((k) => {
      const kx = values.length <= 1 ? 0 : (k.idx / (values.length - 1)) * 100
      // Beside their marks, a label that goes right and one that goes left meet in the middle.
      return Math.abs(x - kx) < (onAxes && standsLeft(x) !== standsLeft(kx) ? 35 : 14)
    })
    if (!overlaps) kept.push(c)
  }

  return kept.map(({ idx, value, kind }) => ({ idx, value, kind }))
}

export function ChartInlineDataLabels(props: ChartInlineDataLabelsProps) {
  const { values, timestamps, valueFormat = 'count', activeIdx, onAxes = false } = props
  const points = buildInlineLabelPoints(values, activeIdx, onAxes)
  if (points.length === 0) return null

  return (
    <>
      {points.map(({ idx, value, kind }) => {
        const day = timestamps?.[idx]?.slice(0, 10)
        const title = day
          ? `${kind === 'peak' ? 'Peak' : kind === 'today' ? 'Today' : 'Low'} · ${formatChartDayLabel(day)}`
          : kind

        if (props.mode === 'line') {
          const left = props.xAt(idx)
          if (onAxes) {
            return (
              <span
                key={`${kind}-${idx}`}
                data-value-label={value}
                className={`${LABEL_LOOK} -translate-y-1/2 ${KIND_ACCENT[kind]}`}
                style={{
                  top: `${props.yAt(value)}%`,
                  ...(standsLeft(left) ? { right: `calc(${100 - left}% + 6px)` } : { left: `calc(${left}% + 6px)` }),
                }}
                title={title}
                aria-hidden="true"
              >
                {formatInlineLabelValue(value, valueFormat)}
              </span>
            )
          }
          const top = clampPlotTopPercent(props.yAt(value) - 10)
          return (
            <span
              key={`${kind}-${idx}`}
              className={`${LABEL_CLASS} ${KIND_ACCENT[kind]}`}
              style={{ left: `${left}%`, top: `${top}%`, transform: 'translate(-50%, -100%)' }}
              title={title}
              aria-hidden="true"
            >
              {formatInlineLabelValue(value, valueFormat)}
            </span>
          )
        }

        return null
      })}
    </>
  )
}
