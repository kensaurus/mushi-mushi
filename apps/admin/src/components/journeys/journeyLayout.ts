/**
 * FILE: apps/admin/src/components/journeys/journeyLayout.ts
 * PURPOSE: Pure builder for the Journey optimizer's flow map: JourneyMap →
 *          React Flow nodes and edges, laid out left to right by dagre from
 *          the start page, so the busiest paths read like a story.
 *
 * Rules:
 * - Edges with real moves are the skeleton dagre ranks on. Their line is
 *   dagre's own polyline, so a move that skips a page goes around the
 *   cards instead of crossing every other curve. Links nobody used do
 *   not shape the layout, and the canvas draws one only while its page
 *   is selected.
 * - An edge's width grows with its share of moves (log scale, 1–7 px).
 * - A move that does not follow a link on the page (`linked` false, with a
 *   scan) is dashed: people got there by the menu, back button or search.
 * - Pages no edge reaches are stacked in a last column, so nothing hides.
 * - With no real moves (a site scan only), the map is the site's own
 *   hierarchy instead: each page under its nearest parent path (/docs/a
 *   under /docs, everything else under the start page), level by level,
 *   with a large group of siblings wrapped into columns. A docs sidebar
 *   links every page to every page, so the links alone draw nothing useful
 *   (Solo Boss Cloud, 2026-11-13: 110 sidebar links on each page).
 */

import dagre from '@dagrejs/dagre'
import type { Edge, Node } from '@xyflow/react'
import { nodeSeverity, type JourneyFinding, type JourneyMap, type JourneyNode, type JourneySeverity } from '../../lib/journeys'

/** @internal Exported for tests. */
export const JOURNEY_NODE_SIZE = { width: 196, height: 84 }
const ROW_GAP = 36
const COLUMN_GAP = 120
/**
 * The map never zooms out below 100%. Page names and edge counts use
 * text-sm (14px), so they stay at least 14px. Fitting a wide map used to
 * shrink them to about 6px.
 * @internal Exported for tests.
 */
export const JOURNEY_MIN_ZOOM = 1
/** @internal Exported for tests. text-sm. */
export const JOURNEY_LABEL_FONT_PX = 14
/** @internal Page name on a node, and the move count on an edge. */
export const JOURNEY_LABEL_CLASS = 'font-mono text-sm leading-tight'
/** Fit stops here so a short map does not blow up. Pinch can still go closer. */
export const JOURNEY_FIT_MAX_ZOOM = 1.15
/** @internal Exported for tests. Most siblings stacked in one column of the site hierarchy before it wraps. */
export const SITEMAP_MAX_ROWS = 8

export interface JourneyNodeData extends Record<string, unknown> {
  node: JourneyNode
  severity: JourneySeverity | null
  isRoot: boolean
  /** Share of all page views (0–1). */
  share: number
}

export interface JourneyEdgeData extends Record<string, unknown> {
  moves: number
  linked: boolean
  /** True when the map has a scan, so `linked` false means "no link". */
  hasScan: boolean
  width: number
  onIssue: boolean
  /** An edge of the site hierarchy (no visits yet), not a link or a move. */
  tree?: boolean
  /**
   * Dagre's polyline for a real move, in the same coordinates as the nodes.
   * The canvas draws this, clipped to the gutter, instead of a curve from
   * handle to handle.
   */
  points?: JourneyPoint[]
}

export interface JourneyPoint {
  x: number
  y: number
}

export interface JourneyLayout {
  /** 'flow': laid out on real moves (or links); 'sitemap': the site's own hierarchy. */
  mode: 'flow' | 'sitemap'
  nodes: Node<JourneyNodeData>[]
  edges: Edge<JourneyEdgeData>[]
  width: number
  height: number
}

/** @internal Exported for tests. */
/** Space around the map inside its frame, in px. */
export const JOURNEY_FRAME_PAD = 16

/**
 * How the map sits in its frame. It is fitted when it fits with room to spare
 * (fitView's padding needs about 8%); otherwise it stays at 100% from the start
 * page and pans, and `wider` / `taller` say which way more of it lies, so the
 * frame can show that. Before 2026-12-03 a wide map was cut at the right edge
 * with nothing saying it could be dragged.
 */
export function journeyFrameFit(box: { width: number; height: number }, map: { width: number; height: number }): { fit: boolean; wider: boolean; taller: boolean } {
  const pad = JOURNEY_FRAME_PAD
  if (box.width <= 0 || box.height <= 0 || map.width <= 0 || map.height <= 0) return { fit: true, wider: false, taller: false }
  const zoom = Math.min((box.width - pad * 2) / map.width, (box.height - pad * 2) / map.height, JOURNEY_FIT_MAX_ZOOM)
  if (zoom >= 1.08) return { fit: true, wider: false, taller: false }
  return { fit: false, wider: map.width + pad * 2 > box.width, taller: map.height + pad * 2 > box.height }
}

/** @internal Exported for journeyLayout.test.ts. */
export function edgeWidth(moves: number, maxMoves: number): number {
  if (moves <= 0 || maxMoves <= 0) return 1
  return Math.round((1 + (6 * Math.log1p(moves)) / Math.log1p(maxMoves)) * 10) / 10
}

/**
 * A link nobody took stays off the map until one of its pages is selected.
 * Moves, and the site-hierarchy lines, always draw.
 * @internal Exported for tests.
 */
export function showJourneyEdge(data: { moves: number; tree?: boolean }, selected: string | null, from: string, to: string): boolean {
  if (data.tree || data.moves > 0) return true
  return selected != null && (selected === from || selected === to)
}

/**
 * The line the canvas draws: the handle, dagre's points that sit in the
 * gutter between the two cards, and the other handle. Points inside either
 * card are dropped so the stroke does not cross the label.
 * @internal Exported for tests.
 */
export function journeyRoute(raw: JourneyPoint[] | undefined, source: JourneyPoint, target: JourneyPoint): JourneyPoint[] {
  const left = Math.min(source.x, target.x) + 4
  const right = Math.max(source.x, target.x) - 4
  const gutter = (raw ?? []).filter((p) => p.x > left && p.x < right)
  const out: JourneyPoint[] = []
  for (const p of [source, ...gutter, target]) {
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 1) out.push({ x: p.x, y: p.y })
  }
  return out
}

/** SVG path for a routed move, with the count sitting on the longest stretch. */
export function journeyEdgePath(points: JourneyPoint[]): { path: string; labelX: number; labelY: number } {
  if (points.length === 0) return { path: '', labelX: 0, labelY: 0 }
  const at = (n: number) => Math.round(n * 10) / 10
  if (points.length === 1) return { path: `M${at(points[0].x)} ${at(points[0].y)}`, labelX: points[0].x, labelY: points[0].y }
  let path = `M${at(points[0].x)} ${at(points[0].y)}`
  let best = -1
  let labelX = points[0].x
  let labelY = points[0].y
  for (let i = 1; i < points.length; i++) {
    path += `L${at(points[i].x)} ${at(points[i].y)}`
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
    if (len > best) {
      best = len
      labelX = (points[i - 1].x + points[i].x) / 2
      labelY = (points[i - 1].y + points[i].y) / 2
    }
  }
  return { path, labelX, labelY }
}

export function buildJourneyLayout(map: JourneyMap, hasScan: boolean, findings: JourneyFinding[] = map.findings): JourneyLayout {
  const hasMoves = map.edges.some((e) => e.moves > 0 && e.from !== e.to)
  if (!hasMoves && map.nodes.length > 1) return sitemapLayout(map, hasScan, findings)
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'LR', nodesep: ROW_GAP, ranksep: COLUMN_GAP, edgesep: 20, marginx: 12, marginy: 12 })
  g.setDefaultEdgeLabel(() => ({}))
  const paths = new Set(map.nodes.map((n) => n.path))
  for (const n of map.nodes) g.setNode(n.path, { ...JOURNEY_NODE_SIZE })

  const used = map.edges.filter((e) => e.moves > 0 && e.from !== e.to && paths.has(e.from) && paths.has(e.to))
  const linkedOnly = map.edges.filter((e) => e.moves === 0 && paths.has(e.from) && paths.has(e.to))
  // Shape the layout on real moves; with none (scan only), on links.
  for (const e of used.length > 0 ? used : linkedOnly) g.setEdge(e.from, e.to)
  dagre.layout(g)

  const totalViews = map.nodes.reduce((s, n) => s + n.visits, 0)
  const issuePages = new Set(findings.flatMap((f) => f.pages))
  const touched = new Set([...used, ...(used.length > 0 ? [] : linkedOnly)].flatMap((e) => [e.from, e.to]))

  let maxX = 0
  let maxY = 0
  const nodes: Node<JourneyNodeData>[] = []
  const loose: JourneyNode[] = []
  for (const n of map.nodes) {
    if (!touched.has(n.path) && map.nodes.length > 1) {
      loose.push(n)
      continue
    }
    const pos = g.node(n.path) as { x: number; y: number } | undefined
    const x = (pos?.x ?? 0) - JOURNEY_NODE_SIZE.width / 2
    const y = (pos?.y ?? 0) - JOURNEY_NODE_SIZE.height / 2
    maxX = Math.max(maxX, x + JOURNEY_NODE_SIZE.width)
    maxY = Math.max(maxY, y + JOURNEY_NODE_SIZE.height)
    nodes.push(toNode(n, x, y))
  }
  // Pages nothing connects to: one column at the right edge.
  const looseX = nodes.length > 0 ? maxX + COLUMN_GAP : 0
  loose.forEach((n, i) => {
    const y = i * (JOURNEY_NODE_SIZE.height + ROW_GAP)
    maxY = Math.max(maxY, y + JOURNEY_NODE_SIZE.height)
    nodes.push(toNode(n, looseX, y))
  })
  if (loose.length > 0) maxX = looseX + JOURNEY_NODE_SIZE.width

  const maxMoves = Math.max(0, ...used.map((e) => e.moves))
  const edges: Edge<JourneyEdgeData>[] = [...used, ...linkedOnly].map((e) => ({
    id: `${e.from}->${e.to}`,
    source: e.from,
    target: e.to,
    type: 'journey',
    data: {
      moves: e.moves,
      linked: e.linked,
      hasScan,
      width: edgeWidth(e.moves, maxMoves),
      onIssue: issuePages.has(e.to) && e.moves > 0,
      points: movePoints(e.from, e.to, e.moves),
    },
  }))

  return { mode: 'flow', nodes, edges, width: maxX, height: maxY }

  function movePoints(from: string, to: string, moves: number): JourneyPoint[] | undefined {
    if (moves <= 0) return undefined
    const edge = g.edge(from, to) as { points?: { x: number; y: number }[] } | undefined
    const raw = edge?.points
    if (!raw || raw.length === 0) return undefined
    return raw.map((p) => ({ x: p.x, y: p.y }))
  }

  function toNode(n: JourneyNode, x: number, y: number): Node<JourneyNodeData> {
    return {
      id: n.path,
      type: 'journey-page',
      position: { x, y },
      width: JOURNEY_NODE_SIZE.width,
      height: JOURNEY_NODE_SIZE.height,
      draggable: false,
      connectable: false,
      data: {
        node: n,
        severity: nodeSeverity(n, findings),
        isRoot: n.path === map.rootPath,
        share: totalViews > 0 ? n.visits / totalViews : 0,
      },
    }
  }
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

function sitemapLayout(map: JourneyMap, hasScan: boolean, findings: JourneyFinding[]): JourneyLayout {
  const paths = map.nodes.map((n) => n.path)
  const parents = sitemapParents(paths, map.rootPath)
  const byPath = new Map(map.nodes.map((n) => [n.path, n]))
  const level = (p: string): number => {
    let d = 0
    for (let at = p; parents.has(at) && d < 50; at = parents.get(at)!) d++
    return d
  }
  // Order: depth first from the start page, so siblings sit together.
  const children = new Map<string, string[]>()
  for (const [child, parent] of parents) children.set(parent, [...(children.get(parent) ?? []), child])
  for (const list of children.values()) list.sort()
  const order: string[] = []
  const visit = (p: string) => {
    order.push(p)
    for (const c of children.get(p) ?? []) visit(c)
  }
  for (const p of [...paths].filter((x) => !parents.has(x)).sort()) visit(p)

  const levels = new Map<number, string[]>()
  for (const p of order) levels.set(level(p), [...(levels.get(level(p)) ?? []), p])
  const rowH = JOURNEY_NODE_SIZE.height + ROW_GAP
  const colW = JOURNEY_NODE_SIZE.width + COLUMN_GAP / 2
  const tallest = Math.min(SITEMAP_MAX_ROWS, Math.max(...[...levels.values()].map((l) => l.length)))
  const positions = new Map<string, { x: number; y: number }>()
  let x = 0
  for (const d of [...levels.keys()].sort((a, b) => a - b)) {
    const items = levels.get(d)!
    const cols = Math.ceil(items.length / SITEMAP_MAX_ROWS)
    const rows = Math.min(items.length, SITEMAP_MAX_ROWS)
    const top = ((tallest - rows) * rowH) / 2
    items.forEach((p, i) => {
      positions.set(p, { x: x + Math.floor(i / SITEMAP_MAX_ROWS) * colW, y: top + (i % SITEMAP_MAX_ROWS) * rowH })
    })
    x += cols * colW + COLUMN_GAP / 2
  }

  const totalViews = map.nodes.reduce((sum, n) => sum + n.visits, 0)
  const nodes: Node<JourneyNodeData>[] = order.map((p) => {
    const n = byPath.get(p)!
    const pos = positions.get(p)!
    return {
      id: p,
      type: 'journey-page',
      position: pos,
      width: JOURNEY_NODE_SIZE.width,
      height: JOURNEY_NODE_SIZE.height,
      draggable: false,
      connectable: false,
      data: { node: n, severity: nodeSeverity(n, findings), isRoot: p === map.rootPath, share: totalViews > 0 ? n.visits / totalViews : 0 },
    }
  })
  const edges: Edge<JourneyEdgeData>[] = [...parents].map(([child, parent]) => ({
    id: `${parent}->${child}`,
    source: parent,
    target: child,
    type: 'journey',
    data: { moves: 0, linked: true, hasScan, width: 1, onIssue: false, tree: true },
  }))
  const width = Math.max(0, ...nodes.map((n) => n.position.x + JOURNEY_NODE_SIZE.width))
  const height = Math.max(0, ...nodes.map((n) => n.position.y + JOURNEY_NODE_SIZE.height))
  return { mode: 'sitemap', nodes, edges, width, height }
}
