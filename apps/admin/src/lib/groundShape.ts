/**
 * FILE: apps/admin/src/lib/groundShape.ts
 * PURPOSE: The shape of the ground drawn over Home, Fixes and All apps (ADR 0168), as plain numbers: one line
 *          over soil. Open bugs lie in the hole, bugs being fixed climb its side, live fixes stand on the level,
 *          confirmed ones on the hill. components/ground draws it. Heights count up from the picture's lower
 *          edge, so a taller picture has more sky and never a deeper hole.
 */

export type Point = readonly [x: number, y: number]

/** The line through the points: level at each of them, so a hole has a floor and a hill a top. */
export function groundPath(points: readonly Point[]): string {
  return points.reduce((d, [x, y], i) => {
    if (i === 0) return `M${round(x)},${round(y)}`
    const [x0, y0] = points[i - 1]!
    const mid = round((x0 + x) / 2)
    return `${d}C${mid},${round(y0)} ${mid},${round(y)} ${round(x)},${round(y)}`
  }, '')
}

/** The line's height at `x`, so that what stands there touches it. */
export function groundY(points: readonly Point[], x: number): number {
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i]!
    if (x > x1) continue
    const [x0, y0] = points[i - 1]!
    const mid = (x0 + x1) / 2
    let lo = 0
    let hi = 1
    for (let k = 0; k < 20; k++) {
      const t = (lo + hi) / 2
      if (cubic(t, x0, mid, mid, x1) < x) lo = t
      else hi = t
    }
    return cubic((lo + hi) / 2, y0, y0, y1, y1)
  }
  return points[points.length - 1]![1]
}

function cubic(t: number, a: number, b: number, c: number, d: number): number {
  const u = 1 - t
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d
}

const round = (n: number) => Math.round(n * 10) / 10

/** The same "random" numbers every time: stones and grass stay where they are when the page draws again. */
export function steady(seed: number): () => number {
  let s = seed
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

/** Where each group of bugs has its place, as shares of the width. The numbers under the picture use the same. */
export const HOME_PLACES = {
  open: [0.055, 0.35],
  fixing: [0.375, 0.47],
  live: [0.655, 0.815],
  confirmed: [0.85, 0.985],
} as const

export type HomePlace = keyof typeof HOME_PLACES

export function homeGround(w: number, h: number): Point[] {
  return ([[0, 74], [0.02, 74], [0.05, 18], [0.355, 18], [0.48, 68], [0.62, 68], [0.66, 88], [0.815, 88], [0.86, 108], [1, 112]] as const).map(([x, up]) => [x * w, h - up])
}

/** One bug's way: it falls in, is looked at on the floor, climbs, stands level, and the hill is where it is proved. */
export const FIX_PLACES = { received: 0.05, classified: 0.24, fixing: 0.455, live: 0.68, confirmed: 0.9 } as const

export function fixGround(w: number, h: number): Point[] {
  return ([[0, 70], [0.08, 70], [0.15, 18], [0.34, 18], [0.56, 72], [0.77, 72], [0.84, 92], [1, 94]] as const).map(([x, up]) => [x * w, h - up])
}

/** A bug that was closed without a fix is on no way: the ground is level. */
export function levelGround(w: number, h: number): Point[] {
  return ([[0, 70], [0.34, 72], [0.77, 70], [1, 72]] as const).map(([x, up]) => [x * w, h - up])
}

/** What one pile on the ground looks like: marks in rows from the ground up, the row under it full. */
export function pileUp(n: number, [from, to]: readonly [number, number], ground: (x: number) => number, size: number): Point[] {
  const cols = columnsIn(from, to, size)
  return Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / cols)
    const x = from + size / 2 + (i % cols) * size * STEP
    return [x, ground(x) - row * size * 0.62] as const
  })
}

/** Marks stand a little over one another. */
const STEP = 0.86

export function columnsIn(from: number, to: number, size: number): number {
  return Math.max(1, Math.floor((to - from - size) / (size * STEP)) + 1)
}

/** An app's place on the ground of All apps: its sign on the level, its hole beside it. */
export interface AppPlace {
  /** Left edge of its place and its width. */
  x: number
  w: number
  hole: readonly [number, number]
  depth: number
}

/** The narrowest place that still holds an app's name. */
const APP_PLACE = 116
const HOLE_WIDTH = 66
export const APP_LEVEL = 84
const DEEPEST = 70

/** How many apps fit; the list under the picture has all of them. */
export function appsThatFit(width: number, count: number): number {
  return Math.min(count, Math.max(1, Math.floor(width / APP_PLACE)))
}

/** One hole per app, as deep as its rows of bugs. */
export function appPlaces(width: number, rows: readonly number[], rowHeight: number): AppPlace[] {
  const w = Math.min(width / Math.max(rows.length, 1), 190)
  return rows.map((r, i) => {
    const left = i * w + Math.min(52, w * 0.4)
    return { x: i * w, w, hole: [left, left + Math.min(HOLE_WIDTH, w - 61)], depth: r === 0 ? 0 : Math.min(DEEPEST, 12 + r * rowHeight) }
  })
}

export function appsGround(width: number, h: number, places: readonly AppPlace[]): Point[] {
  const level = h - APP_LEVEL
  const points: Point[] = [[0, level]]
  for (const { hole: [from, to], depth } of places) {
    if (depth === 0) continue
    points.push([from - 9, level], [from + 3, level + depth], [to - 3, level + depth], [to + 9, level])
  }
  points.push([width, level])
  return points
}
