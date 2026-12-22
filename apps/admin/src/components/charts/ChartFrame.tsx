/**
 * FILE: apps/admin/src/components/charts/ChartFrame.tsx
 * PURPOSE: Lay out chart axes, gridlines, captions, and the shared plot box.
 *
 * OVERVIEW:
 * - Aligns Y tick labels and horizontal gridlines to one percentage scale
 * - Renders sparse X labels for line and categorical charts
 * - Wraps chart visuals with optional accessible tabular summaries
 *
 * DEPENDENCIES:
 * - React layout effects and shared chart-axis helpers
 * - Admin proof and accessible-summary components
 *
 * USAGE:
 * - Chart primitives pass plot children, height, and top-to-bottom Y labels
 * - Optional X labels can align to endpoints or categorical bucket centers
 *
 * TECHNICAL DETAILS:
 * - The plot box is the axis box: 0% is the top tick and 100% is the baseline
 * - An empty label list draws the fallback 0 on the baseline
 * - One explicit label stays at the top unless yTickTops gives it a scale position
 * - When no tick sits on the bottom edge, a separate baseline closes the plot
 * - An invisible in-flow widest tick sizes the Y-axis gutter
 *
 * NOTES:
 * - Visible ticks remain absolute so their centers align exactly to gridlines.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { sparseXLabels } from './chartAxis'
import { InlineProof } from '../report-detail/ReportSurface'
import {
  ChartAccessibleSummary,
  type ChartAccessibleColumn,
} from './ChartAccessibleSummary'

/** A tick this close to the bottom edge already draws the plot boundary. */
function tickSitsOnBaseline(top: number): boolean {
  return Number.isFinite(top) && Math.abs(top - 100) < 0.05
}

export interface ChartFrameProps {
  children: ReactNode
  height: number
  /** Top → bottom tick labels (aligned to grid lines). */
  yTickLabels: string[]
  /**
   * Scale position of each y tick: 0 is the top edge, 100 is the baseline.
   * One number per yTickLabels entry. Omit it and an explicit lone tick stays
   * at the top. An empty label list still draws 0 on the baseline.
   */
  yTickTops?: number[]
  /** One label per data point (ISO or bucket name). Sparse rendering on X-axis. */
  xLabels?: string[]
  /** When set, X ticks align to categorical bar/ bucket centers (not span endpoints). */
  xBucketCount?: number
  /** Cap on X-axis labels; narrow tiles pass 2 (first and last). */
  maxXTicks?: number
  yAxisCaption?: string
  xAxisCaption?: string
  className?: string
  /** Screen-reader summary for the chart plot. */
  accessibleCaption?: string
  accessibleColumns?: ChartAccessibleColumn[]
  accessibleRows?: Array<Record<string, string | number>>
}

export function ChartFrame({
  children,
  height,
  yTickLabels,
  yTickTops,
  xLabels,
  xBucketCount,
  maxXTicks,
  yAxisCaption,
  xAxisCaption,
  className = '',
  accessibleCaption,
  accessibleColumns,
  accessibleRows,
}: ChartFrameProps) {
  // role="img" makes everything inside presentational, so a chart whose plot
  // holds focusable controls (annotation buttons, links) failed axe's
  // nested-interactive rule and hid those controls from screen readers.
  // Such charts become a labelled group instead; static charts stay an image.
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const [hasFocusable, setHasFocusable] = useState(false)
  useLayoutEffect(() => {
    const el = wrapperRef.current
    if (!el) return
    setHasFocusable(
      el.querySelector('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])') != null,
    )
  })
  const explicitTicks = yTickLabels.length > 0
  const ticks = explicitTicks ? yTickLabels : ['0']
  const widestTick = ticks.reduce(
    (widest, label) => (label.length > widest.length ? label : widest),
    ticks[0]!,
  )
  const xSparse = xLabels?.length ? sparseXLabels(xLabels, maxXTicks) : []
  const xLast = xLabels ? xLabels.length - 1 : 0
  // The empty-list fallback is the baseline the frame used to draw as its
  // bottom border. An explicit lone tick stays at the top, where a single
  // flex item sat, unless the caller passes that tick's scale position.
  const tickTop = (index: number) => {
    if (!explicitTicks) return 100
    const given = yTickTops?.[index]
    if (typeof given === 'number' && Number.isFinite(given)) return given
    if (ticks.length === 1) return 0
    return (index / (ticks.length - 1)) * 100
  }
  const tickTops = ticks.map((_, index) => tickTop(index))
  const tickDrawsBaseline = tickTops.some((top) => tickSitsOnBaseline(top))

  const chartVisual = (
    <>
      {yAxisCaption && (
        <span className="text-3xs font-semibold text-fg-secondary">
          {yAxisCaption}
        </span>
      )}
      <div className="flex gap-2">
        <div className="flex shrink-0 flex-col border-r border-edge-subtle/80 pr-1.5" style={{ minWidth: '3rem' }}>
          <div
            className="relative text-3xs font-mono tabular-nums text-fg-muted select-none"
            style={{ height: `${height}px` }}
            aria-hidden="true"
          >
            <span className="invisible block h-0 whitespace-nowrap">
              {widestTick}
            </span>
            {ticks.map((label, i) => (
              <span
                key={`${label}-${i}`}
                className="absolute right-0 leading-none text-right -translate-y-1/2"
                style={{ top: `${tickTop(i)}%` }}
              >
                {label}
              </span>
            ))}
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <div
            className="relative overflow-visible bg-surface-overlay/30 rounded-sm"
            style={{ height: `${height}px` }}
          >
            <div className="pointer-events-none absolute inset-0" aria-hidden="true">
              {tickTops.map((top, i) => (
                <div
                  key={`grid-${ticks[i]}-${i}`}
                  className={`absolute inset-x-0 h-px -translate-y-1/2 ${
                    tickSitsOnBaseline(top) ? 'bg-edge-subtle/80' : 'bg-edge-subtle/70'
                  }`}
                  style={{ top: `${top}%` }}
                />
              ))}
              {tickDrawsBaseline ? null : (
                <div
                  data-plot-baseline=""
                  className="absolute inset-x-0 h-px -translate-y-1/2 bg-edge-subtle/80"
                  style={{ top: '100%' }}
                />
              )}
            </div>
            {/* Same rectangle as the grid. Vertical padding here lifted every
                mark off its tick (a zero sat above the baseline). */}
            <div className="relative z-1 h-full w-full overflow-visible">{children}</div>
          </div>

          {xLabels && xLabels.length > 0 && (
            <div className="relative mt-1.5 h-6 border-t border-transparent">
              {xSparse.map(({ text, index, isToday }) => {
                const bucketed = xBucketCount != null && xBucketCount > 0
                const pct = bucketed
                  ? ((index + 0.5) / xBucketCount) * 100
                  : xLabels.length <= 1
                    ? 0
                    : (index / (xLabels.length - 1)) * 100
                const isFirst = !bucketed && index === 0
                const isEnd = !bucketed && index === xLast
                const alignClass = bucketed
                  ? 'items-center -translate-x-1/2'
                  : isFirst
                    ? 'left-0 items-start translate-x-0'
                    : isEnd
                      ? 'right-0 left-auto items-end translate-x-0'
                      : 'items-center -translate-x-1/2'
                return (
                  <span
                    key={`${text}-${index}`}
                    className={`absolute flex flex-col ${alignClass}`}
                    style={isEnd && !bucketed ? undefined : { left: `${pct}%` }}
                  >
                    <span
                      className="mb-0.5 h-1.5 w-px bg-edge-subtle"
                      aria-hidden="true"
                    />
                    <span
                      className={`text-3xs tabular-nums whitespace-nowrap ${
                        isToday
                          ? 'font-semibold text-brand'
                          : 'text-fg-muted'
                      }`}
                    >
                      {text}
                    </span>
                  </span>
                )
              })}
            </div>
          )}

          {xAxisCaption && (
            <InlineProof className="mt-1 text-center border-0 bg-transparent px-0 py-0 text-3xs">
              {xAxisCaption}
            </InlineProof>
          )}
        </div>
      </div>
    </>
  )

  return (
    <div className={`flex w-full min-w-0 flex-col gap-1.5 ${className}`}>
      {accessibleCaption ? (
        <div
          ref={wrapperRef}
          role={hasFocusable ? 'group' : 'img'}
          aria-label={accessibleCaption}
          className="flex flex-col gap-1.5"
        >
          {chartVisual}
        </div>
      ) : (
        chartVisual
      )}
      {accessibleCaption && accessibleColumns && accessibleRows && (
        <ChartAccessibleSummary
          caption={accessibleCaption}
          columns={accessibleColumns}
          rows={accessibleRows}
        />
      )}
    </div>
  )
}

