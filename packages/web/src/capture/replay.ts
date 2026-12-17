/**
 * Rolling session replay buffer (rrweb when available, timeline-lite fallback).
 * Lazy-loaded so the core bundle stays under the size budget.
 *
 * Where rrweb comes from, in order: the host's `capture.rrweb` loader (the
 * only route a bundler can see, so the only one that works in a bundled app),
 * a global `rrweb` from the UMD script tag, then a bare runtime import that
 * resolves only under an import map or in Node. When none works, `rrweb` mode
 * degrades to lite replay and says so once in the console.
 */

import { createLogger } from '@mushi-mushi/core'
import { ALWAYS_PRIVATE, isPrivate } from './private'

export interface ReplayCaptureOptions {
  enabled: boolean
  /** 'lite' never loads rrweb. Default 'rrweb' (with the lite fallback). */
  mode?: 'rrweb' | 'lite'
  /** Host-supplied rrweb loader, e.g. `() => import('rrweb')`. */
  loadRrweb?: () => Promise<unknown>
  maxDurationMs?: number
  /** Added to the private floor (capture/private.ts); the SDK passes its whole private selector. */
  redactSelectors?: string[]
}

export interface ReplayCapture {
  start(): void
  stop(): void
  flush(): unknown[]
  destroy(): void
}

const DEFAULT_MAX_MS = 30_000
const MAX_EVENTS = 400

/** Minimal structural type for the optional `rrweb` dependency. We avoid a
 *  direct `import('rrweb')` type reference so the SDK type-checks and builds
 *  even when the host app has not installed rrweb. */
type RrwebRecordOptions = {
  emit: (event: unknown, isCheckout?: boolean) => void
  maskAllInputs?: boolean
  maskTextSelector?: string
  blockSelector?: string
  checkoutEveryNms?: number
  sampling?: Record<string, unknown>
}
type RrwebModule = {
  record?: (opts: RrwebRecordOptions) => (() => void) | undefined
}

/** rrweb event type for a full DOM snapshot. Incrementals replayed without a
 *  preceding full snapshot are unplayable, so the rolling-buffer trim must
 *  never drop below the most recent full snapshot (and its meta). */
const RRWEB_META = 4
const RRWEB_FULL_SNAPSHOT = 2

/**
 * Trim the rolling buffer to the time window without orphaning incrementals.
 * Keeps everything from the most recent full snapshot that is still old enough
 * to be the base for the visible window, then enforces a hard event ceiling
 * (again anchored to a full snapshot so the result stays playable).
 */
function trimReplayBuffer(events: unknown[], maxMs: number, maxEvents: number): void {
  const ts = (e: unknown): number | undefined => (e as { type?: number; timestamp?: number }).timestamp
  const isFullSnapshot = (e: unknown): boolean => (e as { type?: number }).type === RRWEB_FULL_SNAPSHOT
  const isMeta = (e: unknown): boolean => (e as { type?: number }).type === RRWEB_META
  const cutoff = Date.now() - maxMs

  // Latest full snapshot at/below the cutoff is the minimal base we must keep.
  let baseIndex = 0
  for (let i = 0; i < events.length; i++) {
    const t = ts(events[i])
    if (typeof t === 'number' && t >= cutoff) break
    if (isFullSnapshot(events[i])) baseIndex = isMeta(events[i - 1]) ? i - 1 : i
  }

  // Hard event ceiling: if still over budget, advance the base to a later full
  // snapshot rather than blind-shifting (which would orphan incrementals).
  if (events.length - baseIndex > maxEvents) {
    for (let i = baseIndex + 1; i < events.length; i++) {
      if (isFullSnapshot(events[i]) && events.length - i <= maxEvents) {
        baseIndex = isMeta(events[i - 1]) ? i - 1 : i
        break
      }
    }
  }

  if (baseIndex > 0) events.splice(0, baseIndex)
}

/** Lite fallback: click/route ring from DOM events when rrweb is not installed. */
function createLiteReplay(maxMs: number, privateAreas: string): ReplayCapture {
  const events: Array<{ type: string; timestamp: number; data?: Record<string, unknown> }> = []
  let active = false

  const onClick = (ev: MouseEvent) => {
    if (!active) return
    const target = ev.target instanceof Element ? ev.target : null
    const tag = target?.tagName?.toLowerCase() ?? 'unknown'
    const testId = isPrivate(target, privateAreas) ? undefined : target?.closest('[data-testid]')?.getAttribute('data-testid') ?? undefined
    events.push({ type: 'lite_click', timestamp: Date.now(), data: { tag, testId } })
    if (events.length > MAX_EVENTS) events.shift()
  }

  const stop = () => {
    active = false
    document.removeEventListener('click', onClick, true)
  }

  return {
    start() {
      if (active) return
      active = true
      document.addEventListener('click', onClick, true)
    },
    stop,
    flush() {
      const cutoff = Date.now() - maxMs
      return events.filter((e) => e.timestamp >= cutoff)
    },
    destroy() {
      stop()
      events.length = 0
    },
  }
}


const RRWEB_SPECIFIER = 'rrweb'

let rrwebModule: RrwebModule | null = null
let warnedMissingRrweb = false

/** Accept `import('rrweb')` namespaces and CJS-interop `{ default }` shapes alike. */
function asRrweb(mod: unknown): RrwebModule | null {
  if (!mod || typeof mod !== 'object') return null
  const direct = mod as RrwebModule & { default?: RrwebModule }
  if (typeof direct.record === 'function') return direct
  if (direct.default && typeof direct.default.record === 'function') return direct.default
  return null
}

async function loadRrweb(loader?: () => Promise<unknown>): Promise<RrwebModule | null> {
  if (rrwebModule) return rrwebModule
  // 1. The host's loader: a dynamic import in the host's own code is the only
  //    one its bundler sees, so it is the only route that works when bundled.
  if (typeof loader === 'function') {
    try {
      rrwebModule = asRrweb(await loader())
      if (rrwebModule) return rrwebModule
    } catch {
      /* fall through to the other sources */
    }
  }
  // 2. The UMD build from a <script> tag sets a global.
  rrwebModule = asRrweb((globalThis as { rrweb?: unknown }).rrweb)
  if (rrwebModule) return rrwebModule
  // 3. A bare runtime import. It resolves only under an import map or in
  //    Node; in a bundled browser app it throws, which is caught.
  try {
    // Must not be a constant: Vite's dependency pre-bundle folded
    // `const specifier = 'rrweb'` into a literal `import("rrweb")`, which Vite
    // then failed to resolve in every host without rrweb (the-wanting-mind
    // e2e, SDK 1.31.0). A global read cannot be folded.
    // webpackIgnore: Turbopack (Next 16's default dev bundler) still saw
    // `<dynamic> | 'rrweb'` and failed the page with "Module not found"
    // (glot.it, 2026-10-06). Webpack and Turbopack both leave an ignored
    // import to the runtime, where it throws and is caught below.
    const specifier =
      (globalThis as { __MUSHI_RRWEB_SPECIFIER__?: string }).__MUSHI_RRWEB_SPECIFIER__ || RRWEB_SPECIFIER
    rrwebModule = asRrweb(await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier))
    return rrwebModule
  } catch {
    return null
  }
}

export async function createReplayCapture(opts: ReplayCaptureOptions): Promise<ReplayCapture> {
  // Host selectors add to the private floor rather than replace it: replay is
  // continuous, so it never drops passwords, card fields or the markers.
  const privateAreas = [ALWAYS_PRIVATE, ...(opts.redactSelectors ?? [])].join(',')
  if (!opts.enabled) {
    return { start() {}, stop() {}, flush() { return [] }, destroy() {} }
  }

  const maxMs = opts.maxDurationMs ?? DEFAULT_MAX_MS
  if (opts.mode === 'lite') return createLiteReplay(maxMs, privateAreas)

  const rrweb = await loadRrweb(opts.loadRrweb)
  if (!rrweb?.record) {
    // The documented `replay: 'rrweb'` option must not silently become
    // click-only replay: say so once per page, through the SDK logger.
    if (!warnedMissingRrweb) {
      warnedMissingRrweb = true
      createLogger({ scope: 'mushi' }).warn(
        "capture.replay is 'rrweb' but rrweb could not be loaded, so replay is recording clicks only. " +
          "Install rrweb and pass capture: { rrweb: () => import('rrweb') }.",
      )
    }
    return createLiteReplay(maxMs, privateAreas)
  }
  const record = rrweb.record

  const events: unknown[] = []
  let stopFn: (() => void) | null = null
  let recording = false


  const stop = () => {
    stopFn?.()
    stopFn = null
    recording = false
  }

  return {
    start() {
      if (recording) return
      recording = true
      // Options, kept out of the object literal because the unminified build
      // ships comments written inside expressions (they count against the
      // size budget):
      // - maskAllInputs masks every input value.
      // - maskTextSelector '*' masks rendered DOM text too; without it rrweb
      //   records every visible label (emails, names) as plaintext. rrweb 2.x
      //   has no `maskAllText` option (it was silently ignored). Hosts that
      //   need richer capture can opt out via their own rrweb integration.
      // - blockSelector: every private area (capture/private.ts) is blacked
      //   out of screenshots; the replay equivalent is blocking it (a
      //   same-size placeholder), its images and canvases included.
      // - checkoutEveryNms re-emits a full snapshot roughly once per retained
      //   window, so trimming never leaves incrementals without a base.
      stopFn = record({
        emit(event: unknown) {
          events.push(event)
          // Trim against the time window + hard ceiling without orphaning the
          // base full snapshot (see trimReplayBuffer). `checkoutEveryNms` below
          // forces rrweb to re-emit a full snapshot periodically so an old base
          // can be discarded while the buffer stays playable.
          trimReplayBuffer(events, maxMs, MAX_EVENTS)
        },
        maskAllInputs: true,
        maskTextSelector: '*',
        blockSelector: privateAreas,
        checkoutEveryNms: maxMs,
        sampling: { mousemove: false, mouseInteraction: true, scroll: 150, media: 800 },
      }) ?? null
    },
    stop,
    flush() {
      // Trim to the window (anchored to the base full snapshot) and return a
      // copy. A plain `timestamp >= cutoff` filter would drop the base
      // snapshot and yield an unplayable incrementals-only stream.
      trimReplayBuffer(events, maxMs, MAX_EVENTS)
      return [...events]
    },
    destroy() {
      stop()
      events.length = 0
    },
  }
}
