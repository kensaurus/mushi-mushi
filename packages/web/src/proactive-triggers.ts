import type { MushiApiCascadeConfig, MushiUrlMatcher } from '@mushi-mushi/core'
import { shouldDropCapturedError, type MushiErrorFilter } from '@mushi-mushi/core'
import { getInternalRequestKind, getRequestUrl, shouldIgnoreMushiUrl } from './internal-requests'
import { subscribeHistory } from './history-patch'

export interface ProactiveTriggerConfig {
  rageClick?: boolean
  longTask?: boolean
  apiCascade?: boolean | MushiApiCascadeConfig
  apiEndpoint?: string
  errorBoundary?: boolean
  /**
   * Beta-mode nudges. Fire when the user has been on the same route for
   * `pageDwellMs` continuous milliseconds without filing any report. Default
   * disabled because production apps usually don't want unsolicited prompts;
   * recommended only when `betaMode.enabled` is true on the widget.
   *
   * Pass `true` to use the default 5-minute threshold, or a config object
   * to override. Set to `false` (default) to disable entirely.
   */
  pageDwell?: boolean | { thresholdMs?: number; excludeRoutes?: string[] }
  /**
   * First-session welcome. Fires exactly once per user (tracked via
   * `localStorage`) `delayMs` milliseconds after `Mushi.init`. Use to
   * gently surface the bug button to new beta users so they know feedback
   * is welcome. Default disabled.
   */
  firstSession?: boolean | { delayMs?: number; storageKey?: string }
  /**
   * The project ID, used to namespace the `firstSession` localStorage key so
   * multi-tenant single-page apps don't share first-session state across
   * projects. Sourced from `MushiConfig.projectId` by the SDK.
   */
  projectId?: string
  ignoreErrors?: readonly MushiErrorFilter[]
  denyUrls?: readonly MushiErrorFilter[]
  allowUrls?: readonly MushiErrorFilter[]
}

const DEFAULT_EXCLUDE_ROUTES: readonly string[] = [
  '/login',
  '/logout',
  '/signup',
  '/sso/*',
  '/auth/*',
]

/**
 * One stack frame's script URL, without the `:line:col` suffix. Matches the
 * V8 shapes (`at fn (url:1:2)`, `at url:1:2`) and the Firefox/Safari shape
 * (`fn@url:1:2`). Frames with no URL (`<anonymous>`, `native`) don't match.
 */
const STACK_FRAME_URL = /(?:^\s*at\s+(?:.*?\()?|@)([a-z][a-z0-9+.-]*:\/\/[^\s()]*?)(?::\d+){1,2}\)?\s*$/i

/**
 * Not public API; also used by `captureException` in mushi.ts.
 * The script URL of the innermost frame in `stack`, or undefined when no frame
 * carries one. An unhandled rejection or a `captureException` call has no
 * `filename` the way an ErrorEvent does, so this is what `denyUrls` /
 * `allowUrls` match against for it.
 */
export function scriptUrlFromStack(stack: unknown): string | undefined {
  if (typeof stack !== 'string' || stack.length === 0) return undefined
  for (const line of stack.split('\n')) {
    const match = STACK_FRAME_URL.exec(line)
    if (match) return match[1]
  }
  return undefined
}

// --- Rage-click filters ---
// Repeated clicks a person makes on purpose are not rage (ADR 0075 §7: on
// glot.it, rage-click guesses each carried a Fix button). Each filter below
// has its own unit test.

/** Pointer travel (px) between press and release that makes a click a drag. */
const DRAG_PX = 5

/** Inputs and roles a person steps through on purpose. */
const STEPPER_SELECTOR = 'input[type="number"],[role="spinbutton"],[data-stepper],[data-increment],[data-decrement]'

/** Button names of a stepper: "+", "−", "Increase", "Decrement quantity", … */
const STEPPER_NAME = /^(?:[+\-\u2212\u2013\uFF0B\uFF0D]|(?:increase|decrease|increment|decrement)\b.*)$/i

/** Button names of a media control: "Play", "Pause audio", "▶", … */
const MEDIA_NAME = /^(?:[\u25B6\u23F5\u23F8\u23EF]|.*\b(?:play|pause|replay|listen|mute|unmute)\b.*)$/i

function controlName(el: Element): string {
  const named = el.getAttribute('aria-label') || el.getAttribute('title')
  return (named || el.textContent || '').trim().slice(0, 60)
}

/** A stepper control, or a button next to one. */
function isStepper(el: Element): boolean {
  if (el.closest(STEPPER_SELECTOR)) return true
  const control = el.closest('button,[role="button"]')
  if (!control) return false
  if (STEPPER_NAME.test(controlName(control))) return true
  const action = control.getAttribute('data-action')
  if (action === 'increment' || action === 'decrement') return true
  // "−  [ 3 ]  +": the buttons beside a number input.
  return Boolean(control.parentElement?.querySelector(STEPPER_SELECTOR))
}

/** An audio or video element, or a play / pause button. */
function isMediaControl(el: Element): boolean {
  if (el.closest('audio,video,[data-media-control]')) return true
  const control = el.closest('button,[role="button"]')
  return Boolean(control && MEDIA_NAME.test(controlName(control)))
}

/** Text the person is selecting (a drag, or a double or triple click) inside `el`. */
function selectingTextIn(el: Element): boolean {
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false
  try {
    return sel.getRangeAt(0).intersectsNode(el)
  } catch {
    return false
  }
}

/**
 * @internal Exported for unit tests. True when a burst of clicks on `el` is something a person
 * does on purpose, so it is not reported as a rage click: selecting text
 * (drag, double or triple click), scrolling, stepping a number, or playing
 * and pausing media. `movedPx` is how far the pointer travelled between
 * press and release; `scrolled` is whether the page scrolled during the burst.
 */
export function isIntentionalRepeatClick(el: Element, ctx: { movedPx: number; scrolled: boolean }): boolean {
  if (ctx.scrolled || ctx.movedPx > DRAG_PX) return true
  return selectingTextIn(el) || isStepper(el) || isMediaControl(el)
}

/**
 * Not public API; also used by mushi.ts to count rage clicks per session when the prompt is off.
 * Calls `onRage` with the clicked element each time three clicks land on the same element
 * within 500 ms, unless the burst is something a person does on purpose
 * (isIntentionalRepeatClick). Returns the cleanup that removes its listeners.
 */
export function installRageClickDetector(onRage: (el: HTMLElement) => void): () => void {
  let clickTimes: number[] = []
  let lastClickTarget: EventTarget | null = null
  let downX = 0
  let downY = 0
  let downSeen = false
  let lastScrollAt = 0

  function handleDown(e: MouseEvent) {
    downX = e.clientX
    downY = e.clientY
    downSeen = true
  }
  function handleScroll() {
    lastScrollAt = Date.now()
  }

  function handleClick(e: MouseEvent) {
    const now = Date.now()
    const el = e.target instanceof Element ? e.target : null
    // A keyboard click (no press before it) never moved.
    const movedPx = downSeen ? Math.hypot(e.clientX - downX, e.clientY - downY) : 0
    downSeen = false
    // A scroll during the burst (or just before it) is a gesture, not rage.
    const scrolled = lastScrollAt > 0 && lastScrollAt >= (clickTimes[0] ?? now) - 500
    if (el && isIntentionalRepeatClick(el, { movedPx, scrolled })) {
      clickTimes = []
      lastClickTarget = null
      return
    }
    if (e.target === lastClickTarget) {
      clickTimes.push(now)
      clickTimes = clickTimes.filter(t => now - t < 500)
      if (clickTimes.length >= 3) {
        onRage(e.target as HTMLElement)
        clickTimes = []
      }
    } else {
      lastClickTarget = e.target
      clickTimes = [now]
    }
  }
  document.addEventListener('mousedown', handleDown, true)
  document.addEventListener('click', handleClick, true)
  // Scroll does not bubble; capture sees every scroll region's scroll.
  document.addEventListener('scroll', handleScroll, { capture: true, passive: true })
  document.addEventListener('touchmove', handleScroll, { capture: true, passive: true })
  return () => {
    document.removeEventListener('mousedown', handleDown, true)
    document.removeEventListener('click', handleClick, true)
    document.removeEventListener('scroll', handleScroll, true)
    document.removeEventListener('touchmove', handleScroll, true)
  }
}

export interface ProactiveTriggerCallbacks {
  onTrigger: (type: string, context: Record<string, unknown>) => void
}

export interface ProactiveTriggerCleanup {
  destroy: () => void
}

export function setupProactiveTriggers(
  callbacks: ProactiveTriggerCallbacks,
  config: ProactiveTriggerConfig = {},
): ProactiveTriggerCleanup {
  const cleanups: Array<() => void> = []

  // --- Rage Click Detection ---
  if (config.rageClick !== false) {
    cleanups.push(installRageClickDetector((el) => {
      callbacks.onTrigger('rage_click', {
        element: el.tagName,
        id: el.id,
        text: el.textContent?.slice(0, 50),
      })
    }))
  }

  // --- Long Task Detection ---
  if (config.longTask !== false && typeof PerformanceObserver !== 'undefined') {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 5000) {
            callbacks.onTrigger('long_task', {
              duration: Math.round(entry.duration),
              startTime: Math.round(entry.startTime),
            })
          }
        }
      })
      observer.observe({ entryTypes: ['longtask'] })
      cleanups.push(() => observer.disconnect())
    } catch {
      // longtask not supported
    }
  }

  // --- API Cascade Failure ---
  const apiCascade = normalizeApiCascadeConfig(config.apiCascade)
  if (apiCascade.enabled) {
    const failedRequests: number[] = []
    const origFetch = globalThis.fetch

    globalThis.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
      const [input, init] = args
      const url = getRequestUrl(input)
      const ignoreFailure = Boolean(getInternalRequestKind(input, init))
        || shouldIgnoreMushiUrl(url, {
          apiEndpoint: config.apiEndpoint,
          ignoreUrls: apiCascade.ignoreUrls,
        })

      try {
        const res = await origFetch.apply(this, args)
        if (!ignoreFailure && !res.ok && res.status >= 400) {
          recordApiFailure(failedRequests, callbacks)
        }
        return res
      } catch (err) {
        if (!ignoreFailure) recordApiFailure(failedRequests, callbacks)
        throw err
      }
    } as typeof fetch

    cleanups.push(() => { globalThis.fetch = origFetch })
  }

  // --- Page Dwell (beta-feedback nudge) ---
  // Tracks continuous time on the same `location.pathname`. Resets on every
  // navigation (pushState/replaceState/popstate). Auth routes are excluded by
  // default so users are never prompted during login/signup flows.
  const pageDwellEnabled = config.pageDwell === true
    || (typeof config.pageDwell === 'object' && config.pageDwell !== null)
  if (pageDwellEnabled && typeof window !== 'undefined') {
    const dwellCfg = typeof config.pageDwell === 'object' ? config.pageDwell ?? {} : {}
    const thresholdMs = dwellCfg.thresholdMs || 5 * 60 * 1000
    const excludeRoutes: readonly string[] =
      dwellCfg.excludeRoutes !== undefined ? dwellCfg.excludeRoutes : DEFAULT_EXCLUDE_ROUTES
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastPath = window.location?.pathname ?? ''

    function isExcluded(path: string): boolean {
      return excludeRoutes.some((pattern) => {
        if (pattern.endsWith('/*')) {
          return path.startsWith(pattern.slice(0, -2))
        }
        return path === pattern || path.startsWith(pattern + '/')
      })
    }

    function fire(): void {
      const path = window.location?.pathname ?? ''
      if (isExcluded(path)) return
      callbacks.onTrigger('page_dwell', { thresholdMs, path })
    }
    function arm(): void {
      if (timer) clearTimeout(timer)
      const path = window.location?.pathname ?? ''
      if (!isExcluded(path)) {
        timer = setTimeout(fire, thresholdMs)
      }
    }
    function reset(): void {
      const path = window.location?.pathname ?? ''
      if (path !== lastPath) {
        lastPath = path
        arm()
      }
    }
    arm()

    const unsubHistory = subscribeHistory({
      onPush: reset,
      onReplace: reset,
      onPop: reset,
    })
    cleanups.push(() => {
      if (timer) clearTimeout(timer)
      unsubHistory()
    })
  }

  // --- First Session Welcome ---
  // Beta apps benefit from a single, well-timed "feedback is welcome"
  // nudge for new visitors. We persist a flag in localStorage so we only
  // fire it once per user, not once per tab/session. Cooldown + suppression
  // are still enforced by the ProactiveManager downstream.
  //
  // The storage key is project-scoped by default so multi-tenant SPAs
  // (e.g. different projects in the same domain) don't share the "already
  // shown" flag. Pass an explicit `storageKey` to override.
  const firstSessionEnabled = config.firstSession === true
    || (typeof config.firstSession === 'object' && config.firstSession !== null)
  if (firstSessionEnabled && typeof window !== 'undefined') {
    const opts = typeof config.firstSession === 'object' ? config.firstSession ?? {} : {}
    const delayMs = opts.delayMs ?? 45 * 1000
    const storageKey = opts.storageKey
      ?? (config.projectId ? `mushi:${config.projectId}:firstSessionShown` : 'mushi:firstSessionShown')

    let alreadyShown = false
    try { alreadyShown = window.localStorage?.getItem(storageKey) === '1' }
    catch { /* localStorage unavailable */ }

    if (!alreadyShown) {
      const timer = setTimeout(() => {
        try { window.localStorage?.setItem(storageKey, '1') } catch { /* noop */ }
        callbacks.onTrigger('first_session', { delayMs })
      }, delayMs)
      cleanups.push(() => clearTimeout(timer))
    }
  }

  // --- Global Error Boundary ---
  if (config.errorBoundary) {
    function handleError(event: ErrorEvent) {
      if (
        shouldDropCapturedError({
          message: event.message,
          filename: event.filename,
          ignoreErrors: config.ignoreErrors,
          denyUrls: config.denyUrls,
          allowUrls: config.allowUrls,
        })
      ) {
        return
      }
      callbacks.onTrigger('error_boundary', {
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      })
    }
    function handleUnhandledRejection(event: PromiseRejectionEvent) {
      const message = event.reason instanceof Error ? event.reason.message : String(event.reason)
      if (
        shouldDropCapturedError({
          message,
          filename: event.reason instanceof Error ? scriptUrlFromStack(event.reason.stack) : undefined,
          ignoreErrors: config.ignoreErrors,
          denyUrls: config.denyUrls,
          allowUrls: config.allowUrls,
        })
      ) {
        return
      }
      callbacks.onTrigger('error_boundary', {
        message,
        type: 'unhandled_rejection',
      })
    }
    window.addEventListener('error', handleError)
    window.addEventListener('unhandledrejection', handleUnhandledRejection)
    cleanups.push(() => {
      window.removeEventListener('error', handleError)
      window.removeEventListener('unhandledrejection', handleUnhandledRejection)
    })
  }

  return {
    destroy() {
      cleanups.forEach(fn => fn())
    },
  }
}

function normalizeApiCascadeConfig(
  config: boolean | MushiApiCascadeConfig | undefined,
): Required<Pick<MushiApiCascadeConfig, 'enabled'>> & { ignoreUrls: MushiUrlMatcher[] } {
  if (config === false) return { enabled: false, ignoreUrls: [] }
  if (config && typeof config === 'object') {
    return {
      enabled: config.enabled !== false,
      ignoreUrls: config.ignoreUrls ?? [],
    }
  }
  return { enabled: true, ignoreUrls: [] }
}

function recordApiFailure(failedRequests: number[], callbacks: ProactiveTriggerCallbacks): void {
  const now = Date.now()
  failedRequests.push(now)
  const recentFailures = failedRequests.filter(t => now - t < 10000)
  if (recentFailures.length >= 3) {
    callbacks.onTrigger('api_cascade', {
      failureCount: recentFailures.length,
      windowMs: 10000,
    })
    failedRequests.length = 0
  }
}
