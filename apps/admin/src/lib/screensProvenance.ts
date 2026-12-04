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

/**
 * Days after which a check is called out of date. Three, not seven (owner
 * 2026-12-04: a 12-day-old check headlined the page in a small muted line,
 * and every app's "check again" bar is "over 3 days old").
 */
const STALE_CHECK_DAYS = 3

/** The lead line of an out-of-date check: its age, the fixes since, and what that means for its scores. */
export interface CheckAgain {
  days: number
  fixes: number
  /** "Your last check is 12 days old, and 48 fixes shipped since." */
  line: string
  /** "These scores are from 21 Nov, before them." */
  scoresNote: string
}

/**
 * Pure: the check is out of date: three days old or more, or one of its own
 * problems was fixed after it ran (owner 2026-12-04: "why are all the screens
 * still so low score?": the only check was 12 days old, with 48 fixes merged
 * since). Any merged fix alone does not make it out of date: an active app
 * merges several a day, and the line would never go away. `fixes` (all the
 * app's fixes since) only words it. Null while the check is current. Leads the
 * page with "Check again"; its scores read as from before.
 */
export function checkAgain(
  startedAt: string | null | undefined,
  since: { fixes?: number | null; fixedFindings?: number | null } | null | undefined,
  now: number = Date.now(),
): CheckAgain | null {
  if (!startedAt) return null
  const t = Date.parse(startedAt)
  if (!Number.isFinite(t)) return null
  const days = Math.max(0, Math.floor((now - t) / 86_400_000))
  const fixes = Math.max(0, since?.fixes ?? 0)
  const fixed = Math.max(0, since?.fixedFindings ?? 0)
  const old = days >= STALE_CHECK_DAYS
  if (!old && fixed === 0) return null
  const age = days === 0 ? 'from today' : days === 1 ? '1 day old' : `${days} days old`
  const when = day(startedAt)
  const line = !old
    ? `Your last check is ${age}, and ${fixed === 1 ? '1 of its problems was' : `${fixed} of its problems were`} fixed since.`
    : fixes
      ? `Your last check is ${age}, and ${fixes === 1 ? '1 fix' : `${fixes} fixes`} shipped since.`
      : `Your last check is ${age}. Your app may have changed since.`
  const n = old ? fixes : fixed
  return { days, fixes, line, scoresNote: n ? `These scores are from ${when}, before ${n === 1 ? 'that fix' : 'those fixes'}.` : `These scores are from ${when}.` }
}

/** What a check that ended with an error left out, in one line. Null when it finished whole. */
export interface StoppedEarly {
  line: string
  /** The server's own words, for the hover text. */
  detail: string
}

/**
 * A check that finished but stopped early (live re-score 2026-12-04: two
 * website checks ran out of the AI budget held for them; Overview only lacked
 * "Fix these first", and "with 5 not scored" never said why). Says why in
 * plain words, how many pages were not reviewed, and whether the problems
 * were grouped. `unreviewed`: pictures the check took but did not score.
 */
export function stoppedEarly(run: { status: string; error?: string | null }, unreviewed: number): StoppedEarly | null {
  const error = (run.error ?? '').replace(/\s+/g, ' ').trim()
  if (run.status !== 'done' || !error) return null
  const budget = /AI budget (it reserved|held for it)/i.test(error)
  const ungrouped = /^Grouping did not finish/i.test(error)
  const why = budget ? 'the AI budget held for it ran out' : 'it hit an error'
  const left = [
    unreviewed > 0 ? `${unreviewed} ${unreviewed === 1 ? 'page was' : 'pages were'} not reviewed` : null,
    ungrouped ? 'its problems were not grouped, so Fix these first is missing' : null,
  ].filter(Boolean)
  const tail = left.length ? ` ${left.join(', and ').replace(/^./, (c) => c.toUpperCase())}.` : ''
  return { line: `This check stopped early: ${why}.${tail}`, detail: error.slice(0, 400) }
}

/** The deploy an automatic check followed ("After deploy 1.4.2"), from its run row's detail; null for a check someone started. */
export function afterDeployOf(detail: string | null | undefined): string | null {
  const m = /^After deploy ([^·]{1,60}?)\s*(·|$)/.exec(detail ?? '')
  return m ? `after deploy ${m[1]!.trim()}` : null
}
