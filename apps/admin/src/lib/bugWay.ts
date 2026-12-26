/**
 * FILE: apps/admin/src/lib/bugWay.ts
 * PURPOSE: The one drawn form of a bug's way, as numbers (no colour, no React), so every size and every
 *          surface draws the same line.
 *
 *          An app runs level. A report makes the line fall. It stays down while the cause is looked for,
 *          climbs while the fix is written, is level again once the fix is live, and ends in a seal when
 *          somebody has seen it work. So height is the state of the app, and the gap to the level line is
 *          what is still broken.
 */

export const WAY_STEPS = ['received', 'classified', 'fixing', 'live', 'confirmed'] as const
export type WayStep = (typeof WAY_STEPS)[number]

/** Where each step stands: `x` as a share of the width, `down` as a share of the depth (0 level, 1 lowest). */
export const WAY_AT: Record<WayStep, { x: number; down: number }> = {
  received: { x: 0.11, down: 1 },
  classified: { x: 0.33, down: 1 },
  fixing: { x: 0.52, down: 0.5 },
  live: { x: 0.71, down: 0 },
  confirmed: { x: 0.9, down: 0 },
}

/** One weight for the whole line, at every size but the size of a word. */
export const WAY_WEIGHT = 2.5

export interface WayBox {
  width: number
  /** The y of the level line and of the floor, in px. */
  top: number
  floor: number
  /** Corner rounding, in px. */
  round: number
}

type Point = readonly [number, number]

const xOf = (box: WayBox, step: WayStep) => WAY_AT[step].x * box.width
const yOf = (box: WayBox, step: WayStep) => box.top + WAY_AT[step].down * (box.floor - box.top)

/** The fall is steep and the climb is not: things break at once and are repaired step by step. */
const fallWidth = (box: WayBox) => Math.min((box.floor - box.top) * 0.35, box.width * 0.05)
/** The climb starts and ends a little way off its steps, so their marks stand on level ground. */
const CLIMB = { from: 0.4, to: 0.64 }

function corners(box: WayBox): Point[] {
  return [
    [0, box.top],
    [xOf(box, 'received') - fallWidth(box) * 1.6, box.top],
    [xOf(box, 'received') - fallWidth(box) * 0.6, box.floor],
    [CLIMB.from * box.width, box.floor],
    [CLIMB.to * box.width, box.top],
    [box.width, box.top],
  ]
}

const r = (n: number) => Math.round(n * 100) / 100

/** A polyline with its inner corners rounded. */
function smooth(points: readonly Point[], round: number): string {
  let d = `M${r(points[0]![0])} ${r(points[0]![1])}`
  for (let i = 1; i < points.length - 1; i++) {
    const [ax, ay] = points[i - 1]!
    const [bx, by] = points[i]!
    const [cx, cy] = points[i + 1]!
    const inLen = Math.hypot(bx - ax, by - ay)
    const outLen = Math.hypot(cx - bx, cy - by)
    const k = Math.min(round, inLen / 2, outLen / 2)
    const p: Point = [bx - ((bx - ax) / inLen) * k, by - ((by - ay) / inLen) * k]
    const q: Point = [bx + ((cx - bx) / outLen) * k, by + ((cy - by) / outLen) * k]
    d += `L${r(p[0])} ${r(p[1])}Q${r(bx)} ${r(by)} ${r(q[0])} ${r(q[1])}`
  }
  const last = points[points.length - 1]!
  return `${d}L${r(last[0])} ${r(last[1])}`
}

/** The whole way. */
export function wayPath(box: WayBox): string {
  return smooth(corners(box), box.round)
}

/** The way as far as `step`. Confirmed is the whole of it. */
export function wayPathTo(box: WayBox, step: WayStep): string {
  if (step === 'confirmed') return wayPath(box)
  const at: Point = [xOf(box, step), yOf(box, step)]
  return smooth([...corners(box).filter(([x]) => x < at[0]), at], box.round)
}

/** The climb a failed fix run tried: from Classified up to Fixing. */
export function wayTryPath(box: WayBox): string {
  return smooth([[xOf(box, 'classified'), box.floor], [CLIMB.from * box.width, box.floor], [xOf(box, 'fixing'), yOf(box, 'fixing')]], box.round)
}

/** A bug that came back falls from Live to the floor again, and starts over at Classified. */
export function wayBackPath(box: WayBox): string {
  const x = xOf(box, 'live')
  return smooth([[x, box.top], [x + fallWidth(box) * 0.6, box.floor], [xOf(box, 'classified'), box.floor]], box.round)
}

/** What is broken: the area between the level line and the way. */
export function wayGapPath(box: WayBox): string {
  const c = corners(box)
  return `${smooth(c.slice(1, 5), box.round)}Z`
}

export function wayPoint(box: WayBox, step: WayStep): { x: number; y: number } {
  return { x: r(xOf(box, step)), y: r(yOf(box, step)) }
}

/** The way's floor and its climb, as shares of the width: where a picture of many bugs has its places. */
export const WAY_FLOOR = { from: WAY_AT.received.x, to: CLIMB.from }
export const WAY_CLIMB = CLIMB

/** The y of the way at a share of its width, from its floor on. */
export function wayYAt(box: WayBox, x: number): number {
  const up = Math.min(1, Math.max(0, (x - CLIMB.from) / (CLIMB.to - CLIMB.from)))
  return r(box.floor - up * (box.floor - box.top))
}

/** It fell again: from Live straight down to the floor, and no further. */
export function wayFallPath(box: WayBox): string {
  const x = xOf(box, 'live')
  return smooth([[x, box.top], [x + fallWidth(box), box.floor], [x + fallWidth(box) + box.round * 2, box.floor]], box.round)
}
