/**
 * FILE: apps/admin/src/lib/chunkReload.ts
 * PURPOSE: Recover from a page's code failing to download (walk r8 #31). Every console page is
 *          a lazily loaded chunk; when one request fails (a CloudFront 503, a deploy that
 *          removed the old hash, a dropped connection) React throws "Failed to fetch
 *          dynamically imported module" and the route boundary showed "Something broke" with
 *          no way to try again. Nothing reloaded on its own: lib/sentry.ts only stopped
 *          reporting the error ("the user gets an automatic reload on next nav" was not true).
 *
 *          The boundary now reloads the page once by itself. A sessionStorage marker stops a
 *          loop: a second chunk failure within CHUNK_RELOAD_WINDOW_MS shows the page with a
 *          "Try again" button instead.
 */

const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /Failed to fetch dynamically imported module/i, // Chrome, Edge
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // Vite preload of a chunk's CSS
  /Loading (CSS )?chunk [\w-]+ failed/i,
  /ChunkLoadError/i,
]

/** True when the error says a page's code (or its CSS) could not be downloaded. */
export function isChunkLoadError(err: unknown): boolean {
  if (!err) return false
  const e = err as { name?: unknown; message?: unknown }
  const text = `${typeof e.name === 'string' ? e.name : ''} ${typeof e.message === 'string' ? e.message : String(err)}`
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(text))
}

export const CHUNK_RELOAD_KEY = 'mushi:chunk-reload-at'
/** Within this long of the last automatic reload, a chunk failure waits for the person. */
export const CHUNK_RELOAD_WINDOW_MS = 60_000

type MarkerStore = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Whether to reload the page by itself now, and if so, stamp the marker. False when it already
 * did within the window (so a chunk that keeps failing never loops) or when storage is
 * unavailable (private mode, blocked storage: without a marker there is no loop guard).
 */
export function claimAutoReload(store: MarkerStore | null, now: number = Date.now()): boolean {
  if (!store) return false
  try {
    const last = Number(store.getItem(CHUNK_RELOAD_KEY))
    if (Number.isFinite(last) && last > 0 && now - last < CHUNK_RELOAD_WINDOW_MS) return false
    store.setItem(CHUNK_RELOAD_KEY, String(now))
    return true
  } catch {
    return false
  }
}

/** sessionStorage, or null where reading it throws. */
export function sessionMarkerStore(): MarkerStore | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    return null
  }
}

/** Full page load of the current address (a seam for tests; jsdom has no reload). */
export function reloadPage(): void {
  window.location.reload()
}
