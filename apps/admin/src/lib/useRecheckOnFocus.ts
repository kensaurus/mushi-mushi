/**
 * FILE: apps/admin/src/lib/useRecheckOnFocus.ts
 * PURPOSE: Re-check a card when the person comes back to the console tab
 *          (owner, 2026-12-01: a fix that happens on another site, such as
 *          GitHub's App permissions or Cursor's GitHub connection, must show
 *          on the card without a reload). At most once every 10 seconds, so
 *          switching tabs back and forth does not flood the API.
 */

import { useEffect, useRef } from 'react'

const MIN_GAP_MS = 10_000

export function useRecheckOnFocus(recheck: () => void, enabled = true): void {
  const last = useRef(0)
  const latest = useRef(recheck)
  latest.current = recheck
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    const onFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - last.current < MIN_GAP_MS) return
      last.current = now
      latest.current()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [enabled])
}
