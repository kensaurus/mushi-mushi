/**
 * FILE: packages/server/supabase/functions/_shared/relabel-note.ts
 * PURPOSE: When the one-off relabelling of reports an AI agent filed from the console ran on this app, and
 *          how many it moved from "your team" to agents (ADR 0143; scripts/backfill-agent-report-provenance.mjs).
 *          The console says the drop in counts is a correction, not an improvement. Read from the saved old
 *          values, so it is exactly what the run changed and disappears with its undo.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** The script's batch for the agent's own reports (BATCH there; a test compares). */
export const RELABEL_BATCH = 'agent-filed-2026-12'

export interface RelabelNote {
  /** When the run saved the first old value (ISO). */
  at: string
  /** Reports of this app it moved from the team to agents. */
  moved: number
}

/** Null when it has not run for this app, moved none here, or could not be read. */
export async function relabelNote(db: SupabaseClient, projectId: string): Promise<RelabelNote | null> {
  const { data, error, count } = await db
    .from('report_provenance_backup')
    .select('saved_at, reports!inner(project_id)', { count: 'exact' })
    .eq('batch', RELABEL_BATCH)
    .eq('reports.project_id', projectId)
    .order('saved_at', { ascending: true })
    .limit(1)
  const first = (data as Array<{ saved_at?: string }> | null)?.[0]
  if (error || !first?.saved_at || !count) return null
  return { at: first.saved_at, moved: count }
}
