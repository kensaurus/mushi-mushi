/**
 * FILE: apps/admin/src/components/signal/BugWay.tsx
 * PURPOSE: A bug's way, drawn: the line falls when somebody reports it, climbs while the fix is written and
 *          is level again when the fix is live. The seal at its end is a person or a check that saw it work.
 *          The geometry is lib/bugWay.ts; this file gives it the console's colours. One weight for the whole
 *          line: ink is where the bug has been, grey what is left, red a fix that failed or a bug that came back.
 *
 *          `BugWay` is the large one, with the names of the steps and when each was reached.
 *          `BugWayMark` is the same line at the size of a word, for rows.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { WAY_AT, WAY_STEPS, WAY_WEIGHT, wayBackPath, wayGapPath, wayPath, wayPathTo, wayPoint, wayTryPath, type WayBox, type WayStep } from '../../lib/bugWay'
import { CONFIRMED_WORD, LIVE_WORD } from '../../lib/doneWords'
import { IconCheck, IconClose, IconEye, IconFixes, IconGlobe, IconInbox, IconUser } from '../icons'
import { RelativeTime } from '../ui'

/** @internal Also on the soil under a fix (components/ground/FixGround). */
export const WAY_WORDS: Record<WayStep, string> = {
  received: 'Received',
  classified: 'Sorted',
  fixing: 'Fixing',
  live: LIVE_WORD,
  confirmed: CONFIRMED_WORD,
}

/** What stops a bug where it stands: a fix run that failed, or a decision only a person can take. */
type WayHold = 'failed' | 'person'

const ICON: Record<WayStep, typeof IconCheck> = { received: IconInbox, classified: IconEye, fixing: IconFixes, live: IconGlobe, confirmed: IconCheck }

const NOW: Record<WayHold | 'moving' | 'done', string> = {
  failed: 'bg-danger text-surface-raised',
  person: 'bg-warn text-surface-raised',
  moving: 'bg-fg text-surface-raised',
  done: 'bg-ok text-surface-raised',
}

interface WayProps {
  step: WayStep
  hold?: WayHold | null
  /** It was live once and came back. */
  back?: boolean
  /** When each step was reached (ISO); a step without a time shows none. */
  when?: Partial<Record<WayStep, string | null>>
  className?: string
}

/** What the picture says, for who cannot see it. */
export function wayInWords(step: WayStep): string {
  return `Status: ${WAY_WORDS[step]}, step ${WAY_STEPS.indexOf(step) + 1} of ${WAY_STEPS.length}`
}

/** What the discs and the second fall say; null when the step says it all. */
export function wayHeldInWords({ hold, back }: Pick<WayProps, 'hold' | 'back'>): string | null {
  return [back ? 'It came back after a fix.' : null, hold === 'failed' ? 'The fix failed.' : hold === 'person' ? 'It waits for a person.' : null].filter(Boolean).join(' ') || null
}

const TOP = 15
const FLOOR = 61
const SMALL_WEIGHT = 2

export function BugWay({ step, hold = null, back = false, when, className = '' }: WayProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(560)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => { if (el.clientWidth > 0) setWidth(el.clientWidth) }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const seen = new ResizeObserver(read)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  const box: WayBox = { width, top: TOP, floor: FLOOR, round: 10 }
  const at = WAY_STEPS.indexOf(step)
  const done = step === 'confirmed'
  const held = wayHeldInWords({ hold, back })
  // Under 32rem two times would touch: only the current step keeps its own.
  const roomy = width >= 512
  const Icon = hold === 'failed' ? IconClose : hold === 'person' ? IconUser : ICON[step]
  return (
    <div className={`w-full min-w-0 ${className}`} data-testid="bug-way" data-step={step} data-hold={hold ?? undefined} data-back={back || undefined}>
      <div ref={ref} className="relative h-20" role="img" aria-label={wayInWords(step)}>
        <svg aria-hidden="true" width={width} height={80} className="absolute inset-0 overflow-visible" fill="none" strokeLinecap="round" strokeWidth={WAY_WEIGHT}>
          <path d={wayGapPath(box)} className={done || step === 'live' ? 'fill-surface-overlay' : 'fill-danger-muted'} />
          <path d={wayPath(box)} className="stroke-edge" />
          <path d={wayPathTo(box, step)} className={done ? 'stroke-ok' : 'stroke-fg'} />
          {back ? <path d={wayBackPath(box)} className="stroke-danger" data-testid="bug-way-back" /> : null}
          {hold === 'failed' && step === 'fixing' ? <path d={wayTryPath(box)} className="stroke-danger" data-testid="bug-way-failed" /> : null}
        </svg>
        {WAY_STEPS.map((s, i) => {
          const p = wayPoint(box, s)
          const place = { left: p.x, top: p.y }
          if (i === at) {
            return (
              <span key={s} aria-hidden="true" style={place} className={`absolute grid size-7 -translate-1/2 place-items-center ring-4 ring-surface-raised ${done ? '-rotate-6 rounded-sm' : 'rounded-full'} ${NOW[hold ?? (done ? 'done' : 'moving')]}`}>
                <Icon size={16} />
              </span>
            )
          }
          if (s === 'confirmed') {
            return <span key={s} aria-hidden="true" style={place} className="absolute size-5 -translate-1/2 -rotate-6 rounded-xs border-2 border-dashed border-edge bg-surface-raised" />
          }
          return <span key={s} aria-hidden="true" style={place} className={`absolute size-3 -translate-1/2 rounded-full ring-2 ring-surface-raised ${i < at ? (done ? 'bg-ok' : 'bg-fg') : 'border-2 border-edge bg-surface-raised'}`} />
        })}
      </div>
      {held ? <span className="sr-only">{held}</span> : null}
      {/* Room for the times only where there are any. */}
      <ol aria-hidden="true" className={`relative text-xs leading-5 ${when && Object.values(when).some(Boolean) ? 'h-11' : 'h-6'}`}>
        {WAY_STEPS.map((s, i) => (
          <li key={s} style={{ left: `${WAY_AT[s].x * 100}%` }} className={`absolute flex -translate-x-1/2 flex-col items-center whitespace-nowrap ${i === at ? 'font-semibold text-fg' : i < at ? 'text-fg-secondary' : 'text-fg-muted'}`} data-current={i === at || undefined}>
            <span className={i === at ? 'font-bold' : ''}>{WAY_WORDS[s]}</span>
            {when?.[s] && (roomy || i === at) ? <span className={i === at ? 'font-semibold text-fg' : 'font-normal text-fg-secondary'}><RelativeTime value={when[s]} /></span> : null}
          </li>
        ))}
      </ol>
    </div>
  )
}

const SMALL: WayBox = { width: 48, top: 4, floor: 14, round: 2.5 }

/** The same line at the size of a word. Give it a `label` where no word beside it says the state. */
export function BugWayMark({ step, hold = null, back = false, label, className = '' }: Omit<WayProps, 'when'> & { label?: string }) {
  const p = wayPoint(SMALL, step)
  const done = step === 'confirmed'
  const dot = hold === 'failed' || back ? 'fill-danger' : hold === 'person' ? 'fill-warn' : done ? 'fill-ok' : 'fill-fg'
  return (
    <svg viewBox="0 0 48 18" width={48} height={18} fill="none" strokeLinecap="round" strokeWidth={SMALL_WEIGHT} className={`shrink-0 overflow-visible ${className}`} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} data-testid="bug-way-mark" data-step={step}>
      <path d={wayPath(SMALL)} className="stroke-edge" />
      <path d={wayPathTo(SMALL, step)} className={done ? 'stroke-ok' : 'stroke-fg'} />
      {back ? <path d={wayBackPath(SMALL)} className="stroke-danger" /> : null}
      {hold === 'failed' && step === 'fixing' ? <path d={wayTryPath(SMALL)} className="stroke-danger" /> : null}
      {done ? <rect x={p.x - 4} y={p.y - 4} width={8} height={8} rx={1.5} transform={`rotate(-8 ${p.x} ${p.y})`} className="fill-ok" /> : <circle cx={p.x} cy={p.y} r={3.5} className={`${dot} stroke-surface-raised`} strokeWidth={1.5} />}
    </svg>
  )
}
