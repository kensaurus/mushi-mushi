import { describe, expect, it } from 'vitest'
import { compareBuilds, runBuildLabel, runProvenance } from './screensProvenance'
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

  it('names a web run "Web", with its address', () => {
    expect(runPlatformLabel({ platform: 'web' })).toBe('Web')
    expect(runPlatformLabel({ platform: null })).toBe('Web')
    expect(runProvenance({ ...base, platform: 'web', app_version: '3.2.0', env_url: 'https://app.example.com/home' }, 'Shop')).toBe('Shop 3.2.0 · Web · app.example.com · captured 30 Nov')
  })

  it('names both builds in the compare header', () => {
    expect(compareBuilds({ ...base, app_version: '1.116.0' }, { ...base, app_version: '1.117.0', build_number: '1117' })).toBe(' (1.116.0 → 1.117.0 (build 1117))')
    expect(compareBuilds(null, { ...base })).toBe('')
  })
})
