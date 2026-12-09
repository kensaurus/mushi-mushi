/**
 * FILE: apps/admin/src/components/charts/chartHoverMarker.test.tsx
 * PURPOSE: The hover dot stays on the selected point. The tooltip keeps the offset.
 *
 * OVERVIEW:
 * - Forces a hover index so both axis and compact line charts render the dot
 * - Compares that dot with the drawn polyline, and the tooltip with the clamp
 *
 * DEPENDENCIES:
 * - react-dom/server renderToStaticMarkup
 * - LineSparkline and the shared plot clamp
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/admin exec vitest run
 *   src/components/charts/chartHoverMarker.test.tsx
 *
 * NOTES:
 * - Compact charts do not track the pointer. The forced index checks the
 *   marker geometry those charts use when a point is selected.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { clampPlotTopPercent } from './ChartSeriesSummary'
import type * as ChartSeriesInteractionModule from './ChartSeriesInteraction'

const hover = vi.hoisted(() => ({ idx: 0 }))

vi.mock('./ChartSeriesInteraction', async (importOriginal) => {
  const actual = await importOriginal<typeof ChartSeriesInteractionModule>()
  return {
    ...actual,
    useSeriesHover: () => ({
      hoverIdx: hover.idx,
      onMouseMove: () => {},
      onMouseLeave: () => {},
      clearHover: () => {},
    }),
  }
})

import { LineSparkline } from '../charts'

function strokePointY(html: string, index: number): number {
  const polys = [...html.matchAll(/<polyline\b([^>]*)>/g)]
  const stroke = polys.find((m) => m[1]!.includes('stroke="currentColor"'))
  expect(stroke, 'stroke polyline').toBeDefined()
  const points = stroke![1]!.match(/points="([^"]*)"/)?.[1] ?? ''
  const ys = points.trim().split(/\s+/).filter(Boolean).map((pair) => Number(pair.split(',')[1]))
  const y = ys[index]
  expect(y).toBeDefined()
  return y!
}

function topForClass(html: string, className: string): number {
  const tag = (html.match(/<div\b[^>]*>/g) ?? []).find((item) => item.includes(className))
  expect(tag, className).toBeDefined()
  const top = tag!.match(/top:\s*([\d.]+)%/)
  expect(top, className).not.toBeNull()
  return Number(top![1])
}

describe('hover dot stays on the point', () => {
  it('uses the point Y on an axis chart and offsets only the tooltip', () => {
    hover.idx = 1
    const html = renderToStaticMarkup(
      <LineSparkline
        values={[0, 40, 80]}
        timestamps={['2026-11-01', '2026-11-02', '2026-12-09']}
        height={64}
        showAxes
        valueFormat="count"
        ariaLabel="Events per day"
      />,
    )
    const y = strokePointY(html, 1)
    const dot = topForClass(html, 'h-2 w-2')
    const tip = topForClass(html, 'z-30')
    expect(dot).toBeCloseTo(y, 1)
    expect(tip).toBeCloseTo(clampPlotTopPercent(y - 8), 1)
    expect(Math.abs(dot - tip)).toBeGreaterThan(1)
  })

  it('uses the point Y on an axis-less chart, not the tooltip clamp', () => {
    hover.idx = 0
    const html = renderToStaticMarkup(
      <LineSparkline values={[1, 80, 2]} height={18} ariaLabel="Activity" />,
    )
    const y = strokePointY(html, 0)
    const dot = topForClass(html, 'h-2 w-2')
    const tip = topForClass(html, 'z-30')
    expect(dot).toBeCloseTo(y, 1)
    expect(tip).toBe(clampPlotTopPercent(y - 8))
    expect(dot).toBeGreaterThan(88)
    expect(tip).toBe(88)
  })
})
