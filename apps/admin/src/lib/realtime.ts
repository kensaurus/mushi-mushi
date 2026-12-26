/**
 * FILE: apps/admin/src/lib/realtime.ts
 * PURPOSE: Tiny wrapper around supabase.channel(...).on('postgres_changes', ...) so
 *          pages can subscribe to a table with one call. Cleans up on unmount.
 *
 *          Exports:
 *            - useRealtime: single-table subscription, fires immediately.
 *            - useRealtimeReload: multi-table subscription with built-in
 *              debounce — intended for list pages where a burst of webhooks
 *              (e.g. push + pull_request + check_run landing within a
 *              second of each other for the same fix) should collapse into
 *              a single refresh instead of three.
 *
 *          Both let go of their channels while nobody uses the window (`paused`, 15 min without
 *          input): one forgotten tab kept the database reading its change log all day (2026-12-26).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import { useIdleGatedReload, useIdleState } from './userIdle'

/**
 * Realtime channel state surfaced to the UI via `useRealtimeReload` so the
 * `<FreshnessPill>` can render a red ring when the websocket has dropped
 * (and the page is therefore showing potentially stale data despite the
 * "live" affordance). Mirrors the strings supabase-js gives the
 * `.subscribe()` status callback.
 */
export type RealtimeChannelState = 'idle' | 'live' | 'dropped'

type Event = 'INSERT' | 'UPDATE' | 'DELETE' | '*'

interface UseRealtimeOptions {
  table: string
  schema?: string
  event?: Event
  filter?: string
  enabled?: boolean
}

export function useRealtime(opts: UseRealtimeOptions, onChange: () => void): void {
  const { table, schema = 'public', event = '*', filter, enabled = true } = opts
  const paused = useIdleState() === 'paused'
  const missedRef = useRef(false)

  // Latest callback without re-subscribing: an inline `onChange` would
  // otherwise tear the channel down every render (and drop events between).
  const handlerRef = useRef(onChange)
  handlerRef.current = onChange

  useEffect(() => {
    if (!enabled) return
    if (paused) {
      missedRef.current = true
      return
    }
    const uid = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const channelName = `mushi:${schema}:${table}:${filter ?? 'all'}:${uid}`
    const channel = supabase
      .channel(channelName)
      .on(
        // postgres_changes is supported but not in the public TS types of supabase-js v2
        'postgres_changes' as never,
        { event, schema, table, ...(filter ? { filter } : {}) } as never,
        () => handlerRef.current(),
      )
      .subscribe(() => {
        // Back at the window: read what changed while the channel was closed. Once it answered, so nothing falls in between.
        if (!missedRef.current) return
        missedRef.current = false
        handlerRef.current()
      })

    return () => {
      supabase.removeChannel(channel)
    }
  }, [table, schema, event, filter, enabled, paused])
}

/* ── useRealtimeReload ─────────────────────────────────────────────────── */

/**
 * How long to wait before reloading after an event at `now`, when the first event still waiting
 * arrived at `firstPendingAt`: the debounce, cut short so a reload happens at least every
 * `maxWaitMs` while events keep coming. Pure, so the page budgets can be simulated (MB-089).
 */
function reloadDelay(firstPendingAt: number, now: number, debounceMs: number, maxWaitMs?: number): number {
  return maxWaitMs == null ? debounceMs : Math.max(0, Math.min(debounceMs, firstPendingAt + maxWaitMs - now))
}

/**
 * Reloads one subscription would run for a stream of event times (ms), with the same debounce and
 * maxWait as useRealtimeReload (a hidden tab and the idle gate only lower it). For budgets.
 */
/** @internal Exported for the page budget tests. */
export function simulatedReloads(eventsAt: readonly number[], debounceMs: number, maxWaitMs?: number): number[] {
  const reloads: number[] = []
  let firstPending: number | null = null
  let dueAt: number | null = null
  for (const at of [...eventsAt].sort((x, y) => x - y)) {
    if (dueAt != null && dueAt <= at) {
      reloads.push(dueAt)
      firstPending = null
      dueAt = null
    }
    firstPending ??= at
    dueAt = at + reloadDelay(firstPending, at, debounceMs, maxWaitMs)
  }
  if (dueAt != null) reloads.push(dueAt)
  return reloads
}

type TableSpec = string | { table: string; schema?: string; event?: Event; filter?: string }

interface UseRealtimeReloadOptions {
  /** Collapse bursts of table events into a single reload. 500ms matches
   *  the latency between a push webhook arriving and the downstream
   *  pull_request / check_run webhooks for the same fix. */
  debounceMs?: number
  enabled?: boolean
  /** Only this app's rows: adds `project_id=eq.<id>` to every table given by name. */
  projectId?: string | null
  /** Reload at least this often while events keep arriving (a busy pipeline never goes quiet). */
  maxWaitMs?: number
}

/**
 * Subscribe to many tables at once and trigger `onChange` (debounced) any
 * time one of them emits a postgres_changes event. Use on list pages where
 * the server-truth can shift under any of several tables — e.g. the Fixes
 * page reacts to both `fix_attempts` and `fix_events`.
 *
 * This deliberately does NOT expose per-table detail. If a page needs to
 * do different things per table, call `useRealtime` per table instead.
 */
export function useRealtimeReload(
  tables: TableSpec[],
  onChange: () => void,
  opts: UseRealtimeReloadOptions = {},
): { channelState: RealtimeChannelState } {
  const { debounceMs = 500, enabled = true, projectId = null, maxWaitMs } = opts
  const [channelState, setChannelState] = useState<RealtimeChannelState>('idle')
  // Coming back refreshes at once (the gated reload below) and again when the channels are live,
  // so a change between the two is not missed.
  const paused = useIdleState() === 'paused'
  const missedRef = useRef(false)

  // Keep the callback fresh across renders without re-subscribing every
  // time the parent re-renders with a new closure.
  // Through the idle gate (lib/userIdle.ts): with nobody at the window a burst of worker writes
  // reloads the list at most every 5 minutes, then not at all until the user is back.
  const gated = useIdleGatedReload(onChange)
  const handlerRef = useRef(gated)
  handlerRef.current = gated

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const firstPendingRef = useRef<number | null>(null)
  const fire = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    const now = Date.now()
    firstPendingRef.current ??= now
    const wait = reloadDelay(firstPendingRef.current, now, debounceMs, maxWaitMs)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      firstPendingRef.current = null
      // Pause when the tab is hidden — the user can't see the list, and
      // waking fetchers only wastes quota. The existing subscription
      // buffers on Supabase's side until we reload on visibility change.
      if (typeof document !== 'undefined' && document.hidden) return
      handlerRef.current()
    }, wait)
  }, [debounceMs, maxWaitMs])

  // Serialise the tables array for a stable effect dep — avoids
  // re-subscribing every render just because the caller passed an inline
  // array.
  const tablesKey = JSON.stringify(
    projectId ? tables.map((t) => (typeof t === 'string' ? { table: t, filter: `project_id=eq.${projectId}` } : t)) : tables,
  )

  useEffect(() => {
    if (!enabled || paused) {
      if (paused) missedRef.current = true
      setChannelState('idle')
      return
    }
    const specs: TableSpec[] = JSON.parse(tablesKey)
    // Track per-channel status. We surface the *worst* status across all
    // subscribed channels so a single dropped channel turns the pill red
    // (data on the page may now be stale).
    const statuses = new Map<string, string>()
    const recompute = () => {
      const arr = Array.from(statuses.values())
      if (arr.length === 0) return setChannelState('idle')
      if (arr.some((s) => s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED')) {
        return setChannelState('dropped')
      }
      if (arr.every((s) => s === 'SUBSCRIBED')) {
        if (missedRef.current) fire()
        missedRef.current = false
        return setChannelState('live')
      }
      setChannelState('idle')
    }
    const channels = specs.map((t) => {
      const cfg = typeof t === 'string' ? { table: t } : t
      const schema = cfg.schema ?? 'public'
      const event = cfg.event ?? '*'
      const uid = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const channelName = `mushi-rr:${schema}:${cfg.table}:${cfg.filter ?? 'all'}:${uid}`
      const ch = supabase
        .channel(channelName)
        .on(
          'postgres_changes' as never,
          { event, schema, table: cfg.table, ...(cfg.filter ? { filter: cfg.filter } : {}) } as never,
          () => fire(),
        )
        .subscribe((status) => {
          statuses.set(channelName, String(status))
          recompute()
        })
      statuses.set(channelName, 'PENDING')
      return ch
    })
    recompute()

    // When the tab becomes visible again after being hidden, fire a
    // single reload so the user sees the most recent snapshot without
    // having to hit refresh.
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fire()
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
      firstPendingRef.current = null
      for (const ch of channels) supabase.removeChannel(ch)
      setChannelState('idle')
    }
  }, [enabled, paused, fire, tablesKey])

  return { channelState }
}
