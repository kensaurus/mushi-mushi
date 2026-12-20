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
import { REAL_REPORT_OR_FILTER } from './open-bugs.ts'
import { combineOrGroups } from './report-list-filters.ts'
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
  /** reports.severity; Home names the not-started critical and high ones apart. */
  severity?: string | null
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
  /** Of notStarted: severity critical, and severity high. Home names these first (review 2026-12-18 J2). */
  notStartedCritical: number
  notStartedHigh: number
}

const FIXING = new Set(['fixing', 'dispatched'])

/**
 * The furthest step a finding got. One rule for Home's counts and for the Bugs list they open
 * (`fix_state=` on GET /v1/admin/reports), so a row's number and its list cannot disagree
 * (review 2026-12-18 J2: "3 fixes ready" opened all 32 findings).
 */
export const SECURITY_FIX_STATES = ['waiting_for_release', 'fix_waiting', 'being_fixed', 'held', 'not_started'] as const
export type SecurityFixState = (typeof SECURITY_FIX_STATES)[number]

/** Each finding's state: merged, written, being written, held, not started. */
export function securityFixStates(rows: readonly SecurityRow[], attempts: readonly SecurityAttempt[], now: Date): Map<string, SecurityFixState> {
  const merged = new Set(attempts.filter((a) => a.merged_at && !a.live_at).map((a) => a.report_id))
  const written = new Set(attempts.filter((a) => (a.pr_state === 'open' || a.pr_state === 'draft') && !a.merged_at && a.status === 'completed').map((a) => a.report_id))
  const out = new Map<string, SecurityFixState>()
  for (const r of rows) {
    if (merged.has(r.id)) out.set(r.id, 'waiting_for_release')
    else if (written.has(r.id)) out.set(r.id, 'fix_waiting')
    else if (FIXING.has(r.status ?? '')) out.set(r.id, 'being_fixed')
    else if (putOffUntil(r.custom_metadata, now)) out.set(r.id, 'held')
    else out.set(r.id, 'not_started')
  }
  return out
}

const LINE_KEY: Record<SecurityFixState, 'waitingForRelease' | 'fixWaiting' | 'beingFixed' | 'held' | 'notStarted'> = {
  waiting_for_release: 'waitingForRelease',
  fix_waiting: 'fixWaiting',
  being_fixed: 'beingFixed',
  held: 'held',
  not_started: 'notStarted',
}

/** One finding, one state, the furthest it got: merged, written, being written, held, not started. */
export function securityLine(rows: readonly SecurityRow[], attempts: readonly SecurityAttempt[], now: Date): SecurityLine {
  const states = securityFixStates(rows, attempts, now)
  const out: SecurityLine = { open: rows.length, reproduced: 0, verified: 0, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 0, notStartedCritical: 0, notStartedHigh: 0 }
  for (const r of rows) {
    const level = r.evidence_level
    if (level === 'reproduced' || level === 'verified' || level === 'suspected') out[level]++
    else out.notRated++
    const state = states.get(r.id) ?? 'not_started'
    out[LINE_KEY[state]]++
    if (state === 'not_started' && r.severity === 'critical') out.notStartedCritical++
    if (state === 'not_started' && r.severity === 'high') out.notStartedHigh++
  }
  return out
}

/** `fix_state` on GET /v1/admin/reports (with `risk_kind=security`). Absent lists every state; an unknown value is refused. */
export function parseFixStateFilter(raw: string | null | undefined): { ok: true; state: SecurityFixState | null } | { ok: false; message: string } {
  const v = raw?.trim()
  if (!v) return { ok: true, state: null }
  return (SECURITY_FIX_STATES as readonly string[]).includes(v)
    ? { ok: true, state: v as SecurityFixState }
    : { ok: false, message: `fix_state must be one of: ${SECURITY_FIX_STATES.join(', ')}.` }
}

/** Past it the counts would be a floor: both readers refuse instead. */
export const MAX_SECURITY_FINDINGS = 1000
const ID_CHUNK = 100

type FindingsLoad =
  | { ok: true; rows: SecurityRow[]; attempts: SecurityAttempt[] }
  | { ok: false; tooMany: true }
  | { ok: false; tooMany: false; error: { message: string; code?: string } }

/**
 * The open security findings of these apps and their fix attempts: the one read behind Home's
 * security line and the Bugs list's `fix_state` filter.
 */
// deno-lint-ignore no-explicit-any
export async function loadSecurityFindings(db: any, projectIds: readonly string[]): Promise<FindingsLoad> {
  const { data, error } = await db
    .from('reports')
    .select('id, status, custom_metadata, evidence_level, severity')
    .in('project_id', [...projectIds])
    .eq('lane', 'bug')
    .not('status', 'in', RESOLVED_STATUSES)
    .or(combineOrGroups([SECURITY_FINDING_OR_FILTER, REAL_REPORT_OR_FILTER])!)
    .limit(MAX_SECURITY_FINDINGS)
  if (error) return { ok: false, tooMany: false, error }
  const rows = (data ?? []) as SecurityRow[]
  if (rows.length >= MAX_SECURITY_FINDINGS) return { ok: false, tooMany: true }
  const ids = rows.map((r) => r.id)
  const parts: string[][] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) parts.push(ids.slice(i, i + ID_CHUNK))
  const reads = await Promise.all(parts.map((part) => db.from('fix_attempts').select('report_id, status, pr_state, merged_at, live_at').in('report_id', part).limit(1000)))
  const failed = (reads as Array<{ error: { message: string } | null }>).find((r) => r.error)?.error
  if (failed) return { ok: false, tooMany: false, error: failed }
  return { ok: true, rows, attempts: (reads as Array<{ data: SecurityAttempt[] | null }>).flatMap((r) => r.data ?? []) }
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
