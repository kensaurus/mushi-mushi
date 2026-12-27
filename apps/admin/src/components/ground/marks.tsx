/**
 * FILE: apps/admin/src/components/ground/marks.tsx
 * PURPOSE: What stands on the ground (ADR 0168): a bug, a live fix's flag, a confirmed fix's tree. Each one is
 *          something that was counted; nothing here is drawn for looks. `i` is its turn in the one entrance
 *          (styles/components.css, "THE GROUND").
 */

import type { CSSProperties } from 'react'
import { SEVERITIES, type SeverityKey } from '../../lib/projectHome'

/** @internal Exported for tests. */
export const BUG_FILL: Record<SeverityKey, string> = {
  critical: 'fill-ground-bug-critical',
  high: 'fill-ground-bug-high',
  medium: 'fill-ground-bug-medium',
  low: 'fill-ground-bug-low',
  unrated: 'fill-ground-bug-unrated',
}

/** Any other word a server sends has no colour of its own. */
export function severityKey(severity: string | null | undefined): SeverityKey {
  return SEVERITIES.find((s) => s === severity) ?? 'unrated'
}

const turn = (i: number) => ({ '--i': i }) as CSSProperties

/** `plain`: a small one, without the legs and feelers that turn a heap into scribble. */
function BugShape({ severity, plain }: { severity: SeverityKey; plain: boolean }) {
  return (
    <>
      {plain ? null : <path d="M-8-1l-3 4M-2-1l-1 4M5-1l2 4" className="fill-none stroke-ground-ink" strokeWidth={1.8} strokeLinecap="round" />}
      <circle cx={10} cy={-6} r={4.6} className="fill-ground-ink" />
      {plain ? null : <path d="M12-10q2-5 5-5M14-8q4-3 6-1" className="fill-none stroke-ground-ink" strokeWidth={1.4} strokeLinecap="round" />}
      <path d="M-12-1a11.5 12.5 0 0 1 23 0z" className={`${BUG_FILL[severity]} stroke-ground-ink`} strokeWidth={1.8} />
      <path d="M-1-13V-1" className="stroke-ground-ink" strokeWidth={1.3} />
      <circle cx={-6.5} cy={-6} r={1.9} className="fill-ground-ink" />
      <circle cx={4.5} cy={-7} r={1.9} className="fill-ground-ink" />
    </>
  )
}

/** A bug on the ground, facing the way out. `tilt` in degrees on a slope. */
export function Bug({ x, y, size, severity, i = 0, tilt = 0, plain = false }: { x: number; y: number; size: number; severity: SeverityKey; i?: number; tilt?: number; plain?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${tilt}) scale(${size / 26})`}>
      <g className="ground-bug" style={turn(i)}><BugShape severity={severity} plain={plain} /></g>
    </g>
  )
}

/** The same bug beside a number, so the picture has its key where its numbers are. */
export function BugMark({ severity }: { severity: SeverityKey }) {
  return (
    <svg viewBox="-14 -18 36 23" width={22} height={14} aria-hidden="true" className="shrink-0">
      {/* The ink is for the picture; on the dark soil the bug has a light edge. */}
      <path d="M-12-1a11.5 12.5 0 0 1 23 0z" className={`${BUG_FILL[severity]} stroke-on-deep`} strokeWidth={2.2} />
      <circle cx={11} cy={-6} r={4.4} className="fill-on-deep" />
      <path d="M-1-12V-1" className="stroke-ground-deep" strokeWidth={1.6} />
      <circle cx={-6} cy={-6} r={2} className="fill-ground-deep" />
      <circle cx={4.5} cy={-6} r={2} className="fill-ground-deep" />
    </svg>
  )
}

export function Flag({ x, y, i = 0 }: { x: number; y: number; i?: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="ground-up" style={turn(i)}>
        <path d="M0 1V-26" className="stroke-ground-ink" strokeWidth={2.2} strokeLinecap="round" />
        <path d="M1-26h12l-3 4.5 3 4.5H1z" className="fill-ground-flag stroke-ground-ink" strokeWidth={1.5} strokeLinejoin="round" />
      </g>
    </g>
  )
}

export function Tree({ x, y, scale = 0.7, i = 0 }: { x: number; y: number; scale?: number; i?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <g className="ground-up" style={turn(i)}>
        <path d="M0 2V-18" className="stroke-ground-wood" strokeWidth={3} />
        <path d="M0-52C15-40 17-20 0-14C-17-20-15-40 0-52Z" className="fill-ground-leaf stroke-ground-ink" strokeWidth={1.6} />
        <path d="M0-42V-16M0-26l6-6M0-22l-6-6" className="fill-none stroke-ground-ink opacity-60" strokeWidth={1} />
      </g>
    </g>
  )
}
