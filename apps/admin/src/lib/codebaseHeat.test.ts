/**
 * Map → Heat (B5, 2026-12-02): one folder's tiles, the squarified layout,
 * and the hottest-files list. Reports count once per tile even when they
 * touch several files inside it; a lone folder opens straight through.
 */
import { describe, expect, it } from 'vitest'
import {
  heatTiles,
  hottestFiles,
  MAX_HEAT_TILES,
  reportsForFile,
  squarify,
  type CodebaseHeatResponse,
} from './codebaseHeat'

function heatOf(
  files: Array<[path: string, lines: number, reports?: number, fixes?: number, findings?: number]>,
  reportList: CodebaseHeatResponse['report_list'] = [],
): CodebaseHeatResponse {
  return {
    paths: files.map((f) => f[0]),
    lines: files.map((f) => f[1]),
    reports: files.map((f) => f[2] ?? 0),
    fixes: files.map((f) => f[3] ?? 0),
    findings: files.map((f) => f[4] ?? 0),
    report_list: reportList,
    unplaced_reports: 0,
    source: 'file_graph',
    window_days: 90,
    considered: { reports: reportList.length, fixes: 0, findings: 0 },
  }
}

const report = (id: string, paths: number[]) => ({ id, summary: id, severity: null, status: 'new', paths })

describe('heatTiles', () => {
  const heat = heatOf(
    [
      ['src/app/cart/Cart.tsx', 300, 2],
      ['src/app/cart/price.ts', 100, 1],
      ['src/app/home/Home.tsx', 200],
      ['src/lib/db.ts', 50, 0, 3, 1],
    ],
    // r1 touches both cart files: one report on the cart folder, not two.
    [report('r1', [0, 1]), report('r2', [0])],
  )

  it('opens straight through a folder that holds only one folder', () => {
    const { prefix, tiles } = heatTiles(heat, '')
    expect(prefix).toBe('src')
    expect(tiles.map((t) => [t.kind, t.name, t.lines, t.files])).toEqual([
      ['folder', 'app', 600, 3],
      ['folder', 'lib', 50, 1],
    ])
  })

  it('counts each report once per tile, and sums fixes and findings', () => {
    const { tiles } = heatTiles(heat, 'src')
    expect(tiles.find((t) => t.name === 'app')!.reports).toBe(2)
    expect(tiles.find((t) => t.name === 'lib')).toMatchObject({ reports: 0, fixes: 3, findings: 1 })
    const cart = heatTiles(heat, 'src/app').tiles.find((t) => t.name === 'cart')!
    expect(cart.reports).toBe(2)
    expect(heatTiles(heat, 'src/app/cart').tiles.map((t) => [t.name, t.kind, t.reports])).toEqual([
      ['Cart.tsx', 'file', 2],
      ['price.ts', 'file', 1],
    ])
  })

  it(`folds everything past ${MAX_HEAT_TILES} tiles into one "smaller files" tile`, () => {
    const big = heatOf(Array.from({ length: 200 }, (_, i) => [`f${String(i).padStart(3, '0')}.ts`, 1000 - i] as [string, number]))
    const { tiles } = heatTiles(big, '')
    expect(tiles).toHaveLength(MAX_HEAT_TILES)
    const more = tiles[tiles.length - 1]
    expect(more).toMatchObject({ kind: 'more', files: 200 - (MAX_HEAT_TILES - 1), name: `${200 - (MAX_HEAT_TILES - 1)} smaller files` })
  })

  it('is empty for an empty index', () => {
    expect(heatTiles(heatOf([]), '')).toEqual({ prefix: '', tiles: [] })
  })
})

describe('squarify', () => {
  it('fills the box exactly, with no overlaps, and keeps tiles near square', () => {
    const values = [500, 300, 200, 120, 80, 60, 40, 20, 10, 5]
    const rects = squarify(values, 800, 500)
    const area = rects.reduce((a, r) => a + r.w * r.h, 0)
    expect(area).toBeCloseTo(800 * 500, 3)
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(-1e-6)
      expect(r.y).toBeGreaterThanOrEqual(-1e-6)
      expect(r.x + r.w).toBeLessThanOrEqual(800 + 1e-6)
      expect(r.y + r.h).toBeLessThanOrEqual(500 + 1e-6)
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
        const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
        expect(ox > 1e-6 && oy > 1e-6).toBe(false)
      }
    }
    // Area follows value.
    expect((rects[0].w * rects[0].h) / (800 * 500)).toBeCloseTo(500 / 1335, 5)
    // The biggest tile is not a sliver.
    expect(Math.max(rects[0].w / rects[0].h, rects[0].h / rects[0].w)).toBeLessThan(3)
  })

  it('gives empty files a sliver and handles nothing to draw', () => {
    expect(squarify([10, 0], 100, 100)[1].w * squarify([10, 0], 100, 100)[1].h).toBeGreaterThan(0)
    expect(squarify([], 100, 100)).toEqual([])
    expect(squarify([1, 2], 0, 100)).toEqual([])
  })
})

describe('hottestFiles and reportsForFile', () => {
  const heat = heatOf(
    [
      ['a/x.ts', 10, 1, 0, 0],
      ['a/y.ts', 900, 0, 2, 0],
      ['a/z.ts', 50, 3, 0, 0],
      ['b/w.ts', 10, 5, 0, 0],
      ['a/quiet.ts', 4000],
    ],
    [report('r1', [2, 3]), report('r2', [0])],
  )

  it('lists files in the folder with most reports first, then fixes', () => {
    expect(hottestFiles(heat, 'a').map((f) => f.path)).toEqual(['a/z.ts', 'a/x.ts', 'a/y.ts'])
    expect(hottestFiles(heat, '').map((f) => f.path)[0]).toBe('b/w.ts')
  })

  it('lists the open reports that point at one file', () => {
    expect(reportsForFile(heat, 'a/z.ts').map((r) => r.id)).toEqual(['r1'])
    expect(reportsForFile(heat, 'nope.ts')).toEqual([])
  })
})
