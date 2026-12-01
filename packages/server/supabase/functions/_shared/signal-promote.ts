/**
 * FILE: signal-promote.ts
 * PURPOSE: Move a signal to the Bugs lane and start its diagnosis, without a
 *          person (ADR 0076): a Sentry issue filed as a signal because it was
 *          under the project's event/user threshold, seen again above it.
 *
 * Same writes as POST /v1/admin/reports/:id/promote (report-pipeline.ts): a
 * compare-and-set on `signal_promoted_at`, so two deliveries promote (and
 * spend a diagnosis) once, then the shared triage retry (queue-actions.ts
 * applyTriageRetry) resets or creates the stage-1 job and fires fast-filter
 * once. `signal_promoted_by` stays null: no person promoted it.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { applyTriageRetry, type TriggerClassification } from '../api/queue-actions.ts';

export type SignalPromoteOutcome = 'promoted' | 'promoted_not_diagnosed' | 'already' | 'error';

export async function promoteSignalReport(
  db: SupabaseClient,
  input: { reportId: string; projectId: string; trigger: TriggerClassification; now?: Date },
): Promise<SignalPromoteOutcome> {
  const now = input.now ?? new Date();
  const { data: claimed, error } = await db
    .from('reports')
    .update({ signal_promoted_at: now.toISOString(), status: 'new', processing_error: null })
    .eq('id', input.reportId)
    .eq('project_id', input.projectId)
    .is('signal_promoted_at', null)
    .neq('status', 'dismissed')
    .select('id');
  if (error) return 'error';
  if (!Array.isArray(claimed) || claimed.length === 0) return 'already';
  const { data: jobs } = await db
    .from('processing_queue')
    .select('id, stage, status')
    .eq('report_id', input.reportId)
    .eq('stage', 'stage1')
    .order('created_at', { ascending: false })
    .limit(1);
  const job = ((jobs ?? []) as Array<{ id: string; stage: string; status: string }>)[0] ?? null;
  const result = await applyTriageRetry(
    db as never,
    { report: { id: input.reportId, status: 'new' }, projectId: input.projectId, job: job as never },
    input.trigger,
    now,
  );
  return result.outcome === 'error' ? 'promoted_not_diagnosed' : 'promoted';
}
