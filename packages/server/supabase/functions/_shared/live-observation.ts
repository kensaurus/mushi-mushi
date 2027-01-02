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

/** What is stored about a shipped fix reaching production. */
export interface GoLiveFacts {
  shipped_at?: string | null
  merged_at?: string | null
  live_at?: string | null
  /** When fix-live.ts last looked for it; null when it never did. Left out by a read that does not ask for it. */
  live_checked_at?: string | null
  /** The owner said its app has no live site (projects.no_live_site). */
  no_live_site?: boolean
}

/** Why a merged fix has no go-live date, when it is not "no deploy yet". */
export type NoGoLive = 'no_site' | 'not_recorded' | 'gave_up'

/**
 * The one rule for what a missing go-live date means; null while a deploy can still be found:
 *   no_site       nothing deploys: the fix is done;
 *   not_recorded  it merged before Mushi Mushi kept go-live dates, and nobody ever looked;
 *   gave_up       fix-live.ts looked for LIVE_LOOKBACK_DAYS and saw no deploy that contains it.
 * "Not seen in production yet" is true only of the null: 375 bugs fixed before November 2026 said so for
 * ever, though most had been live for months (2027-01-02).
 */
export function noGoLiveReason(fix: GoLiveFacts, nowMs: number): NoGoLive | null {
  if (fix.live_at) return null
  if (fix.no_live_site) return 'no_site'
  const shipped = Date.parse(fix.shipped_at ?? fix.merged_at ?? '')
  if (fix.live_checked_at === undefined || !(nowMs - shipped > LIVE_LOOKBACK_DAYS * 86_400_000)) return null
  return fix.live_checked_at ? 'gave_up' : 'not_recorded'
}

/** What is known of such a fix, and what a person can do about it. */
export const NO_GO_LIVE_LINE: Readonly<Record<NoGoLive, string>> = {
  no_site: 'This app has no live site, so the fix is done.',
  not_recorded: 'Mushi Mushi did not record go-live dates yet. If the bug still happens, reopen it.',
  gave_up: `Mushi Mushi looked for ${LIVE_LOOKBACK_DAYS} days and saw no deploy that contains it. If the bug still happens, reopen it.`,
}

/** Report statuses a person or a proof set. Not `fixed`: the merge itself sets that one (fix-merge.ts). */
const SETTLED_AFTER_MERGE: ReadonlySet<string> = new Set(['verified', 'resolved', 'dismissed'])

/**
 * A merged fix with no deploy confirmed to contain it: nothing for a person to do, so it is said
 * without a warning. The bug is confirmed or closed, or it is Fixed and fix-live.ts has stopped looking.
 */
export function unconfirmedDeployIsSettled(reportStatus: string | null | undefined, shippedAt: string, now: Date): boolean {
  const status = (reportStatus ?? '').toLowerCase()
  if (SETTLED_AFTER_MERGE.has(status)) return true
  return status === 'fixed' && now.getTime() - Date.parse(shippedAt) > LIVE_LOOKBACK_DAYS * 86_400_000
}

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
