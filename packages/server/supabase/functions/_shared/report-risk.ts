/**
 * FILE: packages/server/supabase/functions/_shared/report-risk.ts
 * PURPOSE: The risk tier of a report's next fix, before it is written: from the files its own text
 *          names (title, summary, description, diagnosis), by the quality gate's path rules
 *          (quality-gate.ts pathRisk). Used by the attention budget (D31, amended 2026-12-17).
 *
 *            high     it names a high-risk file (the database, sign-in, payments, CI, dependencies,
 *                     server functions…), it is about money, tax or who may see whose data
 *                     (risk-words.ts), or it is a security finding;
 *            low      it names files, and none of them is high risk;
 *            unknown  it names no file. Unknown is never low.
 *
 * Pure.
 */

import { namedFiles } from './named-files.ts'
import { saidAreas } from './risk-words.ts'
import { pathRisk } from './quality-gate.ts'

export type ReportTier = 'low' | 'high' | 'unknown'

export interface ReportText {
  source?: string | null
  component?: string | null
  title?: string | null
  summary?: string | null
  description?: string | null
  root_cause?: string | null
  s2_component?: string | null
  suggested_fix?: string | null
}

/** Columns of a report reportTier reads (PostgREST select). */
export const REPORT_TIER_COLUMNS =
  'id, source, component, title, summary, description, root_cause:stage2_analysis->>rootCause, s2_component:stage2_analysis->>component, suggested_fix:stage2_analysis->>suggestedFix'

const SECURITY_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan'])
export function reportTier(r: ReportText | null | undefined): ReportTier {
  if (!r) return 'unknown'
  if (r.source && SECURITY_SOURCES.has(r.source)) return 'high'
  const text = [r.component, r.s2_component, r.title, r.summary, r.description, r.root_cause, r.suggested_fix].filter((t): t is string => typeof t === 'string').join('\n')
  if (saidAreas(text).length > 0) return 'high'
  const files = namedFiles(text)
  if (files.length === 0) return 'unknown'
  return files.some((f) => pathRisk(f).tier === 'high') ? 'high' : 'low'
}

/** Several reports in one fix: the strictest tier (high, then unknown). */
export function worstTier(tiers: readonly ReportTier[]): ReportTier {
  if (tiers.length === 0 || tiers.includes('unknown')) return tiers.includes('high') ? 'high' : 'unknown'
  return tiers.includes('high') ? 'high' : 'low'
}
