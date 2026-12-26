/**
 * FILE: apps/admin/src/lib/codebaseHeat.ts
 * PURPOSE: "Where the bugs are" (2026-12-02, B5): Map → Heat on /explore.
 *          GET /codebase/heat returns every indexed file with its lines and
 *          the open reports, fix attempts and findings that point at it.
 *          This file turns that into one folder's tiles and lays them out as
 *          a squarified treemap (Bruls, Huizing and van Wijk, 2000), written
 *          here rather than adding d3-hierarchy for one function.
 */

export interface CodebaseHeatResponse {
  paths: string[]
  lines: number[]
  reports: number[]
  fixes: number[]
  findings: number[]
  report_list: Array<{ id: string; summary: string | null; severity: string | null; status: string | null; paths: number[] }>
  unplaced_reports: number
  source: 'file_graph' | 'index_rows'
  /** True when the index was too big to read in full before the first analysis. */
  partial?: boolean
  window_days: number
  considered: { reports: number; fixes: number; findings: number }
}

export interface HeatTile {
  key: string
  kind: 'folder' | 'file' | 'more'
  /** Last path segment, or "N smaller files". */
  name: string
  /** Full repo path ('' for the "more" tile). */
  path: string
  lines: number
  /** Open reports pointing at anything inside (each report once). */
  reports: number
  /** Fix attempts that changed files inside (summed per file). */
  fixes: number
  findings: number
  files: number
}

/**
 * Tiles drawn per folder; the rest fold into one "N smaller files" tile.
 */
export const MAX_HEAT_TILES = 60

/**
 * The tiles directly under `prefix` ('' = repo root), biggest first. A
 * folder holding a single folder opens straight through it, so a repo whose
 * code all sits in `src/` does not start on one tile. Returns the prefix
 * actually shown.
 */
export function heatTiles(heat: CodebaseHeatResponse, prefix: string, max = MAX_HEAT_TILES): { prefix: string; tiles: HeatTile[] } {
  let at = prefix
  for (let guard = 0; guard < 64; guard++) {
    const tiles = childTiles(heat, at)
    if (tiles.length === 1 && tiles[0].kind === 'folder') {
      at = tiles[0].path
      continue
    }
    return { prefix: at, tiles: capTiles(tiles, max) }
  }
  return { prefix: at, tiles: capTiles(childTiles(heat, at), max) }
}

function childTiles(heat: CodebaseHeatResponse, prefix: string): HeatTile[] {
  const base = prefix ? `${prefix}/` : ''
  const byKey = new Map<string, HeatTile>()
  const keyOfIndex = new Map<number, string>()
  heat.paths.forEach((p, i) => {
    if (!p.startsWith(base)) return
    const rest = p.slice(base.length)
    const slash = rest.indexOf('/')
    const isFile = slash < 0
    const name = isFile ? rest : rest.slice(0, slash)
    const key = `${isFile ? 'f' : 'd'}:${name}`
    keyOfIndex.set(i, key)
    const t = byKey.get(key) ?? {
      key,
      kind: isFile ? ('file' as const) : ('folder' as const),
      name,
      path: base + name,
      lines: 0,
      reports: 0,
      fixes: 0,
      findings: 0,
      files: 0,
    }
    t.lines += heat.lines[i] ?? 0
    t.fixes += heat.fixes[i] ?? 0
    t.findings += heat.findings[i] ?? 0
    t.files += 1
    byKey.set(key, t)
  })
  // Reports once per tile, even when they touch several files inside it.
  for (const r of heat.report_list) {
    const hit = new Set<string>()
    for (const i of r.paths) {
      const k = keyOfIndex.get(i)
      if (k) hit.add(k)
    }
    for (const k of hit) byKey.get(k)!.reports++
  }
  return [...byKey.values()].sort((a, b) => b.lines - a.lines || b.files - a.files || (a.name < b.name ? -1 : 1))
}

function capTiles(tiles: HeatTile[], max: number): HeatTile[] {
  if (tiles.length <= max) return tiles
  const kept = tiles.slice(0, max - 1)
  const rest = tiles.slice(max - 1)
  const files = rest.reduce((n, t) => n + t.files, 0)
  kept.push({
    key: 'more',
    kind: 'more',
    name: `${files} smaller file${files === 1 ? '' : 's'}`,
    path: '',
    lines: rest.reduce((n, t) => n + t.lines, 0),
    // Upper bound: a report on two of these counts twice. Only shown as a tint.
    reports: rest.reduce((n, t) => n + t.reports, 0),
    fixes: rest.reduce((n, t) => n + t.fixes, 0),
    findings: rest.reduce((n, t) => n + t.findings, 0),
    files,
  })
  return kept
}

export interface HeatRect {
  x: number
  y: number
  w: number
  h: number
}

/** Worst aspect ratio in a row laid along a side of length `side`. */
function worst(row: readonly number[], side: number): number {
  let sum = 0
  let max = 0
  let min = Infinity
  for (const a of row) {
    sum += a
    if (a > max) max = a
    if (a < min) min = a
  }
  const s2 = side * side
  const sum2 = sum * sum
  return Math.max((s2 * max) / sum2, sum2 / (s2 * min))
}

/**
 * Squarified treemap of `values` (sorted biggest first) in a w×h box. Rects
 * come back in input order. Zero and negative values get a floor of 1 so
 * empty files still show as a sliver rather than vanish.
 */
export function squarify(values: readonly number[], width: number, height: number): HeatRect[] {
  const out: HeatRect[] = []
  if (values.length === 0 || width <= 0 || height <= 0) return out
  const v = values.map((x) => (Number.isFinite(x) && x > 0 ? x : 1))
  const total = v.reduce((a, b) => a + b, 0)
  const areas = v.map((x) => (x / total) * width * height)
  let rx = 0
  let ry = 0
  let rw = width
  let rh = height
  let i = 0
  while (i < areas.length) {
    const side = Math.min(rw, rh)
    if (side <= 1e-9) {
      for (; i < areas.length; i++) out.push({ x: rx, y: ry, w: 0, h: 0 })
      break
    }
    const row = [areas[i++]]
    while (i < areas.length && worst([...row, areas[i]], side) <= worst(row, side)) row.push(areas[i++])
    const sum = row.reduce((a, b) => a + b, 0)
    if (rw >= rh) {
      // A column on the left.
      const cw = sum / rh
      let y = ry
      for (const a of row) {
        const h = a / cw
        out.push({ x: rx, y, w: cw, h })
        y += h
      }
      rx += cw
      rw -= cw
    } else {
      // A row along the top.
      const rowH = sum / rw
      let x = rx
      for (const a of row) {
        const w = a / rowH
        out.push({ x, y: ry, w, h: rowH })
        x += w
      }
      ry += rowH
      rh -= rowH
    }
  }
  return out
}

export interface HotFile {
  path: string
  lines: number
  reports: number
  fixes: number
  findings: number
}

/** Files under `prefix` with open reports, fixes or findings: most reports first. */
export function hottestFiles(heat: CodebaseHeatResponse, prefix: string, limit = 8): HotFile[] {
  const base = prefix ? `${prefix}/` : ''
  const out: HotFile[] = []
  heat.paths.forEach((path, i) => {
    if (!path.startsWith(base)) return
    const f = { path, lines: heat.lines[i] ?? 0, reports: heat.reports[i] ?? 0, fixes: heat.fixes[i] ?? 0, findings: heat.findings[i] ?? 0 }
    if (f.reports + f.fixes + f.findings > 0) out.push(f)
  })
  return out
    .sort((a, b) => b.reports - a.reports || b.fixes - a.fixes || b.findings - a.findings || b.lines - a.lines)
    .slice(0, limit)
}

/**
 * The folder under `prefix` whose own files have the most open reports, each report counted once
 * per folder, or null when no report points at a file here. A tie goes to the smaller folder.
 */
export function hottestFolder(heat: CodebaseHeatResponse, prefix: string): { path: string; reports: number; of: number } | null {
  const base = prefix ? `${prefix}/` : ''
  const counts = new Map<string, number>()
  let of = 0
  for (const r of heat.report_list) {
    const dirs = new Set<string>()
    for (const i of r.paths) {
      const p = heat.paths[i]
      if (p?.startsWith(base)) dirs.add(p.slice(0, Math.max(0, p.lastIndexOf('/'))))
    }
    if (dirs.size > 0) of++
    for (const d of dirs) counts.set(d, (counts.get(d) ?? 0) + 1)
  }
  if (counts.size === 0) return null
  const lines = new Map<string, number>()
  heat.paths.forEach((p, i) => {
    const d = p.slice(0, Math.max(0, p.lastIndexOf('/')))
    if (counts.has(d)) lines.set(d, (lines.get(d) ?? 0) + (heat.lines[i] ?? 0))
  })
  const [path, reports] = [...counts].sort((a, b) => b[1] - a[1] || (lines.get(a[0]) ?? 0) - (lines.get(b[0]) ?? 0) || (a[0] < b[0] ? -1 : 1))[0]!
  return { path, reports, of }
}

/** The open reports that point at one file. */
export function reportsForFile(heat: CodebaseHeatResponse, path: string): CodebaseHeatResponse['report_list'] {
  const i = heat.paths.indexOf(path)
  if (i < 0) return []
  return heat.report_list.filter((r) => r.paths.includes(i))
}
