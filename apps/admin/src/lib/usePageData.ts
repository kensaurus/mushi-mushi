/**
 * FILE: apps/admin/src/lib/usePageData.ts
 * PURPOSE: StrictMode-safe data loading hook with stale-while-revalidate
 *          semantics. React 18 StrictMode invokes effects twice in
 *          development which causes pages that fetch in a bare useEffect
 *          to flash the loading spinner twice and to fire duplicate
 *          network requests. This hook tracks an `aborted` flag per mount
 *          and exposes a stable `reload` callback so consumers don't
 *          have to re-implement the bookkeeping.
 *
 *          Stale-while-revalidate (UIUX-1, 2026-04-23): once data has
 *          loaded at least once, subsequent `reload()` calls (triggered
 *          after Test / Save / Run buttons, or by `deps` changes) keep
 *          the previous `data` visible and set `isValidating = true`
 *          instead of flipping `loading` back to true. This kills the
 *          "container refresh flash" where the entire panel briefly
 *          unmounts to a skeleton and sticky ResultChip receipts vanish
 *          mid-celebration. Matches SWR / TanStack Query defaults.
 *
 *          Use this for any GET-style page load that fits the pattern
 *          "render loading → render data → render error" with optional
 *          manual refresh. For mutations (POST/PUT/DELETE) keep using
 *          apiFetch directly with toast feedback.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ZodType } from 'zod'
import { apiFetch } from './supabase'
import { inUserRetry } from './userRetry'
import { peekLastGood } from './lastGoodCache'
import { onAskAgain, showsKept } from './connection'
import { useActiveProjectSignal, useProjectDataEpoch } from './activeProject'
import { useActiveOrgSignal } from './activeOrg'

export interface PageDataState<T> {
  data: T | null
  /** True only during the *first* fetch for this hook instance (or
   *  after an explicit reset). Subsequent background refetches leave
   *  `loading` as false so consumers keep rendering their data view. */
  loading: boolean
  /**
   * Human-readable error string for legacy call sites
   * (`message (CODE)` when a stable code is present). Prefer
   * `errorCode` + `errorMessage` + `<PageLoadError>` for new UI.
   */
  error: string | null
  /** Stable API error code when the envelope provided one. */
  errorCode: string | null
  /** Raw message without the `(CODE)` suffix. */
  errorMessage: string | null
  /** Correlation id from X-Request-Id / error envelope (for support quotes). */
  requestId: string | null
  /** Path that failed — shown in ErrorAlert captions for provenance. */
  errorEndpoint: string | null
  /** True whenever a fetch is in flight, including background refetches
   *  triggered by `reload()` after the first successful load. Useful for
   *  subtle "refreshing…" indicators (e.g. a 2 px progress bar) that
   *  don't replace the page content with a skeleton. */
  isValidating: boolean
  /**
   * ISO timestamp of the most recent successful fetch, or `null` until
   * the first one resolves. Pages feed this into `<FreshnessPill>` so the
   * top-right of every Section can render "Updated 4 s ago" + a pulse
   * while `isValidating` is true. Stamped on the same tick that `data`
   * is committed so the pill never lies about the data it labels.
   */
  lastFetchedAt: string | null
  reload: () => void
}

export interface UsePageDataOptions<T> {
  /** When false the hook will not auto-fetch on mount. Defaults to true. */
  autoLoad?: boolean
  /** Re-runs the fetch whenever any of these change (compared via JSON, so
   *  primitives only: an object dep could be circular and throw in render). */
  deps?: ReadonlyArray<string | number | boolean | null | undefined>
  /**
   * FE-API-1 (audit 2026-04-21): optional runtime Zod validation. See
   * apiSchemas.ts. A failed parse is reported to Sentry and surfaced here
   * as a conventional `error` string so pages can render their existing
   * error UI rather than crashing inside a render commit.
   */
  schema?: ZodType<T>
  /** Tenant header scope forwarded to apiFetch. Defaults to `project`. */
  scope?: 'enumeration' | 'project' | 'none'
  /**
   * How long this read may take, in ms (apiFetch's default is 15 s). Only for
   * a read known to be slow that the page shows progress for, such as one
   * repository's clean-up list.
   */
  timeoutMs?: number
  /** False for a caller with its own schedule for asking again (useSetupStatus). */
  retryServerFailure?: boolean
}

/**
 * After a 5xx the read asks again by itself (2026-12-30: a page opened during a five-minute database
 * upgrade kept its error until somebody pressed Retry). Each wait is longer than apiFetch's own
 * backoff for the same path, a hidden tab waits until it is looked at, and it stops after about six minutes.
 * @internal Exported for usePageData.recovers.test.tsx.
 */
export const SERVER_RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 65_000, 65_000, 65_000, 65_000] as const

/**
 * Reads per (scope, path) are bounded across every hook instance in the tab.
 *
 * 2026-12-06 05:39Z: one console tab read /security's two routes ~5 times a second for four
 * minutes while the database was near its memory limit. Every team or project signal flip
 * (another tab of the same browser switching the shared team) refetched every hook on the page.
 *
 * - A read set off only by the team, project or project-data signal: at most one per second per
 *   (scope, path) across the tab. A trigger inside the second waits for its end, a later one
 *   replaces it, so one trailing read always lands with the newest context.
 * - A read a page asked for (reload(), a deps or path change): straight away, up to
 *   MAX_READS_PER_SECOND in any one second for that hook; past that, it waits the same way.
 *   Per hook, because several hooks reading one path at once is normal (apiFetch folds their
 *   identical GETs into one request).
 * - A first paint is never held back.
 */
const WINDOW_MS = 1_000
const MAX_READS_PER_SECOND = 4
const readStarts = new Map<string, number[]>()

/** @internal Exported for tests only. */
export function resetPageDataThrottle(): void {
  readStarts.clear()
}

/** How long a read must wait (0 = now), given the reads started in the last second. */
function readDelay(starts: readonly number[], now: number, allowed: number): number {
  const recent = starts.filter((t) => now - t < WINDOW_MS)
  if (recent.length < allowed) return 0
  // Wait until enough of the recent reads leave the window.
  return WINDOW_MS - (now - recent[recent.length - allowed]!)
}

export function usePageData<T>(
  path: string | null,
  opts: UsePageDataOptions<T> = {},
): PageDataState<T> {
  const { autoLoad = true, deps = [], schema, scope = 'project', timeoutMs, retryServerFailure = true } = opts
  const activeProjectSignal = useActiveProjectSignal()
  const projectDataEpoch = useProjectDataEpoch()
  // OrgSwitcher updates the active org id in localStorage and apiFetch picks
  // it up for the cache key + X-Mushi-Org-Id header, but without subscribing
  // here every page would keep showing the previous org's data until the
  // user navigated or hard-refreshed. Mirrors the project-signal wiring.
  const activeOrgSignal = useActiveOrgSignal()
  // Last good answer for this path in the current team/project (kept by
  // apiFetch). When present the page paints it on the first render and the
  // fetch below refreshes it, so a revisit never opens on a skeleton.
  const [seed] = useState(() => (autoLoad && path ? peekLastGood<T>(path, scope) : null))
  const [data, setData] = useState<T | null>(seed?.data ?? null)
  const [loading, setLoading] = useState<boolean>(autoLoad && path != null && !seed)
  const [isValidating, setIsValidating] = useState<boolean>(autoLoad && path != null)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [requestId, setRequestId] = useState<string | null>(null)
  const [errorEndpoint, setErrorEndpoint] = useState<string | null>(null)
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(
    seed ? new Date(seed.at).toISOString() : null,
  )

  // We keep the abort flag in a ref so that a second StrictMode invocation
  // of the effect can flip the previous run's flag before it commits state.
  const aborted = useRef(false)
  // Which run of the effect owns `data`. The flag above is one per hook: a reload set it back to
  // false, so an older read still out (a poll, a read set off before a write landed) could answer
  // after the reload's and put the old data back until the next manual reload (owner's live walk
  // 2026-12-09, F7: the bug page's status after Close PR; F11: Security's "N open findings" after a
  // close). Only the newest run may write state now.
  const runSeq = useRef(0)
  // Tracks whether we've ever returned data *for the current `path`*. Flips
  // `loading` off for subsequent refetches of the same resource so skeleton
  // guards only trigger on true first-paint. IMPORTANT: must reset when
  // `path` changes — otherwise switching the endpoint (window filter on
  // Health, page/filter change on Reports) keeps `loading=false` and leaves
  // the previous resource's `data` visible, briefly rendering stale rows
  // that belong to a different query.
  const hasLoadedOnce = useRef(seed != null)
  // Tracks the `path` we last fetched from so we can detect a resource swap
  // and reset skeleton + data state. A distinct ref (not state) avoids an
  // extra render and keeps the comparison synchronous with the effect.
  const lastPath = useRef<string | null>(seed ? path : null)
  // Team/project the current `data` belongs to, to spot a context switch.
  const lastContext = useRef(`${activeOrgSignal}|${activeProjectSignal}`)
  // Bumping `tick` forces a refetch from `reload()` without changing path.
  const [tick, setTick] = useState(0)
  // Reads started for the current path before any answer arrived: the first two (StrictMode runs
  // an effect twice) never wait, so a first paint is never held by the throttle below.
  const attemptsWithoutData = useRef(0)
  // What the effect last ran with: when only the team/project signals moved since, the read was
  // set off by context churn, not asked for by the page (reload(), deps, path).
  const lastAsked = useRef<string | null>(null)
  // This hook's own read starts in the last second (the limit for reads the page asked for).
  const ownStarts = useRef<number[]>([])

  // A person pressed Retry: the next read skips the server-failure backoff (userRetry.ts, MB-089).
  const userAsked = useRef(false)
  // Without a connection: this shows what the phone kept (`at`), or nothing at all (null).
  const [unreached, setUnreached] = useState<{ at: number | null } | null>(null)
  const hookId = useId()
  // Each failed read is a new object, so the effect below arms one timer per failure.
  const [serverFailure, setServerFailure] = useState<object | null>(null)
  const serverRetries = useRef(0)
  // The next read was set off by that timer: the error on screen stays until an answer replaces it.
  const quietRetry = useRef(false)

  const reload = useCallback(() => {
    if (inUserRetry()) userAsked.current = true
    setTick((t) => t + 1)
  }, [])

  useEffect(() => {
    if (!unreached) return
    showsKept(hookId, unreached.at)
    const stop = onAskAgain(() => setTick((t) => t + 1))
    return () => {
      stop()
      showsKept(hookId, null)
    }
  }, [unreached, hookId])

  useEffect(() => {
    if (!serverFailure || !retryServerFailure) return
    const delay = SERVER_RETRY_DELAYS_MS[serverRetries.current]
    if (delay === undefined) return
    const ask = () => {
      if (document.visibilityState === 'hidden') return
      document.removeEventListener('visibilitychange', ask)
      serverRetries.current += 1
      quietRetry.current = true
      setTick((t) => t + 1)
    }
    const timer = setTimeout(() => {
      document.addEventListener('visibilitychange', ask)
      ask()
    }, delay)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', ask)
    }
  }, [serverFailure, retryServerFailure])

  // We intentionally serialise deps to a string so consumers can pass arrays
  // of primitives without worrying about identity churn.
  const depKey = JSON.stringify(deps)

  useEffect(() => {
    if (!path || !autoLoad) {
      // Nothing to load. A request this path set off was aborted when it went
      // null, and its finally skips the reset: Releases' Refresh spun forever
      // after the page switched to the New draft tab mid-load (2026-10-28).
      userAsked.current = false
      setLoading(false)
      setIsValidating(false)
      return
    }
    aborted.current = false
    const runId = ++runSeq.current
    const superseded = () => aborted.current || runSeq.current !== runId

    // Org/project context switches (the signals in this effect's dep array)
    // deliberately do NOT reset `data` or `hasLoadedOnce`: they refetch with
    // SWR semantics — stale payload stays visible, `isValidating` flips, and
    // the response replaces it. Nulling data here made every consumer (header
    // project chip included) collapse to a skeleton on each active-project
    // write, which turned one mismatched `?project=` param into a whole-page
    // flicker loop on report detail. The path-change branch below still
    // hard-resets — that's the case where showing the previous resource
    // would actually be wrong.

    // Path swap → treat as a true first-paint. Drop the stale resource so
    // the consumer's `if (loading) return <Skeleton />` guard fires
    // instead of rendering the prior path's rows against the new URL.
    const pathChanged = lastPath.current !== path
    if (pathChanged) attemptsWithoutData.current = 0
    const context = `${activeOrgSignal}|${activeProjectSignal}`
    const contextChanged = lastContext.current !== context
    lastContext.current = context
    // A resource or team/project swap shows that resource's last good answer
    // straight away when apiFetch has one; the fetch below refreshes it.
    const cached = pathChanged || contextChanged ? peekLastGood<T>(path, scope) : null
    if (cached) {
      hasLoadedOnce.current = true
      setData(cached.data)
      setLastFetchedAt(new Date(cached.at).toISOString())
    } else if (pathChanged) {
      hasLoadedOnce.current = false
      setData(null)
      // Freshness belongs to the resource: don't show the old path's time.
      setLastFetchedAt(null)
    }
    lastPath.current = path
    // SWR semantics: only show the skeleton while we've never resolved
    // data *for this path*. Refetches after the first success leave `data`
    // stable and only flip `isValidating` so panels don't unmount
    // mid-receipt.
    const quiet = quietRetry.current && !pathChanged && !contextChanged
    quietRetry.current = false
    if (!hasLoadedOnce.current && !quiet) setLoading(true)
    setIsValidating(true)
    const clearError = () => {
      setError(null)
      setErrorCode(null)
      setErrorMessage(null)
      setRequestId(null)
      setErrorEndpoint(null)
    }
    if (!quiet) {
      clearError()
      serverRetries.current = 0
      setServerFailure(null)
    }
    const key = `${scope}|${path}`
    const run = () => {
      const userRetry = userAsked.current
      userAsked.current = false
      const at = Date.now()
      readStarts.set(key, [...(readStarts.get(key) ?? []).filter((t) => at - t < WINDOW_MS), at])
      ownStarts.current = [...ownStarts.current.filter((t) => at - t < WINDOW_MS), at]
      if (!hasLoadedOnce.current) attemptsWithoutData.current += 1
      void (async () => {
        try {
          // `tick > 0` means the user hit "Retry" or "Refresh" — bypass the
          // micro-cache so we never serve a stale value to a user who explicitly
          // asked for fresh data. The first mount (`tick === 0`) still uses
          // dedup so concurrent component mounts share one request.
          const res = await apiFetch<T>(path, {
            ...(tick > 0 ? { cache: 'no-store' } : {}),
            ...(userRetry ? { userRetry } : {}),
            ...(schema ? { schema } : {}),
            ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
            scope,
          })
          if (superseded()) return
          if (res.ok && res.data !== undefined) {
            setData(res.data as T)
            setLastFetchedAt(new Date(res.keptAt ?? Date.now()).toISOString())
            setUnreached(res.keptAt ? { at: res.keptAt } : null)
            hasLoadedOnce.current = true
            serverRetries.current = 0
            setServerFailure(null)
            if (quiet) clearError()
          } else {
            setServerFailure(res.serverFailed ? {} : null)
            const code = res.error?.code ?? null
            setUnreached(code === 'NETWORK_ERROR' ? { at: null } : null)
            const message = res.error?.message ?? 'Request failed'
            const rid = res.error?.requestId ?? res.requestId ?? null
            setErrorCode(code)
            setErrorMessage(message)
            setRequestId(rid)
            setErrorEndpoint(path)
            setError(code && code !== 'ERROR' ? `${message} (${code})` : message)
          }
        } catch (err) {
          if (superseded()) return
          const message = err instanceof Error ? err.message : 'Request failed'
          setErrorCode('NETWORK_ERROR')
          setErrorMessage(message)
          setRequestId(null)
          setErrorEndpoint(path)
          setError(message)
        } finally {
          if (!superseded()) {
            setLoading(false)
            setIsValidating(false)
          }
        }
      })()
    }
    // A first paint never waits; a read past the limit waits for the window, and a newer trigger
    // (this effect's cleanup clears the timer) replaces it.
    const asked = `${key}|${tick}|${depKey}`
    const signalOnly = lastAsked.current === asked
    lastAsked.current = asked
    const firstPaint = !hasLoadedOnce.current && attemptsWithoutData.current < 2
    const now = Date.now()
    const wait = firstPaint
      ? 0
      : signalOnly
        ? readDelay(readStarts.get(key) ?? [], now, 1)
        : readDelay(ownStarts.current, now, MAX_READS_PER_SECOND)
    let timer: ReturnType<typeof setTimeout> | null = null
    if (wait <= 0) run()
    else timer = setTimeout(run, wait)
    return () => {
      aborted.current = true
      if (timer) clearTimeout(timer)
    }
    // depKey is the JSON-serialised version of `deps`, so we intentionally
    // depend on it instead of `deps` itself to avoid array-identity churn.
  }, [path, autoLoad, tick, depKey, schema, scope, activeProjectSignal, activeOrgSignal, projectDataEpoch])

  return {
    data,
    loading,
    error,
    errorCode,
    errorMessage,
    requestId,
    errorEndpoint,
    isValidating,
    lastFetchedAt,
    reload,
  }
}
