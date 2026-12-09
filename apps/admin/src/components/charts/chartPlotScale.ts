/**
 * FILE: apps/admin/src/components/charts/chartPlotScale.ts
 * PURPOSE: Shared scale helpers for axis and compact charts.
 *
 * OVERVIEW:
 * - Idle-zero mark height differs when an axis baseline is drawn
 * - One explicit y tick is placed on its scale position
 *
 * DEPENDENCIES:
 * - seriesYPercent from ChartSeriesInteraction
 *
 * USAGE:
 * - LineSparkline, BarSparkline and Histogram pass the results into ChartFrame
 *
 * NOTES:
 * - Several ticks return undefined so ChartFrame keeps its even spread.
 */
import { seriesYPercent } from './ChartSeriesInteraction'

/** Axis charts sit a zero on the 1px gridline. Compact charts keep the 4px mark. */
export function idleZeroMarkerClass(showAxes: boolean): string {
  return showAxes ? 'h-px' : 'h-1'
}

/**
 * Scale position for one explicit tick, 0 at the top and 100 at the baseline.
 * Several ticks return undefined so the frame keeps its even spread.
 */
export function singleTickTops(
  tickValues: number[],
  min: number,
  max: number,
): number[] | undefined {
  if (tickValues.length !== 1) return undefined
  const tick = tickValues[0]
  if (tick == null || !Number.isFinite(tick)) return undefined
  return [seriesYPercent(tick, min, max, 0)]
}
