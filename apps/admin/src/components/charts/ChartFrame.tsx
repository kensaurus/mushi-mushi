/**
 * FILE: apps/admin/src/components/charts/ChartFrame.tsx
 * PURPOSE: Y-axis, horizontal grid, and sparse X-axis labels for admin charts.
 *          The plot box is the axis box: a mark at 0% is the top tick and a
 *          mark at 100% is the baseline. No vertical inset.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { sparseXLabels } from './chartAxis'
import { InlineProof } from '../report-detail/ReportSurface'
import {
  ChartAccessibleSummary,
  type ChartAccessibleColumn,
} from './ChartAccessibleSummary'

export interface ChartFrameProps {
  children: ReactNode
  height: number
  /** Top → bottom tick labels (aligned to grid lines). */
  yTickLabels: string[]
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
  const ticks = yTickLabels.length > 0 ? yTickLabels : ['0']
  const xSparse = xLabels?.length ? sparseXLabels(xLabels, maxXTicks) : []
  const xLast = xLabels ? xLabels.length - 1 : 0
  // One tick, including the "0" used when the list is empty, is the
  // baseline. The frame used to draw that line as its own bottom border.
  const tickTop = (index: number) =>
    ticks.length <= 1 ? 100 : (index / (ticks.length - 1)) * 100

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
              {ticks.map((label, i) => (
                <div
                  key={`grid-${label}-${i}`}
                  className={`absolute inset-x-0 h-px -translate-y-1/2 ${
                    i === ticks.length - 1 ? 'bg-edge-subtle/80' : 'bg-edge-subtle/70'
                  }`}
                  style={{ top: `${tickTop(i)}%` }}
                />
              ))}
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

