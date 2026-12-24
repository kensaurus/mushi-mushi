/**
 * FILE: packages/server/supabase/functions/_shared/followup-report.ts
 * PURPOSE: What a prompt that continues a pull request says about the report:
 *          review findings, failing checks and a person's changes, for a cloud
 *          agent and for a person's own worker. A model wrote these texts, but
 *          they can repeat what the reporter typed, so they get the same
 *          cleaning as in a fix (report-for-model.ts).
 *
 * Reads only the texts a prompt uses. The warnings (followupNotice) look at
 * the stored row, not at this copy.
 */
import { agentNoticeForReports } from './ai-addressed-text.ts'
import { reportForModel, textForModel } from './report-for-model.ts'

export interface FollowupReport {
  id: string | null
  summary: string | null
  component: string | null
  rootCause: string | null
  suggestedFix: string | null
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** The warnings above that block. It has a model's words about the report and no part of it as it was sent. */
export const followupNotice = (row: Record<string, unknown> | null | undefined): string => (row ? agentNoticeForReports([row], []) : '')

/** The report block of a follow-up prompt, from the row as it is stored. */
export function followupReport(row: Record<string, unknown> | null | undefined, reportId: string | null): FollowupReport {
  const s2 = (row?.stage2_analysis ?? null) as Record<string, unknown> | null
  const component = text(row?.component)
  const clean = reportForModel({ summary: text(row?.summary), root_cause: text(s2?.rootCause), suggested_fix: text(s2?.suggestedFix) })
  return {
    id: reportId,
    summary: clean.summary ?? null,
    component: component === null ? null : textForModel(component),
    rootCause: clean.root_cause ?? null,
    suggestedFix: clean.suggested_fix ?? null,
  }
}
