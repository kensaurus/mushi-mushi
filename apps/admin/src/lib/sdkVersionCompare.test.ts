import { describe, expect, it } from 'vitest'
import { aheadOfStable, compareSemver, resolveSdkDisplay, versionChipModel } from './sdkVersionCompare'

describe('compareSemver', () => {
  it('orders 1.7.7 above 0.9.0', () => {
    expect(compareSemver('1.7.7', '0.9.0')).toBeGreaterThan(0)
  })

  it('treats equal cores as equal', () => {
    expect(compareSemver('1.7.8', '1.7.8')).toBe(0)
  })

  it('does not mis-parse build metadata as an older patch', () => {
    // "1.7.5+build.1" must compare equal to 1.7.5, not as 1.7.0.
    expect(compareSemver('1.7.5+build.1', '1.7.5')).toBe(0)
  })

  it('strips pre-release suffixes before comparing', () => {
    // Intentional for display purposes: a project running 1.8.0-beta.2 should
    // NOT see an "outdated" badge against catalog 1.8.0. Do not "fix" this to
    // strict SemVer ordering (where pre-release < release).
    expect(compareSemver('1.8.0-beta.2', '1.8.0')).toBe(0)
  })
})

describe('resolveSdkDisplay', () => {
  it('marks catalog-ahead when observed is newer than catalogue', () => {
    const res = resolveSdkDisplay({
      observedVersion: '1.7.7',
      latestVersion: '0.9.0',
      backendStatus: 'outdated',
    })
    expect(res.kind).toBe('catalog-ahead')
    expect(res.catalogStale).toBe(true)
    expect(res.upgradeTarget).toBeNull()
  })

  it('surfaces upgrade when catalogue is newer', () => {
    const res = resolveSdkDisplay({
      observedVersion: '1.6.0',
      latestVersion: '1.7.8',
      backendStatus: 'outdated',
    })
    expect(res.kind).toBe('upgrade-available')
    expect(res.upgradeTarget).toBe('1.7.8')
  })

  it('returns unknown when observed or catalogue data is missing', () => {
    expect(
      resolveSdkDisplay({ observedVersion: null, latestVersion: '1.7.8', backendStatus: 'outdated' }).kind,
    ).toBe('unknown')
    expect(
      resolveSdkDisplay({ observedVersion: '1.7.8', latestVersion: null, backendStatus: 'outdated' }).kind,
    ).toBe('unknown')
    expect(
      resolveSdkDisplay({ observedVersion: '1.7.8', latestVersion: '1.7.8', backendStatus: 'unknown' }).kind,
    ).toBe('unknown')
  })

  it('deprecated wins over version comparison and keeps the upgrade target', () => {
    const res = resolveSdkDisplay({
      observedVersion: '1.7.8',
      latestVersion: '1.7.8',
      backendStatus: 'up-to-date',
      deprecated: true,
    })
    expect(res.kind).toBe('deprecated')
    expect(res.upgradeTarget).toBe('1.7.8')
  })
})

describe('versionChipModel', () => {
  const web = { webVersion: '1.40.0', rnVersion: '0.26.1' }

  it('keeps the web release for an app that is not React Native', () => {
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/web',
        observedVersion: '1.35.0',
        latestVersion: '1.40.0',
        backendStatus: 'outdated',
      }),
    ).toMatchObject({ version: '1.40.0', label: 'Latest stable', compactLabel: 'Stable', upgrade: false, packageName: '@mushi-mushi/web' })
  })

  // Lead's walk 2026-12-10: the header said "Latest SDK 1.45.0" while the app ran 1.46.0 (the -next
  // prerelease during the npm soak). "Latest" read as older than what the app runs.
  it('a web app ahead of the latest stable shows its own version as a prerelease', () => {
    expect(
      versionChipModel({ ...web, webVersion: '1.45.0', sdkPackage: '@mushi-mushi/web', observedVersion: '1.46.0', latestVersion: '1.45.0', backendStatus: 'up-to-date' }),
    ).toMatchObject({ version: '1.46.0', label: 'Prerelease', compactLabel: 'Prerelease', versionSource: 'installed', stableVersion: '1.45.0', upgrade: false })
    expect(versionChipModel({ ...web, webVersion: '1.45.0', sdkPackage: '@mushi-mushi/web', observedVersion: '1.45.0' })).toMatchObject({ version: '1.45.0', label: 'Latest stable' })
    expect(aheadOfStable('v1.46.0', '1.45.0')).toBe(true)
    expect(aheadOfStable('1.45.0', '1.45.0')).toBe(false)
    expect(aheadOfStable(null, '1.45.0')).toBe(false)
  })

  it('calls a React Native app on its own latest current, not behind the web 1.x line', () => {
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.26.1',
        latestVersion: '0.26.1',
        backendStatus: 'up-to-date',
      }),
    ).toMatchObject({
      version: '0.26.1',
      label: 'Latest stable',
      compactLabel: 'Stable',
      upgrade: false,
      packageName: '@mushi-mushi/react-native',
    })
  })

  it('shows the same upgrade target the app switcher would, not the web release', () => {
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.24.0',
        latestVersion: '0.26.1',
        backendStatus: 'outdated',
      }),
    ).toMatchObject({
      version: '0.26.1',
      label: 'SDK update',
      compactLabel: 'Update',
      upgrade: true,
      packageName: '@mushi-mushi/react-native',
    })
  })

  it('does not offer an upgrade when the installed RN build is newer than a stale catalog', () => {
    // Labelled "Prerelease" (not "Latest stable"): the popover's package row
    // still lists the older catalog release for this package, so calling
    // the installed build "the latest" would contradict it (review finding
    // 2, PR #1288; "Installed" became "Prerelease" on 2026-12-10).
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.26.1',
        latestVersion: '0.24.0',
        backendStatus: 'outdated',
      }),
    ).toMatchObject({ version: '0.26.1', label: 'Prerelease', compactLabel: 'Prerelease', upgrade: false, stableVersion: '0.24.0' })
  })

  it('does not fall back to the web line before this RN app has a reading', () => {
    expect(
      versionChipModel({ ...web, sdkPackage: '@mushi-mushi/react-native', backendStatus: 'unknown' }),
    ).toMatchObject({ version: '0.26.1', upgrade: false, packageName: '@mushi-mushi/react-native' })
  })

  it('reads as unverified, not latest, when the status cannot be resolved (review finding 1, PR #1288)', () => {
    // An unknown backend status used to read "Latest SDK" — a verdict the
    // chip had no basis for.
    expect(
      versionChipModel({ ...web, sdkPackage: '@mushi-mushi/react-native', backendStatus: 'unknown' }),
    ).toMatchObject({ label: 'SDK unverified', compactLabel: 'Unverified', upgrade: false })
    // Missing observed/latest version data reads the same way, even when a
    // status string is present.
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.24.0',
        backendStatus: 'outdated',
      }),
    ).toMatchObject({ label: 'SDK unverified', compactLabel: 'Unverified', upgrade: false })
  })

  it('shows the installed version, not the published one, when only the status is unknown', () => {
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.24.0',
        latestVersion: '0.26.1',
        backendStatus: 'unknown',
      }),
    ).toMatchObject({ version: '0.24.0', versionSource: 'installed', label: 'SDK unverified' })
    expect(
      versionChipModel({ ...web, sdkPackage: '@mushi-mushi/react-native', backendStatus: 'unknown' }),
    ).toMatchObject({ version: '0.26.1', versionSource: 'published', label: 'SDK unverified' })
  })

  it('keeps a resolved up-to-date app labelled "Latest stable" (not the unverified fallback)', () => {
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.26.1',
        latestVersion: '0.26.1',
        backendStatus: 'up-to-date',
      }),
    ).toMatchObject({ label: 'Latest stable', compactLabel: 'Stable' })
  })

  it('preserves an explicit deprecated status even without an upgrade target (review finding 1, PR #1288)', () => {
    // The backend can mark a package deprecated before the catalog has a
    // newer release to point to (`latestVersion` missing). That used to be
    // read as "nothing is known" and fall back to "Latest SDK".
    expect(
      versionChipModel({
        ...web,
        sdkPackage: '@mushi-mushi/react-native',
        observedVersion: '0.20.0',
        latestVersion: null,
        backendStatus: 'deprecated',
      }),
    ).toMatchObject({
      version: '0.20.0',
      label: 'SDK deprecated',
      compactLabel: 'Deprecated',
      upgrade: false,
      packageName: '@mushi-mushi/react-native',
    })
  })
})
