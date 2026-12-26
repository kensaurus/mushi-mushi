/**
 * FILE: apps/admin/src/lib/sdkVersionCompare.ts
 * PURPOSE: Client-side semver helpers for SDK freshness chips — mirrors
 *          packages/server/.../sdk-version-compare.ts so the UI never
 *          shows "v1.7.7 → v0.9.0" when the catalogue is stale.
 *
 * "Latest stable", never "Latest SDK" (lead's walk, 2026-12-10): the app ran 1.46.0, a prerelease
 * from the -next channel while stable waited out the 48 h npm soak, and the chip said "Latest SDK
 * 1.45.0", which read as older than what the app runs. An app ahead of the stable release reads
 * "Prerelease" with its own version (aheadOfStable), the same rule as the Update center.
 */

import type { SdkStatus } from '../components/SdkVersionBadge'

type SdkDisplayKind =
  | 'up-to-date'
  | 'upgrade-available'
  | 'catalog-ahead'
  | 'deprecated'
  | 'unknown'

function stripPreRelease(version: string): string {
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
 * Negative = a older than b, 0 = equal, positive = a newer than b.
 */
export function compareSemver(a: string, b: string): number {
  const [aa, ab, ac] = parseCore(a)
  const [ba, bb, bc] = parseCore(b)
  if (aa !== ba) return aa - ba
  if (ab !== bb) return ab - bb
  return ac - bc
}

export interface SdkDisplayResolution {
  kind: SdkDisplayKind
  /** True when observed > catalogue — catalogue row needs a publish upsert. */
  catalogStale: boolean
  /** Set only when a real upgrade exists (catalog > observed). */
  upgradeTarget: string | null
}

export function resolveSdkDisplay(input: {
  observedVersion: string | null
  latestVersion: string | null
  backendStatus: SdkStatus | undefined
  deprecated?: boolean
}): SdkDisplayResolution {
  const { observedVersion, latestVersion, backendStatus, deprecated } = input
  if (!observedVersion || backendStatus === 'unknown' || !latestVersion) {
    return { kind: 'unknown', catalogStale: false, upgradeTarget: null }
  }

  if (deprecated || backendStatus === 'deprecated') {
    return { kind: 'deprecated', catalogStale: false, upgradeTarget: latestVersion }
  }

  const cmp = compareSemver(observedVersion, latestVersion)
  if (cmp > 0) {
    return { kind: 'catalog-ahead', catalogStale: true, upgradeTarget: null }
  }
  if (cmp === 0) {
    return { kind: 'up-to-date', catalogStale: false, upgradeTarget: null }
  }
  return { kind: 'upgrade-available', catalogStale: false, upgradeTarget: latestVersion }
}

/** What an app ahead of the latest stable release reads (owner's review r5, 2026-12-17: "Ahead of stable (prerelease)" was jargon). */
export const AHEAD_OF_STABLE_TEXT = "Up to date (the next version isn't out yet)"

/**
 * The app runs a version newer than the latest stable release: a prerelease (the -next channel
 * during the npm soak) or a build not published yet. Every page says it with AHEAD_OF_STABLE_TEXT
 * beside the latest stable version, never a bare "Up to date".
 */
export function aheadOfStable(installed: string | null | undefined, stable: string | null | undefined): boolean {
  if (!installed || !stable) return false
  return compareSemver(installed.replace(/^v/i, ''), stable.replace(/^v/i, '')) > 0
}
