/**
 * FILE: packages/server/supabase/functions/_shared/attention-rank.ts
 * PURPOSE: Which waiting fix goes first inside the owner's week, and which report is a security
 *          finding (ADR 0142, Proposed). Pure; api-repo only (attention-budget-db.ts).
 *
 *          The order: a checked security finding; a serious bug that came back (the same problem seen
 *          again after its fix went live, reports.reopened_at), meaning high risk or high or critical
 *          severity; other high risk; files not known yet; low risk. A low or medium bug that came back
 *          waits with its tier, behind the high-risk ones (lead, 2026-12-17, on the owner's review).
 */

import { isChecked } from './report-provenance.ts'
import { isSecurityReason } from './security-words.ts'
import { REPORT_TIER_COLUMNS, reportTier, type ReportText, type ReportTier } from './report-risk.ts'

/** Sources that file security findings (security-findings.ts SECURITY_REPORT_SOURCES). */
const SECURITY_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan', 'ai_scan'])

export const RANK = { security: 0, cameBack: 1, high: 2, unknown: 3, low: 4 } as const
export type RankName = keyof typeof RANK
export type Rank = (typeof RANK)[RankName]

/** A stored rank's name; a wait from before the column has none and reads as unknown. */
export function rankName(rank: number | null | undefined): RankName {
  return (Object.keys(RANK) as RankName[]).find((k) => RANK[k] === rank) ?? 'unknown'
}

/** What the rank and the security rule read of a report (PostgREST select). */
export const RANK_COLUMNS = `${REPORT_TIER_COLUMNS}, severity, reopened_at, risk_kind, evidence_level, hold_reason:custom_metadata->security_check->later->>reason`

export interface RankRow extends ReportText {
  id: string
  severity?: string | null
  /** Seen again after its fix went live (the console's CAME_BACK). The regression watch's regressed_at is another thing. */
  reopened_at?: string | null
  risk_kind?: string | null
  evidence_level?: string | null
  /** Why it is put off (custom_metadata.security_check.later.reason). */
  hold_reason?: string | null
}

/**
 * Is this report a security finding? By what it is about: its stored risk (ADR 0143), else the rule of
 * Home's security line (_shared/security-findings.ts): a security scan or an advisory filed it, or it is put off and the
 * written reason says security or privacy (security-words.ts). A hold alone is no mark: reports are put off for other reasons too.
 */
export function isSecurityFinding(r: RankRow): boolean {
  return r.risk_kind === 'security' || SECURITY_SOURCES.has(r.source ?? '') || isSecurityReason(r.hold_reason)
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
  const tier = tierOf(r)
  if (r.reopened_at && (tier === 'high' || r.severity === 'high' || r.severity === 'critical')) return RANK.cameBack
  return tier === 'high' ? RANK.high : tier === 'unknown' ? RANK.unknown : RANK.low
}
