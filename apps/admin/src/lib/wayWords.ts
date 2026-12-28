/**
 * FILE: apps/admin/src/lib/wayWords.ts
 * PURPOSE: A bug's way in words: the names of its steps under the picture (components/ground/BugGround), and
 *          what the picture says for somebody who cannot see it.
 */

import { WAY_STEPS, type WayStep } from './bugWay'
import { CONFIRMED_WORD, LIVE_WORD } from './doneWords'

/** On the soil under a bug. */
export const WAY_WORDS: Record<WayStep, string> = {
  received: 'Received',
  classified: 'Sorted',
  fixing: 'Fixing',
  live: LIVE_WORD,
  confirmed: CONFIRMED_WORD,
}

/** What stops a bug where it stands: a fix run that failed, or a decision only a person can take. */
type WayHold = 'failed' | 'person'

interface Held {
  hold?: WayHold | null
  /** It was live once and came back. */
  back?: boolean
}

/** What the picture says, for who cannot see it. */
export function wayInWords(step: WayStep): string {
  return `Status: ${WAY_WORDS[step]}, step ${WAY_STEPS.indexOf(step) + 1} of ${WAY_STEPS.length}`
}

/** What the discs and the second fall say; null when the step says it all. */
export function wayHeldInWords({ hold, back }: Held): string | null {
  return [back ? 'It came back after a fix.' : null, hold === 'failed' ? 'The fix failed.' : hold === 'person' ? 'It waits for a person.' : null].filter(Boolean).join(' ') || null
}
