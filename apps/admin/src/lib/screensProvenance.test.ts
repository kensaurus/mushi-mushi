import { describe, expect, it } from 'vitest'
import { afterDeployOf, checkAgain, launchOnly, runBuildLabel, runProvenance, stoppedEarly, versionedLabel } from './screensProvenance'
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

  // Owner's re-check 2026-12-01: a glot.it check named another app's emulator, "twm_qa_os36".
  it('names an emulator plainly from its Android version, never its own name, and says the OS once', () => {
    expect(runProvenance({ ...base, device: 'twm_qa_os36 (API 36)' }, 'glot')).toBe('version not recorded · Android 16 emulator · captured 30 Nov')
    expect(runPlatformLabel({ platform: 'android', device: 'twm_qa_os36 (API 36)' })).toBe('Android · Android 16 emulator')
    expect(runProvenance({ ...base, app_version: '3.18.0', build_number: '318', os_version: 'Android 16', device_model: 'Android 16 emulator', device: 'Android 16 emulator' }, 'TWM')).toBe('TWM 3.18.0 (build 318) · Android 16 emulator · captured 30 Nov')
    // A capture from before the worker named it: "Android emulator" with the OS known.
    expect(runProvenance({ ...base, os_version: 'Android 16', device_model: 'Android emulator' }, 'glot')).toBe('version not recorded · Android 16 emulator · captured 30 Nov')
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

// Scorecard 2026-12-02: a check from 21 Nov was shown on 2 Dec as the current state, with no age.
// Owner 2026-12-04: still the headline at 12 days old, in a muted line, with 48 fixes merged since.
// The rule changed from "a week old" to "three days old, or any fix shipped since" (checkAgain).
describe('checkAgain', () => {
  const now = Date.parse('2026-12-04T06:00:00Z')
  it('leads with the age and the fixes since, and says the scores are from before them', () => {
    expect(checkAgain('2026-11-21T13:03:57Z', { fixes: 48, fixedFindings: 36 }, now)).toEqual({
      days: 12,
      fixes: 48,
      line: 'Your last check is 12 days old, and 48 fixes shipped since.',
      scoresNote: 'These scores are from 21 Nov, before those fixes.',
    })
  })
  it('calls a check three days old out of date, even with no fix since', () => {
    expect(checkAgain('2026-11-30T19:20:48Z', { fixes: 0 }, now)?.line).toBe('Your last check is 3 days old. Your app may have changed since.')
    // No second sentence that only says the date again.
    expect(checkAgain('2026-11-30T19:20:48Z', { fixes: 0 }, now)?.scoresNote).toBe('')
    expect(checkAgain('2026-12-01T14:02:31Z', { fixes: 0 }, now)).toBeNull()
    expect(checkAgain('2026-12-01T14:02:31Z', null, now)).toBeNull()
  })
  it('calls a recent check out of date once one of its own problems was fixed, not for any fix', () => {
    // An active app merges fixes every day: they alone never make a recent check out of date.
    expect(checkAgain('2026-12-04T01:00:00Z', { fixes: 4, fixedFindings: 0 }, now)).toBeNull()
    expect(checkAgain('2026-12-04T01:00:00Z', { fixes: 4, fixedFindings: 1 }, now)).toEqual({
      days: 0,
      fixes: 4,
      line: 'Your last check is from today, and 1 of its problems was fixed since.',
      scoresNote: 'These scores are from 4 Dec, before that fix.',
    })
    expect(checkAgain(null, { fixes: 3, fixedFindings: 3 }, now)).toBeNull()
  })
  // Screens check 2026-12-05 (high): a check from 4 Dec 14:34 JST read "from today" at 13:40 the next day.
  it('says the age in calendar days, so a check under 24 hours old from yesterday is "from yesterday"', () => {
    const next = Date.parse('2026-12-05T04:40:00Z')
    expect(checkAgain('2026-12-04T05:34:07Z', { fixes: 3, fixedFindings: 1 }, next)?.line).toBe('Your last check is from yesterday, and 1 of its problems was fixed since.')
  })
})

describe('stoppedEarly (live re-score 2026-12-04)', () => {
  const budget = 'Grouping did not finish: This check used all the AI budget held for it when it started. Check again to review what it left out.'

  it('says a check ran out of its AI budget, what it left out, and keeps the server words for the hover', () => {
    expect(stoppedEarly({ status: 'done', error: budget }, 5)).toEqual({
      line: 'This check stopped early: the AI budget held for it ran out. 5 pages were not reviewed, and its problems were not grouped, so Fix these first is missing.',
      detail: budget,
      ungrouped: true,
    })
  })

  it("reads the older server's persona wording as the same budget stop", () => {
    const old = "Grouping did not finish: This run has used the AI budget it reserved (its persona's cost cap). Start a new run, or raise the cap."
    expect(stoppedEarly({ status: 'done', error: old }, 1)?.line).toBe('This check stopped early: the AI budget held for it ran out. 1 page was not reviewed, and its problems were not grouped, so Fix these first is missing.')
  })

  it('says nothing for a check that finished whole, or one still running', () => {
    expect(stoppedEarly({ status: 'done', error: null }, 0)).toBeNull()
    expect(stoppedEarly({ status: 'running', error: budget }, 3)).toBeNull()
  })

  it('names another error plainly, without inventing what was left out', () => {
    expect(stoppedEarly({ status: 'done', error: 'Scoring stopped: the server took too long.' }, 0)?.line).toBe('This check stopped early: it hit an error.')
  })
})

describe('launchOnly (live re-score 2026-12-04)', () => {
  const capture = { status: 'done' as const, capture_source: 'adb' as const, saved: 1 }

  it('says why a capture that planned 25 screens holds only the launch screen, and what to do', () => {
    expect(launchOnly({ ...capture, appCapture: { planned: 25, known: 53 } })).toEqual({
      line: 'Only the launch screen was taken. Mushi Mushi could not open the other 24 planned screens: your app has no web view or link scheme it can use.',
      next: "Run the newest mushi on the capture computer: it opens each screen by your app's link (an Expo app's scheme). With no link scheme, add a Maestro flow at .maestro/mushi-screens.yaml in your repo. A web view app (Capacitor): capture a debug build.",
    })
    expect(launchOnly({ ...capture, appCapture: { planned: 2, known: 2 } })?.line).toContain('the other 1 planned screen:')
  })

  it('says Mushi Mushi knew no other screen when the plan held only the launch screen', () => {
    expect(launchOnly({ ...capture, appCapture: { planned: 1, known: 1 } })?.line).toBe(
      'Only the launch screen was taken. Mushi Mushi knew no other screen: your app sent no screen visits in the 7 days before.',
    )
    expect(launchOnly({ ...capture, appCapture: { planned: 1, known: null } })?.next).toContain('.maestro/mushi-screens.yaml')
  })

  it('says nothing for a fuller capture, a Maestro flow, a check still running, or a website check', () => {
    expect(launchOnly({ ...capture, saved: 6, appCapture: { planned: 6, known: 6 } })).toBeNull()
    expect(launchOnly({ ...capture, capture_source: 'maestro', appCapture: { planned: 25, known: 53 } })).toBeNull()
    expect(launchOnly({ ...capture, status: 'running', appCapture: { planned: 25, known: 53 } })).toBeNull()
    expect(launchOnly({ status: 'done' as const, saved: 1, appCapture: null })).toBeNull()
  })
})

describe('afterDeployOf', () => {
  it('names the deploy an automatic check followed, and nothing for a check someone started', () => {
    expect(afterDeployOf('After deploy 1.4.2 · Check my site · viewport 412x915')).toBe('after deploy 1.4.2')
    expect(afterDeployOf('After deploy commit abcdef1 · Signed-in pages')).toBe('after deploy commit abcdef1')
    expect(afterDeployOf('Check my site · viewport 412x915')).toBeNull()
    expect(afterDeployOf(null)).toBeNull()
  })
})
