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
  reports: ReadonlyArray<{ created_at: string; app_version?: string | null; sentry_release?: string | null }>,
): SeenVersion | null {
  const seen: SeenVersion[] = []
  if (deploy?.ok && deploy.version) seen.push({ version: deploy.version, at: deploy.at, seenIn: 'deploy' })
  for (const r of reports) {
    const version = releaseVersion(r.app_version) ?? releaseVersion(r.sentry_release)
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
        .select('created_at, app_version, sentry_release')
        .eq('project_id', projectId)
        .or('app_version.not.is.null,sentry_release.not.is.null')
        .order('created_at', { ascending: false })
        .limit(20),
    ).catch(() => ({ data: null })),
  ])
  const d = (deployRes as { data: { observed_at: string; observed_version: string | null; ok: boolean } | null }).data
  const reports = ((reportsRes as { data: unknown[] | null }).data ?? []) as Array<{ created_at: string; app_version: string | null; sentry_release: string | null }>
  return latestSeenVersion(d ? { at: d.observed_at, version: d.observed_version, ok: d.ok } : null, reports)
}
