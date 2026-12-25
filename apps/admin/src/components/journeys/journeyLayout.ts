/**
 * FILE: apps/admin/src/components/journeys/journeyLayout.ts
 * PURPOSE: Pure builder for the Journey optimizer's flow map: JourneyMap → a tree that always
 *          fits its frame whole, left to right.
 *
 * Rules:
 * - Each page hangs on the page most people came from, so every page has one line in and no two
 *   lines cross. All of a page's moves are listed when it is picked; none is lost.
 * - A line's width grows with its share of the busiest move, 1.5 to 6 px, so a line of 2 moves
 *   beside one of 200 is thin.
 * - At most MAP_MAX_PAGES pages, the most visited first, in at most MAP_MAX_COLUMNS columns. The
 *   rest is listed under the map with a count.
 * - With no moves to draw (a site scan only), the map is the site's own hierarchy: each page
 *   under its nearest parent path (/docs/a under /docs, everything else under the start page).
 */

import { nodeSeverity, type JourneyFinding, type JourneyMap, type JourneyNode, type JourneySeverity } from '../../lib/journeys'

/** Page changes in the window before the map draws people's paths: from fewer, one visit draws half of it. */
export const MAP_MIN_MOVES = 30
/** @internal Exported for tests. */
export const MAP_MAX_PAGES = 14
/** @internal Exported for tests. */
export const MAP_MAX_COLUMNS = 5
/** @internal Exported for tests. One row of the map in px: a card and the space under it. */
export const MAP_ROW = 82
export const MAP_CARD = 70
/** The space between two columns, and the widest a column gets, in % of the frame. */
const GAP = 6
const MAX_WIDTH = 24

export interface MapPage {
  node: JourneyNode
  severity: JourneySeverity | null
  isRoot: boolean
  column: number
  /** Left edge and width in % of the frame, top edge in px. */
  x: number
  width: number
  y: number
  /** The page it hangs on, with the moves between them (0 in the site hierarchy). */
  from: { path: string; moves: number; linked: boolean } | null
}

interface MapLine {
  id: string
  path: string
  width: number
  dashed: boolean
}

export interface JourneyTree {
  /** 'flow': real moves; 'sitemap': the site's own hierarchy. */
  mode: 'flow' | 'sitemap'
  /** Depth first, so the list reads as a tree without the lines. */
  pages: MapPage[]
  lines: MapLine[]
  /** Pages the map has no room for or nothing leads to, most visited first. */
  rest: JourneyNode[]
  height: number
}

export function movesInMap(map: JourneyMap): number {
  return map.edges.reduce((n, e) => n + (e.from !== e.to ? e.moves : 0), 0)
}

/** @internal Exported for tests. */
export function lineWidth(moves: number, maxMoves: number): number {
  if (moves <= 0 || maxMoves <= 0) return 1
  return Math.round((1.5 + (4.5 * moves) / maxMoves) * 10) / 10
}

/** @internal Exported for tests. The page most people came from, for each page; never a circle. */
export function moveParents(map: JourneyMap): Map<string, string> {
  const known = new Set(map.nodes.map((n) => n.path))
  const parents = new Map<string, string>()
  const under = (path: string, top: string) => {
    for (let at: string | undefined = path; at; at = parents.get(at)) if (at === top) return true
    return false
  }
  const moves = map.edges.filter((e) => e.moves > 0 && e.from !== e.to && known.has(e.from) && known.has(e.to))
  for (const e of [...moves].sort((a, b) => b.moves - a.moves || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))) {
    if (e.to === map.rootPath || parents.has(e.to) || under(e.from, e.to)) continue
    parents.set(e.to, e.from)
  }
  return parents
}

/** @internal Exported for tests. Each page's parent in the site hierarchy: the longest other page path it sits under, else the start page. */
export function sitemapParents(paths: string[], rootPath: string): Map<string, string> {
  const set = new Set(paths)
  const root = set.has(rootPath) ? rootPath : set.has('/') ? '/' : null
  const parents = new Map<string, string>()
  for (const p of paths) {
    if (p === root) continue
    let best: string | null = null
    for (const q of paths) {
      if (q === p || q === '/' || !p.startsWith(`${q}/`)) continue
      if (!best || q.length > best.length) best = q
    }
    const parent = best ?? root
    if (parent && parent !== p) parents.set(p, parent)
  }
  return parents
}

export function buildJourneyTree(map: JourneyMap, mode: JourneyTree['mode'], findings: JourneyFinding[] = map.findings): JourneyTree {
  const byPath = new Map(map.nodes.map((n) => [n.path, n]))
  const parents = mode === 'flow' ? moveParents(map) : sitemapParents([...byPath.keys()], map.rootPath)
  const hasChild = new Set(parents.values())
  const ancestors = (path: string): string[] => {
    const out: string[] = []
    for (let at: string | undefined = path; at; at = parents.get(at)) out.unshift(at)
    return out
  }

  const kept = new Set<string>()
  const byVisits = [...map.nodes].sort((a, b) => Number(b.path === map.rootPath) - Number(a.path === map.rootPath) || b.visits - a.visits || a.path.localeCompare(b.path))
  for (const n of byVisits) {
    if (!parents.has(n.path) && !hasChild.has(n.path)) continue
    const chain = ancestors(n.path)
    const added = chain.filter((p) => !kept.has(p))
    if (chain.length > MAP_MAX_COLUMNS || kept.size + added.length > MAP_MAX_PAGES) continue
    for (const p of added) kept.add(p)
  }

  const moves = new Map(map.edges.map((e) => [`${e.from}>${e.to}`, e]))
  const children = new Map<string, string[]>()
  for (const p of kept) {
    const parent = parents.get(p)
    if (parent) children.set(parent, [...(children.get(parent) ?? []), p])
  }
  const weight = (p: string) => moves.get(`${parents.get(p)}>${p}`)?.moves ?? 0
  for (const list of children.values()) list.sort((a, b) => weight(b) - weight(a) || byPath.get(b)!.visits - byPath.get(a)!.visits || a.localeCompare(b))

  const columns = Math.max(1, ...[...kept].map((p) => ancestors(p).length))
  const width = Math.min(MAX_WIDTH, (100 - GAP * (columns - 1)) / columns)
  const pages: MapPage[] = []
  let row = 0
  // A page sits level with the middle of what follows it, which keeps the lines apart.
  const place = (path: string, column: number): number => {
    const parent = parents.get(path)
    const edge = parent ? moves.get(`${parent}>${path}`) : undefined
    const page: MapPage = {
      node: byPath.get(path)!,
      severity: nodeSeverity(byPath.get(path)!, findings),
      isRoot: path === map.rootPath,
      column,
      x: column * (width + GAP),
      width,
      y: 0,
      from: parent ? { path: parent, moves: mode === 'flow' ? (edge?.moves ?? 0) : 0, linked: edge?.linked ?? mode === 'sitemap' } : null,
    }
    pages.push(page)
    const rows = (children.get(path) ?? []).map((c) => place(c, column + 1))
    const at = rows.length > 0 ? (rows[0] + rows[rows.length - 1]) / 2 : row++
    page.y = at * MAP_ROW
    return at
  }
  for (const n of byVisits) if (kept.has(n.path) && !parents.has(n.path)) place(n.path, 0)

  const at = new Map(pages.map((p) => [p.node.path, p]))
  const most = Math.max(0, ...pages.map((p) => p.from?.moves ?? 0))
  const lines = pages.flatMap((p): MapLine[] => {
    const parent = p.from && at.get(p.from.path)
    if (!p.from || !parent) return []
    const x1 = parent.x + parent.width
    const y1 = parent.y + MAP_CARD / 2
    const y2 = p.y + MAP_CARD / 2
    const mid = x1 + (p.x - x1) * 0.4
    return [{ id: `${p.from.path}>${p.node.path}`, path: `M${x1} ${y1}C${mid} ${y1} ${x1} ${y2} ${mid} ${y2}L${p.x} ${y2}`, width: lineWidth(p.from.moves, most), dashed: mode === 'flow' && !p.from.linked }]
  })
  return { mode, pages, lines, rest: byVisits.filter((n) => !kept.has(n.path)), height: Math.max(1, row) * MAP_ROW - (MAP_ROW - MAP_CARD) }
}
