/**
 * FILE: packages/server/supabase/functions/_shared/triage-points.ts
 * PURPOSE: Award the `report.triaged` points once a report reaches a
 *          classified state, on every path: Stage 1 final (high confidence,
 *          the keyword heuristic, a deferred signal), Stage 2, and the
 *          dedup clone from a group head.
 *
 * No AI output decides a tester's points (EU AI Act Annex III point 4; terms
 * §15). Before this, only reports Stage 1 was unsure about reached Stage 2,
 * where the award lived, so a clear report earned less than an unclear one.
 * This takes the report id and nothing else: category, severity, confidence
 * and route cannot reach the award. A report already dismissed earns nothing;
 * people decide acceptance and reputation afterwards.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { awardPointsForEndUser } from './reputation.ts'
import { projectOrgRow } from './project-org.ts'

export type TriagePointsOutcome = 'awarded' | 'no_end_user' | 'dismissed' | 'already_awarded' | 'no_report' | 'no_org'

export async function awardTriagedPoints(db: SupabaseClient, reportId: string): Promise<TriagePointsOutcome> {
  const { data: report } = await db
    .from('reports')
    .select('id, project_id, end_user_id, reporter_token_hash, status')
    .eq('id', reportId)
    .maybeSingle()
  const row = report as {
    id: string
    project_id: string
    end_user_id: string | null
    reporter_token_hash: string | null
    status: string | null
  } | null
  if (!row) return 'no_report'
  if (!row.end_user_id) return 'no_end_user'
  if (row.status === 'dismissed') return 'dismissed'

  const { data: proj } = await projectOrgRow(db, row.project_id)
  const organizationId = (proj as { organization_id?: string | null } | null)?.organization_id
  if (!organizationId) return 'no_org'

  // Once per report: Stage 2 re-runs on retries and reconciliation, and the
  // legacy fallback rule has no lifetime cap.
  const { count: alreadyAwarded } = await db
    .from('end_user_activity')
    .select('id', { count: 'exact', head: true })
    .eq('end_user_id', row.end_user_id)
    .eq('action', 'report.triaged')
    .eq('metadata->>report_id', reportId)
  if ((alreadyAwarded ?? 0) > 0) return 'already_awarded'

  await awardPointsForEndUser(db, {
    projectId: row.project_id,
    organizationId,
    endUserId: row.end_user_id,
    action: 'report.triaged',
    reporterTokenHash: row.reporter_token_hash ?? null,
    reportId,
    metadata: { report_id: reportId },
  })
  return 'awarded'
}
