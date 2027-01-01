/**
 * FILE: apps/admin/src/lib/userIdle.ts
 * PURPOSE: Is anyone using this console? Polling and live reloads slow down, then stop, when
 *          nobody has touched the window, whether or not the tab counts as visible (2026-12-04:
 *          automation browsers report every tab visible, so visibility-only polling never paused;
 *          21k api calls an hour slowed every console call; a person's forgotten tab did the same).
 *
 *   active  input in the last IDLE_SLOW_MS (2 min): poll as usual.
 *   slow    no input for 2 min: at most one refresh every IDLE_POLL_MS (5 min).
 *   paused  no input for IDLE_PAUSE_MS (15 min): no refresh until the next input; the page says
 *           "Paused while idle · Resume" (FreshnessPill).
 * Any pointer, key, wheel, scroll or touch input makes it active at once, and pollers refresh.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

export type IdleState = 'active' | 'slow' | 'paused'

/** @internal Exported for tests only. */
export const IDLE_SLOW_MS = 2 * 60_000
/** @internal Exported for tests only. */
export const IDLE_PAUSE_MS = 15 * 60_000
const IDLE_POLL_MS = 5 * 60_000

let lastInputAt = Date.now()
let state: IdleState = 'active'
let timer: ReturnType<typeof setTimeout> | null = null
let plannedAt = 0
const listeners = new Set<() => void>()
const resumeListeners = new Set<() => void>()

function stateAt(now: number): IdleState {
  const quiet = now - lastInputAt
  if (quiet >= IDLE_PAUSE_MS) return 'paused'
  if (quiet >= IDLE_SLOW_MS) return 'slow'
  return 'active'
}

function setState(next: IdleState): void {
  if (next === state) return
  const resumed = state !== 'active' && next === 'active'
  state = next
  for (const l of listeners) l()
  if (resumed) for (const l of resumeListeners) l()
}

/** Re-check at the next boundary (2 min, then 15 min after the last input). */
function plan(): void {
  if (timer) clearTimeout(timer)
  timer = null
  const quiet = Date.now() - lastInputAt
  const next = quiet < IDLE_SLOW_MS ? IDLE_SLOW_MS - quiet : quiet < IDLE_PAUSE_MS ? IDLE_PAUSE_MS - quiet : null
  if (next == null) return
  timer = setTimeout(() => {
    setState(stateAt(Date.now()))
    plan()
  }, next)
}

/** A use of the window. Cheap when already active (one timestamp), so pointermove can call it. */
export function noteUserInput(): void {
  const wasActive = state === 'active'
  lastInputAt = Date.now()
  if (!wasActive) setState('active')
  // Re-plan only when the planned boundary is stale: at most once a second of continuous input.
  if (!wasActive || !timer || Date.now() - plannedAt > 1_000) {
    plannedAt = Date.now()
    plan()
  }
}

/** @internal exported for the tests */
export function getIdleState(): IdleState {
  return state
}

function subscribeIdle(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Called once each time the console comes back from slow or paused. */
export function onIdleResume(listener: () => void): () => void {
  resumeListeners.add(listener)
  return () => resumeListeners.delete(listener)
}

export function useIdleState(): IdleState {
  return useSyncExternalStore(subscribeIdle, getIdleState, () => 'active')
}

/** @internal Exported for tests only: start over as if the user had just acted. */
export function resetIdleForTests(): void {
  lastInputAt = Date.now()
  state = 'active'
  plan()
}

if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart'] as const) {
    window.addEventListener(type, noteUserInput, { passive: true, capture: true })
  }
  plan()
}

/**
 * Wraps a reload for pollers and live (Realtime) reloads. `run()` reloads now while active; while
 * slow, at most once per IDLE_POLL_MS (the rest wait for that mark); while paused, never — the
 * request is kept and runs the moment the user is back. Coming back from slow or paused always
 * refreshes once.
 */
export function useIdleGatedReload(reload: () => void): () => void {
  const reloadRef = useRef(reload)
  reloadRef.current = reload
  const lastRunAt = useRef(0)
  const deferred = useRef<ReturnType<typeof setTimeout> | null>(null)

  const runNow = useCallback(() => {
    if (deferred.current) clearTimeout(deferred.current)
    deferred.current = null
    lastRunAt.current = Date.now()
    reloadRef.current()
  }, [])

  const run = useCallback(() => {
    const s = getIdleState()
    if (s === 'active') return runNow()
    if (s === 'paused') return // the resume listener refreshes
    const wait = lastRunAt.current + IDLE_POLL_MS - Date.now()
    if (wait <= 0) return runNow()
    if (!deferred.current) {
      deferred.current = setTimeout(() => {
        deferred.current = null
        if (getIdleState() === 'slow') runNow()
      }, wait)
    }
  }, [runNow])

  useEffect(() => {
    const off = onIdleResume(runNow)
    return () => {
      off()
      if (deferred.current) clearTimeout(deferred.current)
      deferred.current = null
    }
  }, [runNow])

  return run
}
