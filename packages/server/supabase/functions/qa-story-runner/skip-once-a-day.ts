/**
 * FILE: packages/server/supabase/functions/qa-story-runner/skip-once-a-day.ts
 * PURPOSE: A story the edge runner can never run writes one "skipped" run a
 *          day, not one per scheduled tick.
 *
 * Stories on the `local` provider run only through the mushi CLI, so every
 * scheduled tick wrote a `skipped` run that said so. Three such stories wrote
 * 504 rows in 7 days on 2026-12-06 (housekeeping audit, R9). The Scheduled
 * tests day strip reads skipped runs on purpose (api/routes/qa-coverage.ts:43,
 * "the console says why a day has no result"), so one row per story per UTC
 * day keeps that line honest and drops the rest.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Providers the edge runner executes itself. Anything else is run by the CLI. */
const EDGE_PROVIDERS: ReadonlySet<string> = new Set(['firecrawl_actions', 'browserbase'])

/** True when the edge runner can only record this story as skipped. */
export function edgeCannotRun(provider: string | null | undefined): boolean {
  return !EDGE_PROVIDERS.has(String(provider ?? ''))
}

/** Midnight UTC of the day `now` falls in, as an ISO string. */
export function utcDayStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()
}

/**
 * True when this story already has a skipped run today (UTC). A failed read
 * answers false, so the runner writes the row rather than losing the day.
 */
export async function skippedAlreadyToday(
  db: Pick<SupabaseClient, 'from'>,
  storyId: string,
  now: Date,
): Promise<boolean> {
  const { data, error } = await db
    .from('qa_story_runs')
    .select('id')
    .eq('story_id', storyId)
    .eq('status', 'skipped')
    .gte('created_at', utcDayStart(now))
    .limit(1)
  if (error) return false
  return Array.isArray(data) && data.length > 0
}
