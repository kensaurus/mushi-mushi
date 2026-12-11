/**
 * FILE: packages/server/supabase/functions/_shared/live-observation.ts
 * PURPOSE: What a "live deploy" is: a production deploy that worked and names its commit. What proves
 *          a fix live (fix-live.ts), what the Releases timeline lists as a deploy (deploy-timeline.ts)
 *          and what Apps' release age counts as the newest ship (api/routes/portfolio.ts). One rule
 *          for all three; its own file so the api function does not upload fix-live.ts with it.
 *
 * Pure: no imports.
 */

const LIVE_SOURCES: ReadonlySet<string> = new Set(['github_deployment', 'version_json', 'webhook', 'workflow_run'])
const PRODUCTION: ReadonlySet<string> = new Set(['production', 'prod', 'live'])

export function isLiveObservation(r: { observed_commit: string | null; source: string; environment: string | null; ok: boolean }): boolean {
  return r.ok && !!r.observed_commit && LIVE_SOURCES.has(r.source) && (!r.environment || PRODUCTION.has(r.environment.trim().toLowerCase()))
}
