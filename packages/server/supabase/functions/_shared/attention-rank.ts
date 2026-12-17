/**
 * FILE: packages/server/supabase/functions/_shared/attention-rank.ts
 * PURPOSE: Which waiting fix goes first inside the owner's week, and which report is a security
 *          finding (ADR 0142, Proposed). Pure; api-repo only (attention-budget-db.ts).
 *
 *          The order: a checked security finding, a bug that came back after it shipped, other
 *          high risk, files not known yet, low risk.
 */

import { isChecked } from './report-provenance.ts'
import { REPORT_TIER_COLUMNS, reportTier, type ReportText, type ReportTier } from './report-risk.ts'

export const RANK = { security: 0, cameBack: 1, high: 2, unknown: 3, low: 4 } as const
export type RankName = keyof typeof RANK
export type Rank = (typeof RANK)[RankName]

/** A stored rank's name; a wait from before the column has none and reads as unknown. */
export function rankName(rank: number | null | undefined): RankName {
  return (Object.keys(RANK) as RankName[]).find((k) => RANK[k] === rank) ?? 'unknown'
}

/** What the rank and the security rule read of a report (PostgREST select). */
export const RANK_COLUMNS = `${REPORT_TIER_COLUMNS}, severity, regressed_at, regression_count, risk_kind, evidence_level, security_check:custom_metadata->security_check`

export interface RankRow extends ReportText {
  id: string
  severity?: string | null
  regressed_at?: string | null
  regression_count?: number | null
  risk_kind?: string | null
  evidence_level?: string | null
  security_check?: unknown
}

/**
 * Is this report a security finding? By its stored risk or source, or because the Security page keeps its
 * state on it. That state is also how any report is put on hold: one held with no risk named counts as
 * security until someone names it, which keeps it high risk rather than hidden.
 */
export function isSecurityFinding(r: RankRow): boolean {
  return r.risk_kind === 'security' || (r.security_check !== null && r.security_check !== undefined) || reportTier({ source: r.source }) === 'high'
}

/** The risk tier of the report's next fix: a security finding is always high. */
export function tierOf(r: RankRow): ReportTier {
  return isSecurityFinding(r) ? 'high' : reportTier(r)
}

/**
 * A high or critical security finding somebody checked: the only kind that may start while the week is
 * full. A level that is missing or not known reads as suspected, so it never qualifies.
 */
export function isCheckedSecurity(r: RankRow): boolean {
  return isSecurityFinding(r) && (r.severity === 'high' || r.severity === 'critical') && isChecked(r.evidence_level)
}

const SEVERITY = ['critical', 'high', 'medium', 'low']
/** Among equally urgent ones, the more severe first; a severity nobody set comes last. */
export function severityOrder(severity: string | null | undefined): number {
  const i = SEVERITY.indexOf(severity ?? '')
  return i === -1 ? SEVERITY.length : i
}

export function rankOf(r: RankRow): Rank {
  if (isCheckedSecurity(r)) return RANK.security
  if (r.regressed_at || (r.regression_count ?? 0) > 0) return RANK.cameBack
  const tier = tierOf(r)
  return tier === 'high' ? RANK.high : tier === 'unknown' ? RANK.unknown : RANK.low
}
