/**
 * FILE: apps/admin/src/lib/sdkVersionCompare.ts
 * PURPOSE: Client-side semver helpers for SDK freshness chips — mirrors
 *          packages/server/.../sdk-version-compare.ts so the UI never
 *          shows "v1.7.7 → v0.9.0" when the catalogue is stale.
 *          versionChipModel keeps the header Versions chip on the same
 *          release line as the app switcher (React Native is 0.x, web is 1.x).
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
 * @internal Exported for tests only.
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
  label: 'Latest SDK' | 'SDK update' | 'SDK deprecated' | 'Installed'
  /** Narrow header prefix. */
  compactLabel: 'Latest' | 'Update' | 'Deprecated' | 'Installed'
  /** True when the switcher would show an upgrade badge for this app. */
  upgrade: boolean
  packageName: string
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
    label: 'Latest SDK',
    compactLabel: 'Latest',
    upgrade: false,
    packageName: '@mushi-mushi/web',
  }
  if (input.sdkPackage !== '@mushi-mushi/react-native') return web

  const pending: VersionChipModel = {
    version: input.rnVersion,
    label: 'Latest SDK',
    compactLabel: 'Latest',
    upgrade: false,
    packageName: '@mushi-mushi/react-native',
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
    }
  }
  if (resolution.kind === 'deprecated') {
    return { ...pending, version: input.observedVersion, label: 'SDK deprecated', compactLabel: 'Deprecated' }
  }
  if (resolution.kind === 'up-to-date') {
    return { ...pending, version: input.observedVersion }
  }
  if (resolution.kind === 'catalog-ahead') {
    // The installed build is newer than the published catalogue (the catalog
    // row hasn't caught up yet). Calling it "Latest SDK" here contradicted
    // the popover, which still lists the older catalog release for the same
    // package — label it as installed/ahead instead of claiming it's the
    // latest publish.
    return { ...pending, version: input.observedVersion, label: 'Installed', compactLabel: 'Installed' }
  }
  return pending
}
