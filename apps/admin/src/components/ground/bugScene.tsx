/**
 * FILE: apps/admin/src/components/ground/bugScene.tsx
 * PURPOSE: One bug on the ground, drawn large (ADR 0168, 0169): the same places as the small picture in its row
 *          (components/bug/StateMark). It lies in a dark hole while nobody knows the cause, a ladder comes once
 *          there is a likely one, it climbs while the fix is written, and a flag or a tree stands after that.
 */

import type { ReactNode } from 'react'
import type { BugPlace } from '../../lib/bugLook'
import type { WayStep } from '../../lib/bugWay'
import { FIX_PLACES, fixGround, groundPath, levelGround, type Point } from '../../lib/groundShape'
import { severityLook } from '../../lib/severityTraffic'
import type { GroundScene } from './GroundBand'
import { Bug, Flag, Tree } from './marks'

const BUG = 42

const Question = ({ x, y }: { x: number; y: number }) => (
  <path d="M-3-7.5a3 3 0 1 1 4.6 2.6q-1.6.9-1.6 2.4M0 0v.1" transform={`translate(${x} ${y}) scale(2.3)`} className="fill-none stroke-on-deep" strokeWidth={2} strokeLinecap="round" />
)

/** The way out: dashed while the cause is only a weak clue. */
function Ladder({ x, foot, top, dashed }: { x: number; foot: number; top: number; dashed: boolean }) {
  const rungs = Array.from({ length: Math.max(0, Math.floor((foot - top - 6) / 10)) }, (_, i) => `M${x} ${foot - 9 - i * 10}h14`).join('')
  return <path d={`M${x} ${foot}V${top}M${x + 14} ${foot}V${top}${rungs}`} className="fill-none stroke-ground-ink" strokeWidth={2.6} strokeLinecap="round" strokeDasharray={dashed ? '4 5' : undefined} />
}

const Sheet = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y}) scale(2.2)`} className="stroke-ground-ink">
    <path d="M0 0V-15H9L13-11V0Z" className="fill-ground-paper" strokeWidth={1.2} strokeLinejoin="round" />
    <path d="M3.2-9H9.5M3.2-6H9.5M3.2-3H7.5" strokeWidth={0.9} />
  </g>
)

/** It waits for a person: the console's disc for "your move". */
const Person = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`}>
    <circle r={13} className="fill-fg" />
    <circle cy={-3.6} r={3.8} className="fill-surface-raised" />
    <path d="M-7 7.4a7 6.4 0 0 1 14 0z" className="fill-surface-raised" />
  </g>
)

export function bugScene({ severity, place, step }: { severity: string | null; place: BugPlace; /** Null for a bug closed without a fix. */ step: WayStep | null }) {
  return ({ w, h, ground }: { w: number; h: number; ground: (points: readonly Point[]) => (x: number) => number }): GroundScene => {
    const points = step ? fixGround(w, h) : levelGround(w, h)
    const y = ground(points)
    const at = step ? FIX_PLACES[step] * w + BUG / 2 : 0
    const key = severityLook(severity).key
    const bug = (x: number, more?: { tilt?: number }) => <Bug x={x} y={y(x) - 1} size={BUG} severity={key} {...more} />
    const slope = (x: number) => (Math.atan2(y(x + 6) - y(x - 6), 12) * 180) / Math.PI
    // The hole under the level line: where the bug came from and where it climbs out.
    const dark = (faint: boolean) => <path d={`${groundPath(points.slice(1, 5))}Z`} className={`fill-ground-deep ${faint ? 'opacity-35' : 'opacity-85'}`} />
    const ladder = (dashed: boolean) => <Ladder x={0.35 * w} foot={h - 18} top={h - 84} dashed={dashed} />
    const marks = (): ReactNode => {
      if (!step) return null
      switch (place) {
        case 'no_cause':
          return <>{dark(false)}{bug(at)}<Question x={at + 46} y={y(at) - 10} /></>
        case 'weak':
          return <>{dark(true)}{ladder(true)}{bug(at)}</>
        case 'likely':
          return <>{ladder(false)}{bug(at)}</>
        case 'check':
          return <>{bug(at)}<Sheet x={0.34 * w} y={y(0.34 * w)} /></>
        case 'you':
          return <>{bug(at, { tilt: slope(at) })}<Person x={at + 34} y={y(at) - 40} /></>
        case 'review':
          return <><Sheet x={0.47 * w} y={y(0.47 * w) + 4} />{bug(0.57 * w + BUG / 2)}</>
        case 'failed':
          return <>{bug(0.24 * w + BUG / 2)}<path d={`M${0.46 * w} ${y(0.46 * w) - 34}l18 18m0-18l-18 18`} className="fill-none stroke-danger" strokeWidth={5} strokeLinecap="round" /></>
        case 'merged':
          // In the code, and nobody has seen it in the app: a flag that has not got its colour.
          return <g className="opacity-60" transform={`translate(${0.6 * w} ${y(0.6 * w)})`}><path d="M0 1V-30" className="stroke-ground-ink" strokeWidth={2.4} strokeLinecap="round" /><path d="M1-30h16l-4 5.5 4 5.5H1z" className="fill-ground-paper stroke-ground-ink" strokeWidth={1.5} strokeDasharray="3 2.4" /></g>
        case 'live':
          return <Flag x={at} y={y(at)} />
        case 'confirmed':
          return <Tree x={at} y={y(at)} />
        case 'closed':
          return null
        default:
          return bug(at, { tilt: slope(at) })
      }
    }
    return {
      points,
      marks: marks(),
      kenji: { at: (place === 'confirmed' ? 0.72 : 0.84) * w, pose: place === 'live' || place === 'confirmed' ? 'allclear' : place === 'fixing' ? 'laptop' : 'magnify', small: true },
    }
  }
}
