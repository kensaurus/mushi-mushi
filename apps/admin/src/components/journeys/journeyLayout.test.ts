import { describe, expect, it } from 'vitest'
import { buildJourneyLayout, edgeWidth, journeyFrameFit, JOURNEY_LABEL_CLASS, JOURNEY_LABEL_FONT_PX, JOURNEY_MIN_ZOOM, JOURNEY_NODE_SIZE, journeyRoute, SITEMAP_MAX_ROWS, showJourneyEdge, sitemapParents } from './journeyLayout'
import { allFindingsPrompt, nodeSeverity, type JourneyFinding, type JourneyMap, type JourneyNode } from '../../lib/journeys'

const node = (path: string, over: Partial<JourneyNode> = {}): JourneyNode => ({
  path,
  label: path,
  visits: 10,
  entries: 0,
  exits: 0,
  exitRate: 0,
  inScan: true,
  inbound: 1,
  outbound: 1,
  depth: 1,
  broken: false,
  issues: [],
  ...over,
})

const finding = (kind: JourneyFinding['kind'], severity: JourneyFinding['severity'], pages: string[]): JourneyFinding => ({
  id: `${kind}:${pages.join('|')}`,
  kind,
  severity,
  pages,
  title: `${kind} on ${pages[0]}`,
  detail: 'd',
  suggestion: 's',
  prompt: 'p',
})

function map(over: Partial<JourneyMap> = {}): JourneyMap {
  return {
    stats: { sessions: 10, pageViews: 30, pages: 4, avgPagesPerSession: 3, bounceRate: 0.1, sampled: false },
    score: 88,
    rootPath: '/',
    nodes: [node('/', { visits: 20 }), node('/pricing'), node('/signup'), node('/lonely', { visits: 0 })],
    edges: [
      { from: '/', to: '/pricing', moves: 9, linked: true },
      { from: '/pricing', to: '/signup', moves: 2, linked: false },
      { from: '/', to: '/signup', moves: 0, linked: true },
    ],
    flows: [],
    findings: [finding('dead_end', 'high', ['/signup'])],
    ...over,
  }
}

describe('buildJourneyLayout', () => {
  it('lays pages out left to right from the start page', () => {
    const l = buildJourneyLayout(map(), true)
    const x = (id: string) => l.nodes.find((n) => n.id === id)!.position.x
    expect(x('/')).toBeLessThan(x('/pricing'))
    expect(x('/pricing')).toBeLessThan(x('/signup'))
  })

  it('puts pages nothing connects to in a last column instead of hiding them', () => {
    const l = buildJourneyLayout(map(), true)
    const lonely = l.nodes.find((n) => n.id === '/lonely')!
    const others = l.nodes.filter((n) => n.id !== '/lonely')
    expect(lonely.position.x).toBeGreaterThan(Math.max(...others.map((n) => n.position.x)))
    expect(l.width).toBe(lonely.position.x + JOURNEY_NODE_SIZE.width)
  })

  it('draws used moves thicker, flags moves into problem pages, keeps unused links', () => {
    const l = buildJourneyLayout(map(), true)
    const e = (id: string) => l.edges.find((x) => x.id === id)!.data!
    expect(e('/->/pricing').width).toBeGreaterThan(e('/pricing->/signup').width)
    expect(e('/pricing->/signup')).toMatchObject({ onIssue: true, linked: false, hasScan: true })
    expect(e('/->/signup')).toMatchObject({ moves: 0, width: 1, onIssue: false })
  })

  it('colours a page by its worst finding and marks the start page', () => {
    const l = buildJourneyLayout(map(), true)
    expect(l.nodes.find((n) => n.id === '/signup')!.data.severity).toBe('high')
    expect(l.nodes.find((n) => n.id === '/')!.data.isRoot).toBe(true)
    expect(l.nodes.find((n) => n.id === '/')!.data.share).toBeCloseTo(20 / 40)
  })

  it('draws a scan-only map as the site hierarchy, every page placed', () => {
    const l = buildJourneyLayout(map({ edges: [{ from: '/', to: '/pricing', moves: 0, linked: true }] }), true)
    expect(l.mode).toBe('sitemap')
    const x = (id: string) => l.nodes.find((n) => n.id === id)!.position.x
    expect(x('/')).toBeLessThan(x('/pricing'))
    expect(l.nodes).toHaveLength(4)
    expect(l.edges.every((e) => e.data?.tree)).toBe(true)
    expect(l.edges.map((e) => e.id).sort()).toEqual(['/->/lonely', '/->/pricing', '/->/signup'])
  })

  it('nests pages under their nearest parent path and wraps a big group of siblings', () => {
    const docs = Array.from({ length: SITEMAP_MAX_ROWS + 3 }, (_, i) => node(`/docs/p${String(i).padStart(2, '0')}`))
    const l = buildJourneyLayout(map({ nodes: [node('/'), node('/docs'), ...docs], edges: [], findings: [] }), true)
    const edge = (child: string) => l.edges.find((e) => e.target === child)?.source
    expect(edge('/docs')).toBe('/')
    expect(edge('/docs/p00')).toBe('/docs')
    const xs = new Set(docs.map((d) => l.nodes.find((n) => n.id === d.path)!.position.x))
    expect(xs.size).toBe(2)
  })

  it('handles an empty map', () => {
    expect(buildJourneyLayout(map({ nodes: [], edges: [], findings: [] }), false)).toEqual({ mode: 'flow', nodes: [], edges: [], width: 0, height: 0 })
  })

  it('keeps node labels and edge counts at 14px, and routes moves so their lines do not pile up', () => {
    // Fit used to drop to 0.5 (and pinch to 0.3), so 12px type rendered at 4–6px.
    expect(JOURNEY_LABEL_CLASS).toContain('text-sm')
    expect(JOURNEY_MIN_ZOOM * JOURNEY_LABEL_FONT_PX).toBeGreaterThanOrEqual(14)

    const l = buildJourneyLayout(
      map({
        nodes: [node('/'), node('/a'), node('/b'), node('/c'), node('/d')],
        edges: [
          { from: '/', to: '/a', moves: 8, linked: true },
          { from: '/', to: '/b', moves: 5, linked: true },
          { from: '/a', to: '/c', moves: 4, linked: true },
          { from: '/b', to: '/d', moves: 3, linked: true },
          { from: '/a', to: '/d', moves: 2, linked: false },
          { from: '/b', to: '/c', moves: 2, linked: true },
          { from: '/', to: '/c', moves: 0, linked: true },
        ],
        findings: [],
      }),
      true,
    )
    const handle = (id: string, side: 'source' | 'target') => {
      const n = l.nodes.find((x) => x.id === id)!
      return {
        x: n.position.x + (side === 'source' ? JOURNEY_NODE_SIZE.width : 0),
        y: n.position.y + JOURNEY_NODE_SIZE.height / 2,
      }
    }
    const used = l.edges.filter((e) => (e.data?.moves ?? 0) > 0)
    const routes = used.map((e) => journeyRoute(e.data?.points, handle(e.source, 'source'), handle(e.target, 'target')))
    // Each move keeps a point in the gutter. A straight line between the handles has none.
    for (const route of routes) {
      const gutter = route.slice(1, -1)
      expect(gutter.length).toBeGreaterThan(0)
    }
    // Lines that leave the same page split in the gutter instead of sharing one stroke.
    const fromRoot = used.filter((e) => e.source === '/')
    const rootGutters = fromRoot.map((e) => journeyRoute(e.data?.points, handle('/', 'source'), handle(e.target, 'target')).slice(1, -1))
    for (let i = 0; i < rootGutters.length; i++) {
      for (let j = i + 1; j < rootGutters.length; j++) {
        const gap = Math.min(...rootGutters[i].flatMap((p) => rootGutters[j].map((q) => Math.hypot(p.x - q.x, p.y - q.y))))
        expect(gap).toBeGreaterThanOrEqual(24)
      }
    }
    // A link nobody used is kept for the selected page, and stays off the default map.
    const unused = l.edges.find((e) => e.id === '/->/c')!
    expect(showJourneyEdge(unused.data!, null, '/', '/c')).toBe(false)
    expect(showJourneyEdge(unused.data!, '/', '/', '/c')).toBe(true)
    expect(showJourneyEdge(used[0].data!, null, used[0].source, used[0].target)).toBe(true)
  })
})

describe('helpers', () => {
  it('finds the parent path of each page, falling back to the start page', () => {
    const parents = sitemapParents(['/', '/docs', '/docs/a', '/docs/a/b', '/about', '/legal/terms'], '/')
    expect(Object.fromEntries(parents)).toEqual({ '/docs': '/', '/docs/a': '/docs', '/docs/a/b': '/docs/a', '/about': '/', '/legal/terms': '/' })
    // An app on a shared host: its base path is the start page.
    expect(sitemapParents(['/glot-it', '/glot-it/learn'], '/glot-it').get('/glot-it/learn')).toBe('/glot-it')
  })

  it('scales edge width on a log curve between 1 and 7', () => {
    expect(edgeWidth(0, 10)).toBe(1)
    expect(edgeWidth(10, 10)).toBe(7)
    expect(edgeWidth(1, 100)).toBeLessThan(edgeWidth(10, 100))
  })

  it('picks the worst severity for a node', () => {
    const fs = [finding('orphan', 'low', ['/a']), finding('loop', 'medium', ['/a', '/b'])]
    expect(nodeSeverity(node('/a'), fs)).toBe('medium')
    expect(nodeSeverity(node('/c'), fs)).toBeNull()
  })

  it('joins every finding into one numbered prompt', () => {
    const text = allFindingsPrompt([finding('dead_end', 'high', ['/x']), finding('orphan', 'low', ['/y'])], 'https://app.test')
    expect(text).toContain('(https://app.test)')
    expect(text).toContain('found 2 problems')
    expect(text).toContain('1. dead_end on /x')
    expect(text).toContain('2. orphan on /y')
  })
})

describe('Home Pages card count', () => {
  it('counts only pages with their own visits, bugs or broken flag', async () => {
    const { countedPages } = await import('../home/SitemapCard')
    const page = (path: string, views: number, bugs = 0) => ({ path, label: path, depth: path === '/' ? 0 : 1, views, bugs, broken: false })
    // SBC on 2026-11-13: Home row with nothing, three pages with bugs, three distinct pages.
    expect(countedPages({ pages: [page('/', 0), page('/company', 0, 2), page('/closing', 0, 1), page('/settings', 0, 1)], totalPages: 3, sampled: false })).toHaveLength(3)
  })
})

// #1337 live check 2026-12-03: at 1278 px the map was wider than its column and its
// edges were cut at the right, with nothing saying the map pans.
describe('journeyFrameFit', () => {
  it('fits a small map, and says which way a big one goes on', () => {
    expect(journeyFrameFit({ width: 900, height: 400 }, { width: 600, height: 300 })).toEqual({ fit: true, wider: false, taller: false })
    expect(journeyFrameFit({ width: 700, height: 400 }, { width: 1400, height: 300 })).toEqual({ fit: false, wider: true, taller: false })
    expect(journeyFrameFit({ width: 900, height: 640 }, { width: 600, height: 1200 })).toEqual({ fit: false, wider: false, taller: true })
    // Not measured yet (no layout pass): nothing claimed.
    expect(journeyFrameFit({ width: 0, height: 0 }, { width: 1400, height: 300 })).toEqual({ fit: true, wider: false, taller: false })
  })
})
