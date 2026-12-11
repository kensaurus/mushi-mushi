/**
 * The version npm has published for a package, read from the `sdk_versions`
 * catalog (GET /v1/sdk/latest-version, kept fresh by sdk-versions-cron and
 * release.yml).
 *
 * The header chip said "Latest SDK 1.39.0" from the build-time constant while
 * npm and the Home card already showed 1.39.1: the console only redeploys on
 * apps/admin changes, so a release never refreshed the constant. The chip now
 * follows the catalog and falls back to the build constant when the call
 * fails.
 *
 * NOTES (review round 2, PR #1288, finding 3): `usePublishedVersion` takes an
 * `enabled` flag so a caller that doesn't display a package's version yet can
 * defer the lookup instead of fetching it from every mount.
 */
import { useEffect, useState } from 'react'
import { apiFetch } from './supabase'

const SEMVER_RE = /^\d+\.\d+\.\d+$/
const TIMEOUT_MS = 2_500
const cache = new Map<string, Promise<string | null>>()
/** Versions already read this page session, so a remount shows the answer, not a wait. */
const answered = new Map<string, string>()

/**
 * The catalog's version when it is a plain semver, else the fallback.
 * @internal Exported for unit tests only.
 */
export function pickPublishedVersion(catalogVersion: unknown, fallback: string): string {
  return typeof catalogVersion === 'string' && SEMVER_RE.test(catalogVersion.trim())
    ? catalogVersion.trim()
    : fallback
}

/**
 * The catalog version for `pkg`, fetched once per page session. Never rejects.
 * @internal Exported for unit tests only.
 */
export function getPublishedVersion(pkg: string): Promise<string | null> {
  const hit = cache.get(pkg)
  if (hit) return hit
  const pending = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const res = await apiFetch<{ latest: string | null }>(
        `/v1/sdk/latest-version?package=${encodeURIComponent(pkg)}`,
        { scope: 'none', signal: controller.signal },
      )
      if (!res.ok) {
        cache.delete(pkg) // retry on the next mount
        return null
      }
      return res.data?.latest ?? null
    } catch {
      cache.delete(pkg)
      return null
    } finally {
      clearTimeout(timer)
    }
  })()
  cache.set(pkg, pending)
  return pending
}

/**
 * The published version of `pkg`, or `null` while the catalog has not answered: a value shown
 * before it is read is a guess. The header chip showed the build constant (1.46.0, a prerelease
 * during the npm soak) and then flipped to the catalog's 1.45.0 (Screens check r8, run b8b5a817,
 * /projects: "The displayed latest SDK version changes from 1.46.0 to 1.45.0 during load").
 * `fallback` is used only once the read failed or gave no plain version, and while `enabled` is
 * false. `enabled` (default `true`) defers the network call until it flips true: a caller that
 * doesn't display this package's version yet shouldn't fetch it (review finding 3, PR #1288).
 */
export function usePublishedVersion(pkg: string, fallback: string, enabled = true): string | null {
  const [version, setVersion] = useState<string | null>(() => answered.get(pkg) ?? null)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    void getPublishedVersion(pkg).then((v) => {
      const picked = pickPublishedVersion(v, fallback)
      if (v != null) answered.set(pkg, picked)
      if (alive) setVersion(picked)
    })
    return () => {
      alive = false
    }
  }, [pkg, fallback, enabled])
  return enabled ? version : fallback
}

/** @internal Exported for unit tests only. */
export function resetPublishedVersionCacheForTests(): void {
  cache.clear()
  answered.clear()
}
