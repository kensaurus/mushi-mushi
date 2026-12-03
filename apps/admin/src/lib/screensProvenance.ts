/**
 * FILE: apps/admin/src/lib/screensProvenance.ts
 * PURPOSE: Which build a Screens check shows, in one line (owner 2026-11-30:
 *          "how do we know if the screen is based on what version? what apk
 *          or what build?"): "glot 1.117.0 (build 1117, OTA 429) · Android 15
 *          · Pixel 8 · captured 30 Nov". The check line, Past checks and the
 *          compare header all use it, so they say the same thing.
 */

import { plainDevice, runAddress, runPlatformName, siteCheckVersionLabel, versionFromReports, type UxScorecardRun } from './uxScorecard'

type ProvenanceRun = Pick<
  UxScorecardRun,
  'platform' | 'device' | 'started_at' | 'app_version' | 'build_number' | 'ota_id' | 'commit_sha' | 'env_url' | 'captured_at' | 'os_version' | 'device_model'
> &
  Partial<Pick<UxScorecardRun, 'start_url' | 'siteCheck'>>

/** "1.117.0 (build 1117, OTA 429)", or null when the run did not say. Also names the checks in Past checks' comparison. */
export function runBuildLabel(run: ProvenanceRun): string | null {
  const extra = [
    run.build_number ? `build ${run.build_number}` : null,
    run.ota_id ? `OTA ${run.ota_id.replace(/^ota[.\-_ ]?/i, '')}` : null,
    !run.app_version && !run.build_number && run.commit_sha ? `commit ${run.commit_sha.slice(0, 7)}` : null,
  ].filter(Boolean)
  if (!run.app_version && !extra.length) return null
  const v = run.app_version ?? ''
  return extra.length ? `${v}${v ? ' ' : ''}(${extra.join(', ')})` : v
}

/** "30 Nov" in the viewer's own time zone. */
function day(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/**
 * The device label when it names an app version ("glot 1.117.0"), else null.
 * Three parts, and not an OS version ("iOS 17.4.1"). @internal Exported for tests.
 */
export function versionedLabel(label: string | null | undefined): string | null {
  const t = label?.trim()
  return t && /(?<!(?:ios|android|os|macos|windows)\s?v?)\b\d+\.\d+\.\d+\b/i.test(t) ? t : null
}

/**
 * One line: app and build, platform and OS, device, where, when captured.
 * Parts the run did not record are left out; "version not recorded" says so
 * plainly when there is no build at all, so nobody mistakes an old check for
 * the current release.
 */
export function runProvenance(run: ProvenanceRun, appName?: string | null): string {
  const platform = runPlatformName(run)
  const build = runBuildLabel(run)
  const os = run.os_version?.trim()
  const osPart = os ? (os.toLowerCase().startsWith(platform.toLowerCase()) ? os : `${platform} ${os}`) : platform
  // An older check kept its build only in the free-text device label ("glot 1.117.0"): show that
  // label, never "version not recorded" beside it (live walk 2026-12-01).
  // A website check reads its version from the site or the app's bug reports, and says which (batch 4).
  const siteLabel = !build ? siteCheckVersionLabel(run) : null
  const labelled = !build && !siteLabel ? versionedLabel(run.device) : null
  // The device in plain words ("Android 16 emulator"), never an emulator's own name (R4).
  const rawDevice = plainDevice(run.device_model) || (labelled ? null : plainDevice(run.device)) || null
  // "Android emulator" with the OS known reads "Android 16 emulator"; the OS is then not said twice.
  const device = rawDevice === 'Android emulator' && /^Android \d/.test(osPart) ? `${osPart} emulator` : rawDevice
  const osShown = device && device.toLowerCase().startsWith(osPart.toLowerCase()) ? null : osPart
  const when = day(run.captured_at ?? run.started_at)
  const fromReports = build && versionFromReports(run) ? ' (from reports)' : ''
  const version = build ? `${build}${fromReports}` : siteLabel
  return [
    version ? [appName, version].filter(Boolean).join(' ') : (labelled ?? 'version not recorded'),
    osShown,
    device,
    // The full address checked ("example.com/shop"), not just the host (live walk 2026-12-01).
    platform === 'Web' ? runAddress({ siteCheck: run.siteCheck, start_url: run.start_url ?? null, env_url: run.env_url }) : null,
    when ? `captured ${when}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Days after which a check is called out of date: about one release cycle. */
const STALE_CHECK_DAYS = 7

/**
 * "This check is 11 days old." when the check is older than a week, else null. An 11-day-old
 * check read as the app's current state (scorecard 2026-12-02).
 */
export function staleCheckNote(startedAt: string | null | undefined, now: number = Date.now()): string | null {
  if (!startedAt) return null
  const t = Date.parse(startedAt)
  if (!Number.isFinite(t)) return null
  const days = Math.floor((now - t) / 86_400_000)
  return days >= STALE_CHECK_DAYS ? `This check is ${days} days old, so it may not show your app as it is now.` : null
}
