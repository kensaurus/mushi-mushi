/**
 * FILE: signal-promote.ts
 * PURPOSE: Move a signal to the Bugs lane and start its diagnosis (ADR 0075
 *          §7). The one promotion: a person's "Promote to bug"
 *          (POST /v1/admin/reports/:id/promote, report-pipeline.ts) and Sentry
 *          intake's own promotion of an issue it filed under the project's
 *          event/user threshold, seen again above it (ADR 0076), both call it.
 *
 * A compare-and-set on `signal_promoted_at`, so a double click or two
 * deliveries promote (and spend a diagnosis) once. A guess that already has
 * its full diagnosis (filed before signals existed) keeps it and becomes a
 * Classified bug; nothing is run again. Otherwise the report goes back to New
 * and its triage re-runs, the same steps as api/queue-actions.ts
 * applyTriageRetry: reset the stage-1 job on the status it was read in, or
 * create it, then fire fast-filter once. Kept here rather than imported,
 * because a `_shared/` module may not reach into a function folder (the edge
 * deploy bundle ships only `<function>/` plus `_shared/`,
 * check-edge-fn-imports). `signal_promoted_by` stays null when no person
 * promoted it.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

/** 'kept': it already had a diagnosis and is a Classified bug now; nothing was run. */
export type SignalPromoteOutcome = 'promoted' | 'kept' | 'promoted_not_diagnosed' | 'already' | 'error';

export async function promoteSignalReport(
  db: SupabaseClient,
  input: {
    reportId: string;
    projectId: string;
    trigger: (reportId: string, projectId: string) => void;
    now?: Date;
    /** The person who promoted it; omitted when intake promoted it. */
    promotedBy?: string | null;
    /** Whether the report already has its full diagnosis (`stage2_analysis`). */
    diagnosed?: boolean;
  },
): Promise<SignalPromoteOutcome> {
  const now = input.now ?? new Date();
  const diagnosed = input.diagnosed === true;
  const { data: claimed, error } = await db
    .from('reports')
    .update({
      signal_promoted_at: now.toISOString(),
      ...(input.promotedBy ? { signal_promoted_by: input.promotedBy } : {}),
      status: diagnosed ? 'classified' : 'new',
      processing_error: null,
    })
    .eq('id', input.reportId)
    .eq('project_id', input.projectId)
    .is('signal_promoted_at', null)
    .neq('status', 'dismissed')
    .select('id');
  if (error) return 'error';
  if (!Array.isArray(claimed) || claimed.length === 0) return 'already';
  if (diagnosed) return 'kept';

  // The stage-1 job: reset it (compare-and-set on the status read) or create it.
  const { data: jobs } = await db
    .from('processing_queue')
    .select('id, status')
    .eq('report_id', input.reportId)
    .eq('stage', 'stage1')
    .order('created_at', { ascending: false })
    .limit(1);
  const job = ((jobs ?? []) as Array<{ id: string; status: string }>)[0] ?? null;
  if (job) {
    const { data: reset, error: resetErr } = await db
      .from('processing_queue')
      .update({ status: 'pending', attempts: 0, last_error: null, scheduled_at: now.toISOString(), started_at: null, completed_at: null })
      .eq('id', job.id)
      .eq('status', job.status)
      .select('id');
    if (resetErr) return 'promoted_not_diagnosed';
    // Another request reset it first: its fast-filter call is on the way.
    if (!Array.isArray(reset) || reset.length === 0) return 'promoted';
  } else {
    const { error: insertErr } = await db
      .from('processing_queue')
      .insert({ report_id: input.reportId, project_id: input.projectId, stage: 'stage1', status: 'pending', scheduled_at: now.toISOString() });
    if (insertErr) return insertErr.code === '23505' ? 'promoted' : 'promoted_not_diagnosed';
  }
  input.trigger(input.reportId, input.projectId);
  return 'promoted';
}
