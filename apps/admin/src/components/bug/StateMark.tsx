/**
 * FILE: apps/admin/src/components/bug/StateMark.tsx
 * PURPOSE: Where a bug is, as a small piece of the ground (ADR 0168, 0169): it lies in a hole while its cause is
 *          looked for, a ladder comes once there is a likely one, it climbs while the fix is written, and a flag
 *          or a tree stands on level ground after that. Always beside its word (lib/bugLook), so it is hidden
 *          from screen readers.
 */

import type { ReactNode } from 'react'
import type { BugPlace } from '../../lib/bugLook'
import { severityLook } from '../../lib/severityTraffic'

const HOLE = 'M0 8H10C15 8 13 21 19 21H39C45 21 44 8 49 8H60'
const SLOPE = 'M0 21H12C30 21 32 8 47 8H60'
const FLAT = 'M0 15H60'

const LAND: Record<BugPlace, string> = {
  new: HOLE, no_cause: HOLE, weak: HOLE, likely: HOLE,
  you: SLOPE, fixing: SLOPE, failed: SLOPE, review: SLOPE,
  check: FLAT, merged: FLAT, live: FLAT, confirmed: FLAT, closed: FLAT,
}

function Beetle({ x, y, size = 15, turn = 0, fill }: { x: number; y: number; size?: number; turn?: number; fill: string }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${size / 24})`} className="stroke-sev-line">
      <circle cx="10" cy="-6" r="5" className="fill-sev-line" stroke="none" />
      <path d="M-12 0a11.5 13 0 0 1 23 0z" className={fill} strokeWidth="2.6" />
    </g>
  )
}

/** The way out. Dashed while the cause is only a weak clue. */
function Ladder({ dashed = false }: { dashed?: boolean }) {
  return <path d="M35 21V3M41 21V3M35 17h6M35 12h6M35 7h6" className="fill-none stroke-sev-line" strokeWidth="1.7" strokeDasharray={dashed ? '2.5 2.5' : undefined} />
}

const Dark = ({ faint = false }: { faint?: boolean }) => <path d="M11 8C15 8 13 21 19 21H39C45 21 44 8 48 8Z" className={`fill-ground-deep ${faint ? 'opacity-40' : ''}`} />

const Sheet = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`} className="stroke-sev-line">
    <path d="M0 0V-12H8L11-9V0Z" className="fill-ground-paper" strokeWidth="1.5" />
    <path d="M3-7.5H8M3-4H8" strokeWidth="1.3" />
  </g>
)

function onLand(place: BugPlace, fill: string): ReactNode {
  switch (place) {
    case 'new':
      return <Beetle x={14} y={11} turn={48} fill={fill} />
    case 'no_cause':
      return <><Dark /><Beetle x={24} y={21} fill={fill} /><path d="M37 11.5a3 3 0 1 1 4.6 2.6q-1.6.9-1.6 2.4M40 19v.1" className="fill-none stroke-on-deep" strokeWidth="2" strokeLinecap="round" /></>
    case 'weak':
      return <><Dark faint /><Beetle x={23} y={21} fill={fill} /><Ladder dashed /></>
    case 'likely':
      return <><Beetle x={23} y={21} fill={fill} /><Ladder /></>
    case 'check':
      return <><Beetle x={18} y={15} size={13} fill={fill} /><Sheet x={34} y={15} /></>
    case 'you':
      return (
        <>
          <Beetle x={15} y={21} size={14} fill={fill} />
          <circle cx="38" cy="7" r="6.5" className="fill-fg" />
          <circle cx="38" cy="5.1" r="1.9" className="fill-surface-raised" />
          <path d="M34.5 10.6a3.5 3.2 0 0 1 7 0z" className="fill-surface-raised" />
        </>
      )
    case 'fixing':
      return <Beetle x={30} y={15} turn={-32} fill={fill} />
    case 'failed':
      return <><Beetle x={14} y={13} turn={180} size={14} fill={fill} /><path d="M34 1l8 8M42 1l-8 8" className="fill-none stroke-danger" strokeWidth="2.6" strokeLinecap="round" /></>
    case 'review':
      return <><Sheet x={20} y={16} /><Beetle x={47} y={8} size={12} fill={fill} /></>
    case 'merged':
      return <><path d="M28 15V1" className="stroke-sev-line" strokeWidth="2" /><path d="M29 1.6H40L37 5L40 8.4H29Z" className="fill-ground-paper stroke-sev-line" strokeWidth="1.3" strokeDasharray="2 1.6" /></>
    case 'live':
      return <><path d="M28 15V1" className="stroke-sev-line" strokeWidth="2" /><path d="M29 1H42L39 5L42 9H29Z" className="fill-ground-flag stroke-sev-line" strokeWidth="1.3" /></>
    case 'confirmed':
      return <><path d="M30 16V9" className="stroke-ground-wood" strokeWidth="2.5" /><path d="M30-1C38 5 37 12 30 12C23 12 22 5 30-1Z" className="fill-ground-leaf stroke-sev-line" strokeWidth="1.4" /></>
    case 'closed':
      return <path d="M23 10.5H37" className="stroke-fg-muted" strokeWidth="2.6" strokeLinecap="round" />
  }
}

export function StateMark({ place, severity = null, className = 'h-6 w-14' }: { place: BugPlace; /** The bug takes its colour. */ severity?: string | null; className?: string }) {
  const line = LAND[place]
  const shut = place === 'closed'
  return (
    <svg viewBox="0 -1 60 27" aria-hidden="true" data-place={place} className={`shrink-0 overflow-visible ${className}`}>
      <path d={`${line}V26H0Z`} className={shut ? 'fill-surface-overlay' : 'fill-ground-soil'} />
      <path d={line} transform="translate(0 1.8)" className={`fill-none ${shut ? 'stroke-edge' : 'stroke-ground-grass'}`} strokeWidth="3.2" />
      <path d={line} className={`fill-none ${shut ? 'stroke-fg-muted' : 'stroke-ground-ink'}`} strokeWidth="1.7" />
      <g data-on-land="">{onLand(place, severityLook(severity).fill)}</g>
    </svg>
  )
}
