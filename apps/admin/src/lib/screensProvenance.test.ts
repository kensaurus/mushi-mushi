import { describe, expect, it } from 'vitest'
import { runBuildLabel, runProvenance, versionedLabel } from './screensProvenance'
import { runPlatformLabel } from './uxScorecard'

const base = { started_at: '2026-11-30T09:00:00Z', platform: 'android' as const }

describe('which build a check shows', () => {
  it('says the app, version, build, OTA, OS, device and day', () => {
    const line = runProvenance({ ...base, app_version: '1.117.0', build_number: '1117', ota_id: 'ota.429', os_version: '15', device_model: 'Pixel emulator', captured_at: '2026-11-30T08:00:00Z' }, 'glot')
    expect(line).toBe('glot 1.117.0 (build 1117, OTA 429) · Android 15 · Pixel emulator · captured 30 Nov')
  })

  it('says plainly when the version was not recorded', () => {
    expect(runProvenance({ ...base, device: 'Pixel 8' }, 'glot')).toBe('version not recorded · Android · Pixel 8 · captured 30 Nov')
    expect(runBuildLabel({ ...base, commit_sha: 'abcdef1234' })).toBe('(commit abcdef1)')
  })

  // Live walk 2026-12-01: "version not recorded · … · glot 1.117.0" on one line.
  it('shows an older check’s version from its device label, never "not recorded" beside it', () => {
    expect(runProvenance({ ...base, device: 'glot 1.117.0' }, 'glot')).toBe('glot 1.117.0 · Android · captured 30 Nov')
    expect(runProvenance({ ...base, device: 'glot 1.117.0', device_model: 'Pixel 8' }, 'glot')).toBe('glot 1.117.0 · Android · Pixel 8 · captured 30 Nov')
    expect(versionedLabel('iPhone 16 (iOS 17.4.1)')).toBeNull()
    expect(versionedLabel('Pixel 8')).toBeNull()
  })

  it('names a web run "Web", with its address', () => {
    expect(runPlatformLabel({ platform: 'web' })).toBe('Web')
    expect(runPlatformLabel({ platform: null })).toBe('Web')
    expect(runProvenance({ ...base, platform: 'web', app_version: '3.2.0', env_url: 'https://app.example.com/home' }, 'Shop')).toBe('Shop 3.2.0 · Web · app.example.com/home · captured 30 Nov')
    // The address checked, in full; a version read from bug reports says so.
    const siteCheck = { address: 'https://example.com/shop/', checked: 25, known: 44, notLoaded: 0, version: { appVersion: '3.2.0', buildNumber: '32', from: 'reports' as const }, versionLabel: '3.2.0 (32) (from reports)' }
    expect(runProvenance({ ...base, platform: 'web', start_url: 'https://example.com/', env_url: null, siteCheck }, 'Shop')).toBe('Shop 3.2.0 (32) (from reports) · Web · example.com/shop · captured 30 Nov')
    // The server also stores the version on the run: it still says where it was read.
    expect(runProvenance({ ...base, platform: 'web', app_version: '3.2.0', start_url: null, env_url: null, siteCheck }, 'Shop')).toBe('Shop 3.2.0 (from reports) · Web · example.com/shop · captured 30 Nov')
  })
})
