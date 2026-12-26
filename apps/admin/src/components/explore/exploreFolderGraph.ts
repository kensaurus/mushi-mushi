/**
 * FILE: apps/admin/src/components/explore/exploreFolderGraph.ts
 * PURPOSE: The Explore graph as folders that open (2026-12-02, B1).
 *
 * A repo of 5,000 files drawn file by file is a wall of chips with edges
 * nobody can follow, and placing files in fixed layer columns ignored the
 * edges. This module:
 *   - rolls files up into folders: a file shows as itself only when every
 *     folder above it is open; otherwise it counts toward the highest closed
 *     folder on its path;
 *   - opens folders by itself until the picture holds about 40 boxes,
 *     largest folder first, and skips folders that hold only one folder;
 *   - sums file-to-file imports into one edge per pair of boxes, with a count;
 *   - lays the boxes out left to right along the edges (dagre), so an
 *     importer sits left of what it imports.
 * Pure apart from dagre, so it is unit-tested without React Flow.
 */

import dagre from '@dagrejs/dagre'
import type { ExploreEdge, ExploreLayer, ExploreNode } from './exploreTypes'

interface FolderBox {
  /** `dir:<path>` for a folder, the file node's id for a file. */
  id: string
  kind: 'folder' | 'file'
  path: string
  label: string
  /** Files inside (1 for a file). */
  fileCount: number
  /** The most common layer of the files inside. */
  layer: ExploreLayer
  /** The file node, for a file box. */
  node?: ExploreNode
}

interface FolderEdge {
  id: string
  source: string
  target: string
  /** File-to-file imports this edge stands for. */
  count: number
}

export interface FolderView {
  boxes: FolderBox[]
  edges: FolderEdge[]
  /** Folders that are open, outermost first (what the breadcrumbs show). */
  open: string[]
}

/** Boxes the automatic opening aims for. */
export const AUTO_OPEN_TARGET = 40
/** The same on a phone (390 px): about a dozen boxes stay readable. */
export const AUTO_OPEN_TARGET_NARROW = 12
/** @internal Exported for tests. The most boxes it opens to when the first picture would be one to three boxes. */
export const AUTO_OPEN_HARD_CAP = 80
/** Above this many boxes the layout skips dagre and uses a grid. */
const DAGRE_MAX_BOXES = 400

const FOLDER_BOX = { width: 200, height: 48 } as const
const FILE_BOX = { width: 210, height: 44 } as const

interface FolderInfo {
  path: string
  files: number
  childFolders: Set<string>
  childFiles: number
}

function parentOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i === -1 ? '' : path.slice(0, i)
}

/** Every folder with its direct children. The root folder is ''. */
function folderTree(nodes: readonly ExploreNode[]): Map<string, FolderInfo> {
  const tree = new Map<string, FolderInfo>()
  const get = (path: string): FolderInfo => {
    let f = tree.get(path)
    if (!f) {
      f = { path, files: 0, childFolders: new Set(), childFiles: 0 }
      tree.set(path, f)
    }
    return f
  }
  get('')
  for (const n of nodes) {
    let dir = parentOf(n.metadata.file_path)
    get(dir).childFiles++
    let child: string | null = null
    for (;;) {
      const f = get(dir)
      f.files++
      if (child !== null) f.childFolders.add(child)
      if (dir === '') break
      child = dir
      dir = parentOf(dir)
    }
  }
  return tree
}

/** A folder holding exactly one folder and no files is opened through. */
function passThrough(f: FolderInfo | undefined): boolean {
  return !!f && f.childFiles === 0 && f.childFolders.size === 1
}

/** The box a file belongs to, given the open folders. */
function unitOf(filePath: string, open: ReadonlySet<string>, tree: Map<string, FolderInfo>): string {
  const segs = filePath.split('/')
  let dir = ''
  for (let i = 0; i < segs.length - 1; i++) {
    dir = dir ? `${dir}/${segs[i]}` : segs[i]
    if (!open.has(dir) && !passThrough(tree.get(dir))) return `dir:${dir}`
  }
  return ''
}

/** How many boxes `open` shows. */
function countBoxes(open: ReadonlySet<string>, tree: Map<string, FolderInfo>, nodes: readonly ExploreNode[]): number {
  const units = new Set<string>()
  for (const n of nodes) units.add(unitOf(n.metadata.file_path, open, tree) || n.id)
  return units.size
}

/**
 * Folders to open so the first picture has about `target` boxes: the
 * biggest closed folder opens first, as long as the total stays within the
 * target. A small repo opens all the way down to its files.
 */
export function autoOpenFolders(
  nodes: readonly ExploreNode[],
  target = AUTO_OPEN_TARGET,
): Set<string> {
  const tree = folderTree(nodes)
  const open = new Set<string>()
  if (nodes.length === 0) return open
  // Closed folders shown as boxes, with their file counts.
  const closed = new Map<string, number>()
  for (const n of nodes) {
    const u = unitOf(n.metadata.file_path, open, tree)
    if (u) closed.set(u.slice(4), (closed.get(u.slice(4)) ?? 0) + 1)
  }
  let boxes = countBoxes(open, tree, nodes)
  /** The box a child folder shows as once its parent opens: through any pass-through chain. */
  const downTo = (dir: string): string => {
    let d = dir
    for (let f = tree.get(d); passThrough(f); f = tree.get(d)) d = [...f!.childFolders][0]
    return d
  }
  for (let guard = 0; guard < 1000; guard++) {
    const candidates = [...closed.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    let opened = false
    for (const [dir] of candidates) {
      const info = tree.get(dir)
      if (!info) continue
      // Opening a folder swaps its box for one box per child (file or folder).
      const delta = info.childFolders.size + info.childFiles - 1
      // A picture of one to three boxes says nothing: a top folder with
      // many children (packages/ in a big monorepo) opens up to the hard cap.
      const limit = boxes <= 3 ? Math.max(target, Math.min(AUTO_OPEN_HARD_CAP, target * 2)) : target
      if (boxes + delta > limit) continue
      open.add(dir)
      closed.delete(dir)
      for (const child of info.childFolders) {
        const shown = downTo(child)
        closed.set(shown, tree.get(shown)?.files ?? 0)
      }
      boxes += delta
      opened = true
      break
    }
    if (!opened) break
  }
  return open
}

function dominantLayer(counts: Map<ExploreLayer, number>): ExploreLayer {
  let best: ExploreLayer = 'other'
  let bestN = -1
  for (const [l, n] of counts) {
    if (n > bestN) {
      best = l
      bestN = n
    }
  }
  return best
}

/** The boxes and summed edges for the open folders. */
export function rollUpGraph(
  nodes: readonly ExploreNode[],
  edges: readonly ExploreEdge[],
  open: ReadonlySet<string>,
): FolderView {
  const tree = folderTree(nodes)
  const unitById = new Map<string, string>()
  const folders = new Map<string, { files: number; layers: Map<ExploreLayer, number> }>()
  const boxes: FolderBox[] = []
  for (const n of nodes) {
    const u = unitOf(n.metadata.file_path, open, tree)
    if (!u) {
      unitById.set(n.id, n.id)
      boxes.push({
        id: n.id,
        kind: 'file',
        path: n.metadata.file_path,
        label: n.label,
        fileCount: 1,
        layer: n.metadata.layer ?? 'other',
        node: n,
      })
      continue
    }
    unitById.set(n.id, u)
    const f = folders.get(u) ?? { files: 0, layers: new Map() }
    f.files++
    const layer = n.metadata.layer ?? 'other'
    f.layers.set(layer, (f.layers.get(layer) ?? 0) + 1)
    folders.set(u, f)
  }
  for (const [id, f] of [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const path = id.slice(4)
    const parent = parentOf(path)
    // Name it from the nearest open folder down, so `packages/server/src` reads whole.
    let shownFrom = parent
    while (shownFrom && !open.has(shownFrom) && passThrough(tree.get(shownFrom))) shownFrom = parentOf(shownFrom)
    const label = `${shownFrom ? path.slice(shownFrom.length + 1) : path}/`
    boxes.push({ id, kind: 'folder', path, label, fileCount: f.files, layer: dominantLayer(f.layers) })
  }

  const summed = new Map<string, FolderEdge>()
  for (const e of edges) {
    const s = unitById.get(e.source_node_id)
    const t = unitById.get(e.target_node_id)
    if (!s || !t || s === t) continue
    const key = `${s}→${t}`
    const existing = summed.get(key)
    if (existing) existing.count += e.weight ?? 1
    else summed.set(key, { id: key, source: s, target: t, count: e.weight ?? 1 })
  }

  const openList = [...open].filter((d) => tree.has(d)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  return { boxes, edges: [...summed.values()], open: openList }
}

/** Folders above `filePath` that must be open for the file to show as itself. */
export function foldersToReveal(filePath: string): string[] {
  const segs = filePath.split('/')
  const out: string[] = []
  let dir = ''
  for (let i = 0; i < segs.length - 1; i++) {
    dir = dir ? `${dir}/${segs[i]}` : segs[i]
    out.push(dir)
  }
  return out
}

/** Close `dir` and every folder under it. */
export function closeFolder(open: ReadonlySet<string>, dir: string): Set<string> {
  const next = new Set<string>()
  for (const d of open) if (d !== dir && !d.startsWith(`${dir}/`)) next.add(d)
  return next
}

/** Width over height the canvas roughly has; the grid of unconnected boxes aims for it. */
const CANVAS_ASPECT = 1.75
const GRID_CELL = { width: 224, height: 64 } as const

/**
 * Positions, left to right along the edges. Boxes with no edge at all sit in
 * a grid under the connected ones, shaped like the canvas: with few known
 * imports dagre would stack them in one tall column that fits as a strip.
 * Above DAGRE_MAX_BOXES (someone opened everything) a plain grid keeps the
 * page responsive.
 */
export function layoutFolderView(view: FolderView): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  if (view.boxes.length === 0) return positions
  const size = (b: FolderBox) => (b.kind === 'folder' ? FOLDER_BOX : FILE_BOX)
  if (view.boxes.length > DAGRE_MAX_BOXES) {
    const cols = Math.ceil(Math.sqrt(view.boxes.length * 2))
    view.boxes.forEach((b, i) => {
      positions.set(b.id, { x: (i % cols) * (FILE_BOX.width + 24), y: Math.floor(i / cols) * (FILE_BOX.height + 16) })
    })
    return positions
  }
  const linked = new Set<string>()
  for (const e of view.edges) {
    if (e.source === e.target) continue
    linked.add(e.source)
    linked.add(e.target)
  }
  const connected = view.boxes.filter((b) => linked.has(b.id))
  const loose = view.boxes.filter((b) => !linked.has(b.id))

  let bottom = 0
  if (connected.length > 0) {
    const g = new dagre.graphlib.Graph()
    g.setGraph({ rankdir: 'LR', nodesep: 14, ranksep: 70, marginx: 8, marginy: 8 })
    g.setDefaultEdgeLabel(() => ({}))
    for (const b of connected) g.setNode(b.id, { ...size(b) })
    for (const e of view.edges) {
      if (e.source !== e.target) g.setEdge(e.source, e.target, { weight: Math.min(e.count, 20) })
    }
    dagre.layout(g)
    for (const b of connected) {
      const n = g.node(b.id) as { x?: number; y?: number } | undefined
      const s = size(b)
      const pos = { x: (n?.x ?? 0) - s.width / 2, y: (n?.y ?? 0) - s.height / 2 }
      positions.set(b.id, pos)
      bottom = Math.max(bottom, pos.y + s.height)
    }
    bottom += 48
  }
  if (loose.length > 0) {
    const cols = Math.max(1, Math.ceil(Math.sqrt((loose.length * CANVAS_ASPECT * GRID_CELL.height) / GRID_CELL.width)))
    loose.forEach((b, i) => {
      positions.set(b.id, { x: 8 + (i % cols) * GRID_CELL.width, y: bottom + 8 + Math.floor(i / cols) * GRID_CELL.height })
    })
  }
  return positions
}
