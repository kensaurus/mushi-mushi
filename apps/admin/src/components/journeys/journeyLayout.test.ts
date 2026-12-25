import { describe, expect, it } from 'vitest'
import { buildJourneyTree, lineWidth, MAP_CARD, MAP_MAX_COLUMNS, MAP_MAX_PAGES, MAP_ROW, moveParents, movesInMap, sitemapParents, type JourneyTree } from './journeyLayout'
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

const at = (t: JourneyTree, path: string) => t.pages.find((p) => p.node.path === path)!

describe('buildJourneyTree', () => {
  it('lays pages out left to right from the start page', () => {
    const t = buildJourneyTree(map(), 'flow')
    expect(at(t, '/').x).toBeLessThan(at(t, '/pricing').x)
    expect(at(t, '/pricing').x).toBeLessThan(at(t, '/signup').x)
  })

  it('names pages nothing leads to beside the map instead of hiding them', () => {
    const t = buildJourneyTree(map(), 'flow')
    expect(t.pages.map((p) => p.node.path)).toEqual(['/', '/pricing', '/signup'])
    expect(t.rest.map((n) => n.path)).toEqual(['/lonely'])
  })

  it('hangs each page on the page most people came from, with those moves, thicker for more', () => {
    const t = buildJourneyTree(map(), 'flow')
    expect(at(t, '/pricing').from).toEqual({ path: '/', moves: 9, linked: true })
    // Two moves from /pricing beat a link nobody used from the start page.
    expect(at(t, '/signup').from).toEqual({ path: '/pricing', moves: 2, linked: false })
    const line = (id: string) => t.lines.find((l) => l.id === id)!
    expect(line('/>/pricing').width).toBeGreaterThan(line('/pricing>/signup').width)
    expect(line('/>/pricing').dashed).toBe(false)
    expect(line('/pricing>/signup').dashed).toBe(true)
  })

  it('colours a page by its worst finding and marks the start page', () => {
    const t = buildJourneyTree(map(), 'flow')
    expect(at(t, '/signup').severity).toBe('high')
    expect(at(t, '/').isRoot).toBe(true)
    expect(at(t, '/pricing').isRoot).toBe(false)
  })

  it("draws a scan-only map as the site's hierarchy, every page placed", () => {
    const t = buildJourneyTree(map({ edges: [{ from: '/', to: '/pricing', moves: 0, linked: true }] }), 'sitemap')
    expect(t.lines.map((l) => l.id).sort()).toEqual(['/>/lonely', '/>/pricing', '/>/signup'])
    expect(t.rest).toEqual([])
    expect(t.lines.some((l) => l.dashed)).toBe(false)
  })

  it('always fits its frame, with no card over another, and lists the pages it has no room for', () => {
    const docs = Array.from({ length: 30 }, (_, i) => node(`/docs/p${String(i).padStart(2, '0')}`, { visits: i }))
    const deep = ['/a', '/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e', '/a/b/c/d/e/f'].map((p) => node(p, { visits: 90 }))
    const nodes = [node('/'), node('/docs'), ...docs, ...deep]
    const t = buildJourneyTree(map({ nodes, edges: [], findings: [] }), 'sitemap')
    expect(t.pages).toHaveLength(MAP_MAX_PAGES)
    expect(t.pages.length + t.rest.length).toBe(nodes.length)
    // The busiest pages are the ones drawn.
    expect(t.pages.some((p) => p.node.path === '/docs/p29')).toBe(true)
    expect(t.rest.some((n) => n.path === '/docs/p00')).toBe(true)
    for (const p of t.pages) {
      expect(p.column).toBeLessThan(MAP_MAX_COLUMNS)
      expect(p.x + p.width).toBeLessThanOrEqual(100.001)
      expect(p.y + MAP_CARD).toBeLessThanOrEqual(t.height)
    }
    const columns = [...new Set(t.pages.map((p) => p.column))].map((c) => t.pages.filter((p) => p.column === c))
    for (const column of columns) {
      const ys = column.map((p) => p.y).sort((a, b) => a - b)
      for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(MAP_ROW)
    }
  })

  it('people going round in a circle still make a tree, with the start page first', () => {
    const circle = map({
      nodes: [node('/'), node('/a'), node('/b')],
      edges: [
        { from: '/a', to: '/b', moves: 20, linked: true },
        { from: '/b', to: '/a', moves: 19, linked: true },
        { from: '/', to: '/a', moves: 5, linked: true },
        { from: '/a', to: '/', moves: 50, linked: true },
      ],
      findings: [],
    })
    expect(Object.fromEntries(moveParents(circle))).toEqual({ '/b': '/a', '/a': '/' })
    expect(buildJourneyTree(circle, 'flow').pages.map((p) => p.node.path)).toEqual(['/', '/a', '/b'])
    expect(movesInMap(circle)).toBe(94)
  })

  it('handles an empty map', () => {
    expect(buildJourneyTree(map({ nodes: [], edges: [], findings: [] }), 'flow')).toMatchObject({ pages: [], lines: [], rest: [] })
  })
})

describe('helpers', () => {
  it('finds the parent path of each page, falling back to the start page', () => {
    const parents = sitemapParents(['/', '/docs', '/docs/a', '/docs/a/b', '/about', '/legal/terms'], '/')
    expect(Object.fromEntries(parents)).toEqual({ '/docs': '/', '/docs/a': '/docs', '/docs/a/b': '/docs/a', '/about': '/', '/legal/terms': '/' })
    // An app on a shared host: its base path is the start page.
    expect(sitemapParents(['/glot-it', '/glot-it/learn'], '/glot-it').get('/glot-it/learn')).toBe('/glot-it')
  })

  it('scales a line with its share of the busiest move', () => {
    expect(lineWidth(0, 10)).toBe(1)
    expect(lineWidth(10, 10)).toBe(6)
    expect(lineWidth(2, 200)).toBeLessThan(2)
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
