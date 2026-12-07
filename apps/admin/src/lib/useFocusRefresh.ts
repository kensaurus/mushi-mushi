/**
 * FILE: apps/admin/src/lib/useFocusRefresh.ts
 * PURPOSE: Refresh when the person comes back to the tab, and at most every `intervalMs` while
 *          it is visible: the replacement for unscoped Realtime and fast polls (MB-089).
 *
 * A page that listened to every app's rows, or polled every few seconds, kept the database busy
 * whether anyone was reading it. This hook reloads on focus or visibility, then on a slow timer
 * while the tab is visible, through the idle gate (lib/userIdle.ts), so an unattended tab slows
 * to the idle rate and a paused one stops.
 */

import { useEffect, useRef } from 'react'
import { useIdleGatedReload } from './userIdle'

/** The fastest a background page refresh may run without someone watching a live run. */
export const MIN_BACKGROUND_REFRESH_MS = 30_000

/** A live run the person started and is watching (a scan, a capture, a job): poll this often, while visible. */
export const LIVE_RUN_POLL_MS = 10_000

/** False only while the tab is hidden (a poll skips its read then); same rule as useVisiblePolling. */
export function tabVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

export interface FocusRefreshOptions {
  enabled?: boolean
  /** Reload this often while the tab is visible. Raised to MIN_BACKGROUND_REFRESH_MS unless `live`. */
  intervalMs?: number
  /** A live run the person is watching: 10 s is allowed, still only while visible. */
  live?: boolean
}

/** The interval actually used: at least 30 s, or 10 s for a live run being watched. */
function refreshIntervalFor(intervalMs: number | undefined, live = false): number | null {
  if (intervalMs == null) return null
  return Math.max(intervalMs, live ? LIVE_RUN_POLL_MS : MIN_BACKGROUND_REFRESH_MS)
}

export function useFocusRefresh(reload: () => void, opts: FocusRefreshOptions = {}): void {
  const { enabled = true, intervalMs, live = false } = opts
  const gated = useIdleGatedReload(reload)
  const gatedRef = useRef(gated)
  gatedRef.current = gated
  const every = refreshIntervalFor(intervalMs, live)

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return
    const visible = () => document.visibilityState === 'visible'
    const onVisible = () => {
      if (visible()) gatedRef.current()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    const timer = every == null ? null : setInterval(() => {
      if (visible()) gatedRef.current()
    }, every)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      if (timer) clearInterval(timer)
    }
  }, [enabled, every])
}
