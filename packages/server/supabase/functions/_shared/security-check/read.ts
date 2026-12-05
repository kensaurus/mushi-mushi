/**
 * FILE: packages/server/supabase/functions/_shared/security-check/read.ts
 * PURPOSE: The security check's read model (ADR 0095) for the console page
 *          and the MCP tools: the latest run, the app's findings as filed
 *          reports with a plain state each, and the lease. No detector
 *          imports, so the API stays inside its deploy size budget.
 */

import type { getServiceClient } from '../db.ts'
import { advisorRemediationUrl, severityRank, type SecSeverity } from './check.ts'
import { laterActive, laterOf, type SecLater } from './later.ts'
import { driftRemoveOf } from './drift.ts'

export { laterActive, laterOf, type SecLater }

type Db = ReturnType<typeof getServiceClient>

/** Report statuses that mean a finding is still open (a fix may be running). */
export const SEC_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const

/**
 * What a person sees for a finding:
 *   open                  found, not fixed yet
 *   fixing                a fix is being written
 *   merged_retest_pending the fix merged; the re-test has not run yet
 *   merged_not_live       the fix merged, but the live project still shows it (apply the migration)
 *   closed_proven         a re-test proved it gone (ADR 0082 proof: the check's own re-test)
 *   later                 real, but a person chose to fix it later (until a date); it comes back open on that day
 *   accepted              a person accepted it as meant to be this way (Security › Meant to be this way?)
 *   dismissed             a person dismissed it
 *   closed                closed some other way
 */
export type SecFindingState = 'open' | 'fixing' | 'merged_retest_pending' | 'merged_not_live' | 'later' | 'closed_proven' | 'accepted' | 'dismissed' | 'closed'

export interface SecReportRow {
  id: string
  summary: string | null
  severity: string | null
  status: string
  pattern_key: string | null
  environment: Record<string, unknown> | null
  custom_metadata: Record<string, unknown> | null
  closed_reason?: string | null
  fix_pr_url: string | null
  created_at: string
  updated_at: string | null
}

export function findingState(r: Pick<SecReportRow, 'status' | 'custom_metadata' | 'closed_reason'>, now: Date = new Date()): SecFindingState {
  const meta = (r.custom_metadata ?? {}) as { resolution?: { kind?: string }; security_check?: { live?: string } }
  if (r.status === 'verified' && meta.resolution?.kind === 'security_recheck') return 'closed_proven'
  if (r.status === 'fixed') return meta.security_check?.live === 'still_open' ? 'merged_not_live' : 'merged_retest_pending'
  if (r.status === 'fixing' || r.status === 'in_progress') return 'fixing'
  if (r.status === 'dismissed') return r.closed_reason === 'working_as_intended' ? 'accepted' : 'dismissed'
  if (r.status === 'verified' || r.status === 'resolved') return 'closed'
  if (laterActive(laterOf(r.custom_metadata), now)) return 'later'
  return 'open'
}

const STATE_ORDER: Record<SecFindingState, number> = { open: 0, merged_not_live: 1, fixing: 2, merged_retest_pending: 3, later: 4, closed_proven: 5, accepted: 6, dismissed: 7, closed: 8 }

export interface SecFindingView {
  reportId: string
  title: string
  severity: SecSeverity | null
  state: SecFindingState
  ruleId: string | null
  target: { kind: string; name: string } | null
  /** The live test's result, if one ran: counts, columns, a hash. Never rows. */
  evidence: Record<string, unknown> | null
  /** The live test this kind of finding has, or null when there is none (an advisor lint, a write policy). */
  probe: string | null
  /** For an advisor lint: its level (ERROR, WARN, INFO). */
  advisorLevel: string | null
  /** For an advisor lint: Supabase's page for it. */
  remediation: string | null
  advisors: string[]
  migration: string | null
  /** How it was proven closed, when it was. */
  proof: string | null
  /** Set while a person chose to fix it later: until when, and why. */
  later: SecLater | null
  /** Set when a person accepted it as meant to be this way: why, and on which day. */
  accepted: { reason: string | null; at: string | null } | null
  /** An acceptance for named objects that no longer covers what the scan finds: the objects new since then. */
  newSinceAccepted: string[] | null
  /**
   * A drift finding on a database other apps share (drift-owner.ts): which objects are this app's own
   * (the only ones its draft holds), which no connected app claims (listed, never removable), how
   * many belong to another app (left out), and why nothing could be owned, if so. Null when not shared.
   */
  drift: { sharedWith: string[]; owned: string[]; unclaimed: string[]; unclaimedCount: number; excludedCount: number; ownerNote: string | null } | null
  /** The objects a person saved earlier to remove on this drift finding (its draft drops them). */
  savedRemove: string[]
  /** The saved removals were confirmed on the Security page; false = they wait for a person (drift-confirm.ts). */
  savedRemoveConfirmed: boolean
  fixPrUrl: string | null
  firstSeenAt: string
  updatedAt: string | null
}

export function findingView(r: SecReportRow, now: Date = new Date()): SecFindingView {
  const sc = ((r.environment ?? {}) as { securityCheck?: Record<string, unknown> }).securityCheck ?? {}
  const res = ((r.custom_metadata ?? {}) as { resolution?: { kind?: string; proof?: string } }).resolution
  const sev = r.severity && ['critical', 'high', 'medium', 'low'].includes(r.severity) ? (r.severity as SecSeverity) : null
  const target = sc.target && typeof sc.target === 'object' ? (sc.target as { kind: string; name: string }) : null
  const facts = (sc.facts && typeof sc.facts === 'object' ? sc.facts : {}) as Record<string, unknown>
  return {
    reportId: r.id,
    title: r.summary ?? 'Security finding',
    severity: sev,
    state: findingState(r, now),
    ruleId: typeof sc.ruleId === 'string' ? sc.ruleId : null,
    target,
    evidence: sc.evidence && typeof sc.evidence === 'object' ? (sc.evidence as Record<string, unknown>) : null,
    probe: typeof sc.probe === 'string' ? sc.probe : null,
    advisorLevel: typeof facts.level === 'string' ? facts.level : null,
    remediation: advisorRemediationUrl(facts.remediation),
    advisors: Array.isArray(sc.advisors) ? (sc.advisors as unknown[]).filter((a): a is string => typeof a === 'string') : [],
    migration: typeof sc.migration === 'string' ? sc.migration : null,
    proof: res?.kind === 'security_recheck' && typeof res.proof === 'string' ? res.proof : null,
    later: findingState(r, now) === 'later' ? laterOf(r.custom_metadata) : null,
    accepted: acceptedOf(r),
    newSinceAccepted: facts.acceptanceLapsed === true && Array.isArray(facts.newSinceAccepted) ? (facts.newSinceAccepted as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 20) : null,
    drift: driftOf(facts),
    savedRemove: driftRemoveOf(r.custom_metadata as Record<string, unknown> | null),
    savedRemoveConfirmed: ((r.custom_metadata ?? {}) as { security_check?: { remove?: { confirmed?: unknown } } }).security_check?.remove?.confirmed === true,
    fixPrUrl: r.fix_pr_url,
    firstSeenAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

const strs = (v: unknown, max = 500): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string').slice(0, max) : [])

function driftOf(facts: Record<string, unknown>): SecFindingView['drift'] {
  if (!Array.isArray(facts.sharedWith)) return null
  return {
    sharedWith: strs(facts.sharedWith, 20),
    owned: strs(facts.owned),
    unclaimed: strs(facts.unclaimed),
    unclaimedCount: typeof facts.unclaimedCount === 'number' ? facts.unclaimedCount : strs(facts.unclaimed).length,
    excludedCount: typeof facts.excludedCount === 'number' ? facts.excludedCount : 0,
    ownerNote: typeof facts.ownerNote === 'string' ? facts.ownerNote : null,
  }
}

function acceptedOf(r: SecReportRow): { reason: string | null; at: string | null } | null {
  if (r.status !== 'dismissed' || r.closed_reason !== 'working_as_intended') return null
  const a = ((r.custom_metadata ?? {}) as { security_check?: { accepted?: Record<string, unknown> } }).security_check?.accepted ?? {}
  return { reason: typeof a.reason === 'string' ? a.reason : null, at: typeof a.at === 'string' ? a.at : null }
}

/** Open first, then worst first. */
export function rankFindings(views: SecFindingView[]): SecFindingView[] {
  return views.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || severityRank(b.severity) - severityRank(a.severity) || a.title.localeCompare(b.title))
}

export async function listSecurityFindings(db: Db, projectId: string, now: Date = new Date()): Promise<SecFindingView[] | null> {
  const { data, error } = await db
    .from('reports')
    .select('id, summary, severity, status, pattern_key, environment, custom_metadata, closed_reason, fix_pr_url, created_at, updated_at')
    .eq('project_id', projectId)
    .eq('source', 'security_check')
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) return null
  return rankFindings(((data ?? []) as SecReportRow[]).map((r) => findingView(r, now)))
}

/**
 * A run holds the app's lease for at most RUN_LEASE_SEC (600 s, run.ts). A row still
 * "running" a minute past that was cut off (a timeout, a crash, a result the database
 * refused) and will never finish by itself.
 */
export const STALE_RUN_MS = 11 * 60_000
export const RUN_STOPPED_REASON = 'This check stopped without finishing. Scan again.'

/** A cut-off run reads as what it is: stopped, with nothing checked. Other rows pass through. */
export function settleStaleRun<T extends Record<string, unknown> | null>(row: T, now: Date): T {
  if (!row || row.status !== 'running') return row
  const started = Date.parse(String(row.started_at ?? ''))
  if (!Number.isFinite(started) || now.getTime() - started <= STALE_RUN_MS) return row
  return {
    ...row,
    status: 'error',
    error: RUN_STOPPED_REASON,
    summary: { status: 'error', runId: row.id ?? null, checked: [], notChecked: [], findings: [], filed: 0, reopened: 0, closed: [], mergedStillOpen: 0, capped: 0, sentence: RUN_STOPPED_REASON, warnings: [RUN_STOPPED_REASON] },
  }
}

export async function latestSecurityRun(db: Db, projectId: string, now: Date = new Date()): Promise<Record<string, unknown> | null> {
  const { data } = await db.from('security_check_runs').select('id, status, trigger, started_at, finished_at, summary').eq('project_id', projectId).order('started_at', { ascending: false }).limit(1).maybeSingle()
  return settleStaleRun((data as Record<string, unknown> | null) ?? null, now)
}

/** When another run holds the app, until when; null when it is free. */
export async function securityLeaseHeldUntil(db: Db, projectId: string, now: Date): Promise<string | null> {
  const { data } = await db.from('security_check_leases').select('claimed_until').eq('project_id', projectId).maybeSingle()
  const until = (data as { claimed_until?: string } | null)?.claimed_until
  return until && Date.parse(until) > now.getTime() ? until : null
}

/** True before migration 20261202250000 is applied. */
export async function securityTablesMissing(db: Db): Promise<boolean> {
  const { error } = await db.from('security_check_runs').select('id', { head: true, count: 'exact' }).limit(1)
  return Boolean(error && /does not exist|relation|schema cache/i.test(error.message))
}
