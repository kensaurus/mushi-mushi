/**
 * FILE: apps/admin/src/components/charts/chartHoverMarker.test.tsx
 * PURPOSE: The hover dot stays on the point the pointer selects.
 *
 * OVERVIEW:
 * - Moves the pointer across an axis line chart and reads the selected dot
 * - Compares that dot with the drawn polyline, and the tooltip with the clamp
 *
 * DEPENDENCIES:
 * - react-dom/client in the admin jsdom vitest environment
 * - LineSparkline and the shared plot clamp
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/admin exec vitest run
 *   src/components/charts/chartHoverMarker.test.tsx
 *
 * NOTES:
 * - Compact charts do not track the pointer, so this file does not select a
 *   point on an axis-less chart.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { LineSparkline } from '../charts'
import { clampPlotTopPercent } from './ChartSeriesSummary'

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
  let host: HTMLDivElement | undefined
  let root: Root | undefined

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    host?.remove()
    host = undefined
    root = undefined
  })

  async function renderChart(node: ReactNode) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(node)
    })
  }

  it('uses the point Y on an axis chart when the pointer selects that point', async () => {
    await renderChart(
      <LineSparkline
        values={[0, 40, 80]}
        timestamps={['2026-11-01', '2026-11-02', '2026-12-09']}
        height={64}
        showAxes
        valueFormat="count"
        ariaLabel="Events per day"
      />,
    )
    const plot = host?.querySelector('[role="img"]') as HTMLElement | null
    expect(plot).toBeTruthy()
    expect(host?.innerHTML).not.toContain('h-2 w-2')
    const rect = {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 300,
      bottom: 64,
      width: 300,
      height: 64,
      toJSON() { return {} },
    } as DOMRect
    plot!.getBoundingClientRect = () => rect
    await act(async () => {
      plot!.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true,
        cancelable: true,
        clientX: 150,
        clientY: 20,
      }))
    })

    const html = host?.innerHTML ?? ''
    const y = strokePointY(html, 1)
    const dot = topForClass(html, 'h-2 w-2')
    const tip = topForClass(html, 'z-30')
    expect(dot).toBeCloseTo(y, 1)
    expect(tip).toBeCloseTo(clampPlotTopPercent(y - 8), 1)
    expect(Math.abs(dot - tip)).toBeGreaterThan(1)
  })
})
