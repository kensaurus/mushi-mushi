/**
 * FILE: apps/admin/src/components/signal/BugWay.tsx
 * PURPOSE: A bug's way, drawn: the line falls when somebody reports it, climbs while the fix is written and
 *          is level again when the fix is live. The seal at its end is a person or a check that saw it work.
 *          The geometry is lib/bugWay.ts; this file gives it the console's colours. One weight for the whole
 *          line: ink is where the bug has been, grey what is left, red a fix that failed or a bug that came back.
 *
 *          `BugWayMark` is the line at the size of a word, for rows. The whole bug is drawn by ground/BugGround.
 */

import { WAY_STEPS, wayBackPath, wayPath, wayPathTo, wayPoint, wayTryPath, type WayBox, type WayStep } from '../../lib/bugWay'
import { CONFIRMED_WORD, LIVE_WORD } from '../../lib/doneWords'

/** On the soil under a bug and under a fix (components/ground). */
export const WAY_WORDS: Record<WayStep, string> = {
  received: 'Received',
  classified: 'Sorted',
  fixing: 'Fixing',
  live: LIVE_WORD,
  confirmed: CONFIRMED_WORD,
}

/** What stops a bug where it stands: a fix run that failed, or a decision only a person can take. */
type WayHold = 'failed' | 'person'

interface WayProps {
  step: WayStep
  hold?: WayHold | null
  /** It was live once and came back. */
  back?: boolean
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

const SMALL_WEIGHT = 2

const SMALL: WayBox = { width: 48, top: 4, floor: 14, round: 2.5 }

/** The line at the size of a word. Give it a `label` where no word beside it says the state. */
export function BugWayMark({ step, hold = null, back = false, label, className = '' }: WayProps & { label?: string }) {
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
