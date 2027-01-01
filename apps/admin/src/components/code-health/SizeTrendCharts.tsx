/**
 * FILE: apps/admin/src/components/code-health/SizeTrendCharts.tsx
 * PURPOSE: One size over time, with its change since the last push and its budget: a bundle in KB, and the
 *          largest file in lines.
 */

import { BarSparkline } from '../charts'
import { formatChartDayLabel } from '../charts/chartAxis'
import { BOTH_PHONES, sizeWords, type SizeSeries } from './codeSizes'

/** What the last push changed. Coloured only while the size is over its budget: growth inside it is no problem. */
function SinceLastPush({ delta, over, text }: { delta: number; over: string | null; text: string }) {
  return (
    <span className={`text-xs tabular-nums ${delta > 0 && over ? over : 'text-fg-secondary'}`}>
      <span className="text-sm font-bold" role="img" aria-label={delta > 0 ? 'increased' : delta < 0 ? 'decreased' : 'unchanged'}>{delta > 0 ? '↑' : delta < 0 ? '↓' : '→'}</span>{text} since the last push
    </span>
  )
}

export function LocTrendChart({ series }: { series: SizeSeries }) {
  const values = series.points.map((p) => p.value)
  const timestamps = series.points.map((p) => p.ts)
  const xLabels = timestamps.map((ts) =>
    formatChartDayLabel(ts.slice(0, 10)),
  )

  if (values.length === 0) return null

  const latestVal = values[values.length - 1] ?? 0
  const prevVal = values.length > 1 ? (values[values.length - 2] ?? 0) : null
  const delta = prevVal != null ? latestVal - prevVal : null
  const budget = 2000
  const overBudget = latestVal >= budget

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="text-sm font-semibold text-fg">{series.label}</p>
        <span
          className={`text-lg font-semibold tabular-nums ${overBudget ? 'text-danger' : 'text-fg'}`}
        >
          {Math.round(latestVal).toLocaleString()} lines
        </span>
        {delta != null && <SinceLastPush delta={delta} over={overBudget ? 'text-danger' : null} text={`${delta > 0 ? '+' : ''}${Math.round(delta).toLocaleString()}`} />}
        <span className={`text-xs ${overBudget ? 'text-danger font-medium' : 'text-fg-secondary'}`}>
          {overBudget ? 'over' : 'within'} the budget of {budget.toLocaleString()}
        </span>
      </div>
      <BarSparkline
        values={values}
        timestamps={timestamps}
        xLabels={xLabels}
        barTitles={xLabels.map((l, i) => `${l}: ${Math.round(values[i] ?? 0).toLocaleString()} lines`)}
        height={72}
        accent="bg-fg-muted"
        scaleToData
        showAxes
        yAxisCaption="lines"
        ariaLabel={`${series.label}, lines over time`}
      />
    </div>
  )
}

/** Bundle budget targets in gzip KB. Higher = worse, lower = better. */
const BUNDLE_TARGETS: Record<string, number> = {
  'Web bundle': 300,
  default: 500,
}

export function BundleTrendChart({ series }: { series: SizeSeries }) {
  const values = series.points.map((p) => p.value)
  const timestamps = series.points.map((p) => p.ts)
  const xLabels = timestamps.map((ts) =>
    formatChartDayLabel(ts.slice(0, 10)),
  )

  if (values.length === 0) return null

  const latestVal = values[values.length - 1] ?? 0
  const prevVal = values.length > 1 ? (values[values.length - 2] ?? 0) : null
  const delta = prevVal != null ? latestVal - prevVal : null
  const target = series.label === BOTH_PHONES ? null : (BUNDLE_TARGETS[series.label] ?? BUNDLE_TARGETS.default)
  const overTarget = target != null && latestVal > target

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <p className="text-sm font-semibold text-fg">{series.label}</p>
        <span className={`text-lg font-semibold tabular-nums ${overTarget ? 'text-warn' : 'text-fg'}`}>
          {sizeWords(latestVal)}
        </span>
        {delta != null && <SinceLastPush delta={delta} over={overTarget ? 'text-warn' : null} text={`${delta > 0 ? '+' : ''}${sizeWords(delta)}`} />}
        {target != null && (
          <span className={`text-xs ${overTarget ? 'text-warn font-medium' : 'text-fg-secondary'}`}>
            {overTarget ? `${((latestVal / target - 1) * 100).toFixed(0)}% over` : 'within'} the target of {target} KB
          </span>
        )}
      </div>
      <BarSparkline
        values={values}
        timestamps={timestamps}
        xLabels={xLabels}
        barTitles={xLabels.map((l, i) => `${l}: ${sizeWords(values[i] ?? 0)}`)}
        height={72}
        accent="bg-fg-muted"
        scaleToData
        showAxes
        yAxisCaption="gzip KB"
        ariaLabel={`${series.label} bundle size trend`}
      />
    </div>
  )
}
