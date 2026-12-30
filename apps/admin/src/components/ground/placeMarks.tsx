/**
 * FILE: apps/admin/src/components/ground/placeMarks.tsx
 * PURPOSE: What stands on the ground of the inner pages: a deploy's flag, a service's pole on the wire, a skill's
 *          plant, a person, a letter, a job's lamp. Each one is something that was counted (ADR 0168). The state is in the
 *          shape as well as the colour: a failed deploy's flag lies on the ground, a lamp that is out is a ring.
 */

import type { CSSProperties } from 'react'

const turn = (i: number) => ({ '--i': i }) as CSSProperties

/** A deploy. `tall`: it carried a fix. `live`: the one people have now. A failed one has fallen over. */
export function DeployFlag({ x, y, ok, tall, live = false, i }: { x: number; y: number; ok: boolean; tall: boolean; live?: boolean; i: number }) {
  if (!ok) {
    return (
      <g transform={`translate(${x} ${y})`}>
        <g className="ground-up" style={turn(i)}>
          <path d="M-13-1 13-8" className="stroke-ground-ink" strokeWidth={2.4} strokeLinecap="round" />
          <path d="M12-8 9 3-3 5 1-5z" className="fill-danger stroke-ground-ink" strokeWidth={1.6} strokeLinejoin="round" />
          <circle cy={-24} r={9.5} className="fill-danger stroke-ground-ink" strokeWidth={1.6} />
          <path d="M-3.6-27.6l7.2 7.2m0-7.2-7.2 7.2" className="stroke-ground-paper" strokeWidth={2.8} strokeLinecap="round" />
        </g>
      </g>
    )
  }
  const h = live ? 62 : tall ? 36 : 20
  const w = live ? 34 : tall ? 15 : 9
  const d = live ? 20 : tall ? 11 : 7
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="ground-up" style={turn(i)}>
        <path d={`M0 1V-${h}`} className="stroke-ground-ink" strokeWidth={live ? 3 : 1.8} strokeLinecap="round" />
        <path d={`M1-${h}H${w + 1}l-${w / 4} ${d / 2} ${w / 4} ${d / 2}H1z`} className="fill-ground-flag stroke-ground-ink" strokeWidth={live ? 2 : 1.3} strokeLinejoin="round" />
      </g>
    </g>
  )
}

/** A pole for a service. The wire is drawn by the scene. */
export function Pole({ x, y, h, off = false, i }: { x: number; y: number; h: number; off?: boolean; i: number }) {
  return (
    <g transform={`translate(${x} ${y})`} className={off ? 'opacity-50' : undefined}>
      <g className="ground-up" style={turn(i)}>
        <path d={`M0 2V-${h}`} className={off ? 'stroke-ground-ink' : 'stroke-ground-wood'} strokeWidth={off ? 2 : 5} strokeDasharray={off ? '4 4' : undefined} />
        {off ? null : <path d={`M-11-${h - 5}H11`} className="stroke-ground-wood" strokeWidth={4} strokeLinecap="round" />}
      </g>
    </g>
  )
}

/** A skill. `fresh`: the last sync changed it, so it is in flower. */
export function Plant({ x, y, size = 1, fresh, i }: { x: number; y: number; size?: number; fresh: boolean; i: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size})`}>
      <g className="ground-up" style={turn(i)}>
        <path d={`M0 1V-${fresh ? 21 : 11}`} className="stroke-ground-ink" strokeWidth={1.5} />
        <path d="M0-4C-7-4-7-10-6-12-1-12 0-8 0-4ZM0-6C6-6 7-12 6-14 1-14 0-10 0-6Z" className="fill-ground-leaf stroke-ground-ink" strokeWidth={0.9} />
        {fresh ? <><circle cy={-24} r={6} className="fill-ground-paper stroke-ground-ink" strokeWidth={1.4} /><circle cy={-24} r={2.2} className="fill-ground-soil" /></> : null}
      </g>
    </g>
  )
}

/** Somebody who reports bugs. */
export function Person({ x, y, i }: { x: number; y: number; i: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="ground-bug" style={turn(i)}>
        <path d="M-7 0C-7-13-5-16 0-16S7-13 7 0Z" className="fill-info stroke-ground-ink" strokeWidth={1.5} />
        <circle cy={-21} r={5.6} className="fill-ground-stone stroke-ground-ink" strokeWidth={1.5} />
      </g>
    </g>
  )
}

export type LetterState = 'told' | 'opened' | 'replied'

/** An answer to somebody who reported a bug: shut, open with its page out, or answered back. */
export function Letter({ x, y, state, i }: { x: number; y: number; state: LetterState; i: number }) {
  return (
    <g transform={`translate(${x} ${y})`} data-letter={state}>
      <g className="ground-up" style={turn(i)}>
        {state === 'replied' ? (
          <>
            <path d="M-10-18H10V-5H-2L-7 0V-5H-10Z" className="fill-ground-flag stroke-ground-ink" strokeWidth={1.5} strokeLinejoin="round" />
            <path d="M-5.5-13.5h11M-5.5-9.5h7" className="fill-none stroke-ground-paper" strokeWidth={1.8} strokeLinecap="round" />
          </>
        ) : (
          <>
            {state === 'opened' ? <path d="M-10-13 0-21 10-13Z" className="fill-ground-stone stroke-ground-ink" strokeWidth={1.5} strokeLinejoin="round" /> : null}
            {state === 'opened' ? <path d="M-6.5-17.5h13V-6h-13z" className="fill-ground-paper stroke-ground-ink" strokeWidth={1.2} /> : null}
            <path d="M-10-13H10V0H-10Z" className={`${state === 'opened' ? 'fill-ground-stone' : 'fill-ground-paper'} stroke-ground-ink`} strokeWidth={1.5} strokeLinejoin="round" />
            <path d="M-10-13 0-5.5 10-13" className="fill-none stroke-ground-ink" strokeWidth={1.4} strokeLinejoin="round" />
          </>
        )}
      </g>
    </g>
  )
}

export type LampState = 'ok' | 'late' | 'failed' | 'running' | 'unread' | 'off'
const LAMP: Record<LampState, string> = { ok: 'fill-ok', late: 'fill-sev-high', failed: 'fill-danger', running: 'fill-info', unread: 'fill-ground-paper', off: 'fill-none' }

/** A job's lamp, hanging from the wire. What needs somebody hangs lower and is larger. */
export function Lamp({ x, y, state, small = false, i }: { x: number; y: number; state: LampState; /** In a row of many: every lamp the same size. */ small?: boolean; i: number }) {
  const bad = !small && (state === 'late' || state === 'failed')
  const r = bad ? 11 : 6.5
  const drop = bad ? 20 : 9
  return (
    <g transform={`translate(${x} ${y})`} data-lamp={state}>
      <path d={`M0 0V${drop}`} className="stroke-ground-ink" strokeWidth={1.5} />
      <g className="ground-lamp" style={turn(i)}>
        <circle cy={drop + r} r={r} className={`${LAMP[state]} stroke-ground-ink`} strokeWidth={1.8} strokeDasharray={state === 'off' ? '3 2.5' : undefined} />
        {state === 'failed' ? <path d={small ? `M-2.4 ${drop + r - 2.4}l4.8 4.8m0-4.8-4.8 4.8` : `M-4 ${drop + r - 4}l8 8m0-8-8 8`} className="stroke-ground-paper" strokeWidth={2.6} strokeLinecap="round" /> : null}
        {state === 'late' ? <path d={small ? `M0 ${drop + r - 3}v3l2.4 1.5` : `M0 ${drop + r - 5}v5l4 2.5`} className="fill-none stroke-ground-ink" strokeWidth={2.2} strokeLinecap="round" /> : null}
        {state === 'unread' ? <path d={`M-2.2 ${drop + r - 1.6}a2.2 2.2 0 1 1 2.8 2.1q-.6.3-.6 1.2m0 2.1v.1`} className="fill-none stroke-ground-ink" strokeWidth={1.6} strokeLinecap="round" /> : null}
        {state === 'ok' ? <path d={`M-2.8 ${drop + r}l2 2.2 3.8-4.4`} className="fill-none stroke-ground-paper" strokeWidth={1.8} strokeLinecap="round" /> : null}
      </g>
    </g>
  )
}
