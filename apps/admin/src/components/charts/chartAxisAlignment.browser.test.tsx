/**
 * Report eac8064d: on Funnels, Users and Queue a mark, its number and the y-axis disagreed (a 0
 * between two gridlines, a 50 at the 60 tick, bars standing above the 0 line). This measures the
 * drawn charts: every tick label and gridline shares one height, and zero, middle and largest
 * values sit where the axis says. jsdom has no layout, so only a real browser can tell.
 *
 * HOW: the charts are rendered to markup, loaded into headless Chromium with the console's own
 * compiled CSS, and measured, as in FixQualityPanel.phone.browser.test.tsx.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium). CI runs it in the "Check
 * console page layout" step of ci.yml:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/charts/chartAxisAlignment.browser.test.tsx
 */
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BarSparkline, Histogram, LineSparkline } from '../charts'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'
/** Half a pixel of rounding on each side. */
const PX = 1

const days = (n: number) => Array.from({ length: n }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`)
const FORTNIGHT = [0, 3, 12, 0, 25, 50, 8, 0, 0, 17, 30, 4, 1, 9]

/** Each has a zero, a middle value and the largest. Tick labels print these axes without rounding. */
const CHARTS: Array<[string, ReactElement]> = [
  ['events a day (Funnels)', <LineSparkline values={[120, 0, 408, 816, 300, 210, 90, 0]} timestamps={days(8)} height={64} showAxes showPeakLabel />],
  ['people a day (Users)', <LineSparkline values={[7, 0, 12, 22, 9, 1]} timestamps={days(6)} height={44} showAxes scaleToData showRangeSummary maxXTicks={2} />],
  ['a share', <LineSparkline values={[0, 0.25, 0.5, 0.125]} timestamps={days(4)} height={64} showAxes valueFormat="percent" />],
  ['jobs a day (Queue)', <BarSparkline values={FORTNIGHT} xLabels={days(14)} height={64} showAxes showPeakLabel yAxisCaption="Jobs" />],
  ['few bars', <BarSparkline values={[0, 20, 50]} xLabels={days(3)} height={80} showAxes showBarLabels showPeakLabel />],
  ['money', <BarSparkline values={[0, 0.5, 2, 1]} xLabels={days(4)} height={80} showAxes valueFormat="usd" />],
  ['scores (histogram)', <Histogram buckets={[0, 5, 14, 9]} labels={['a', 'b', 'c', 'd']} height={80} />],
  ['nothing yet, a line', <LineSparkline values={[0, 0, 0]} timestamps={days(3)} height={64} showAxes showPeakLabel />],
  ['nothing yet, bars', <BarSparkline values={[0, 0, 0]} xLabels={days(3)} height={64} showAxes />],
]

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

interface Mark { value: number; x: number; top: number; mid: number; bottom: number }

/** Reads one drawn chart: the axis, each mark's height, and each printed value. */
function measure(values: number[]) {
  const mid = (el: Element) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2 }
  const box = (el: Element, value: number) => {
    const r = el.getBoundingClientRect()
    return { value, x: (r.left + r.right) / 2, top: r.top, mid: (r.top + r.bottom) / 2, bottom: r.bottom }
  }
  const ticks = [...document.querySelectorAll('[data-y-tick]')].map((el) => ({
    value: Number((el.getAttribute('data-y-tick') ?? '').replace(/[$%]/g, '').replace(/k$/i, 'e3')),
    y: mid(el),
  }))
  const line = document.querySelector<SVGPolylineElement>('polyline[fill="none"]')
  const points = line
    ? [...line.points].map((p, i) => {
        const at = new DOMPoint(p.x, p.y).matrixTransform(line.getScreenCTM()!)
        return { value: values[i]!, x: at.x, top: at.y, mid: at.y, bottom: at.y }
      })
    : []
  // The drawing is stretched to the plot's width: a mark drawn as a shape is stretched with it.
  const dots = [...document.querySelectorAll('svg[preserveAspectRatio="none"] :is(circle, [data-point])')].map((el) => {
    const r = el.getBoundingClientRect()
    const look = getComputedStyle(el)
    return { width: r.width, height: r.height, round: el.tagName === 'circle' || (look.vectorEffect === 'non-scaling-stroke' && look.strokeLinecap === 'round') }
  })
  return {
    ticks,
    dots,
    gridlines: [...document.querySelectorAll('[data-y-gridline]')].map(mid),
    points,
    bars: [...document.querySelectorAll('[data-mark-value]')].map((el) => box(el, Number(el.getAttribute('data-mark-value')))),
    labels: [...document.querySelectorAll('[data-value-label]')].map((el) => ({
      ...box(el, Number(el.getAttribute('data-value-label'))),
      columnX: (() => { const r = el.parentElement!.getBoundingClientRect(); return (r.left + r.right) / 2 })(),
      columnTop: el.parentElement!.getBoundingClientRect().top,
    })),
  }
}

describe.skipIf(!enabled)('chart marks and the y-axis (real browser)', () => {
  let browser: Browser
  let css = ''

  beforeAll(async () => {
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)
  afterAll(async () => {
    await browser?.close()
  })

  async function draw(chart: ReactElement, width: number) {
    const props = chart.props as { values?: number[]; buckets?: number[] }
    const page = await browser.newPage({ viewport: { width: width + 40, height: 400 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0;padding:20px"><div style="width:${width}px">${renderToStaticMarkup(chart)}</div></body></html>`,
      )
      return await page.evaluate(measure, props.values ?? props.buckets ?? [])
    } finally {
      await page.close()
    }
  }

  for (const width of [180, 640]) {
    it.each(CHARTS)(`%s, ${width} px wide: every value reads as itself`, async (_name, chart) => {
      const m = await draw(chart, width)
      const percent = (chart.props as { valueFormat?: string }).valueFormat === 'percent' ? 100 : 1

      expect(m.gridlines).toHaveLength(m.ticks.length)
      m.ticks.forEach((t, i) => expect(Math.abs(t.y - m.gridlines[i]!), `tick ${t.value} and its gridline`).toBeLessThanOrEqual(PX))

      const bottom = m.ticks.at(-1)!
      const top = m.ticks[0]!
      expect(bottom.value).toBe(0)
      const heightOf = (value: number) =>
        m.ticks.length === 1 ? bottom.y : bottom.y - ((value * percent) / top.value) * (bottom.y - top.y)

      const marks: Mark[] = [...m.points, ...m.bars]
      expect(marks.length).toBeGreaterThan(2)
      for (const p of m.points) expect(Math.abs(p.mid - heightOf(p.value)), `line at ${p.value}`).toBeLessThanOrEqual(PX)
      for (const b of m.bars) {
        if (b.value === 0) {
          expect(Math.abs(b.mid - bottom.y), 'the mark of a zero').toBeLessThanOrEqual(PX)
          continue
        }
        expect(Math.abs(b.bottom - bottom.y), `foot of the bar ${b.value}`).toBeLessThanOrEqual(PX)
        // The smallest bar is kept 2 px tall so it can be seen.
        expect(Math.abs(b.top - Math.min(heightOf(b.value), bottom.y - 2)), `top of the bar ${b.value}`).toBeLessThanOrEqual(PX)
      }

      if (m.points.length > 0) expect(m.dots.length, 'each value above zero has a dot').toBeGreaterThanOrEqual(m.points.filter((p) => p.value > 0).length)
      for (const d of m.dots) {
        expect(Math.abs(d.width - d.height), 'a dot is round, not a dash').toBeLessThanOrEqual(PX)
        expect(d.round, 'a dot keeps its shape when the plot is stretched').toBe(true)
      }

      for (const label of m.labels) {
        if (m.points.length > 0) {
          expect(Math.abs(label.mid - heightOf(label.value)), `number ${label.value} beside its point`).toBeLessThanOrEqual(PX)
          continue
        }
        const bar = m.bars.filter((b) => b.value === label.value).sort((a, b) => Math.abs(a.x - label.x) - Math.abs(b.x - label.x))[0]!
        expect(Math.abs(label.x - bar.x), `number ${label.value} over its bar`).toBeLessThanOrEqual(PX)
        expect(bar.top - label.bottom, `number ${label.value} just above its bar`).toBeGreaterThanOrEqual(0)
        expect(bar.top - label.bottom, `number ${label.value} just above its bar`).toBeLessThanOrEqual(4)
      }
    })
  }

  it('the charts above do print numbers, so the label checks run', async () => {
    for (const [name, chart] of CHARTS.slice(0, 5).filter(([n]) => n !== 'a share')) {
      expect((await draw(chart, 640)).labels.length, name).toBeGreaterThan(0)
    }
  })

  // The compact chart has no axis to agree with: its numbers stay over the whole column, above the plot.
  it('a compact chart without axes keeps each number centred on its column', async () => {
    const m = await draw(<BarSparkline values={[10, 20, 50]} height={28} showBarLabels showPeakLabel />, 640)
    expect(m.ticks).toEqual([])
    expect(m.labels).toHaveLength(3)
    for (const label of m.labels) {
      expect(Math.abs(label.x - label.columnX)).toBeLessThanOrEqual(PX)
      expect(label.bottom).toBeLessThanOrEqual(label.columnTop)
    }
  })
})
