/**
 * FILE: packages/server/supabase/functions/_shared/acceptance-trigger.ts
 * PURPOSE: The automatic path of D20's acceptance checks: when triage classifies a report whose
 *          reporter wrote acceptance criteria, and the project chose it
 *          (`project_settings.acceptance_check_mode` review or auto, default off), ask
 *          test-gen-from-report (mode acceptance, origin triage) to make one. No LLM call and no
 *          new cost unless the project opted in and the report has criteria; the worker checks one
 *          per report and the daily cap. Never blocks or fails triage.
 */

import { acceptanceCriteriaFrom, isAcceptanceMode } from './acceptance-check.ts'

/** The system actor in the audit log (no FK; a nil UUID). */
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000'

interface SettingsReader {
  from(table: 'project_settings'): {
    select(cols: string): { eq(col: string, v: string): { maybeSingle(): PromiseLike<{ data: unknown; error: { code?: string } | null }> } }
  }
}

export type AcceptanceTriggerResult = 'no_criteria' | 'off' | 'requested' | 'failed'

export async function requestAcceptanceCheck(
  db: SettingsReader,
  report: { id: string; project_id: string; description?: string | null },
  deps: { supabaseUrl: string; serviceKey: string; fetch?: typeof fetch },
): Promise<AcceptanceTriggerResult> {
  if (acceptanceCriteriaFrom(report.description).length === 0) return 'no_criteria'
  const { data, error } = await db.from('project_settings').select('acceptance_check_mode').eq('project_id', report.project_id).maybeSingle()
  // A read error (the column is missing until its migration is applied) reads as off.
  const mode = (data as { acceptance_check_mode?: unknown } | null)?.acceptance_check_mode
  if (error || !isAcceptanceMode(mode) || mode === 'off') return 'off'
  if (!deps.supabaseUrl || !deps.serviceKey) return 'failed'
  try {
    const res = await (deps.fetch ?? fetch)(`${deps.supabaseUrl}/functions/v1/test-gen-from-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deps.serviceKey}` },
      body: JSON.stringify({ project_id: report.project_id, report_id: report.id, mode: 'acceptance', origin: 'triage', triggered_by: SYSTEM_ACTOR }),
    })
    return res.ok || res.status === 409 ? 'requested' : 'failed'
  } catch {
    return 'failed'
  }
}
