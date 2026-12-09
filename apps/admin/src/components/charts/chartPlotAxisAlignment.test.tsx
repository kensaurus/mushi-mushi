/**
 * FILE: apps/admin/src/components/charts/chartPlotAxisAlignment.test.tsx
 * PURPOSE: A labeled mark sits on the axis gridline of its value.
 *
 * OVERVIEW:
 * - Funnels, user activity and the queue throughput chart share LineSparkline,
 *   BarSparkline and ChartFrame
 * - Zero is the baseline, a middle value is that fraction up, the top tick is the top
 *
 * DEPENDENCIES:
 * - react-dom/server renderToStaticMarkup
 *
 * USAGE:
 * - vitest src/components/charts/chartPlotAxisAlignment.test.tsx
 *
 * NOTES:
 * - Static markup. Pixel layout is not available, so the contract is the
 *   coordinates and classes that place the mark in the axis box.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BarSparkline, LineSparkline } from '../charts'

/** Y tick numbers, top to bottom. Tick spans are the right-aligned axis labels. */
function yTickValues(html: string): number[] {
  return [...html.matchAll(/<span[^>]*class="([^"]*)"[^>]*>([\d.]+)<\/span>/g)]
    .filter((m) => m[1]!.includes('text-right'))
    .map((m) => Number(m[2]))
}

/** Where a value must sit: 0% is the top tick, 100% is the baseline. */
function axisYPercent(value: number, ticks: number[]): number {
  const top = ticks[0]!
  const bottom = ticks[ticks.length - 1]!
  return ((top - value) / (top - bottom)) * 100
}

function polylineYs(html: string): number[] {
  const points = html.match(/<polyline[^>]*points="([^"]*)"/)?.[1] ?? ''
  return points
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((pair) => Number(pair.split(',')[1]))
}

/** Value labels on the marks. Axis tick numbers are a different span. */
function valueLabelTops(html: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const m of html.matchAll(/<span([^>]*)>([^<]*)<\/span>/g)) {
    const attrs = m[1]!
    if (!attrs.includes('font-semibold') || !attrs.includes('bg-surface')) continue
    const top = attrs.match(/top:\s*([\d.]+)%/)
    if (!top) continue
    out.set(m[2]!.trim(), Number(top[1]))
  }
  return out
}

/** Bar pixel heights inside the plot, ignoring the frame's own height. */
function barHeights(html: string): number[] {
  const plot = html.slice(html.indexOf('role="img"'), html.indexOf('mt-1.5'))
  return [...plot.matchAll(/(?<![\w-])height:\s*(\d+)px/g)].map((m) => Number(m[1]))
}

/** The slot the marks are drawn in. It has to be the same box as the grid. */
function plotSlotClass(html: string): string {
  const m = html.match(/<div class="([^"]*)"><div class="[^"]*" role="img"/)
  return m?.[1] ?? ''
}

describe('chart marks align with axis labels', () => {
  // mushi-report: eac8064d-f77b-40f6-879a-e741901edf1f
  it('places a line zero, middle value and maximum on the gridline of that value', () => {
    const values = [0, 40, 80]
    const html = renderToStaticMarkup(
      <LineSparkline
        values={values}
        timestamps={['2026-11-01', '2026-11-02', '2026-12-09']}
        height={64}
        showAxes
        showPeakLabel
        valueFormat="count"
        ariaLabel="Events per day"
      />,
    )
    const ticks = yTickValues(html)
    expect(ticks[0]).toBeGreaterThan(80)
    expect(ticks[ticks.length - 1]).toBe(0)
    expect(plotSlotClass(html)).not.toMatch(/\b(pt|pb|py)-/)

    const ys = polylineYs(html)
    expect(ys).toHaveLength(values.length)
    values.forEach((value, i) => {
      expect(ys[i]).toBeCloseTo(axisYPercent(value, ticks), 1)
    })

    const labels = valueLabelTops(html)
    for (const value of [0, 80]) {
      const top = labels.get(String(value))
      expect(top).toBeDefined()
      expect(top).toBeCloseTo(axisYPercent(value, ticks), 1)
    }
  })

  // mushi-report: eac8064d-f77b-40f6-879a-e741901edf1f
  it('places a bar zero, middle value and maximum on the gridline of that value', () => {
    const values = [0, 30, 50]
    const html = renderToStaticMarkup(
      <BarSparkline
        values={values}
        xLabels={['2026-11-01', '2026-11-02', '2026-12-09']}
        height={80}
        showAxes
        showPeakLabel
        valueFormat="count"
        ariaLabel="Daily throughput"
      />,
    )
    const ticks = yTickValues(html)
    const top = ticks[0]!
    expect(top).toBeGreaterThan(50)
    expect(ticks[ticks.length - 1]).toBe(0)
    expect(plotSlotClass(html)).not.toMatch(/\b(pt|pb|py)-/)
    // A 4px idle stub sits above the baseline. Zero is the axis line.
    expect(html).not.toContain('h-1 ')

    const frame = 80
    expect(barHeights(html)).toEqual(values.filter((v) => v > 0).map((v) => Math.round((v / top) * frame)))

    const peak = Math.max(...values)
    const peakHeight = Math.round((peak / top) * frame)
    const label = [...html.matchAll(/<span[^>]*style="([^"]*)"[^>]*>([^<]*)<\/span>/g)].find(
      (m) => m[2]!.trim() === String(peak),
    )
    expect(label?.[1]).toMatch(new RegExp(`bottom:\\s*${peakHeight}px`))
  })
})
