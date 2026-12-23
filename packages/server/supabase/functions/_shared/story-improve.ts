/**
 * FILE: packages/server/supabase/functions/_shared/story-improve.ts
 * PURPOSE: What an "improve the failing tests" run may work on, and how often a
 *          project may start one. pdca-runner does the work; the Slack button
 *          (slack-improve-story.ts) and the api route start it.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { claimTenantRateLimitStrict } from './tenant-observability.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** `all` is only ever the schedule's: every other caller names a story or a project. */
export type ImproveScope = { storyId: string | null; projectId: string | null; all: boolean }

/** Pure: the scope a request names, or why it is refused. */
export function improveScope(body: unknown): ImproveScope | { refused: string } {
  const b = (body ?? {}) as { story_id?: unknown; project_id?: unknown; all_projects?: unknown }
  for (const key of ['story_id', 'project_id'] as const) {
    const value = b[key]
    if (value != null && !(typeof value === 'string' && UUID_RE.test(value))) return { refused: `${key} must be a UUID.` }
  }
  const storyId = (b.story_id as string | null | undefined) ?? null
  const projectId = (b.project_id as string | null | undefined) ?? null
  if (storyId || projectId) return { storyId, projectId, all: false }
  if (b.all_projects === true) return { storyId: null, projectId: null, all: true }
  return { refused: 'Name a story_id or a project_id.' }
}

/** Runs one project may start in a day. Each asks a paid model, also when no rewrite is kept. */
export const IMPROVE_RUNS_PER_DAY = 6

export type ImproveRefusal = { code: 'QUOTA_EXCEEDED' | 'RATE_LIMITED' | 'LIMIT_UNAVAILABLE'; message: string; retryAfterSec?: number }

/** Counts one run against the project's daily limits. Null when it may start; a limit that cannot be read refuses. */
export async function claimImproveRun(db: SupabaseClient, projectId: string): Promise<ImproveRefusal | null> {
  const unavailable: ImproveRefusal = { code: 'LIMIT_UNAVAILABLE', message: 'Could not check the daily limit, so nothing was started. Try again in a minute.', retryAfterSec: 30 }
  // The day's limit for generated tests, as test-gen-from-story counts it (inventory.ts).
  const [settings, generated] = await Promise.all([
    db.from('project_settings').select('tdd_max_gens_per_day').eq('project_id', projectId).maybeSingle(),
    db
      .from('qa_stories')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .in('source', ['test_gen_from_story', 'pdca'])
      .gte('created_at', `${new Date().toISOString().slice(0, 10)}T00:00:00Z`),
  ])
  if (settings.error || generated.error) return unavailable
  const maxPerDay = (settings.data?.tdd_max_gens_per_day as number | null | undefined) ?? 20
  if ((generated.count ?? 0) >= maxPerDay) {
    return { code: 'QUOTA_EXCEEDED', message: `Daily limit for generated tests reached (${generated.count}/${maxPerDay}). Resets at 00:00 UTC, or raise it in Settings.` }
  }
  const runs = await claimTenantRateLimitStrict(db, `project:${projectId}:pdca_improve`, IMPROVE_RUNS_PER_DAY, 86_400)
  if (runs.allowed) return null
  if (runs.unavailable) return unavailable
  return { code: 'RATE_LIMITED', message: `This project already ran the improver ${IMPROVE_RUNS_PER_DAY} times in a day. Try again later.`, retryAfterSec: runs.retryAfterSec }
}
