/**
 * FILE: packages/server/supabase/functions/_shared/security-findings.ts
 * PURPOSE: Which reports are security findings, and what is being done about the open ones, in one
 *          place: Home's security line (GET …/security-line) and the Bugs list it opens
 *          (`risk_kind=security`) read the same rows (owner's review r5, 2026-12-17: 24 held
 *          findings were nowhere on Home).
 *
 *          A finding counts when any is true (reports.risk_kind, ADR 0143, is the stored mark; the two
 *          older rules keep the reports from before it):
 *            - its risk is security (reports.risk_kind);
 *            - a security scan or an advisory filed it (SECURITY_REPORT_SOURCES);
 *            - it is put off (custom_metadata.security_check.later) and the written reason says
 *              security or privacy (security-words.ts). A hold alone is no mark: other reports are
 *              put off for other reasons.
 *          How sure each is: its stored evidence level (reports.evidence_level). One with none is
 *          `notRated`: never drawn as confirmed.
 */

import { agentUserIds } from './fix-decisions.ts'
import { putOffUntil } from './security-check/later.ts'
import { SECURITY_REASON_WORDS } from './security-words.ts'

export const SECURITY_REPORT_SOURCES = ['security_check', 'security_advisory', 'security_scan', 'ai_scan'] as const

/** PostgREST `or` group: the report is a security finding. */
export const SECURITY_FINDING_OR_FILTER = [
  'risk_kind.eq.security',
  `source.in.(${SECURITY_REPORT_SOURCES.join(',')})`,
  ...SECURITY_REASON_WORDS.map((w) => `custom_metadata->security_check->later->>reason.ilike.*${w}*`),
].join(',')

/** PostgREST `not in` list of `status=unresolved` on GET /v1/admin/reports: the same rows. */
export const RESOLVED_STATUSES = '(fixed,resolved,verified,dismissed)'

/** `risk_kind` on GET /v1/admin/reports. Absent lists everything; an unknown value is refused, never ignored. */
export function parseRiskKindFilter(raw: string | null | undefined): { ok: true; security: boolean; dataLoss: boolean } | { ok: false; message: string } {
  const v = raw?.trim()
  if (!v) return { ok: true, security: false, dataLoss: false }
  if (v === 'security') return { ok: true, security: true, dataLoss: false }
  // Data loss has no older rule to keep: only the stored mark (reports.risk_kind, ADR 0143).
  if (v === 'data_loss') return { ok: true, security: false, dataLoss: true }
  return { ok: false, message: 'risk_kind must be "security" or "data_loss".' }
}

interface SecurityRow {
  id: string
  status: string | null
  custom_metadata?: Record<string, unknown> | null
  /** reports.evidence_level; absent or null is not rated. */
  evidence_level?: string | null
}

interface SecurityAttempt {
  report_id: string
  status?: string | null
  pr_state?: string | null
  merged_at?: string | null
  live_at?: string | null
}

export interface SecurityLine {
  /** Every open finding: reproduced + verified + suspected + notRated, and also the sum of the five below. */
  open: number
  reproduced: number
  verified: number
  suspected: number
  notRated: number
  /** Put off on purpose: no agent starts them. */
  held: number
  /** An agent has it now. */
  beingFixed: number
  /**
   * Its fix is written and its pull request waits (open or a draft). Apart from beingFixed: live
   * 2026-12-17 all 17 findings with status `fixing` sat like this, with nobody working on them.
   */
  fixWaiting: number
  /** Its fix is merged and no production deploy has carried it yet. */
  waitingForRelease: number
  notStarted: number
}

const FIXING = new Set(['fixing', 'dispatched'])

/** One finding, one state, the furthest it got: merged, written, being written, held, not started. */
export function securityLine(rows: readonly SecurityRow[], attempts: readonly SecurityAttempt[], now: Date): SecurityLine {
  const merged = new Set(attempts.filter((a) => a.merged_at && !a.live_at).map((a) => a.report_id))
  const written = new Set(attempts.filter((a) => (a.pr_state === 'open' || a.pr_state === 'draft') && !a.merged_at && a.status === 'completed').map((a) => a.report_id))
  const out: SecurityLine = { open: rows.length, reproduced: 0, verified: 0, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 0 }
  for (const r of rows) {
    const level = r.evidence_level
    if (level === 'reproduced' || level === 'verified' || level === 'suspected') out[level]++
    else out.notRated++
    if (merged.has(r.id)) out.waitingForRelease++
    else if (written.has(r.id)) out.fixWaiting++
    else if (FIXING.has(r.status ?? '')) out.beingFixed++
    else if (putOffUntil(r.custom_metadata, now)) out.held++
    else out.notStarted++
  }
  return out
}

/**
 * Console filings an AI agent's own account made from audits (`custom_metadata.source = 'admin_file'`,
 * `filed_by` in MUSHI_AGENT_USER_IDS) that the relabelling has not sorted yet: still filed as the team's,
 * with no risk kind. A person's own console filings never count (r5-core, 2026-12-17: the owner's 8). Nothing stored says which audit found them, so
 * the security line cannot tell which are security findings (Solo Boss, 2026-12-17: 7 open tenancy
 * findings among them). Home says "+ N filed by audits, not sorted yet" while any are open; once the
 * relabel and security-ids backfill has run, they leave this group by themselves.
 */
/** Null when no agent account is configured: then nobody can tell, and the line says nothing about them. */
export function unsortedFilers(): string[] | null {
  const ids = [...agentUserIds()]
  return ids.length ? ids : null
}

export const UNSORTED_FILING_FILTER = {
  eq: [['custom_metadata->>source', 'admin_file'], ['reporter_kind', 'operator']],
  isNull: ['risk_kind'],
} as const

/** `audit_filed=unsorted` on the Bugs list: the same rows. Anything else is refused. */
export function parseAuditFiledFilter(raw: string | null | undefined): { ok: true; unsorted: boolean } | { ok: false; message: string } {
  const v = raw?.trim()
  if (!v) return { ok: true, unsorted: false }
  return v === 'unsorted' ? { ok: true, unsorted: true } : { ok: false, message: 'audit_filed must be "unsorted".' }
}
