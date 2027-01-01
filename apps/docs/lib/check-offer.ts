'use client'

/**
 * Is the free Production Check on right now? (ADR 0150, note of 2027-01-01)
 *
 * The site is a static export, so the page starts without the answer. It asks
 * the server once per page load and offers the check only after a yes. Until
 * then, after a no, and when nothing answers in time, the check stays hidden
 * and every place that offers it leads to the setup instead. Nobody has to
 * switch it back on here: the first yes does.
 */

import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { checkAvailable } from './production-check'

type CheckState = 'asking' | 'on' | 'off'

/** A later answer is not worth a page that changes under the reader's hand. */
const ANSWER_WAIT_MS = 3_000

let state: CheckState = 'asking'
let asked = false
const listeners = new Set<() => void>()

function set(next: CheckState) {
  if (state === next) return
  state = next
  for (const l of listeners) l()
}

function ask() {
  if (asked) return
  asked = true
  // The first of the two counts: once it is a no, a late yes waits for the next page.
  const first = (next: CheckState) => {
    if (state === 'asking') set(next)
  }
  setTimeout(() => first('off'), ANSWER_WAIT_MS)
  void checkAvailable().then((yes) => first(yes ? 'on' : 'off'))
}

/** The server refused a check it had just said yes to: stop offering it on this page. */
export function checkWentOff() {
  set('off')
}

/** The one answer of this page load. @internal Exported for tests. */
export const checkStore = {
  ask,
  now: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

export function useCheckState(): CheckState {
  const now = useSyncExternalStore(checkStore.subscribe, checkStore.now, (): CheckState => 'asking')
  useEffect(checkStore.ask, [])
  return now
}

/** Words or a block about the free check, for a page: shown only while the check is on. */
export function CheckOffer({ children }: { children: ReactNode }) {
  return useCheckState() === 'on' ? children : null
}
