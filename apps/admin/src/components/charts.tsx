/**
 * FILE: apps/admin/src/components/charts.tsx
 * PURPOSE: Shared KPI and chart primitives for admin analytics surfaces.
 *
 * OVERVIEW:
 * - Renders KPI tiles, line sparklines, bar sparklines, and histograms
 * - Keeps plotted marks, gridlines, labels, and hover targets on one scale
 * - Supplies accessible summaries for chart data
 *
 * DEPENDENCIES:
 * - React and React Router
 * - Shared admin UI, chart-frame, interaction, and axis helpers
 *
 * USAGE:
 * - Admin pages import the exported primitives and provide numeric series
 * - Axis charts pass labels or timestamps; compact tiles can omit axes
 *
 * TECHNICAL DETAILS:
 * - Axis plots use the tick domain without an inner vertical inset
 * - Axis-less plots retain clipping and inset behavior for compact tiles
 *
 * NOTES:
 * - Keep label geometry conditional on showAxes because full charts and
 *   short axis-less tiles have different overflow constraints.
 * - A sparse bar and its value label share one slot. The slot is capped at
 *   the bar width and shrinks to the column, so the label stays centered
 *   when the column is narrower than that cap.
 * - The hover dot uses the selected point's Y. The tooltip keeps the offset.
 * - An axis idle zero is 1px so it sits on the gridline. A compact chart
 *   keeps the 4px mark.
 * - A single y tick is placed at its scale position. Several ticks use the
 *   frame's even spread.
 */

import { Link } from 'react-router-dom'
import type { CSSProperties } from 'react'
import { Card, Tooltip } from './ui'
import { SignalChip } from './report-detail/ReportSurface'
import { useBrushSelection } from '../lib/useBrushSelection'
import { ChartFrame } from './charts/ChartFrame'
import {
  ChartHoverPopover,
  dayLabelAt,
  seriesXPercent,
  seriesYPercent,
  useSeriesHover,
} from './charts/ChartSeriesInteraction'
import { clampPlotTopPercent, summarizeSeriesValues } from './charts/ChartSeriesSummary'
import { idleZeroMarkerClass, singleTickTops } from './charts/chartPlotScale'
import {
  ChartAccessibleSummary,
  sparklineSummaryRows,
} from './charts/ChartAccessibleSummary'
import { ChartInlineDataLabels } from './charts/ChartInlineDataLabels'
import {
  buildYTickValues,
  formatChartCount,
  formatChartDayLabel,
  formatChartUsd,
  resolveChartMax,
  resolvePlotChartMax,
} from './charts/chartAxis'

/* ── KpiTile ────────────────────────────────────────────────────────────── */

export type Tone = 'ok' | 'warn' | 'danger' | 'brand' | 'muted' | 'info'

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  danger: 'text-danger',
  brand: 'text-brand',
  muted: 'text-fg-muted',
  info: 'text-info',
}

const ARROW: Record<'up' | 'down' | 'flat', string> = {
  up: '↑',
  down: '↓',
  flat: '·',
}

export interface KpiDelta {
  value: string
  direction: 'up' | 'down' | 'flat'
  tone: Tone
  /** What the change compares, with its numbers ("4 filed in the last 7 days vs 9 the 7 days before"). */
  title?: string
}

export interface KpiTileProps {
  label: string
  value: string | number
  sublabel?: string
  to?: string
  accent?: Tone
  delta?: KpiDelta | null
  /** One-line "what does this number mean for me?" copy. Renders as a
   *  cursor-help hint on the tile so the dashboard answers a question
   *  rather than dumping a number. Audit P0 from 2026-04-19. */
  meaning?: string
  /** Optional trend series rendered as a tiny sparkline footer. Round 2
   *  polish: every KPI row now shows momentum, not just a snapshot.
   *  Series should be in chronological order (oldest → newest). */
  series?: number[]
  /** Optional accent class for the sparkline (Tailwind `text-*`). Defaults to
   *  matching the tile accent so the spark visually anchors to the number. */
  seriesAccent?: string
  /** Optional aria label for the sparkline. Defaults to `${label} trend`. */
  seriesAriaLabel?: string
  /** Hold the sparkline footer's height while `series` is still loading. A
   *  tile whose spark only appears once the fetch lands otherwise grows by a
   *  row and pushes the whole page down (layout shift). */
  reserveSeriesSpace?: boolean
  /** ISO day strings aligned 1:1 with `series` — enables labeled axes. */
  seriesDays?: string[]
  /** Optional Y-axis caption for the sparkline (e.g. "runs / day"). */
  seriesYAxisCaption?: string
  /** Hero emphasis — larger value + subtle ring. Does not widen the grid cell. */
  variant?: 'default' | 'primary'
  /** `flat` = diet panel cell (no gradient card). */
  density?: 'default' | 'flat'
  /** When true, spans two columns at lg+ (opt-in — default keeps equal-width rows). */
  wide?: boolean
  /** Forwarded to the card root (the actual grid item). Lets a parent grid
   *  (e.g. `MetricStrip` with `stagger`) inject entrance-animation classes
   *  onto the tile itself. */
  className?: string
  /** Inline style forwarded to the card root — e.g. the `animationDelay` that
   *  `MetricStrip`'s stagger injects via `cloneElement`. */
  style?: CSSProperties
}

/** Plot height of a KPI tile's axis-less sparkline, in px. The reserved
 *  placeholder matches it exactly so the tile box never changes height. */
const KPI_SPARK_HEIGHT = 18

const TONE_SPARK_ACCENT: Record<Tone, string> = {
  ok: 'text-ok/70',
  warn: 'text-warn/70',
  danger: 'text-danger/70',
  brand: 'text-brand/70',
  muted: 'text-fg-faint',
  info: 'text-info/70',
}

export function KpiTile({
  label,
  value,
  sublabel,
  to,
  accent,
  delta,
  meaning,
  series,
  seriesAccent,
  seriesAriaLabel,
  seriesDays,
  reserveSeriesSpace = false,
  variant = 'default',
  wide = false,
  density = 'default',
  className,
  style,
}: KpiTileProps) {
  const isPrimary = variant === 'primary'
  const isFlat = density === 'flat'
  // The card root is the real grid item, so column-span + any parent-injected
  // entrance class/style must live here — not on the inner padding wrapper
  // (where `lg:col-span-2` is inert because it isn't a grid child).
  // ADR 0099: the lead tile is marked by a brand rule on top, not a ring around a box.
  const cardClassName = [isPrimary ? 'border-t-2 border-t-brand' : '', wide ? 'lg:col-span-2' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
    .trim()
  const cardClassNameOrUndefined = cardClassName || undefined
  const hasSeries = Array.isArray(series) && series.length >= 2
  const showSparkAxes = hasSeries && Array.isArray(seriesDays) && seriesDays.length === series!.length
  const showSpark = hasSeries && (series!.some((v) => v > 0) || showSparkAxes)
  const sparkColour = seriesAccent ?? (accent ? TONE_SPARK_ACCENT[accent] : 'text-fg-faint')
  const sparkAria = seriesAriaLabel ?? `${label} trend`
  const summaryRows = showSpark ? sparklineSummaryRows(seriesDays, series!) : []
  const inner = (
    <div className="px-3 py-2">
      {/* Primary marks emphasis with the ring and a larger numeral only: the box
          (padding, numeral line, sparkline) is the default's, so a tile that
          turns primary when its data lands does not move the page (the Bugs
          Critical tile, layout shift 2026-10-24). */}
      <div>
        <div className="flex items-center gap-1 truncate">
          <div className="text-2xs text-fg-secondary truncate font-semibold">{label}</div>
          {meaning && (
            <Tooltip content={meaning} side="auto" portal nowrap={false}>
              {/* A bare span is generic, and axe aria-prohibited-attr rejects
                  aria-label on that role. role="img" may be named. A button
                  would nest inside the Reports severity tiles, which are
                  already buttons. */}
              <span
                role="img"
                aria-label={meaning}
                className="inline-flex h-3 w-3 items-center justify-center rounded-full border border-edge text-3xs text-fg-faint hover:text-fg-muted hover:border-fg-faint cursor-help"
              >
                <span aria-hidden="true" className="leading-none italic font-serif">i</span>
              </span>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
        {/* Display numerals stay in the sans face with plain tabular figures:
            the system monospace (Consolas, SF Mono) and the compact density's
            `slashed-zero` both draw 0 as a struck-through glyph that reads as
            "∅ / null" at KPI size. Mono + slashed zero is for small IDs. */}
        <div
          className={`flex-1 min-w-0 font-semibold font-sans tabular-nums truncate ${
            isPrimary ? 'text-2xl sm:text-3xl leading-7' : 'text-lg'
          } ${accent ? TONE_TEXT[accent] : 'text-fg'}`}
        >
          {value}
        </div>
        {delta && (
          <span className="ml-auto shrink-0" title={delta.title ?? 'vs prior period'}>
            <SignalChip tone={delta.tone === 'muted' ? 'neutral' : delta.tone}>
              {ARROW[delta.direction]}
              {delta.value}
            </SignalChip>
          </span>
        )}
      </div>
      {sublabel && (
        // A caption, not a tag: "2 filed · 2 closed" in a box read as a highlighter (ADR 0077).
        <span className="mt-0.5 block truncate text-2xs font-medium text-fg-muted" data-testid="kpi-sublabel">
          {sublabel}
        </span>
      )}
      {showSpark && (
        <div className="-mx-1 mt-1.5 w-full min-w-0 overflow-visible">
          <LineSparkline
            values={series!}
            timestamps={showSparkAxes ? seriesDays : undefined}
            accent={sparkColour}
            ariaLabel={sparkAria}
            showAxes={showSparkAxes}
            scaleToData={showSparkAxes}
            valueFormat="count"
            showRangeSummary={showSparkAxes}
            seriesLabel={label}
            maxXTicks={2}
            height={showSparkAxes ? 44 : KPI_SPARK_HEIGHT}
          />
          <ChartAccessibleSummary
            caption={sparkAria}
            columns={[
              { key: 'period', label: 'Period' },
              { key: 'value', label: label },
            ]}
            rows={summaryRows}
          />
        </div>
      )}
      {!showSpark && reserveSeriesSpace && (
        <div
          data-testid="kpi-spark-reserve"
          aria-hidden="true"
          className="mt-1.5 w-full"
          style={{ height: `${KPI_SPARK_HEIGHT}px` }}
        />
      )}
    </div>
  )
  if (to) {
    const linkInner = (
      <Link
        to={to}
        className={`block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 ${isFlat ? 'rounded-none' : 'rounded-md'}`}
        aria-label={`${label}: ${value}`}
      >
        {inner}
      </Link>
    )
    if (isFlat) {
      return (
        <div className={`stat-card-link min-w-0 ${cardClassNameOrUndefined ?? ''}`} style={style}>
          {linkInner}
        </div>
      )
    }
    return (
      <Card elevated interactive className={cardClassNameOrUndefined} style={style}>
        {linkInner}
      </Card>
    )
  }
  if (isFlat) {
    return (
      <div className={`min-w-0 ${cardClassNameOrUndefined ?? ''}`} style={style}>
        {inner}
      </div>
    )
  }
  return (
    <Card elevated className={cardClassNameOrUndefined} style={style}>
      {inner}
    </Card>
  )
}

/* ── LegendDot ──────────────────────────────────────────────────────────── */

export function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`inline-block w-2 h-2 rounded-sm ${color}`} />
      <span>{label}</span>
    </span>
  )
}

/* ── LineSparkline ──────────────────────────────────────────────────────── */

export type ChartValueFormat = 'count' | 'usd' | 'percent' | 'raw'

function formatChartValue(n: number, format: ChartValueFormat): string {
  if (format === 'usd') return formatChartUsd(n)
  if (format === 'percent') return `${(n * 100).toFixed(0)}%`
  if (format === 'count') return formatChartCount(n)
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '—'
}

/**
 * Wave T.4.7 range-select bridge. When the caller provides `timestamps`
 * alongside `values`, `LineSparkline` registers a headless brush via
 * `useBrushSelection` and emits the selected ISO range through
 * `onRangeSelect`. Without `timestamps` the brush is disabled — the
 * component gracefully degrades to a pure decoration.
 */
export function LineSparkline({
  values,
  accent = 'text-brand',
  ariaLabel = 'Trend',
  height = 28,
  timestamps,
  xLabels,
  showAxes = false,
  valueFormat = 'count',
  scaleToData = false,
  yAxisCaption,
  xAxisCaption,
  showPeakLabel = false,
  showRangeSummary = false,
  seriesLabel: _seriesLabel,
  onRangeSelect,
  maxXTicks,
}: {
  values: number[]
  accent?: string
  ariaLabel?: string
  height?: number
  /** ISO strings aligned 1:1 with `values`. Required to enable brushing. */
  timestamps?: string[]
  /** X-axis day/bucket labels; defaults to short-form `timestamps`. */
  xLabels?: string[]
  showAxes?: boolean
  valueFormat?: ChartValueFormat
  scaleToData?: boolean
  yAxisCaption?: string
  xAxisCaption?: string
  /** @deprecated Prefer `showRangeSummary` — inline plot labels replace chip row. */
  showPeakLabel?: boolean
  /** Peak / today / low as inline labels on the plot (not chips above). */
  showRangeSummary?: boolean
  /** Label for summary chips + aria (e.g. "Tokens"). */
  seriesLabel?: string
  onRangeSelect?: (range: { fromIso: string; toIso: string }) => void
  /** Cap on X-axis labels (narrow KPI tiles pass 2). */
  maxXTicks?: number
}) {
  const brush = useBrushSelection({
    dataLength: values.length,
    disabled: !onRangeSelect || !timestamps || timestamps.length !== values.length,
    onCommit: ({ start, end }) => {
      if (!timestamps || !onRangeSelect) return
      const fromIso = timestamps[start]
      const toIso = timestamps[end]
      if (!fromIso || !toIso) return
      onRangeSelect({ fromIso, toIso })
    },
  })
  const { hoverIdx, onMouseMove, onMouseLeave } = useSeriesHover(
    values.length,
    showAxes && values.length > 0,
  )

  if (values.length === 0) return null

  const dataFloor = Math.min(0, ...values)
  const rawPeak = Math.max(...values, 0)
  const countAxis = valueFormat === 'count'
  // Count axes: whole-number ticks. scaleToData only sets the headroom used
  // to pick the step; the plot top is always the top tick.
  const yTickValues = buildYTickValues(rawPeak, dataFloor, 4, countAxis && !scaleToData ? 0 : 0.12, {
    integer: countAxis,
  })
  const chartMax = countAxis
    ? resolvePlotChartMax(values, yTickValues[0], scaleToData)
    : resolveChartMax(values, scaleToData)
  // Integer mode snaps a negative floor onto the step. The plot minimum is
  // that same floor (the bottom tick) so grid lines match point positions.
  const min = countAxis ? (yTickValues[yTickValues.length - 1] ?? dataFloor) : dataFloor
  const plotHeight = showAxes ? Math.max(height, 56) : height
  const xAt = (i: number) => seriesXPercent(i, values.length, showAxes ? 0 : 2)
  // Axis charts use the tick domain with no inner pad: 0 is the baseline
  // and the top tick is the top edge. Axis-less tiles keep a pad so the
  // stroke is not clipped in a short row.
  const yAt = (v: number) => seriesYPercent(v, min, chartMax, showAxes ? 0 : 2)
  const points = values
    .map((v, i) => `${xAt(i).toFixed(2)},${yAt(v).toFixed(2)}`)
    .join(' ')

  const yTicks = yTickValues.map((v) => formatChartValue(v, valueFormat))
  const axisXIso =
    timestamps?.map((t) => t.slice(0, 10)) ?? (xLabels ?? [])
  const useRangeSummary = showRangeSummary || showPeakLabel
  const summary = useRangeSummary ? summarizeSeriesValues(values) : null
  const labelIndices = new Set<number>()
  if (summary) {
    labelIndices.add(summary.peakIdx)
    labelIndices.add(summary.currentIdx)
    if (summary.minIdx !== summary.peakIdx) labelIndices.add(summary.minIdx)
  }

  const interactive = showAxes && values.length > 0
  const activeIdx =
    brush.isDragging || hoverIdx == null ? null : hoverIdx

  const preview =
    brush.isDragging && brush.previewStart != null && brush.previewEnd != null
      ? {
          left: seriesXPercent(Math.min(brush.previewStart, brush.previewEnd), values.length),
          width:
            seriesXPercent(Math.max(brush.previewStart, brush.previewEnd), values.length) -
            seriesXPercent(Math.min(brush.previewStart, brush.previewEnd), values.length),
        }
      : null

  const brushable = Boolean(onRangeSelect)
  const plotShell = (
    <div
      className={`relative h-full w-full ${brushable ? 'cursor-crosshair touch-none select-none' : interactive ? 'cursor-crosshair' : ''}`}
      role="img"
      aria-label={ariaLabel}
      onMouseMove={(e) => {
        if (!brush.isDragging) onMouseMove(e)
      }}
      onMouseLeave={onMouseLeave}
      onPointerDown={brush.onPointerDown}
      onPointerMove={brush.onPointerMove}
      onPointerUp={brush.onPointerUp}
      onPointerCancel={() => brush.cancel()}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className={`pointer-events-none absolute inset-0 h-full w-full ${showAxes ? 'overflow-visible' : ''} ${accent}`}
        aria-hidden="true"
      >
        {showAxes && (
          <polyline
            points={points}
            fill="currentColor"
            fillOpacity={0.08}
            stroke="none"
          />
        )}
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth={showAxes ? 1.5 : 1.2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {values.map((v, i) => {
          if (v <= 0 && !labelIndices.has(i)) return null
          const isActive = activeIdx === i
          const isLabelPoint = labelIndices.has(i)
          if (!isActive && !isLabelPoint && !showAxes) return null
          return (
            <circle
              key={i}
              cx={xAt(i)}
              cy={yAt(v)}
              r={isActive ? 2.2 : isLabelPoint || showAxes ? 1.8 : 0}
              fill="currentColor"
              className={isActive || isLabelPoint || showAxes ? 'opacity-90' : 'opacity-0'}
            />
          )
        })}
      </svg>

      {useRangeSummary && (
        <ChartInlineDataLabels
          mode="line"
          values={values}
          timestamps={timestamps}
          valueFormat={valueFormat}
          xAt={xAt}
          yAt={yAt}
          activeIdx={activeIdx}
          alignToAxis={showAxes}
        />
      )}

      {activeIdx != null && values[activeIdx] != null && (
        <>
          <div
            className="pointer-events-none absolute top-0 bottom-0 w-px bg-current opacity-25"
            style={{ left: `${xAt(activeIdx)}%` }}
            aria-hidden="true"
          />
          <div
            className={`pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-current bg-surface ${accent}`}
            style={{
              left: `${xAt(activeIdx)}%`,
              top: `${yAt(values[activeIdx])}%`,
            }}
            aria-hidden="true"
          />
          <ChartHoverPopover
            dayLabel={dayLabelAt(activeIdx, timestamps, xLabels)}
            valueLabel={formatChartValue(values[activeIdx], valueFormat)}
            visible
            style={{
              left: `${xAt(activeIdx)}%`,
              top: `${clampPlotTopPercent(yAt(values[activeIdx]) - 8)}%`,
            }}
          />
        </>
      )}

      {preview && (
        <div
          className="pointer-events-none absolute inset-y-0 bg-current opacity-15"
          style={{ left: `${preview.left}%`, width: `${Math.max(preview.width, 0.5)}%` }}
          aria-hidden="true"
        />
      )}
    </div>
  )

  if (!showAxes) {
    return (
      <div className="w-full min-w-0">
        <div className="h-full w-full" style={{ height: `${height}px` }}>
          {plotShell}
        </div>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      <ChartFrame
        height={plotHeight}
        yTickLabels={yTicks}
        yTickTops={singleTickTops(yTickValues, min, chartMax)}
        xLabels={axisXIso.length > 0 ? axisXIso : undefined}
        maxXTicks={maxXTicks}
        yAxisCaption={yAxisCaption}
        xAxisCaption={xAxisCaption}
      >
        {plotShell}
      </ChartFrame>
    </div>
  )
}

/* ── BarSparkline (single colour) ───────────────────────────────────────── */

export function BarSparkline({
  values,
  accent = 'bg-brand',
  height = 28,
  ariaLabel = 'Bar trend',
  timestamps,
  xLabels,
  barTitles,
  scaleToData = false,
  showAxes = false,
  valueFormat = 'count',
  yAxisCaption,
  xAxisCaption,
  showBarLabels = false,
  showPeakLabel = false,
  onRangeSelect,
}: {
  values: number[]
  accent?: string
  height?: number
  ariaLabel?: string
  timestamps?: string[]
  xLabels?: string[]
  barTitles?: string[]
  scaleToData?: boolean
  showAxes?: boolean
  valueFormat?: ChartValueFormat
  yAxisCaption?: string
  xAxisCaption?: string
  /** Print formatted values above non-zero bars (use on wide charts only). */
  showBarLabels?: boolean
  showPeakLabel?: boolean
  onRangeSelect?: (range: { fromIso: string; toIso: string }) => void
}) {
  const brush = useBrushSelection({
    dataLength: values.length,
    disabled: !onRangeSelect || !timestamps || timestamps.length !== values.length,
    onCommit: ({ start, end }) => {
      if (!timestamps || !onRangeSelect) return
      const fromIso = timestamps[start]
      const toIso = timestamps[end]
      if (!fromIso || !toIso) return
      onRangeSelect({ fromIso, toIso })
    },
  })
  const { hoverIdx, onMouseMove, onMouseLeave } = useSeriesHover(
    values.length,
    showAxes && values.length > 0,
  )

  if (values.length === 0) return null

  const peak = Math.max(...values)
  const peakIdx = values.indexOf(peak)
  const rawPeak = Math.max(peak, 0)
  const countAxis = valueFormat === 'count'
  // Non-count: master path — plot max first, then ticks from chartMax/1.12 so
  // the top label equals the domain. Count: nice integer ticks + resolvePlotChartMax.
  const chartMaxBase = resolveChartMax(values, scaleToData)
  const yTickValues = countAxis
    ? buildYTickValues(rawPeak, 0, 4, scaleToData ? 0.12 : 0, { integer: true })
    : buildYTickValues(chartMaxBase / 1.12, 0, 4)
  const chartMax = countAxis
    ? resolvePlotChartMax(values, yTickValues[0], scaleToData)
    : chartMaxBase
  const plotHeight = showAxes ? Math.max(height, 80) : height
  const yTicks = yTickValues.map((v) => formatChartValue(v, valueFormat))
  const activeCount = values.filter((v) => v > 0).length
  const showIdleBaseline = showAxes && activeCount < values.length
  const axisXIso =
    timestamps?.map((t) => t.slice(0, 10)) ?? (xLabels ?? [])
  const axisXDisplay = axisXIso.map((iso) => formatChartDayLabel(iso))
  /** Cap bar width when the series is sparse so 1–2 CI pushes don't render as full-width slabs. */
  const sparseBars = values.length <= 8
  const barMaxWidthPx = showAxes ? 40 : 16
  const barGridStyle = { gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }

  const bars = (
    <div
      className={`relative grid h-full w-full items-end gap-px ${onRangeSelect ? 'cursor-crosshair touch-none select-none' : showAxes ? 'cursor-crosshair' : ''}`}
      style={barGridStyle}
      role="img"
      aria-label={ariaLabel}
      data-bar-max-width={sparseBars ? barMaxWidthPx : undefined}
      onMouseMove={(e) => {
        if (!brush.isDragging) onMouseMove(e)
      }}
      onMouseLeave={onMouseLeave}
      onPointerDown={brush.onPointerDown}
      onPointerMove={brush.onPointerMove}
      onPointerUp={brush.onPointerUp}
      onPointerCancel={() => brush.cancel()}
    >
      {values.map((v, i) => {
        const isPeak = i === peakIdx && v > 0
        const isHovered = !brush.isDragging && hoverIdx === i
        const isToday = i === values.length - 1
        const label =
          v > 0 &&
          ((showBarLabels && (activeCount > 2 || isPeak)) || (showPeakLabel && isPeak))
            ? formatChartValue(v, valueFormat)
            : null
        const isIdle = v <= 0
        const dayLabel = axisXDisplay[i] ?? `Day ${i + 1}`
        const valueLabel = isIdle
          ? '0'
          : formatChartValue(v, valueFormat)
        // Axes use a 1px floor so the bar top meets its gridline. A chart
        // with no axis keeps the 4px floor so a small value stays visible.
        const barPx =
          v > 0 && chartMax > 0
            ? Math.max(showAxes ? 1 : 4, Math.round((v / chartMax) * plotHeight))
            : 0
        return (
          <div
            key={i}
            title={barTitles?.[i]}
            className={`group relative flex h-full min-w-0 flex-col items-start justify-end ${isHovered ? 'z-10' : ''}`}
          >
            {/* With axes the slot is the rendered bar's width (the cap, or a narrower column), so the label centers on the bar. A compact chart's label keeps the whole column. */}
            <div
              className={`relative flex h-full max-w-full min-w-0 flex-col justify-end ${sparseBars && showAxes ? '' : 'w-full'}`}
              style={sparseBars && showAxes ? { width: `${barMaxWidthPx}px` } : undefined}
              data-bar-slot=""
            >
              {label && !isHovered && (
                <span
                  className={`pointer-events-none absolute z-10 whitespace-nowrap rounded-sm bg-surface-overlay/90 px-1 py-px text-3xs tabular-nums shadow-sm ${
                    isPeak ? 'text-brand font-semibold' : 'text-fg-muted'
                  } ${showAxes ? '' : 'bottom-full left-1/2 mb-1 -translate-x-1/2'}`}
                  style={
                    showAxes
                      ? {
                          // Keep the label's bottom edge 2px above the bar top.
                          left: '50%',
                          bottom: `${barPx + 2}px`,
                          transform: 'translateX(-50%)',
                        }
                      : undefined
                  }
                  aria-hidden="true"
                >
                  {label}
                </span>
              )}
              {isIdle && showIdleBaseline ? (
                <div
                  className={`${idleZeroMarkerClass(showAxes)} rounded-full bg-fg-faint/30 motion-safe:transition-opacity group-hover:bg-fg-faint/50 ${
                    sparseBars ? 'w-[6px]' : 'w-full max-w-[6px]'
                  } ${
                    isToday ? 'ring-1 ring-edge-subtle ring-offset-1 ring-offset-transparent' : ''
                  } ${isHovered ? 'bg-fg-faint/60' : ''}`}
                />
              ) : (
                <div
                  className={`w-full min-w-[3px] ${accent} rounded-t-sm motion-safe:transition-[transform,opacity] ${
                    isPeak || isHovered
                      ? 'opacity-100 shadow-sm shadow-brand/40'
                      : 'opacity-80 group-hover:opacity-100'
                  } ${isToday && v > 0 ? 'ring-1 ring-brand/40 ring-offset-1 ring-offset-transparent' : ''}`}
                  style={{
                    height: barPx > 0 ? `${barPx}px` : undefined,
                    ...(!showAxes ? { minHeight: v > 0 ? '4px' : 0 } : {}),
                    ...(sparseBars && !showAxes ? { width: `${barMaxWidthPx}px`, maxWidth: '100%' } : {}),
                  }}
                />
              )}
            </div>
            <ChartHoverPopover
              dayLabel={dayLabel}
              valueLabel={valueLabel}
              visible={isHovered}
              style={{ left: '50%', bottom: '100%', marginBottom: '4px' }}
            />
          </div>
        )
      })}
      {brush.isDragging && brush.previewStart != null && brush.previewEnd != null && (
        <div
          aria-hidden="true"
          className="absolute inset-y-0 bg-brand/20 pointer-events-none"
          style={{
            left: `${(Math.min(brush.previewStart, brush.previewEnd) / Math.max(1, values.length - 1)) * 100}%`,
            width: `${(Math.abs(brush.previewEnd - brush.previewStart) / Math.max(1, values.length - 1)) * 100}%`,
          }}
        />
      )}
    </div>
  )

  if (!showAxes) {
    return (
      <div className="w-full min-w-0">
        <div className="w-full" style={{ height: `${height}px` }}>
          {bars}
        </div>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      <ChartFrame
        height={plotHeight}
        yTickLabels={yTicks}
        yTickTops={singleTickTops(yTickValues, 0, chartMax)}
        xLabels={axisXIso.length > 0 ? axisXIso : undefined}
        xBucketCount={axisXIso.length > 0 ? values.length : undefined}
        yAxisCaption={yAxisCaption}
        xAxisCaption={xAxisCaption}
      >
        {bars}
      </ChartFrame>
    </div>
  )
}

/* ── Histogram (bucketed values, e.g. judge score distribution) ─────────── */

export function Histogram({
  buckets,
  labels,
  accent = 'bg-brand',
  height = 80,
  showAxes = true,
  valueFormat = 'count',
  yAxisCaption,
  xAxisCaption = 'Score bucket',
}: {
  buckets: number[]
  labels?: string[]
  accent?: string
  height?: number
  showAxes?: boolean
  valueFormat?: ChartValueFormat
  yAxisCaption?: string
  xAxisCaption?: string
}) {
  if (buckets.length === 0) return null
  const peak = Math.max(1, ...buckets)
  const countAxis = valueFormat === 'count'
  const yTickValues = buildYTickValues(peak, 0, 4, 0.12, {
    integer: countAxis,
  })
  // Count: align domain to nice tick top. Non-count: master peak*1.12 domain.
  const chartMax = countAxis ? (yTickValues[0] ?? peak * 1.12) : peak * 1.12
  const yTicks = yTickValues.map((v) => formatChartValue(v, valueFormat))
  const xLabs = labels ?? buckets.map((_, i) => String(i))

  const bars = (
    <div className="flex h-full items-end gap-1 w-full">
      {buckets.map((v, i) => {
        const label = labels?.[i] ?? String(i)
        const summary = `${label}: ${formatChartValue(v, valueFormat)}`
        return (
          <div key={i} className="group relative flex h-full flex-1 flex-col justify-end">
            {v > 0 && showAxes && (
              <span
                className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-0.5 -translate-x-1/2 text-3xs text-fg-faint tabular-nums"
                aria-hidden="true"
              >
                {formatChartValue(v, valueFormat)}
              </span>
            )}
            {v > 0 && !showAxes && (
              <div
                className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 -translate-y-1 z-20 mb-1 whitespace-nowrap rounded-md bg-surface-overlay border border-edge-subtle px-2 py-1 text-3xs text-fg shadow-card opacity-0 motion-safe:transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                aria-hidden="true"
              >
                <span className="font-medium">{label}</span>
                <span className="ml-2 text-fg-muted">{v}</span>
              </div>
            )}
            <button
              type="button"
              tabIndex={v > 0 ? 0 : -1}
              aria-label={summary}
              className={`w-full ${accent} rounded-t-sm motion-safe:transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 cursor-default`}
              style={{
                height: `${(v / chartMax) * 100}%`,
                minHeight: v > 0 ? '2px' : '0',
              }}
            />
          </div>
        )
      })}
    </div>
  )

  if (!showAxes) {
    return (
      <div>
        <div style={{ height: `${height}px` }}>{bars}</div>
        {labels && (
          <div className="mt-1 flex justify-between text-3xs tabular-nums text-fg-faint">
            {labels.map((l, i) => (
              <span key={i}>{l}</span>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <ChartFrame
      height={height}
      yTickLabels={yTicks}
      yTickTops={singleTickTops(yTickValues, 0, chartMax)}
      xLabels={xLabs}
      yAxisCaption={yAxisCaption ?? 'Count'}
      xAxisCaption={xAxisCaption}
    >
      {bars}
    </ChartFrame>
  )
}

/* ── Helpers ────────────────────────────────────────────────────────────── */

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return `${(n * 100).toFixed(0)}%`
}
