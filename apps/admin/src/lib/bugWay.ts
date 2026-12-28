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

/** One weight for the whole line, at every size. */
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

/** Where the line falls, as a share of the width. */
const FALL_AT = 0.11
/** The fall is steep and the climb is not: things break at once and are repaired step by step. */
const fallWidth = (box: WayBox) => Math.min((box.floor - box.top) * 0.35, box.width * 0.05)
/** The climb starts and ends a little way off its steps, so what stands there stands on level ground. */
const CLIMB = { from: 0.4, to: 0.64 }

function corners(box: WayBox): Point[] {
  return [
    [0, box.top],
    [FALL_AT * box.width - fallWidth(box) * 1.6, box.top],
    [FALL_AT * box.width - fallWidth(box) * 0.6, box.floor],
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
