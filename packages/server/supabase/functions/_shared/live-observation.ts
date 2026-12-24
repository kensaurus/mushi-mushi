/**
 * FILE: packages/server/supabase/functions/_shared/live-observation.ts
 * PURPOSE: What a "live deploy" is: a production deploy that worked and names its commit. What proves
 *          a fix live (fix-live.ts), what the Releases timeline lists as a deploy (deploy-timeline.ts)
 *          and what Apps' release age counts as the newest ship (api/routes/portfolio.ts). One rule
 *          for all three; its own file so the api function does not upload fix-live.ts with it.
 *          `deploysSinceMerge` is what the Pipeline page and a bug's own steps say of a merged fix
 *          that has no such proof.
 *
 * Pure: no imports.
 */

const LIVE_SOURCES: ReadonlySet<string> = new Set(['github_deployment', 'version_json', 'webhook', 'workflow_run'])
const PRODUCTION: ReadonlySet<string> = new Set(['production', 'prod', 'live'])

export function isLiveObservation(r: { observed_commit: string | null; source: string; environment: string | null; ok: boolean }): boolean {
  return r.ok && !!r.observed_commit && LIVE_SOURCES.has(r.source) && (!r.environment || PRODUCTION.has(r.environment.trim().toLowerCase()))
}

/** fix-live.ts looks for a merged fix in the deploys for this long. */
export const LIVE_LOOKBACK_DAYS = 30

interface DeploySeen {
  observed_at: string
  ok: boolean | null
  /** Absent in reads that do not ask for it. */
  observed_commit?: string | null
  environment?: string | null
}

/**
 * What an app's deploys say of a fix merged at `mergedAt` that is not proven live (no `live_at`):
 *   last         its newest production deploy that worked, before or after the merge;
 *   since        that deploy, when it ran after the merge;
 *   first        the first one after the merge, whatever it contains;
 *   uncheckable  the same, for an app whose deploys never name a commit.
 *                Later is then the only proof there is, and the fix counts as deployed.
 * A deploy that names its commit is never taken as proof here. fix-live.ts compares it with the merge
 * and stores `live_at`, so without one no deploy is confirmed to contain the fix.
 */
export function deploysSinceMerge<T extends DeploySeen>(rows: readonly T[], mergedAt: string): { last: T | null; since: T | null; first: T | null; uncheckable: T | null } {
  const merged = Date.parse(mergedAt)
  const seen = rows
    .filter((d) => d.ok !== false && (!d.environment || PRODUCTION.has(d.environment.trim().toLowerCase())))
    .sort((a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at))
  const last = seen[seen.length - 1] ?? null
  const since = last && Date.parse(last.observed_at) >= merged ? last : null
  const namesCommits = seen.some((d) => !!d.observed_commit)
  const first = seen.find((d) => Date.parse(d.observed_at) >= merged) ?? null
  return { last, since, first, uncheckable: namesCommits ? null : first }
}
