/**
 * FILE: packages/server/supabase/functions/_shared/seen-version.ts
 * PURPOSE: THE app version: the highest version Mushi saw live (a passing
 *          deploy check, or a recent report's app or Sentry release). Home's
 *          app card and Release line, and the Releases page's "App version
 *          seen live", all read it (live walk 2026-12-01: Home said 1.117.0,
 *          Releases led with a hand-typed "v1.2.3, 7 months ago" release note
 *          and the Timeline with "Unreleased").
 *
 * Small on purpose: `api` (Releases) imports it without project-home.ts.
 */

import { compareSemver } from './sdk-version-compare.ts'

/** The app version Mushi saw last, and where: a deploy check or a bug report's release tag. */
export interface SeenVersion {
  version: string
  at: string
  seenIn: 'deploy' | 'report'
}

/**
 * "glot-it@1.117.0" → "1.117.0"; a bare "1.117.0" stays; blank is null.
 * @internal Exported for unit tests only.
 */
export function releaseVersion(release: string | null | undefined): string | null {
  const t = (release ?? '').trim()
  if (!t) return null
  const v = t.includes('@') ? t.slice(t.lastIndexOf('@') + 1) : t
  return v.trim() || null
}

/**
 * A deploy's version as a version, or null when it is only a commit. GitHub deployments record the
 * short sha as their "version" ("13856c5"), and a sha is never compared as semver: mushi-mushi's
 * Home said "0.1.787 seen in a bug report" while 13856c5 was live, because "13856c5" lost to
 * 0.1.787 as a version (lead's walk, 2026-12-10).
 */
export function deployVersion(version: string | null | undefined, commit?: string | null): string | null {
  const v = releaseVersion(version)
  if (!v) return null
  if (/^[0-9a-f]{7,40}$/i.test(v)) return null
  if (commit && commit.toLowerCase().startsWith(v.toLowerCase())) return null
  return v
}

/** What is live: the newest production deploy that worked, as its commit (and version, when it has one). */
export interface LiveDeploy {
  at: string
  commit: string | null
  version: string | null
  source: string
}

/**
 * THE live deploy: the newest observation, by time, that worked in production. Every reader (Home's
 * Release line and app card, the Releases timeline) takes it from here. Never the highest version:
 * a deploy is live because it is the newest, whatever its number. Its time is when that commit was
 * first seen live, the time its row on the Releases timeline shows: a GitHub deployment and the
 * deploy run of one commit are recorded minutes apart, and a later re-check must not read as a
 * newer deploy.
 */
export function liveDeployFrom(
  rows: ReadonlyArray<{ observed_at: string; observed_version: string | null; observed_commit?: string | null; ok: boolean; environment?: string | null; source?: string | null }>,
): LiveDeploy | null {
  const live = rows.filter((r) => {
    if (!r.ok) return false
    const env = (r.environment ?? '').trim().toLowerCase()
    return !env || env === 'production' || env === 'prod' || env === 'live'
  })
  let best: LiveDeploy | null = null
  for (const r of live) {
    const commit = r.observed_commit ?? null
    const version = deployVersion(r.observed_version, commit)
    if (!commit && !version) continue
    if (!best || Date.parse(r.observed_at) > Date.parse(best.at)) best = { at: r.observed_at, commit, version, source: r.source ?? 'deploy' }
  }
  if (!best?.commit) return best
  // The same commit, seen by another source or re-checked: the first sighting is when it went live.
  const sha = best.commit.toLowerCase()
  const sameCommit = (c: string) => c.length >= 7 && (sha.startsWith(c) || c.startsWith(sha))
  for (const r of live) {
    const c = (r.observed_commit ?? '').toLowerCase()
    if (!sameCommit(c)) continue
    best = {
      ...best,
      at: Date.parse(r.observed_at) < Date.parse(best.at) ? r.observed_at : best.at,
      commit: c.length > (best.commit ?? '').length ? (r.observed_commit as string) : best.commit,
      version: best.version ?? deployVersion(r.observed_version, r.observed_commit),
    }
  }
  return best
}

/** A bug report as the version read needs it. */
export interface VersionReport {
  created_at: string
  app_version?: string | null
  sentry_release?: string | null
  sdk_package?: string | null
  sdk_version?: string | null
}
export const VERSION_REPORT_COLUMNS = 'created_at, app_version, sentry_release, sdk_package, sdk_version'

/** What a phone's own version looks like: Android's "36", or a plain "27.0.1" (iOS 13 is older than any phone these SDKs run on). */
const PHONE_VERSION = /^(\d+|(1[3-9]|[2-9]\d)(\.\d+){1,2})$/

/**
 * Before 0.25.0 the React Native SDK sent the phone's own version when it could not read the app's.
 * The report does not say which one it sent, so only what can be a phone's version is left out:
 * "1.12.3" from such an SDK is the app's. An app that is itself at 13 or later shows none until it updates.
 */
function appVersionOf(r: VersionReport): string | null {
  const old = r.sdk_package === '@mushi-mushi/react-native' && !!r.sdk_version && compareSemver(r.sdk_version, '0.25.0') < 0
  return old && PHONE_VERSION.test((r.app_version ?? '').trim()) ? null : releaseVersion(r.app_version)
}

/**
 * The highest version Mushi saw: the last passing deploy check, or a recent
 * bug report that carried a release (its app_version, else its Sentry
 * release). Highest by version, not newest by time: a user still on an old
 * native shell must not pull the answer back. A tie goes to the newer
 * sighting. Home's app card and Release line both read it. glot.it read
 * "1.105.0 seen live 2 months ago" (its last deploy check) while reports
 * from 1.117.0 came in that week (live walk 2026-12-01).
 */
export function latestSeenVersion(
  deploy: { at: string; version: string | null; ok: boolean } | null,
  reports: readonly VersionReport[],
): SeenVersion | null {
  const seen: SeenVersion[] = []
  // A sha is not a version (deployVersion): it never competes with a report's version.
  const deployed = deploy?.ok ? deployVersion(deploy.version) : null
  if (deploy && deployed) seen.push({ version: deployed, at: deploy.at, seenIn: 'deploy' })
  for (const r of reports) {
    const version = appVersionOf(r) ?? releaseVersion(r.sentry_release)
    if (version) seen.push({ version, at: r.created_at, seenIn: 'report' })
  }
  let best: SeenVersion | null = null
  for (const s of seen) {
    const cmp = best ? compareSemver(s.version, best.version) : 1
    if (!best || cmp > 0 || (cmp === 0 && Date.parse(s.at) > Date.parse(best.at))) best = s
  }
  return best
}

/** The reads `latestSeenVersion` needs, for one app. Never throws: a failed read is "not seen". */
interface SeenVersionDb {
  from: (table: string) => unknown
}

// A deploy workflow run (`workflow_run`, fix-live.ts) records a commit and no version: skip it.
export async function loadSeenVersion(db: SeenVersionDb, projectId: string): Promise<SeenVersion | null> {
  // deno-lint-ignore no-explicit-any
  const q = (t: string) => (db.from(t) as any)
  const [deployRes, reportsRes] = await Promise.all([
    Promise.resolve(q('deploy_observations').select('observed_at, observed_version, ok').eq('project_id', projectId).not('observed_version', 'is', null).order('observed_at', { ascending: false }).limit(1).maybeSingle()).catch(() => ({ data: null })),
    Promise.resolve(
      q('reports')
        .select(VERSION_REPORT_COLUMNS)
        .eq('project_id', projectId)
        .or('app_version.not.is.null,sentry_release.not.is.null')
        .order('created_at', { ascending: false })
        .limit(20),
    ).catch(() => ({ data: null })),
  ])
  const d = (deployRes as { data: { observed_at: string; observed_version: string | null; ok: boolean } | null }).data
  const reports = ((reportsRes as { data: unknown[] | null }).data ?? []) as VersionReport[]
  return latestSeenVersion(d ? { at: d.observed_at, version: d.observed_version, ok: d.ok } : null, reports)
}
