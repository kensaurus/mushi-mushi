/**
 * FILE: apps/admin/src/components/charts/chartPlotAxisAlignment.test.tsx
 * PURPOSE: A labeled mark sits on the axis gridline of its value.
 *
 * OVERVIEW:
 * - Funnels, user activity and the queue throughput chart share LineSparkline,
 *   BarSparkline and ChartFrame
 * - Zero is the baseline, a middle value is that fraction up, the top tick is the top
 * - A Playwright Chromium pass measures the rendered grid, tick labels and marks
 *   with the admin console's compiled Tailwind stylesheet, including a sparse
 *   bar label in a column narrower than the bar cap and a baseline under a
 *   mid-plot tick
 *
 * DEPENDENCIES:
 * - react-dom/server renderToStaticMarkup
 * - Playwright, when the browser check is requested
 * - Vite and @tailwindcss/vite for the shipped admin stylesheet
 *
 * USAGE:
 * - pnpm --filter @mushi-mushi/admin exec vitest run
 *   src/components/charts/chartPlotAxisAlignment.test.tsx
 * - pnpm check:chart-axis sets MUSHI_ADMIN_BROWSER_TESTS=1 and runs this file.
 *   MUSHI_ADMIN_BROWSER_CHANNEL=chrome (or msedge) uses that installed browser.
 *   The page-layout command does not run this file.
 *
 * NOTES:
 * - Static checks always run. The rendered check runs only when
 *   MUSHI_ADMIN_BROWSER_TESTS=1, and then a browser that cannot launch fails
 *   the file with a setup message.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BarSparkline, LineSparkline } from '../charts'
import { idleZeroMarkerClass, singleTickTops } from './chartPlotScale'
import { ChartFrame } from './ChartFrame'
import { ChartHoverPopover, seriesYPercent } from './ChartSeriesInteraction'
import { clampPlotTopPercent } from './ChartSeriesSummary'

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

/** The slot the marks are drawn in. A missing slot fails the check. */
function plotSlotClass(html: string): string {
  const m = html.match(/<div class="([^"]*)"><div\b[^>]*\brole="img"/)
  expect(m, 'plot slot').not.toBeNull()
  return m![1]!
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
    expect(html).toContain('overflow-visible')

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
  it('aligns a users line of 1 on a 0–25 axis with that value’s tick', () => {
    const values = [1, 20]
    const html = renderToStaticMarkup(
      <LineSparkline
        values={values}
        timestamps={['2026-11-01', '2026-12-09']}
        height={64}
        showAxes
        showRangeSummary
        valueFormat="count"
        yAxisCaption="Users"
        ariaLabel="Users"
      />,
    )
    const ticks = yTickValues(html)
    expect(ticks[0]).toBe(25)
    expect(ticks[ticks.length - 1]).toBe(0)
    const ys = polylineYs(html)
    expect(ys[0]).toBeCloseTo(axisYPercent(1, ticks), 1)
    const low = valueLabelTops(html).get('1')
    expect(low).toBeDefined()
    expect(low).toBeCloseTo(ys[0]!, 1)
    expect(low).toBeCloseTo(axisYPercent(1, ticks), 1)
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
    // The zero column draws a 1px baseline mark. A missing mark fails this.
    expect(html).toContain('h-px')

    const frame = 80
    expect(barHeights(html)).toEqual(
      values.filter((v) => v > 0).map((v) => Math.round((v / top) * frame)),
    )

    const peak = Math.max(...values)
    const peakHeight = Math.round((peak / top) * frame)
    const label = [...html.matchAll(/<span[^>]*style="([^"]*)"[^>]*>([^<]*)<\/span>/g)].find(
      (m) => m[2]!.trim() === String(peak),
    )
    expect(label?.[1]).toMatch(new RegExp(`bottom:\\s*${peakHeight + 2}px`))
    expect(label?.[1]).toMatch(/left:\s*50%/)
    expect(label?.[1]).not.toMatch(/left:\s*\d+px/)
    expect(label?.[1]).toMatch(/transform:\s*translateX\(-50%\)/)
    expect(html).toContain('data-bar-slot')
    expect(html).toContain('data-bar-max-width="40"')
  })
})

describe('axis-less bars keep their old size and label', () => {
  it('draws a 1px idle zero when the axis baseline is on, and keeps the 4px class for a compact chart', () => {
    expect(idleZeroMarkerClass(false)).toBe('h-1')
    expect(idleZeroMarkerClass(true)).toBe('h-px')
    const axis = renderToStaticMarkup(
      <BarSparkline values={[0, 4, 8]} height={80} showAxes ariaLabel="Activity" />,
    )
    expect(axis).toContain('h-px rounded-full bg-fg-faint/30')
    expect(axis).not.toContain('h-1 rounded-full bg-fg-faint/30')
    const compact = renderToStaticMarkup(
      <BarSparkline values={[0, 4, 8]} height={28} ariaLabel="Activity" />,
    )
    expect(compact).not.toContain('h-px rounded-full')
    expect(compact).not.toContain('h-1 rounded-full')
  })

  it('keeps a 4px floor on a small bar and the label above the column', () => {
    const html = renderToStaticMarkup(
      <BarSparkline values={[0, 1, 80]} height={28} showPeakLabel ariaLabel="Activity" />,
    )
    expect(html).not.toContain('text-right')
    expect(html).toMatch(/height:\s*4px/)
    expect(html).toMatch(/min-height:\s*4px/)
    expect(html).not.toContain('h-px')
    expect(html).toContain('bottom-full')
    expect(html).toContain('mb-1')
    expect(html).toContain('-translate-x-1/2')
    expect(html).not.toContain('translate(')
  })

  it('a sparse compact chart keeps its label over the whole column, and caps only the bar', () => {
    const slot = (axes: boolean) => {
      const html = renderToStaticMarkup(<BarSparkline values={[0, 1, 80]} height={80} showAxes={axes} showPeakLabel ariaLabel="Activity" />)
      const host = document.createElement('div')
      host.innerHTML = html
      return [...host.querySelectorAll<HTMLElement>('[data-bar-slot]')].at(-1)!
    }
    expect(slot(false).style.width).toBe('')
    expect((slot(false).lastElementChild as HTMLElement).style.width).toMatch(/px$/)
    expect(slot(true).style.width).toMatch(/px$/)
  })

  it('keeps a 1px bar when the axis is shown so the top meets the gridline', () => {
    const html = renderToStaticMarkup(
      <BarSparkline values={[0, 1, 80]} height={80} showAxes showPeakLabel ariaLabel="Activity" />,
    )
    expect(html).toContain('h-px')
    expect(html).toMatch(/height:\s*1px/)
    expect(html).not.toMatch(/min-height:\s*4px/)
    expect(html).toContain('translateX(-50%)')
    expect(html).not.toContain('translate(-50%, 50%)')
  })
})

describe('axis-less line labels keep their inset placement', () => {
  it('keeps the previous above-point placement and clipped SVG on a short tile', () => {
    const html = renderToStaticMarkup(
      <LineSparkline values={[1, 80, 2]} height={18} showRangeSummary ariaLabel="Activity" />,
    )
    expect(html).toContain('transform:translate(-50%, -100%)')
    expect(html).not.toContain('overflow-visible')
    expect(html).toMatch(/top:\s*14%/)
  })
})

/** top:% on tags whose class contains needle. A missing style is not a top. */
function topsFor(html: string, classNeedle: string): number[] {
  const tops: number[] = []
  for (const m of html.matchAll(/<[^>]+>/g)) {
    const tag = m[0]
    if (!tag.includes(classNeedle)) continue
    const top = tag.match(/top:\s*([\d.]+)%/)
    if (top) tops.push(Number(top[1]))
  }
  return tops
}

describe('a lone tick', () => {
  it('draws the empty tick list, the fallback 0, on the baseline', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={[]}>
        <div />
      </ChartFrame>,
    )
    expect(html).toContain('>0<')
    const tops = [...html.matchAll(/top:\s*([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(tops.length).toBeGreaterThan(0)
    expect(tops.every((top) => top === 100)).toBe(true)
    expect(html).not.toContain('data-plot-baseline')
    expect(topsFor(html, 'h-px')).toEqual([100])
  })

  it('keeps an explicit lone tick on the line of its plotted value', () => {
    const value = 4
    const y = seriesYPercent(value, 0, value, 0)
    expect(y).toBe(0)
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={[String(value)]}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <polyline points={`50,${y}`} fill="none" stroke="currentColor" />
        </svg>
      </ChartFrame>,
    )
    expect(html).toContain('>4<')
    expect(topsFor(html, 'text-right')).toEqual([y])
    expect(topsFor(html, 'h-px')).toEqual([y, 100])
    expect(html).toContain('data-plot-baseline')
    expect(polylineYs(html)[0]).toBeCloseTo(y, 5)
  })

  it('places an explicit lone tick at the caller scale position of a plotted value', () => {
    const y = seriesYPercent(4, 0, 8, 0)
    expect(y).toBe(50)
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['4']} yTickTops={[y]}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <polyline points={`12,${y}`} fill="none" stroke="currentColor" />
        </svg>
      </ChartFrame>,
    )
    expect(topsFor(html, 'text-right')).toEqual([y])
    expect(topsFor(html, 'h-px')).toEqual([y, 100])
    expect(html).toContain('data-plot-baseline')
    expect(polylineYs(html)[0]).toBeCloseTo(y, 5)
  })

  it('does not draw a second baseline when the lone tick already sits at the bottom', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['0']} yTickTops={[100]}>
        <div />
      </ChartFrame>,
    )
    expect(topsFor(html, 'text-right')).toEqual([100])
    expect(topsFor(html, 'h-px')).toEqual([100])
    expect(html).not.toContain('data-plot-baseline')
  })

  it('gives a chart with one tick that tick’s scale position and leaves several ticks alone', () => {
    expect(singleTickTops([4], 0, 4)).toEqual([seriesYPercent(4, 0, 4, 0)])
    expect(singleTickTops([4], 0, 8)).toEqual([50])
    expect(singleTickTops([0], 0, 0)).toEqual([seriesYPercent(0, 0, 0, 0)])
    expect(singleTickTops([8, 4, 0], 0, 8)).toBeUndefined()
    expect(singleTickTops([], 0, 1)).toBeUndefined()
  })

  it('spreads several ticks from the top to the baseline', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['8', '4', '0']}>
        <div />
      </ChartFrame>,
    )
    const tops = [...html.matchAll(/top:\s*([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(tops).toEqual([0, 50, 100, 0, 50, 100])
    expect(html).not.toContain('data-plot-baseline')
  })

  it('keeps an in-flow copy of the widest tick to size the gutter', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['1,000,000', '500,000', '0']}>
        <div />
      </ChartFrame>,
    )
    expect(html).toMatch(/invisible[^"]*"[^>]*>1,000,000<\/span>/)
  })
})

describe('hover tooltip clamp', () => {
  it('keeps the 14–88 inset for callers that use the defaults', () => {
    expect(clampPlotTopPercent(0)).toBe(14)
    expect(clampPlotTopPercent(100)).toBe(88)
    expect(clampPlotTopPercent(40)).toBe(40)
    const html = renderToStaticMarkup(
      <ChartHoverPopover
        dayLabel="Dec 9"
        valueLabel="0"
        visible
        style={{ top: '0%', left: '4%' }}
      />,
    )
    expect(html).toMatch(/top:\s*14%/)
  })
})

interface Box {
  top: number
  bottom: number
  left: number
  right: number
  height: number
  width: number
  cy: number
}

interface TickBox extends Box {
  text: string
}

interface MarkBox {
  bar: Box | null
  label: Box | null
  slot: Box | null
}

interface LayoutReport {
  line: {
    paddingTop: string
    paddingBottom: string
    ticks: TickBox[]
    grids: Box[]
    points: Array<{ x: number; y: number }>
    circles: Array<{ x: number; y: number }>
  }
  bar: {
    paddingTop: string
    paddingBottom: string
    ticks: TickBox[]
    grids: Box[]
    columns: MarkBox[]
  }
  narrowBar: {
    ticks: TickBox[]
    columns: MarkBox[]
  }
  tightBar: {
    max: number
    columns: MarkBox[]
  }
  lone: {
    frameTop: number
    frameBottom: number
    lines: Box[]
    baselineCy: number | null
    tickCy: number | null
  }
  wideAxis: {
    gutter: Box
    widestTick: Box
  }
  users: {
    ticks: TickBox[]
    points: Array<{ x: number; y: number }>
    labels: Array<TickBox>
  }
  empty: {
    frameTop: number
    frameBottom: number
    grid: Box | null
    tickText: string | null
    tickCy: number | null
  }
}

function chartBrowserLaunch(env: {
  MUSHI_ADMIN_BROWSER_TESTS?: string
  MUSHI_ADMIN_BROWSER_CHANNEL?: string
}): { requested: boolean; channel?: string } {
  const channel = env.MUSHI_ADMIN_BROWSER_CHANNEL?.trim()
  return {
    requested: env.MUSHI_ADMIN_BROWSER_TESTS === '1',
    channel: channel ? channel : undefined,
  }
}

/** Shown when a requested browser cannot launch. The suite does not skip. */
function chartBrowserSetupMessage(channel: string | undefined): string {
  if (channel) {
    return `Chart alignment browser check could not launch the "${channel}" browser. Install that browser, or unset MUSHI_ADMIN_BROWSER_CHANNEL and run \`pnpm exec playwright install chromium\`.`
  }
  return 'Chart alignment browser check could not launch Playwright\'s Chromium. Run `pnpm exec playwright install chromium`, or set MUSHI_ADMIN_BROWSER_CHANNEL to chrome or msedge.'
}

const browserLaunch = chartBrowserLaunch({
  MUSHI_ADMIN_BROWSER_TESTS: process.env.MUSHI_ADMIN_BROWSER_TESTS,
  MUSHI_ADMIN_BROWSER_CHANNEL: process.env.MUSHI_ADMIN_BROWSER_CHANNEL,
})

async function compileAdminCss(): Promise<string> {
  const { createServer } = await import('vite')
  const { default: tailwindcss } = await import('@tailwindcss/vite')
  const { resolve } = await import('node:path')
  const server = await createServer({
    configFile: false,
    root: resolve(__dirname, '../../..'),
    plugins: [tailwindcss()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const mod = (await server.ssrLoadModule('/src/index.css?inline')) as { default: string }
    return mod.default
  } finally {
    await server.close()
  }
}

const MEASURE_SCRIPT = `
function box(el) {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width, cy: (r.top + r.bottom) / 2 }
}
function ticksOf(root) {
  return [...root.querySelectorAll('span')].filter((el) => String(el.className).includes('text-right')).map((el) => ({ text: el.textContent.trim(), ...box(el) }))
}
function gridsOf(root) {
  const overlay = root.querySelector('[class~="inset-0"]')
  if (!overlay) return []
  return [...overlay.children].map((el) => box(el))
}
function slotOf(plot) {
  const slot = plot ? plot.parentElement : null
  const style = slot ? getComputedStyle(slot) : null
  return {
    paddingTop: style ? style.paddingTop : '',
    paddingBottom: style ? style.paddingBottom : '',
  }
}
function pointsOf(plot) {
  const svg = plot.querySelector('svg')
  const poly = [...plot.querySelectorAll('polyline')].find((node) => {
    const stroke = node.getAttribute('stroke')
    return stroke && stroke !== 'none'
  })
  const ctm = svg && svg.getScreenCTM()
  if (!poly || !ctm) return []
  return [...poly.points].map((p) => {
    const pt = svg.createSVGPoint()
    pt.x = p.x
    pt.y = p.y
    const s = pt.matrixTransform(ctm)
    return { x: s.x, y: s.y }
  })
}
function circlesOf(plot) {
  const svg = plot.querySelector('svg')
  const ctm = svg && svg.getScreenCTM()
  if (!svg || !ctm) return []
  return [...plot.querySelectorAll('circle')].map((node) => {
    const pt = svg.createSVGPoint()
    pt.x = node.cx.baseVal.value
    pt.y = node.cy.baseVal.value
    const s = pt.matrixTransform(ctm)
    return { x: s.x, y: s.y }
  })
}
function columnsOf(plot) {
  return [...plot.children].filter((el) => String(el.className).includes('flex-col')).map((col) => {
    const slot = col.querySelector('[data-bar-slot]')
    const scope = slot || col
    const bar = [...scope.querySelectorAll('div')].find((el) => {
      const name = String(el.className)
      return name.includes('rounded-t-sm') || name.includes('rounded-full')
    })
    const label = [...scope.querySelectorAll('span')].find((el) => String(el.className).includes('tabular-nums'))
    return {
      bar: bar ? box(bar) : null,
      label: label ? box(label) : null,
      slot: slot ? box(slot) : null,
    }
  })
}
function valueLabelsOf(plot) {
  return [...plot.querySelectorAll('span')].filter((el) => {
    const name = String(el.className)
    return name.includes('font-semibold') && name.includes('bg-surface')
  }).map((el) => ({ text: el.textContent.trim(), ...box(el) }))
}
function chart(id) {
  const root = document.getElementById(id)
  const plot = root.querySelector('[role="img"]')
  return {
    ...slotOf(plot),
    ticks: ticksOf(root),
    grids: gridsOf(root),
    points: plot ? pointsOf(plot) : [],
    circles: plot ? circlesOf(plot) : [],
    columns: plot ? columnsOf(plot) : [],
    labels: plot ? valueLabelsOf(plot) : [],
    plot: plot ? box(plot) : null,
  }
}
function wideAxis() {
  const root = document.getElementById('wide-axis')
  const row = root.querySelector('[class~="gap-2"]')
  const gutter = row.firstElementChild
  const ticks = ticksOf(root)
  const widestTick = ticks.reduce((widest, tick) => tick.width > widest.width ? tick : widest)
  return { gutter: box(gutter), widestTick }
}
function emptyFrame() {
  const root = document.getElementById('empty')
  const grid = root.querySelector('[class~="h-px"]')
  const frame = grid ? grid.parentElement.parentElement : null
  const frameBox = frame ? box(frame) : null
  const tick = ticksOf(root)[0]
  return {
    frameTop: frameBox ? frameBox.top : 0,
    frameBottom: frameBox ? frameBox.bottom : 0,
    grid: grid ? box(grid) : null,
    tickText: tick ? tick.text : null,
    tickCy: tick ? tick.cy : null,
  }
}
function tightBar() {
  const root = document.getElementById('tight-bar')
  const plot = root.querySelector('[role="img"]')
  return {
    max: plot ? Number(plot.getAttribute('data-bar-max-width')) : 0,
    columns: plot ? columnsOf(plot) : [],
  }
}
function loneFrame() {
  const root = document.getElementById('lone')
  const frame = root.querySelector('[class~="rounded-sm"]')
  const frameBox = frame ? box(frame) : null
  const baseline = root.querySelector('[data-plot-baseline]')
  const tick = ticksOf(root)[0]
  return {
    frameTop: frameBox ? frameBox.top : 0,
    frameBottom: frameBox ? frameBox.bottom : 0,
    lines: [...root.querySelectorAll('[class~="h-px"]')].map((el) => box(el)),
    baselineCy: baseline ? box(baseline).cy : null,
    tickCy: tick ? tick.cy : null,
  }
}
const line = chart('line')
const bar = chart('bar')
const narrowBar = chart('narrow-bar')
const users = chart('users')
document.getElementById('layout').textContent = JSON.stringify({
  line: { paddingTop: line.paddingTop, paddingBottom: line.paddingBottom, ticks: line.ticks, grids: line.grids, points: line.points, circles: line.circles },
  bar: { paddingTop: bar.paddingTop, paddingBottom: bar.paddingBottom, ticks: bar.ticks, grids: bar.grids, columns: bar.columns },
  narrowBar: { ticks: narrowBar.ticks, columns: narrowBar.columns },
  tightBar: tightBar(),
  wideAxis: wideAxis(),
  users: { ticks: users.ticks, points: users.points, labels: users.labels },
  lone: loneFrame(),
  empty: emptyFrame(),
})
`

function renderLayoutFixture(): string {
  const line = renderToStaticMarkup(
    <LineSparkline
      values={[0, 40, 80]}
      timestamps={['2026-11-01', '2026-11-02', '2026-12-01']}
      height={64}
      showAxes
      showPeakLabel
      valueFormat="count"
      ariaLabel="Events per day"
    />,
  )
  const bar = renderToStaticMarkup(
    <BarSparkline
      values={[0, 30, 50]}
      xLabels={['2026-11-01', '2026-11-02', '2026-12-01']}
      height={80}
      showAxes
      showPeakLabel
      valueFormat="count"
      ariaLabel="Daily throughput"
    />,
  )
  const narrowBar = renderToStaticMarkup(
    <BarSparkline
      values={[0, 1, 6]}
      xLabels={['2026-11-01', '2026-11-02', '2026-12-01']}
      height={80}
      showAxes
      showPeakLabel
      valueFormat="count"
      ariaLabel="Users"
    />,
  )
  const users = renderToStaticMarkup(
    <LineSparkline
      values={[1, 20]}
      timestamps={['2026-11-01', '2026-12-09']}
      height={64}
      showAxes
      showRangeSummary
      valueFormat="count"
      yAxisCaption="Users"
      ariaLabel="Users"
    />,
  )
  const wideAxis = renderToStaticMarkup(
    <ChartFrame height={80} yTickLabels={['1,000,000', '500,000', '0']}>
      <div />
    </ChartFrame>,
  )
  const empty = renderToStaticMarkup(
    <ChartFrame height={80} yTickLabels={[]}>
      <div />
    </ChartFrame>,
  )
  const tightBar = renderToStaticMarkup(
    <BarSparkline
      values={[2, 4, 6, 8, 3, 5, 7, 1]}
      xLabels={['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08']}
      height={80}
      showAxes
      showBarLabels
      valueFormat="count"
      ariaLabel="Tight bars"
    />,
  )
  const lone = renderToStaticMarkup(
    <ChartFrame height={80} yTickLabels={['4']} yTickTops={[50]}>
      <div />
    </ChartFrame>,
  )
  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>__ADMIN_CSS__</style></head>
<body>
<section id="line" style="width:480px">${line}</section>
<section id="bar" style="width:480px">${bar}</section>
<section id="narrow-bar" style="width:180px">${narrowBar}</section>
<section id="tight-bar" style="width:160px">${tightBar}</section>
<section id="users" style="width:480px">${users}</section>
<section id="wide-axis" style="width:320px">${wideAxis}</section>
<section id="lone" style="width:320px">${lone}</section>
<section id="empty" style="width:320px">${empty}</section>
<pre id="layout"></pre>
<script>
try {
${MEASURE_SCRIPT}
} catch (err) {
  document.getElementById('layout').textContent = JSON.stringify({ error: String(err && err.stack || err) })
}
</script>
</body>
</html>`
}

/** Y of a value from the tick labels Chrome actually drew, top to bottom. */
function renderedAxisY(value: number, ticks: TickBox[]): number {
  const parsed = ticks
    .map((tick) => ({ value: Number(tick.text), cy: tick.cy }))
    .filter((tick) => Number.isFinite(tick.value))
    .sort((a, b) => a.value - b.value)
  expect(parsed.length).toBeGreaterThanOrEqual(3)
  const low = parsed[0]!
  const high = parsed[parsed.length - 1]!
  if (value <= low.value) return low.cy
  if (value >= high.value) return high.cy
  for (let i = 0; i < parsed.length - 1; i++) {
    const a = parsed[i]!
    const b = parsed[i + 1]!
    if (value < a.value || value > b.value) continue
    const span = b.value - a.value
    const t = span === 0 ? 0 : (value - a.value) / span
    return a.cy + t * (b.cy - a.cy)
  }
  throw new Error(`no tick span for ${value}`)
}

describe('chart browser launch', () => {
  it('stays off unless the browser check is requested', () => {
    expect(chartBrowserLaunch({})).toEqual({ requested: false, channel: undefined })
    expect(chartBrowserLaunch({ MUSHI_ADMIN_BROWSER_CHANNEL: 'chrome' })).toEqual({
      requested: false,
      channel: 'chrome',
    })
  })

  it('uses the configured browser channel when the check is requested', () => {
    expect(chartBrowserLaunch({
      MUSHI_ADMIN_BROWSER_TESTS: '1',
      MUSHI_ADMIN_BROWSER_CHANNEL: 'chrome',
    })).toEqual({ requested: true, channel: 'chrome' })
    expect(chartBrowserLaunch({
      MUSHI_ADMIN_BROWSER_TESTS: '1',
      MUSHI_ADMIN_BROWSER_CHANNEL: '  ',
    })).toEqual({ requested: true, channel: undefined })
  })

  it('names the setup when the requested browser cannot launch', () => {
    expect(chartBrowserSetupMessage(undefined)).toContain('pnpm exec playwright install chromium')
    expect(chartBrowserSetupMessage('chrome')).toContain('"chrome"')
    expect(chartBrowserSetupMessage('msedge')).toContain('"msedge"')
  })
})

describe.skipIf(!browserLaunch.requested)('rendered axis alignment with compiled admin styles', () => {
  let browser: Browser | undefined
  let layout: LayoutReport

  beforeAll(async () => {
    const { chromium } = await import('playwright')
    try {
      browser = await chromium.launch(browserLaunch.channel ? { channel: browserLaunch.channel } : {})
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      throw new Error(`${chartBrowserSetupMessage(browserLaunch.channel)} ${detail}`)
    }
    if (!browser) throw new Error(chartBrowserSetupMessage(browserLaunch.channel))
    const css = await compileAdminCss()
    const page = await browser.newPage({ viewport: { width: 800, height: 900 } })
    try {
      await page.setContent(renderLayoutFixture().replace('__ADMIN_CSS__', css))
      layout = await page.evaluate(() => {
        const raw = document.getElementById('layout')?.textContent
        if (!raw) throw new Error('Chart fixture did not report layout')
        const parsed = JSON.parse(raw) as LayoutReport & { error?: string }
        if (parsed.error) throw new Error(parsed.error)
        return parsed
      })
    } finally {
      await page.close()
    }
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  // mushi-report: eac8064d-f77b-40f6-879a-e741901edf1f
  it('lines up marks with gridlines at zero, a middle value and the maximum', () => {
    for (const chart of [layout.line, layout.bar]) {
      expect(chart.paddingTop).toBe('0px')
      expect(chart.paddingBottom).toBe('0px')
      expect(chart.ticks.map((tick) => tick.text)).toContain('0')
      expect(chart.ticks.length).toBeGreaterThanOrEqual(3)
      expect(chart.grids).toHaveLength(chart.ticks.length)
      chart.grids.forEach((grid, i) => {
        expect(Math.abs(grid.cy - chart.ticks[i]!.cy)).toBeLessThan(1.5)
      })
    }

    const lineValues = [0, 40, 80]
    expect(layout.line.points).toHaveLength(lineValues.length)
    lineValues.forEach((value, i) => {
      const y = renderedAxisY(value, layout.line.ticks)
      expect(Math.abs(layout.line.points[i]!.y - y)).toBeLessThan(1.5)
    })
    const zeroY = renderedAxisY(0, layout.line.ticks)
    expect(layout.line.circles.some((circle) => Math.abs(circle.y - zeroY) < 1.5)).toBe(true)

    const barValues = [0, 30, 50]
    expect(layout.bar.columns).toHaveLength(barValues.length)
    const zero = layout.bar.columns[0]!
    expect(zero.bar).not.toBeNull()
    expect(zero.bar!.height).toBeGreaterThanOrEqual(0.75)
    expect(zero.bar!.height).toBeLessThanOrEqual(1.25)
    expect(Math.abs(zero.bar!.bottom - renderedAxisY(0, layout.bar.ticks))).toBeLessThan(1.5)
    for (const value of [30, 50]) {
      const column = layout.bar.columns[barValues.indexOf(value)]!
      expect(column.bar).not.toBeNull()
      expect(Math.abs(column.bar!.top - renderedAxisY(value, layout.bar.ticks))).toBeLessThan(1.5)
    }
    const peak = layout.bar.columns[2]!
    expect(peak.label).not.toBeNull()
    expect(peak.bar!.top - peak.label!.bottom).toBeGreaterThanOrEqual(1.5)
    expect(peak.bar!.top - peak.label!.bottom).toBeLessThanOrEqual(2.5)
    expect(peak.label!.left).toBeLessThan(peak.bar!.right)
    expect(peak.label!.right).toBeGreaterThan(peak.bar!.left)
  })

  it('aligns a users line of 1 on a 0–25 axis with its tick and label', () => {
    expect(layout.users.ticks.map((tick) => tick.text)).toEqual(['25', '20', '15', '10', '5', '0'])
    expect(layout.users.points.length).toBeGreaterThanOrEqual(1)
    const y = renderedAxisY(1, layout.users.ticks)
    expect(Math.abs(layout.users.points[0]!.y - y)).toBeLessThan(1.5)
    const label = layout.users.labels.find((item) => item.text === '1')
    expect(label).toBeDefined()
    expect(Math.abs(label!.cy - y)).toBeLessThan(1.5)
  })

  it('aligns a low nonzero count in a narrow users chart', () => {
    const values = [0, 1, 6]
    expect(layout.narrowBar.columns).toHaveLength(values.length)
    values.forEach((value, index) => {
      const mark = layout.narrowBar.columns[index]!.bar
      expect(mark).not.toBeNull()
      const expectedY = renderedAxisY(value, layout.narrowBar.ticks)
      const actualY = value === 0 ? mark!.bottom : mark!.top
      expect(Math.abs(actualY - expectedY)).toBeLessThan(1.5)
    })
  })

  it('sizes the Y-axis gutter for its widest tick', () => {
    expect(layout.wideAxis.gutter.width).toBeGreaterThanOrEqual(layout.wideAxis.widestTick.width)
  })

  it('centers a sparse bar label on the bar when the column is narrower than the cap', () => {
    expect(layout.tightBar.max).toBe(40)
    const labeled = layout.tightBar.columns.filter((column) => column.label && column.bar && column.slot)
    expect(labeled.length).toBeGreaterThan(0)
    for (const column of labeled) {
      expect(column.slot!.width).toBeLessThan(layout.tightBar.max)
      expect(column.bar!.width).toBeLessThan(layout.tightBar.max)
      const barCenter = (column.bar!.left + column.bar!.right) / 2
      const labelCenter = (column.label!.left + column.label!.right) / 2
      expect(Math.abs(labelCenter - barCenter)).toBeLessThan(1.5)
    }
  })

  it('draws the tick line and a bottom baseline when the lone tick is mid-plot', () => {
    expect(layout.lone.lines.length).toBeGreaterThanOrEqual(2)
    const mid = (layout.lone.frameTop + layout.lone.frameBottom) / 2
    expect(layout.lone.tickCy).not.toBeNull()
    expect(Math.abs(layout.lone.tickCy! - mid)).toBeLessThan(1.5)
    expect(layout.lone.lines.some((line) => Math.abs(line.cy - mid) < 1.5)).toBe(true)
    expect(layout.lone.baselineCy).not.toBeNull()
    expect(Math.abs(layout.lone.baselineCy! - layout.lone.frameBottom)).toBeLessThan(1.5)
    expect(layout.lone.lines.some((line) => Math.abs(line.cy - layout.lone.frameBottom) < 1.5)).toBe(true)
  })

  it('seats the empty-list zero and its gridline on the baseline', () => {
    expect(layout.empty.tickText).toBe('0')
    expect(layout.empty.grid).not.toBeNull()
    expect(Math.abs(layout.empty.grid!.cy - layout.empty.frameBottom)).toBeLessThan(1.5)
    expect(layout.empty.tickCy).not.toBeNull()
    expect(Math.abs(layout.empty.tickCy! - layout.empty.frameBottom)).toBeLessThan(1.5)
  })
})
