/**
 * FILE: packages/server/supabase/functions/_shared/acceptance-run.ts
 * PURPOSE: Run a report's acceptance check now (D20), from the bug page's "approve" and from the
 *          AI review when it thinks the bug may already be fixed (review r3 P1-3). Moved out of
 *          api/routes/acceptance-checks.ts so agent-pr-review can use it too; env comes in.
 *
 * Only an APPROVED check runs on its own (the lead's decision 2026-12-09: only an approved check
 * counts for E4, and a check triage made waits for a person). It runs against the address stored on
 * the check (`target_url`), the app's production site.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export interface AcceptanceRunEnv {
  supabaseUrl: string
  serviceKey: string
  fetch?: typeof fetch
}

/** The report's approved, enabled acceptance check; null when it has none (or before its migration). */
export async function approvedAcceptanceCheck(db: SupabaseClient, projectId: string, reportId: string): Promise<{ id: string; provider: string | null } | null> {
  const { data, error } = await db
    .from('qa_stories')
    .select('id, browser_provider, enabled, acceptance_approved_at')
    .eq('project_id', projectId)
    .eq('origin_report_id', reportId)
    .eq('acceptance_check', true)
    .limit(1)
  if (error) return null
  const row = ((data ?? []) as Array<{ id: string; browser_provider: string | null; enabled: boolean | null; acceptance_approved_at: string | null }>)[0]
  if (!row || !row.acceptance_approved_at || row.enabled === false) return null
  return { id: row.id, provider: row.browser_provider ?? null }
}

/** Queue one run now and wake the runner (the same as POST …/qa-stories/:sid/run). Returns the run id. */
export async function queueAcceptanceRun(
  db: SupabaseClient,
  input: { projectId: string; storyId: string; provider: string | null },
  env: AcceptanceRunEnv,
): Promise<string | null> {
  const { data: run } = await db
    .from('qa_story_runs')
    .insert({ story_id: input.storyId, project_id: input.projectId, status: 'pending', provider: input.provider, triggered_by: 'manual' })
    .select('id')
    .single()
  const runId = (run as { id?: string } | null)?.id ?? null
  if (runId && env.supabaseUrl && env.serviceKey) {
    ;(env.fetch ?? fetch)(`${env.supabaseUrl}/functions/v1/qa-story-runner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.serviceKey}` },
      body: JSON.stringify({ trigger: 'manual', story_id: input.storyId, run_id: runId }),
    }).catch(() => {/* the daily schedule runs it otherwise */})
  }
  return runId
}
