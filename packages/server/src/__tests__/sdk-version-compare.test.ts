/**
 * FILE: sdk-version-compare.test.ts
 * PURPOSE: Pin the server-side semver compare used for SDK catalogue
 *          freshness (`_shared/sdk-version-compare.ts`). The admin console
 *          keeps a hand-mirrored copy (`apps/admin/src/lib/sdkVersionCompare.ts`)
 *          — these cases must stay in sync with that file's test.
 */

import { describe, it, expect } from 'vitest'
import {
  compareSemver,
  pickHighestVersion,
  resolveSdkFreshnessStatus,
  stripPreRelease,
} from '../../supabase/functions/_shared/sdk-version-compare.ts'

describe('stripPreRelease', () => {
  it('strips pre-release suffixes', () => {
    expect(stripPreRelease('1.8.0-beta.2')).toBe('1.8.0')
  })

  it('strips build metadata', () => {
    expect(stripPreRelease('1.7.5+build.1')).toBe('1.7.5')
  })

  it('strips at the first of - or +', () => {
    expect(stripPreRelease('2.0.0-rc.1+sha.abc')).toBe('2.0.0')
  })

  it('passes plain versions through', () => {
    expect(stripPreRelease('1.7.8')).toBe('1.7.8')
  })
})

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

  it('compares segment counts safely', () => {
    expect(compareSemver('1.7', '1.7.0')).toBe(0)
  })
})

describe('resolveSdkFreshnessStatus', () => {
  it('returns unknown when any input is missing', () => {
    expect(
      resolveSdkFreshnessStatus({
        sdkPackage: null,
        sdkVersion: '1.7.8',
        catalogVersion: '1.7.8',
        catalogDeprecated: false,
      }),
    ).toBe('unknown')
  })

  it('returns up-to-date when observed >= catalogue (stale catalogue safe)', () => {
    expect(
      resolveSdkFreshnessStatus({
        sdkPackage: '@mushi-mushi/web',
        sdkVersion: '1.7.8',
        catalogVersion: '0.9.0',
        catalogDeprecated: false,
      }),
    ).toBe('up-to-date')
  })

  it('returns outdated when catalogue is newer', () => {
    expect(
      resolveSdkFreshnessStatus({
        sdkPackage: '@mushi-mushi/web',
        sdkVersion: '1.6.0',
        catalogVersion: '1.7.8',
        catalogDeprecated: false,
      }),
    ).toBe('outdated')
  })

  it('only marks deprecated when observed <= the deprecated catalogue row', () => {
    expect(
      resolveSdkFreshnessStatus({
        sdkPackage: '@mushi-mushi/react-native',
        sdkVersion: '0.9.0',
        catalogVersion: '0.9.0',
        catalogDeprecated: true,
      }),
    ).toBe('deprecated')
    expect(
      resolveSdkFreshnessStatus({
        sdkPackage: '@mushi-mushi/react-native',
        sdkVersion: '0.13.1',
        catalogVersion: '0.9.0',
        catalogDeprecated: true,
      }),
    ).toBe('up-to-date')
  })
})

describe('pickHighestVersion', () => {
  it('picks by semver, not by row order or release date', () => {
    const rows = [
      { version: '1.9.0', released_at: '2026-10-03' },
      { version: '1.28.0', released_at: '2026-01-01' },
      { version: '1.3.2', released_at: '2026-10-04' },
    ]
    expect(pickHighestVersion(rows)?.version).toBe('1.28.0')
  })

  it('returns null for an empty catalogue', () => {
    expect(pickHighestVersion([])).toBeNull()
  })
})

describe('one "latest" for Home, All apps and the projects list (console review 2026-12-18)', () => {
  const row = (version: string, over: Partial<{ deprecated: boolean; created_at: string; package: string }> = {}) => ({ package: '@mushi-mushi/web', version, deprecated: false, created_at: '2026-12-01T00:00:00Z', ...over })

  it('is the newest stable release: never a pre-release, never a deprecated version', async () => {
    const { latestStableSdk } = await import('../../supabase/functions/_shared/sdk-version-compare.ts')
    const m = latestStableSdk([row('1.48.0'), row('1.49.0'), row('1.50.0-beta.1'), row('1.51.0', { deprecated: true }), row('0.27.0', { package: '@mushi-mushi/react-native' })])
    expect(m.get('@mushi-mushi/web')!.latest.version).toBe('1.49.0')
    expect(m.get('@mushi-mushi/web')!.stable.map((r) => r.version)).toEqual(['1.49.0', '1.48.0'])
    expect(m.get('@mushi-mushi/react-native')!.stable).toHaveLength(1)
  })

  it('deprecated is the app\'s own version, as the catalog marks versions', async () => {
    const { isSdkVersionDeprecated } = await import('../../supabase/functions/_shared/sdk-version-compare.ts')
    const rows = [row('0.9.0', { deprecated: true }), row('1.49.0')]
    expect(isSdkVersionDeprecated(rows, '@mushi-mushi/web', '0.9.0')).toBe(true)
    expect(isSdkVersionDeprecated(rows, '@mushi-mushi/web', '1.49.0')).toBe(false)
    expect(isSdkVersionDeprecated(rows, null, '0.9.0')).toBe(false)
  })

  it('behind only by a release out under a week is fresh; older or further behind is not', async () => {
    const { freshlyBehind, latestStableSdk } = await import('../../supabase/functions/_shared/sdk-version-compare.ts')
    const now = Date.parse('2026-12-19T03:00:00Z')
    const entry = latestStableSdk([row('1.47.0'), row('1.48.0'), row('1.49.0', { created_at: '2026-12-18T10:12:56Z' })]).get('@mushi-mushi/web')!
    expect(freshlyBehind(entry, '1.48.0', now)).toBe(true)
    expect(freshlyBehind(entry, '1.47.0', now)).toBe(false)
    expect(freshlyBehind(entry, '1.48.0', Date.parse('2026-12-26T10:13:00Z'))).toBe(false)
  })

  it('two releases on one day do not make an app that was up to date yesterday "behind"', async () => {
    const { freshlyBehind, latestStableSdk } = await import('../../supabase/functions/_shared/sdk-version-compare.ts')
    const out = (v: string, at: string) => row(v, { created_at: at })
    const entry = latestStableSdk([out('1.49.1', '2026-12-20T00:00:00Z'), out('1.50.0', '2026-12-30T03:26:00Z'), out('1.51.0', '2026-12-30T16:08:00Z'), out('1.52.0', '2027-01-01T02:30:00Z'), out('1.52.1', '2027-01-01T07:28:00Z')]).get('@mushi-mushi/web')!
    const now = Date.parse('2027-01-01T09:00:00Z')
    expect(freshlyBehind(entry, '1.51.0', now)).toBe(true)
    expect(freshlyBehind(entry, '1.49.1', now)).toBe(true)
    // 1.49.1 came out 12 days ago: an app below it is really behind.
    expect(freshlyBehind(entry, '1.41.0', now)).toBe(false)
    expect(freshlyBehind(entry, '1.52.1', now)).toBe(false)
  })
})
