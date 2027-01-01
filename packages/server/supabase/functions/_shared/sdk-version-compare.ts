/**
 * FILE: packages/server/supabase/functions/_shared/sdk-version-compare.ts
 * PURPOSE: Semver compare for SDK catalogue freshness — avoids marking
 *          v1.7.x projects "outdated" against a stale v0.9.0 catalogue row.
 */

export type SdkFreshnessStatus = 'up-to-date' | 'outdated' | 'deprecated' | 'unknown'

export function stripPreRelease(version: string): string {
  // Strip at the first of `-` (pre-release) or `+` (build metadata):
  // "1.7.5+build.1" must parse as 1.7.5, not 1.7.0.
  const idx = version.search(/[-+]/)
  return idx === -1 ? version : version.slice(0, idx)
}

function parseCore(version: string): [number, number, number] {
  const parts = stripPreRelease(version).split('.').map((part) => Number(part))
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ]
}

/**
 * The catalogue row with the highest semver. `released_at` can lie when a
 * migration backfills older rows, so it is never the ordering key.
 */
export function pickHighestVersion<T extends { version: string }>(rows: readonly T[]): T | null {
  let best: T | null = null
  for (const row of rows) {
    if (!best || compareSemver(row.version, best.version) > 0) best = row
  }
  return best
}

/** Negative = a older than b, 0 = equal, positive = a newer than b. */
export function compareSemver(a: string, b: string): number {
  const [aa, ab, ac] = parseCore(a)
  const [ba, bb, bc] = parseCore(b)
  if (aa !== ba) return aa - ba
  if (ab !== bb) return ab - bb
  return ac - bc
}

export function resolveSdkFreshnessStatus(input: {
  sdkPackage: string | null
  sdkVersion: string | null
  catalogVersion: string | null
  catalogDeprecated: boolean
}): SdkFreshnessStatus {
  const { sdkPackage, sdkVersion, catalogVersion, catalogDeprecated } = input
  if (!sdkPackage || !sdkVersion || !catalogVersion) return 'unknown'

  if (catalogDeprecated && compareSemver(sdkVersion, catalogVersion) <= 0) {
    return 'deprecated'
  }

  const cmp = compareSemver(sdkVersion, catalogVersion)
  if (cmp >= 0) return 'up-to-date'
  return 'outdated'
}

export interface SdkCatalogRow {
  package: string
  version: string
  deprecated: boolean | null
  /** When the catalog row was written: release.yml writes it as the version is published. */
  created_at?: string | null
}

/**
 * Per package, the newest stable release (not deprecated, not a pre-release) and all stable ones, newest
 * first. Home, All apps and the projects list all take "latest" from here (console review
 * 2026-12-18: Home counted pre-releases and All apps did not, so they could disagree).
 */
export function latestStableSdk<T extends SdkCatalogRow>(rows: readonly T[]): Map<string, { latest: T; stable: T[] }> {
  const byPackage = new Map<string, T[]>()
  for (const r of rows) {
    if (r.deprecated || r.version.includes('-')) continue
    const list = byPackage.get(r.package) ?? []
    list.push(r)
    byPackage.set(r.package, list)
  }
  const out = new Map<string, { latest: T; stable: T[] }>()
  for (const [pkg, list] of byPackage) {
    const sorted = [...list].sort((a, b) => compareSemver(b.version, a.version))
    out.set(pkg, { latest: sorted[0]!, stable: sorted })
  }
  return out
}

/** Whether the catalog marks this exact version deprecated (it marks versions, never whole packages). */
export function isSdkVersionDeprecated(rows: readonly SdkCatalogRow[], pkg: string | null, version: string | null): boolean {
  return !!pkg && !!version && rows.some((r) => r.package === pkg && r.version === version && !!r.deprecated)
}

/** A release younger than this does not make the version before it look neglected. */
export const SDK_NEW_RELEASE_DAYS = 7

/**
 * Behind only by releases of the last SDK_NEW_RELEASE_DAYS days: every stable version above the app's came out
 * within them. Releases go out as soon as they are ready, and two on one day (1.52.0 and 1.52.1, 2027-01-01)
 * marked every app "behind" that was up to date the evening before.
 */
export function freshlyBehind(entry: { stable: readonly SdkCatalogRow[] }, observed: string, now: number): boolean {
  const newer = entry.stable.filter((r) => compareSemver(r.version, observed) > 0)
  return newer.length > 0 && newer.every((r) => {
    const t = Date.parse(r.created_at ?? '')
    return Number.isFinite(t) && t <= now && now - t < SDK_NEW_RELEASE_DAYS * 86_400_000
  })
}
