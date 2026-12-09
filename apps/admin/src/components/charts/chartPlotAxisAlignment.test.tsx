/**
 * FILE: apps/admin/src/components/charts/chartPlotAxisAlignment.test.tsx
 * PURPOSE: A labeled mark sits on the axis gridline of its value.
 *
 * OVERVIEW:
 * - Funnels, user activity and the queue throughput chart share LineSparkline,
 *   BarSparkline and ChartFrame
 * - Zero is the baseline, a middle value is that fraction up, the top tick is the top
 * - A headless Chrome pass measures the rendered grid, tick labels and marks
 *
 * DEPENDENCIES:
 * - react-dom/server renderToStaticMarkup
 * - The system Chrome binary (not the debugging-port wrapper)
 *
 * USAGE:
 * - vitest src/components/charts/chartPlotAxisAlignment.test.tsx
 *
 * NOTES:
 * - The Chrome pass compares boxes. The static checks lock classes that
 *   geometry cannot see, such as the axis-less 4px floor.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BarSparkline, LineSparkline } from '../charts'
import { ChartFrame } from './ChartFrame'
import { ChartHoverPopover } from './ChartSeriesInteraction'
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
    // The zero column draws a 1px baseline mark. A missing mark fails this.
    expect(html).toContain('h-px')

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

describe('axis-less bars keep their old size and label', () => {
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

  it('keeps a 1px bar when the axis is shown so the top meets the gridline', () => {
    const html = renderToStaticMarkup(
      <BarSparkline values={[0, 1, 80]} height={80} showAxes showPeakLabel ariaLabel="Activity" />,
    )
    expect(html).toContain('h-px')
    expect(html).toMatch(/height:\s*1px/)
    expect(html).not.toMatch(/min-height:\s*4px/)
    expect(html).toContain('translate(-50%, calc(-100% - 2px))')
    expect(html).not.toContain('translate(-50%, 50%)')
  })
})

describe('a lone tick stays on the baseline', () => {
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
  })

  it('draws one explicit tick on the baseline', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['4']}>
        <div />
      </ChartFrame>,
    )
    const tops = [...html.matchAll(/top:\s*([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(tops).toEqual([100, 100])
  })

  it('spreads several ticks from the top to the baseline', () => {
    const html = renderToStaticMarkup(
      <ChartFrame height={80} yTickLabels={['8', '4', '0']}>
        <div />
      </ChartFrame>,
    )
    const tops = [...html.matchAll(/top:\s*([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(tops).toEqual([0, 50, 100, 0, 50, 100])
  })
})

describe('hover tooltip clamp', () => {
  it('keeps the 14–88 inset for callers that use the defaults', () => {
    expect(clampPlotTopPercent(0)).toBe(14)
    expect(clampPlotTopPercent(100)).toBe(88)
    expect(clampPlotTopPercent(40)).toBe(40)
    const html = renderToStaticMarkup(
      <ChartHoverPopover dayLabel="Dec 9" valueLabel="0" visible style={{ top: '0%', left: '4%' }} />,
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
}

interface LayoutReport {
  error?: string
  line: {
    slotFound: boolean
    paddingTop: string
    paddingBottom: string
    ticks: TickBox[]
    grids: Box[]
    points: Array<{ x: number; y: number }>
    circles: Array<{ x: number; y: number }>
  }
  bar: {
    slotFound: boolean
    paddingTop: string
    paddingBottom: string
    ticks: TickBox[]
    grids: Box[]
    columns: MarkBox[]
  }
  bare: {
    plot: Box
    columns: MarkBox[]
  }
  empty: {
    frameTop: number
    frameBottom: number
    grid: Box | null
    tickText: string | null
    tickCy: number | null
  }
}

/** Utilities the chart marks actually use. Inline styles still win. */
const LAYOUT_CSS = [
  ['relative', 'position:relative'],
  ['absolute', 'position:absolute'],
  ['inset-0', 'top:0;right:0;bottom:0;left:0'],
  ['inset-x-0', 'left:0;right:0'],
  ['h-full', 'height:100%'],
  ['w-full', 'width:100%'],
  ['h-px', 'height:1px'],
  ['h-1', 'height:0.25rem'],
  ['flex', 'display:flex'],
  ['flex-col', 'flex-direction:column'],
  ['flex-1', 'flex:1 1 0%'],
  ['shrink-0', 'flex-shrink:0'],
  ['items-end', 'align-items:flex-end'],
  ['items-start', 'align-items:flex-start'],
  ['justify-end', 'justify-content:flex-end'],
  ['grid', 'display:grid'],
  ['gap-px', 'gap:1px'],
  ['gap-1.5', 'gap:0.375rem'],
  ['gap-2', 'gap:0.5rem'],
  ['min-w-0', 'min-width:0'],
  ['min-w-[3px]', 'min-width:3px'],
  ['w-[6px]', 'width:6px'],
  ['max-w-[6px]', 'max-width:6px'],
  ['right-0', 'right:0'],
  ['left-1/2', 'left:50%'],
  ['bottom-full', 'bottom:100%'],
  ['-translate-y-1/2', 'transform:translateY(-50%)'],
  ['-translate-x-1/2', 'transform:translateX(-50%)'],
  ['leading-none', 'line-height:1'],
  ['mb-1', 'margin-bottom:0.25rem'],
  ['pr-1.5', 'padding-right:0.375rem'],
  ['px-1', 'padding-left:0.25rem;padding-right:0.25rem'],
  ['py-px', 'padding-top:1px;padding-bottom:1px'],
  ['overflow-visible', 'overflow:visible'],
]
  .map(([name, decls]) => `[class~="${name}"]{${decls}}`)
  .join('\n')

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
    slotFound: slot != null,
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
    const bar = [...col.children].reverse().find((el) => el.tagName === 'DIV')
    const label = [...col.children].find((el) => el.tagName === 'SPAN')
    return { bar: bar ? box(bar) : null, label: label ? box(label) : null }
  })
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
    plot: plot ? box(plot) : null,
  }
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
const line = chart('line')
const bar = chart('bar')
const bare = chart('bare')
document.getElementById('layout').textContent = JSON.stringify({
  line: { slotFound: line.slotFound, paddingTop: line.paddingTop, paddingBottom: line.paddingBottom, ticks: line.ticks, grids: line.grids, points: line.points, circles: line.circles },
  bar: { slotFound: bar.slotFound, paddingTop: bar.paddingTop, paddingBottom: bar.paddingBottom, ticks: bar.ticks, grids: bar.grids, columns: bar.columns },
  bare: { plot: bare.plot, columns: bare.columns },
  empty: emptyFrame(),
})
`

function chromeBinary(): string {
  const candidates = [
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  const found = candidates.find((path) => existsSync(path))
  if (!found) throw new Error('Chrome is not installed')
  return found
}

function measureLayout(): LayoutReport {
  const dir = mkdtempSync(join(tmpdir(), 'chart-layout-'))
  try {
    return measureLayoutIn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function measureLayoutIn(dir: string): LayoutReport {
  const file = join(dir, 'chart.html')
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
  const bare = renderToStaticMarkup(
    <BarSparkline values={[0, 1, 80]} height={28} showPeakLabel ariaLabel="Activity" />,
  )
  const empty = renderToStaticMarkup(
    <ChartFrame height={80} yTickLabels={[]}>
      <div />
    </ChartFrame>,
  )
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; }
  section { display: block; }
  ${LAYOUT_CSS}
</style>
</head>
<body>
<section id="line" style="width:480px">${line}</section>
<section id="bar" style="width:480px">${bar}</section>
<section id="bare" style="width:220px">${bare}</section>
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
  writeFileSync(file, html)
  const stdout = execFileSync(
    chromeBinary(),
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--disable-extensions',
      '--force-device-scale-factor=1',
      '--virtual-time-budget=1000',
      `--user-data-dir=${join(dir, 'profile')}`,
      '--dump-dom',
      pathToFileURL(file).href,
    ],
    { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const raw = stdout.match(/<pre id="layout">([\s\S]*?)<\/pre>/)?.[1]
  if (!raw) throw new Error('Chrome did not report layout')
  return JSON.parse(raw) as LayoutReport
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

describe('rendered axis alignment', () => {
  // mushi-report: eac8064d-f77b-40f6-879a-e741901edf1f
  it('lines up marks with the grid Chrome drew at zero, a middle value and the maximum', () => {
    const layout = measureLayout()
    expect(layout.error).toBeUndefined()

    for (const chart of [layout.line, layout.bar]) {
      expect(chart.slotFound).toBe(true)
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
    expect(zero.bar!.height).toBeLessThan(2.5)
    expect(Math.abs(zero.bar!.bottom - renderedAxisY(0, layout.bar.ticks))).toBeLessThan(1.5)
    for (const value of [30, 50]) {
      const column = layout.bar.columns[barValues.indexOf(value)]!
      expect(column.bar).not.toBeNull()
      expect(Math.abs(column.bar!.top - renderedAxisY(value, layout.bar.ticks))).toBeLessThan(1.5)
    }
    const peak = layout.bar.columns[2]!
    expect(peak.label).not.toBeNull()
    expect(peak.label!.bottom).toBeLessThanOrEqual(peak.bar!.top - 1)
    expect(peak.label!.left).toBeLessThan(peak.bar!.right)
    expect(peak.label!.right).toBeGreaterThan(peak.bar!.left)

    expect(layout.bare.columns[1]!.bar!.height).toBeGreaterThanOrEqual(3.5)
    expect(layout.bare.columns[0]!.bar!.height).toBeLessThan(1)
    const bareLabel = layout.bare.columns[2]!.label
    expect(bareLabel).not.toBeNull()
    expect(bareLabel!.bottom).toBeLessThanOrEqual(layout.bare.plot.top + 1)

    expect(layout.empty.tickText).toBe('0')
    expect(layout.empty.grid).not.toBeNull()
    expect(Math.abs(layout.empty.grid!.cy - layout.empty.frameBottom)).toBeLessThan(1.5)
    expect(layout.empty.tickCy).not.toBeNull()
    expect(Math.abs(layout.empty.tickCy! - layout.empty.frameBottom)).toBeLessThan(1.5)
  })
})
