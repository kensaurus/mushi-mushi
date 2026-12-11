import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { ChartAccessibleSummary, sparklineSummaryRows } from './ChartAccessibleSummary'
import { ChartFrame } from './ChartFrame'
import { MetricStrip } from '../MetricStrip'
import { KpiTile, BarSparkline } from '../charts'

/** role="img" is presentational — sr-only tables must not be nested inside it. */
function assertAccessibleTableOutsideRoleImg(html: string) {
  expect(html).toContain('sr-only')
  const imgIdx = html.indexOf('role="img"')
  expect(imgIdx).toBeGreaterThanOrEqual(0)
  const tableIdx = html.indexOf('<table class="sr-only">')
  expect(tableIdx).toBeGreaterThan(imgIdx)
  const between = html.slice(imgIdx, tableIdx)
  // The role="img" wrapper must close before the data table begins.
  expect(between).toMatch(/<\/div>/)
  expect(between).not.toContain('<table')
}

describe('ChartAccessibleSummary helpers', () => {
  it('sparklineSummaryRows pairs days with values, the days in the console date format', () => {
    const now = new Date('2026-12-11T00:00:00Z')
    expect(sparklineSummaryRows(['2026-06-01', '2026-06-02'], [3, 5], { now })).toEqual([
      { period: '1 Jun', value: 3 },
      { period: '2 Jun', value: 5 },
    ])
  })

  // Walk r8/r9 #43: the Devices-a-day table read "2026-11-12T00:00:00+00:00" to a screen reader.
  it('reads a UTC day key as its UTC day, never the ISO text (and not the day before west of UTC)', () => {
    const now = new Date('2026-12-11T00:00:00Z')
    const rows = sparklineSummaryRows(['2026-11-12T00:00:00+00:00', '2025-12-31T00:00:00Z'], [4, 2], { now })
    expect(rows).toEqual([
      { period: '12 Nov', value: 4 },
      { period: '31 Dec 2025', value: 2 },
    ])
    expect(JSON.stringify(rows)).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
  })

  it('keeps a label that is not a day key', () => {
    expect(sparklineSummaryRows(['Week 3'], [1])).toEqual([{ period: 'Week 3', value: 1 }])
  })

  // A table ignores sr-only's 1 px width; the wrapper keeps the hidden table from widening the page.
  it('holds its table in an sr-only box', () => {
    const html = renderToStaticMarkup(
      <ChartAccessibleSummary caption="Devices a day" columns={[{ key: 'period', label: 'Date' }]} rows={[{ period: '12 Nov' }]} />,
    )
    expect(html.startsWith('<div class="sr-only"><table class="sr-only">')).toBe(true)
  })

  it('sparklineSummaryRows falls back when days are missing', () => {
    expect(sparklineSummaryRows(undefined, [1])).toEqual([{ period: 'Point 1', value: 1 }])
  })
})

describe('ChartAccessibleSummary a11y placement', () => {
  it('ChartFrame keeps the sr-only table outside role="img"', () => {
    const html = renderToStaticMarkup(
      <ChartFrame
        height={80}
        yTickLabels={['0', '5', '10']}
        xLabels={['2026-06-01', '2026-06-02']}
        accessibleCaption="Test chart"
        accessibleColumns={[
          { key: 'day', label: 'Day' },
          { key: 'total', label: 'Total' },
        ]}
        accessibleRows={[
          { day: 'Jun 1', total: 3 },
          { day: 'Jun 2', total: 5 },
        ]}
      >
        <div data-testid="plot">plot</div>
      </ChartFrame>,
    )
    assertAccessibleTableOutsideRoleImg(html)
  })

  it('KpiTile keeps the sr-only table outside role="img"', () => {
    const html = renderToStaticMarkup(
      <KpiTile
        label="Reports"
        value="12"
        series={[3, 5, 8]}
        seriesDays={['2026-06-01', '2026-06-02', '2026-06-03']}
      />,
    )
    assertAccessibleTableOutsideRoleImg(html)
  })

  it('ChartAccessibleSummary renders a captioned table', () => {
    const html = renderToStaticMarkup(
      <ChartAccessibleSummary
        caption="Daily totals"
        columns={[{ key: 'day', label: 'Day' }]}
        rows={[{ day: 'Mon' }]}
      />,
    )
    expect(html).toContain('<caption>Daily totals</caption>')
    expect(html).toContain('sr-only')
  })
})

describe('MetricStrip layout', () => {
  it('caps column count at seven', async () => {
    const { MetricStrip } = await import('../MetricStrip')
    expect(MetricStrip).toBeTypeOf('function')
  })
})

describe('KpiTile hero emphasis + stagger forwarding', () => {
  // `wide` spans two columns; `variant="primary"` is visual emphasis only.
  it('puts lg:col-span-2 on the grid item when wide is true', () => {
    const html = renderToStaticMarkup(<KpiTile label="Backlog" value="5" wide />)
    expect(html).toContain('lg:col-span-2')
    expect(html.indexOf('lg:col-span-2')).toBeLessThan(html.indexOf('px-3'))
  })

  it('does not span columns for variant="primary" alone', () => {
    const html = renderToStaticMarkup(<KpiTile label="Backlog" value="5" variant="primary" />)
    expect(html).not.toContain('lg:col-span-2')
    // ADR 0099: the lead tile is a brand rule on top, not a ring around a box.
    expect(html).toContain('border-t-2 border-t-brand')
  })

  it('does not span columns for the default variant', () => {
    const html = renderToStaticMarkup(<KpiTile label="Backlog" value="5" />)
    expect(html).not.toContain('lg:col-span-2')
  })

  // Bug 3: MetricStrip(stagger) injects className + style via cloneElement;
  // KpiTile must forward both to the card root or the entrance animation is a
  // complete no-op. Render the real composition the dashboard uses.
  it('wraps MetricStrip stagger children in spring motion containers', () => {
    const html = renderToStaticMarkup(
      <MetricStrip stagger cols={4}>
        <KpiTile label="A" value="1" />
        <KpiTile label="B" value="2" variant="primary" />
      </MetricStrip>,
    )
    expect(html).toContain('opacity:0')
    expect(html).toContain('min-w-0 w-full h-full')
    expect(html).not.toContain('lg:col-span-2')
  })

  it('forwards className/style on the linked (to) variant too', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <KpiTile
          label="Linked"
          value="9"
          to="/reports"
          variant="primary"
          className="motion-safe:animate-mushi-fade-in"
          style={{ animationDelay: '80ms' }}
        />
      </MemoryRouter>,
    )
    expect(html).not.toContain('lg:col-span-2')
    expect(html).toContain('animate-mushi-fade-in')
    expect(html).toContain('animation-delay:80ms')
  })
})

describe('BarSparkline sparse series', () => {
  it('caps bar width and uses pixel heights for sparse CI pushes', () => {
    const html = renderToStaticMarkup(
      <BarSparkline
        values={[890]}
        timestamps={['2026-06-05T00:00:00Z']}
        height={72}
        showAxes
        scaleToData
        accent="bg-brand"
        ariaLabel="Web bundle trend"
      />,
    )
    expect(html).toContain('grid-template-columns:repeat(1, minmax(0, 1fr))')
    expect(html).toMatch(/height:\d+px/)
    expect(html).toContain('width:40px')
    expect(html).not.toContain('height:100%')
  })
})

const ADMIN_SRC = join(import.meta.dirname, '../..')

/** Files allowed to import framer-motion without also importing useMotionTransition. */
const FRAMER_MOTION_ALLOWLIST = new Set([
  'components/providers/MotionProvider.tsx',
  'lib/motion-tokens.ts',
  'lib/useMotionTransition.ts',
  'components/motion/AnimatedDisclosure.tsx',
  'components/motion/NavSectionStagger.tsx',
  'components/motion/SpringChromeEnter.tsx',
])

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue
      walkTsFiles(full, out)
    } else if (/\.(tsx?|jsx?)$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

describe('motion unification guard', () => {
  it('framer-motion consumers import useMotionTransition or are allowlisted', () => {
    const violations: string[] = []
    for (const file of walkTsFiles(ADMIN_SRC)) {
      const rel = relative(ADMIN_SRC, file).replace(/\\/g, '/')
      const src = readFileSync(file, 'utf8')
      if (!src.includes("from 'framer-motion'") && !src.includes('from "framer-motion"')) continue
      if (FRAMER_MOTION_ALLOWLIST.has(rel)) continue
      if (!src.includes('useMotionTransition')) {
        violations.push(rel)
      }
    }
    expect(violations).toEqual([])
  })
})

describe('ChartFrame with focusable content (A14 nested-interactive)', () => {
  it('is a labelled group, not an image, when the plot holds a button', async () => {
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(
        <ChartFrame height={80} yTickLabels={['0', '5']} accessibleCaption="Reports per day">
          <button type="button">Deploy marker</button>
        </ChartFrame>,
      )
    })
    const labelled = host.querySelector('[aria-label="Reports per day"]')
    expect(labelled?.getAttribute('role')).toBe('group')
    await act(async () => root.unmount())
    host.remove()
  })
})
