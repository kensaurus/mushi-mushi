/**
 * FILE: packages/server/supabase/functions/_shared/sdk-latest-cache.ts
 * PURPOSE: GET /v1/sdk/latest-version answers the same public data for every caller (the newest
 *          published version of one package). Every console page load and every installed SDK
 *          asked the database for it again; the browser cache header does not help a fresh tab
 *          or a server-side caller. This keeps each package's answer in the isolate for
 *          SDK_LATEST_TTL_MS. It holds public catalogue data only, never anything per user, and
 *          a failed read is not kept, so the next call retries.
 */

export const SDK_LATEST_TTL_MS = 5 * 60_000
/** Bounded: a caller cannot grow the map with made-up package names. */
const MAX_ENTRIES = 200

interface Entry<T> {
  at: number
  value: Promise<T>
}

const entries = new Map<string, Entry<unknown>>()

/**
 * The cached answer for `pkg`, or `load()` when there is none younger than the TTL. Concurrent
 * callers share one in-flight read. A rejected read is dropped so the next call reads again.
 */
export function cachedLatestVersion<T>(pkg: string, load: () => Promise<T>, now: number = Date.now()): Promise<T> {
  const hit = entries.get(pkg) as Entry<T> | undefined
  if (hit && now - hit.at < SDK_LATEST_TTL_MS) return hit.value
  if (!hit && entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string)
  const value = load()
  entries.set(pkg, { at: now, value })
  value.catch(() => {
    if (entries.get(pkg)?.value === value) entries.delete(pkg)
  })
  return value
}

/** @internal Tests only. */
export function resetSdkLatestCache(): void {
  entries.clear()
}
