/**
 * FILE: apps/admin/src/lib/phone.ts
 * PURPOSE: What "a phone" is (narrower than Tailwind's sm, or held sideways: as low as a phone is wide), and
 *          when the phone's header line slides away.
 */

import { useMediaQuery } from './useMediaQuery'

/** The same words as `@custom-variant phone` in styles/base-and-density.css: the frame, not what stands in it. */
export const PHONE_QUERY = '(max-width: 639.98px), (max-height: 480px) and (max-width: 1023.98px)'

export function usePhone(): boolean {
  return useMediaQuery(PHONE_QUERY)
}

/** Height of the phone's header line in px (h-12 in PhoneBar). */
const PHONE_BAR = 48
/** How far a thumb must move one way before the line follows it. */
const FOLLOW = 24
/** Less than this to scroll, and hiding the line would cost more than it gives. */
const WORTH = PHONE_BAR * 4
/** Hiding the line makes the page taller, which moves the scroll by itself: that is not the thumb. */
const SETTLE_MS = 320

export interface SlideState {
  away: boolean
  top: number
  /** Px moved in the present direction since it last turned; negative is up. */
  run: number
  turnedAt: number
}

export const AT_REST: SlideState = { away: false, top: 0, run: 0, turnedAt: -Infinity }

/** One scroll event. Reading down hides the line, scrolling back or reaching the top shows it. */
export function slide(s: SlideState, scroller: { top: number; height: number; view: number }, now: number): SlideState {
  const room = Math.max(0, scroller.height - scroller.view)
  // A bounce past either end is not a turn.
  const top = Math.min(Math.max(scroller.top, 0), room)
  if (now - s.turnedAt < SETTLE_MS) return { ...s, top, run: 0 }
  const step = top - s.top
  const run = Math.sign(step) === Math.sign(s.run) ? s.run + step : step
  const away = top <= PHONE_BAR ? false : run >= FOLLOW && room >= WORTH ? true : run <= -FOLLOW ? false : s.away
  return away === s.away ? { ...s, top, run } : { away, top, run: 0, turnedAt: now }
}
