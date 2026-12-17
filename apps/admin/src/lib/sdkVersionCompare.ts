/**
 * FILE: apps/admin/src/lib/sdkVersionCompare.ts
 * PURPOSE: Client-side semver helpers for SDK freshness chips — mirrors
 *          packages/server/.../sdk-version-compare.ts so the UI never
 *          shows "v1.7.7 → v0.9.0" when the catalogue is stale.
 *          versionChipModel keeps the header Versions chip on the same
 *          release line as the app switcher (React Native is 0.x, web is 1.x).
 *
 * NOTES (review round 2, PR #1288, finding 1): `versionChipModel`'s
 * unresolved-status fallback reads "SDK unverified", not "Latest SDK" — it
 * never claims a verdict it can't back up. An explicit `deprecated` backend
 * status is preserved even when `latestVersion` (the upgrade target) hasn't
 * landed yet, instead of being swallowed by the "nothing is known" guard.
 * An unverified chip shows the app's installed version when one is known and
 * marks it through `versionSource`; the published number is only the fallback.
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

/**
 * Header "Versions" chip. React Native is a 0.x release line; the web SDK is
 * 1.x. Showing the web number next to the switcher's RN verdict made one say
 * "latest" and the other show an upgrade. For an RN app this uses the same
 * {@link resolveSdkDisplay} inputs as the switcher's SdkVersionBadge.
 */
export interface VersionChipModel {
  version: string
  /** Wide header prefix. */
  label: 'Latest stable' | 'SDK update' | 'SDK deprecated' | 'Prerelease' | 'SDK unverified'
  /** Narrow header prefix. */
  compactLabel: 'Stable' | 'Update' | 'Deprecated' | 'Prerelease' | 'Unverified'
  /** True when the switcher would show an upgrade badge for this app. */
  upgrade: boolean
  packageName: string
  /**
   * `installed` = this app's own reading; `published` = the npm catalog (or
   * the admin build's fallback). An unverified chip must say which it shows.
   */
  versionSource: 'installed' | 'published'
  /** For a prerelease chip: the stable release it is ahead of. */
  stableVersion?: string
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

/**
 * Whether the header chip's number still waits on a catalog read (null = not answered yet). A web
 * (or unknown) app's chip shows the published web version, so it waits for that read; an RN app's
 * chip shows its own installed version when one is known, else the published RN version. While
 * pending the chip shows no number, never the build-time guess (Screens check r8, run b8b5a817).
 */
export function chipVersionPending(input: {
  isRnApp: boolean
  observedVersion?: string | null
  webVersion: string | null
  rnVersion: string | null
}): boolean {
  if (!input.isRnApp) return input.webVersion == null
  return !input.observedVersion && input.rnVersion == null
}

export function versionChipModel(input: {
  sdkPackage?: string | null
  observedVersion?: string | null
  latestVersion?: string | null
  backendStatus?: SdkStatus
  /** Published `@mushi-mushi/web`. The chip's default when this app is not RN. */
  webVersion: string
  /** Published `@mushi-mushi/react-native`, before a reading exists for this app. */
  rnVersion: string
}): VersionChipModel {
  const web: VersionChipModel = {
    version: input.webVersion,
    label: 'Latest stable',
    compactLabel: 'Stable',
    upgrade: false,
    packageName: '@mushi-mushi/web',
    versionSource: 'published',
  }
  if (input.sdkPackage !== '@mushi-mushi/react-native') {
    // A web app on a prerelease: its own version, said as ahead of stable.
    if (input.sdkPackage === '@mushi-mushi/web' && aheadOfStable(input.observedVersion, input.webVersion)) {
      return { ...web, version: input.observedVersion as string, label: 'Prerelease', compactLabel: 'Prerelease', versionSource: 'installed', stableVersion: input.webVersion }
    }
    return web
  }

  // The fallback for an app whose status can't be resolved yet. It used to
  // read "Latest SDK", which claimed a verdict ("this release is current for
  // this app") the chip had no basis for — any RN app with a missing reading
  // read as up to date (review finding 1, PR #1288).
  // The app's installed version wins over the published one when it is
  // known: showing the catalog number next to "unverified" read as if the
  // app ran it.
  const pending: VersionChipModel = {
    version: input.observedVersion || input.rnVersion,
    label: 'SDK unverified',
    compactLabel: 'Unverified',
    upgrade: false,
    packageName: '@mushi-mushi/react-native',
    versionSource: input.observedVersion ? 'installed' : 'published',
  }

  // An explicit "deprecated" verdict from the backend is real signal even
  // before an upgrade target (`latestVersion`) has landed in the catalog —
  // the guard below would otherwise read the missing target as "nothing is
  // known" and silently drop the deprecation back to `pending` (review
  // finding 1, PR #1288).
  if (input.backendStatus === 'deprecated' && input.observedVersion) {
    return {
      ...pending,
      version: input.observedVersion,
      label: 'SDK deprecated',
      compactLabel: 'Deprecated',
    }
  }

  if (
    !input.observedVersion ||
    !input.latestVersion ||
    !input.backendStatus ||
    input.backendStatus === 'unknown'
  ) {
    return pending
  }

  const resolution = resolveSdkDisplay({
    observedVersion: input.observedVersion,
    latestVersion: input.latestVersion,
    backendStatus: input.backendStatus,
    deprecated: input.backendStatus === 'deprecated',
  })
  if (resolution.kind === 'upgrade-available' && resolution.upgradeTarget) {
    return {
      ...pending,
      version: resolution.upgradeTarget,
      label: 'SDK update',
      compactLabel: 'Update',
      upgrade: true,
      versionSource: 'published',
    }
  }
  if (resolution.kind === 'deprecated') {
    return { ...pending, version: input.observedVersion, label: 'SDK deprecated', compactLabel: 'Deprecated' }
  }
  if (resolution.kind === 'up-to-date') {
    // `pending`'s label is now "SDK unverified" (review finding 1); a
    // resolved up-to-date app is verified, so it names the state explicitly
    // rather than inheriting that fallback label.
    return { ...pending, version: input.observedVersion, label: 'Latest stable', compactLabel: 'Stable' }
  }
  if (resolution.kind === 'catalog-ahead') {
    // The installed build is newer than the published catalogue (the catalog
    // row hasn't caught up yet). Calling it "Latest SDK" here contradicted
    // the popover, which still lists the older catalog release for the same
    // package — label it as installed/ahead instead of claiming it's the
    // latest publish.
    // Ahead of the published stable release: a prerelease, said as such (2026-12-10).
    return { ...pending, version: input.observedVersion, label: 'Prerelease', compactLabel: 'Prerelease', stableVersion: input.latestVersion }
  }
  return pending
}
