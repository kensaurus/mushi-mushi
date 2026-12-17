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
import { mergedFixOf } from '../bug-guards-ship.ts'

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

/**
 * inFlight: a fix is on the way with no pull request yet (a cloud dispatch, a worker's claim or
 * its lane queue; fix-in-flight.ts). The report turns 'fixing' only when the PR opens, so without
 * it a row read "Open" with a live Fix it right after Fix it / Fix all.
 */
export function findingState(r: Pick<SecReportRow, 'status' | 'custom_metadata' | 'closed_reason'>, now: Date = new Date(), inFlight = false): SecFindingState {
  const meta = (r.custom_metadata ?? {}) as { resolution?: { kind?: string }; security_check?: { live?: string } }
  if (r.status === 'verified' && meta.resolution?.kind === 'security_recheck') return 'closed_proven'
  if (r.status === 'fixed') return meta.security_check?.live === 'still_open' ? 'merged_not_live' : 'merged_retest_pending'
  if (r.status === 'fixing' || r.status === 'in_progress') return 'fixing'
  if (r.status === 'dismissed') return r.closed_reason === 'working_as_intended' ? 'accepted' : 'dismissed'
  if (r.status === 'verified' || r.status === 'resolved') return 'closed'
  // ADR 0129 §4: a fix merged or shipped while the finding stayed open reads as merged, as `fixed` did.
  if (mergedFixOf(r.custom_metadata)) return meta.security_check?.live === 'still_open' ? 'merged_not_live' : 'merged_retest_pending'
  if (laterActive(laterOf(r.custom_metadata), now)) return 'later'
  return inFlight ? 'fixing' : 'open'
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
  /**
   * For an advisor lint: the objects (tables, views, functions) it named, as stored (at most
   * MAX_ADVISOR_TARGETS), and how many it named in all. The page listed none of them, so a person
   * accepted a lint without seeing what it was about (owner walk 2026-12-09, F13).
   */
  advisorTargets?: { names: string[]; total: number } | null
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
  /** An open finding whose latest fix stopped without a pull request: which attempt, why, when. */
  lastFix: { attemptId: string; why: string; at: string } | null
  /** The fix's open pull request, when its checks fail: the PR and the failing checks by name. */
  prChecks: { prNumber: number; failing: string[] } | null
  firstSeenAt: string
  updatedAt: string | null
}

/** A fix attempt as the Security page reads it. */
interface SecFixAttemptRow { id: string; report_id: string; status: string | null; error: string | null; pr_number: number | null; created_at: string; pr_state?: string | null; check_run_conclusion?: string | null; commit_sha?: string | null }

/** The PR's failing checks for the page: only an open PR whose checks failed. @internal Exported for tests. */
export function failingChecks(latest: SecFixAttemptRow | undefined, jobs: ReadonlyArray<{ pr_number: number | null; head_sha: string | null; job_name: string | null; conclusion: string | null }>): SecFindingView['prChecks'] {
  if (!latest?.pr_number || (latest.pr_state && latest.pr_state !== 'open' && latest.pr_state !== 'draft')) return null
  if ((latest.check_run_conclusion ?? '').toLowerCase() !== 'failure') return null
  const names = [...new Set(jobs
    .filter((j) => j.pr_number === latest.pr_number && j.conclusion === 'failure' && (!latest.commit_sha || !j.head_sha || j.head_sha === latest.commit_sha))
    .map((j) => j.job_name ?? '')
    .filter(Boolean))]
  return { prNumber: latest.pr_number, failing: names.slice(0, 5) }
}

/** The latest attempt, when it stopped without a pull request: the page says so instead of a plain "Open". @internal Exported for tests. */
export function stoppedFix(latest: SecFixAttemptRow | undefined): SecFindingView['lastFix'] {
  if (!latest || latest.pr_number != null) return null
  const s = latest.status ?? ''
  if (s !== 'failed' && !s.startsWith('skipped')) return null
  return { attemptId: latest.id, why: (latest.error ?? '').trim().slice(0, 400) || 'It stopped without saying why.', at: latest.created_at }
}

export function findingView(r: SecReportRow, now: Date = new Date(), latestFix?: SecFixAttemptRow, ciJobs: ReadonlyArray<{ pr_number: number | null; head_sha: string | null; job_name: string | null; conclusion: string | null }> = [], inFlight = false): SecFindingView {
  const state = findingState(r, now, inFlight)
  const sc = ((r.environment ?? {}) as { securityCheck?: Record<string, unknown> }).securityCheck ?? {}
  const res = ((r.custom_metadata ?? {}) as { resolution?: { kind?: string; proof?: string } }).resolution
  const sev = r.severity && ['critical', 'high', 'medium', 'low'].includes(r.severity) ? (r.severity as SecSeverity) : null
  const target = sc.target && typeof sc.target === 'object' ? (sc.target as { kind: string; name: string }) : null
  const facts = (sc.facts && typeof sc.facts === 'object' ? sc.facts : {}) as Record<string, unknown>
  return {
    reportId: r.id,
    title: r.summary ?? 'Security finding',
    severity: sev,
    state,
    ruleId: typeof sc.ruleId === 'string' ? sc.ruleId : null,
    target,
    evidence: sc.evidence && typeof sc.evidence === 'object' ? (sc.evidence as Record<string, unknown>) : null,
    probe: typeof sc.probe === 'string' ? sc.probe : null,
    advisorLevel: typeof facts.level === 'string' ? facts.level : null,
    remediation: advisorRemediationUrl(facts.remediation),
    advisors: Array.isArray(sc.advisors) ? (sc.advisors as unknown[]).filter((a): a is string => typeof a === 'string') : [],
    advisorTargets: advisorTargetsOf(sc.ruleId, facts),
    migration: typeof sc.migration === 'string' ? sc.migration : null,
    proof: res?.kind === 'security_recheck' && typeof res.proof === 'string' ? res.proof : null,
    later: findingState(r, now) === 'later' ? laterOf(r.custom_metadata) : null,
    accepted: acceptedOf(r),
    newSinceAccepted: facts.acceptanceLapsed === true && Array.isArray(facts.newSinceAccepted) ? (facts.newSinceAccepted as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 20) : null,
    drift: driftOf(facts),
    savedRemove: driftRemoveOf(r.custom_metadata as Record<string, unknown> | null),
    savedRemoveConfirmed: ((r.custom_metadata ?? {}) as { security_check?: { remove?: { confirmed?: unknown } } }).security_check?.remove?.confirmed === true,
    fixPrUrl: r.fix_pr_url,
    // A new fix on the way (inFlight) replaces what the last one said.
    lastFix: state === 'open' ? stoppedFix(latestFix) : null,
    prChecks: failingChecks(latestFix, ciJobs),
    firstSeenAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/** An advisor lint's named objects from its stored facts (check.ts mergeAdvisors), or null. @internal Exported for tests. */
export function advisorTargetsOf(ruleId: unknown, facts: Record<string, unknown>): SecFindingView['advisorTargets'] {
  // A grouped tenancy finding names its tables or keys the same way (tenancy.ts).
  if (ruleId !== 'supabase_advisor' && !(typeof ruleId === 'string' && ruleId.startsWith('tenant_'))) return null
  const names = Array.isArray(facts.targets) ? (facts.targets as unknown[]).filter((t): t is string => typeof t === 'string' && t.length > 0) : []
  if (names.length === 0) return null
  const total = typeof facts.targetCount === 'number' && facts.targetCount >= names.length ? facts.targetCount : names.length
  return { names, total }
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

/** Reports with a fix on the way and no PR yet (fix-in-flight.ts reportsBeingFixed), passed in so this read model stays light. */
export type BeingFixed = (db: Db, projectId: string, reportIds: readonly string[], now: Date) => Promise<Set<string>>

export async function listSecurityFindings(db: Db, projectId: string, now: Date = new Date(), beingFixed?: BeingFixed): Promise<SecFindingView[] | null> {
  const { data, error } = await db
    .from('reports')
    .select('id, summary, severity, status, pattern_key, environment, custom_metadata, closed_reason, fix_pr_url, created_at, updated_at')
    .eq('project_id', projectId)
    .eq('source', 'security_check')
    .is('parent_report_id', null)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) return null
  const rows = (data ?? []) as SecReportRow[]
  const openIds = rows.filter((r) => findingState(r, now) === 'open').map((r) => r.id)
  // A failed read marks nothing: the rows keep their report state.
  const inFlight = beingFixed && openIds.length ? await beingFixed(db, projectId, openIds, now).catch(() => new Set<string>()) : new Set<string>()
  // The latest fix of each open or fixing finding: a fix that stopped, or a PR whose checks fail, is
  // said on the page, not hidden behind "Open" or "Fix in progress".
  const liveIds = rows.filter((r) => ['open', 'fixing'].includes(findingState(r, now))).map((r) => r.id)
  const latest = new Map<string, SecFixAttemptRow>()
  let ciJobs: Array<{ pr_number: number | null; head_sha: string | null; job_name: string | null; conclusion: string | null }> = []
  if (liveIds.length) {
    const { data: attempts } = await db
      .from('fix_attempts')
      .select('id, report_id, status, error, pr_number, created_at, pr_state, check_run_conclusion, commit_sha')
      .in('report_id', liveIds.slice(0, 200))
      .order('created_at', { ascending: false })
      .limit(1000)
    for (const a of (attempts ?? []) as SecFixAttemptRow[]) if (!latest.has(a.report_id)) latest.set(a.report_id, a)
    const redPrs = [...latest.values()].filter((a) => a.pr_number && (a.check_run_conclusion ?? '').toLowerCase() === 'failure').map((a) => a.pr_number as number)
    if (redPrs.length) {
      const { data: jobs } = await db
        .from('ci_jobs')
        .select('pr_number, head_sha, job_name, conclusion')
        .eq('project_id', projectId)
        .in('pr_number', redPrs.slice(0, 50))
        .eq('conclusion', 'failure')
        .order('completed_at', { ascending: false })
        .limit(200)
      ciJobs = (jobs ?? []) as typeof ciJobs
    }
  }
  return rankFindings(rows.map((r) => findingView(r, now, latest.get(r.id), ciJobs, inFlight.has(r.id))))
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

/** The app's latest scan. A fix_live re-test judges one report only, so it is never "the latest scan". */
export async function latestSecurityRun(db: Db, projectId: string, now: Date = new Date()): Promise<Record<string, unknown> | null> {
  const { data } = await db.from('security_check_runs').select('id, status, trigger, started_at, finished_at, summary').eq('project_id', projectId).neq('trigger', 'fix_live').order('started_at', { ascending: false }).limit(1).maybeSingle()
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
