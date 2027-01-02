/**
 * FILE: packages/server/supabase/functions/_shared/bug-guards-db.ts
 * PURPOSE: Bug guards (ADR 0129), the database side. Every write runs inside a
 *          call that already exists (a fix shipping, a pull request merging, a
 *          report reopening): no new tick, cron or job.
 *
 *          - recordGuardsForShippedFix: finalizeFixMerge → bug_guards rows from
 *            the attempt's passing fail_to_pass gate (flag bug_guard_registry).
 *          - loadLiveGuards: Mushi check's `guards` item (flag pr_check_bug_guards).
 *          - applyGuardMerge: a merged pull request moves renamed guards and
 *            retires the ones it deleted, from its stored `guards` item.
 *          - retireGuard: "Feature removed" or an owner's override, with a reason.
 *          - recordRecurrence: a report closed as fixed came back by a
 *            deterministic signal → its guards turn lax_suspect and its shipped
 *            fix gets a `recurred_after_watch` regression row
 *            (flag guard_recurrence_link).
 *
 *          The guard rows come only from a stored proof: nothing here infers one.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  errorFingerprint,
  fingerprintFromConsole,
  GUARD_POLICIES,
  guardChangesOnMerge,
  guardCoverage,
  guardProofCheck,
  guardRows,
  provenTests,
  sha256Hex,
  type GateRowLike,
  type GuardCheck,
  type GuardCoverage,
  type GuardPolicy,
  type GuardState,
  type LiveGuard,
  type ProofGateLike,
} from './bug-guards.ts'
import { BUG_GUARD_FLAGS } from './bug-guards-ship.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { parsePullRequestUrl } from './pr-substance.ts'
import { releaseFlagOn } from './rollout.ts'

const log = rootLog.child('bug-guards')

export { BUG_GUARD_FLAGS } from './bug-guards-ship.ts'
import { recordRecurrence } from './bug-guards-recurrence.ts'
import { isBugFix } from './upkeep-link.ts'
import { readRows } from './paged-read.ts'

/** The most live guards Mushi check reads for one repository. */
export const MAX_LIVE_GUARDS = 500

function isMissingRelation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === '42703'
}

interface ShippedAttempt {
  id: string
  project_id: string
  report_id: string | null
  pr_url?: string | null
}

/**
 * Write the guards a shipped fix earned. Insert-only and idempotent (the table's unique
 * key); returns how many rows the proof named. Never throws: a ship must never fail on this.
 */
export async function recordGuardsForShippedFix(db: SupabaseClient, attempt: ShippedAttempt): Promise<number> {
  try {
    if (!attempt.report_id) return 0
    if (!(await releaseFlagOn(db, attempt.project_id, BUG_GUARD_FLAGS.registry))) return 0
    const { data, error } = await db
      .from('fix_merge_gates')
      .select('head_sha, base_sha, gates, merged_at, evaluated_at, repo')
      .eq('fix_attempt_id', attempt.id)
      .order('evaluated_at', { ascending: false })
      .limit(20)
    if (error) {
      if (!isMissingRelation(error)) log.warn('Reading the fix proof for guards failed', { attemptId: attempt.id, err: errorForLog(error) })
      return 0
    }
    const rows = (data ?? []) as Array<GateRowLike & { repo?: string | null }>
    const proof = provenTests(rows)
    if (!proof) return 0
    const repo = rows.find((r) => r.head_sha === proof.headSha)?.repo
      ?? rows.find((r) => r.repo)?.repo
      ?? repoOfPr(attempt.pr_url)
    if (!repo) return 0
    const inserts = guardRows({ projectId: attempt.project_id, reportId: attempt.report_id, fixAttemptId: attempt.id, repo, proof })
    if (inserts.length === 0) return 0
    const { error: insErr } = await db
      .from('bug_guards')
      .upsert(inserts, { onConflict: 'project_id,repo,test_path,test_name,report_id', ignoreDuplicates: true })
    if (insErr) {
      if (!isMissingRelation(insErr)) log.warn('Writing bug guards failed', { attemptId: attempt.id, err: errorForLog(insErr) })
      return 0
    }
    return inserts.length
  } catch (err) {
    log.warn('Recording bug guards failed', { attemptId: attempt.id, err: errorForLog(err) })
    return 0
  }
}

/** How far back the fix-verifier tick looks for shipped fixes that have no guard yet. */
export const GUARD_SWEEP_LOOKBACK_MS = 24 * 60 * 60_000
/** The most shipped fixes one tick reads. */
export const GUARD_SWEEP_MAX = 100

/**
 * fix-verifier's tick (ADR 0129 §1): the fixes shipped in the last day that have no guard yet get the
 * guards their proof names. One bounded read per tick, inside a tick that already runs (no new cron),
 * and every merge path is covered (the GitHub webhook, a console merge, ci-sync, a release ship), so
 * the api function carries none of this code. Never throws.
 */
export async function recordShippedGuards(db: SupabaseClient, now = new Date()): Promise<{ checked: number; recorded: number }> {
  const out = { checked: 0, recorded: 0 }
  try {
    const since = new Date(now.getTime() - GUARD_SWEEP_LOOKBACK_MS).toISOString()
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_url')
      .gte('shipped_at', since)
      .not('report_id', 'is', null)
      .order('shipped_at', { ascending: false })
      .limit(GUARD_SWEEP_MAX)
    if (error || !data || data.length === 0) return out
    const attempts = data as ShippedAttempt[]
    const { data: done } = await db.from('bug_guards').select('fix_attempt_id').in('fix_attempt_id', attempts.map((a) => a.id))
    const have = new Set(((done ?? []) as Array<{ fix_attempt_id: string | null }>).map((g) => g.fix_attempt_id))
    for (const a of attempts) {
      if (have.has(a.id)) continue
      out.checked++
      out.recorded += await recordGuardsForShippedFix(db, a)
    }
  } catch (err) {
    log.warn('The bug guard sweep failed', { err: errorForLog(err) })
  }
  return out
}

/** Sources whose reopen is deterministic: the same Sentry issue or CloudWatch alarm fired again. */
const DETERMINISTIC_REOPEN_SOURCES = ['sentry', 'cloudwatch']

/**
 * fix-verifier's tick (ADR 0129 §4): the reports a Sentry issue or a CloudWatch alarm reopened in the
 * last day (sentry-ingest / cloudwatch-ingest set status `reopened` and `regressed_at`) are recorded as
 * recurrences: their guards turn lax_suspect and their shipped fix gets a `recurred_after_watch` row.
 * Idempotent (only active guards change; one row per fix and signal), one bounded read per tick, and the
 * ingest paths carry none of it. Never throws.
 */
export async function recordRecentRecurrences(db: SupabaseClient, now = new Date()): Promise<{ reports: number; lax: number; regressions: number }> {
  const out = { reports: 0, lax: 0, regressions: 0 }
  try {
    const since = new Date(now.getTime() - GUARD_SWEEP_LOOKBACK_MS).toISOString()
    const { data, error } = await db
      .from('reports')
      .select('id, project_id, source')
      .eq('status', 'reopened')
      .in('source', DETERMINISTIC_REOPEN_SOURCES)
      .gte('regressed_at', since)
      .limit(GUARD_SWEEP_MAX)
    if (error || !data) return out
    for (const r of data as Array<{ id: string; project_id: string; source: string }>) {
      out.reports++
      const res = await recordRecurrence(db, { projectId: r.project_id, reportId: r.id, signal: r.source, now })
      out.lax += res.laxGuards
      if (res.regression) out.regressions++
    }
  } catch (err) {
    log.warn('The recurrence sweep failed', { err: errorForLog(err) })
  }
  return out
}

function repoOfPr(prUrl: string | null | undefined): string | null {
  if (!prUrl) return null
  const pr = parsePullRequestUrl(prUrl)
  return pr ? `${pr.owner}/${pr.repo}`.toLowerCase() : null
}

/** The repository's live guards with their report's summary, for Mushi check. Empty on any read error. */
export async function loadLiveGuards(db: SupabaseClient, projectId: string, repo: string): Promise<LiveGuard[]> {
  const { data, error } = await db
    .from('bug_guards')
    .select('id, report_id, test_path, reports(summary)')
    .eq('project_id', projectId)
    .eq('repo', repo.toLowerCase())
    .neq('state', 'retired')
    .order('created_at', { ascending: false })
    .limit(MAX_LIVE_GUARDS)
  if (error) {
    if (!isMissingRelation(error)) log.warn('Reading live bug guards failed', { projectId, err: errorForLog(error) })
    return []
  }
  return ((data ?? []) as Array<{ id: string; report_id: string; test_path: string; reports?: { summary?: string | null } | null }>).map((g) => ({
    id: g.id,
    reportId: g.report_id,
    testPath: g.test_path,
    reportTitle: g.reports?.summary ?? null,
  }))
}

/**
 * A pull request merged: follow the guards it renamed and retire the ones it deleted, from
 * the `guards` item of its newest stored check. Returns the counts. Never throws.
 */
export async function applyGuardMerge(
  db: SupabaseClient,
  input: { projectId: string; repo: string; prNumber: number; headSha: string },
): Promise<{ moved: number; retired: number; lax: number }> {
  const out = { moved: 0, retired: 0, lax: 0 }
  try {
    const { data, error } = await db
      .from('pr_checks')
      .select('checks, override_reason')
      .eq('project_id', input.projectId)
      .eq('repo', input.repo.toLowerCase())
      .eq('pr_number', input.prNumber)
      .eq('head_sha', input.headSha)
      .order('created_at', { ascending: false })
      .limit(1)
    if (error || !data || data.length === 0) return out
    const stored = data[0] as { checks?: unknown; override_reason?: string | null }
    const checks = stored.checks
    const item = Array.isArray(checks) ? (checks as Array<{ id?: string; hits?: unknown; evidence?: unknown }>).find((c) => c?.id === 'guards') : null
    const change = guardChangesOnMerge(item ?? null, input.prNumber, stored.override_reason ?? null)
    const now = new Date().toISOString()
    for (const m of change.moves) {
      const { error: mErr, data: moved } = await db
        .from('bug_guards')
        .update({ test_path: m.to, updated_at: now })
        .eq('id', m.guardId)
        .eq('project_id', input.projectId)
        .neq('state', 'retired')
        .select('id')
      if (mErr) log.warn('Moving a renamed bug guard failed', { guardId: m.guardId, err: errorForLog(mErr) })
      else out.moved += (moved ?? []).length
    }
    for (const r of change.retire) {
      out.retired += await retireGuard(db, { projectId: input.projectId, guardId: r.guardId, reason: r.reason, prNumber: input.prNumber })
    }
    // An overridden hold on a guard still in the repo: kept, and marked so a person can look again.
    if (change.lax.length > 0) {
      const { data: marked, error: lErr } = await db
        .from('bug_guards')
        .update({ state: 'lax_suspect', lax_at: now, updated_at: now })
        .in('id', change.lax.map((l) => l.guardId))
        .eq('project_id', input.projectId)
        .eq('state', 'active')
        .select('id')
      if (lErr) log.warn('Marking overridden guards failed', { pr: input.prNumber, err: errorForLog(lErr) })
      else out.lax += (marked ?? []).length
    }
  } catch (err) {
    log.warn('Applying a merge to bug guards failed', { projectId: input.projectId, pr: input.prNumber, err: errorForLog(err) })
  }
  return out
}

/**
 * Any merged pull request (the GitHub webhook): apply it to the guards of every app whose
 * Mushi check stored a `guards` item for its head. Background; never throws.
 */
export async function applyGuardMergeForPr(db: SupabaseClient, input: { repo: string; prNumber: number; headSha: string; foreign?: ReadonlySet<string> }): Promise<void> {
  try {
    const { data } = await db
      .from('pr_checks')
      .select('project_id')
      .eq('repo', input.repo.toLowerCase())
      .eq('pr_number', input.prNumber)
      .eq('head_sha', input.headSha)
      .limit(10)
    const projects = [...new Set(((data ?? []) as Array<{ project_id: string }>).map((r) => r.project_id))]
    for (const projectId of projects) if (!input.foreign?.has(projectId)) await applyGuardMerge(db, { projectId, repo: input.repo, prNumber: input.prNumber, headSha: input.headSha })
  } catch (err) {
    log.warn('Applying a merged pull request to bug guards failed', { repo: input.repo, pr: input.prNumber, err: errorForLog(err) })
  }
}

/** Retire one guard with a reason ("Feature removed", an override's reason, "deleted in #N"). 1 when it changed. */
export async function retireGuard(
  db: SupabaseClient,
  input: { projectId: string; guardId: string; reason: string; prNumber?: number | null },
): Promise<number> {
  const reason = input.reason.trim().slice(0, 500)
  if (!reason) throw new Error('a reason is required to retire a guard')
  const now = new Date().toISOString()
  const { data, error } = await db
    .from('bug_guards')
    .update({ state: 'retired', retired_at: now, retired_reason: reason, retired_by_pr: input.prNumber ?? null, updated_at: now })
    .eq('id', input.guardId)
    .eq('project_id', input.projectId)
    .neq('state', 'retired')
    .select('id')
  if (error) {
    log.warn('Retiring a bug guard failed', { guardId: input.guardId, err: errorForLog(error) })
    return 0
  }
  return (data ?? []).length
}

/**
 * The quality gate's `guard` check for one fix head (flag fix_guard_gate, ADR 0129 §3): the head's
 * stored fail_to_pass gate read against the app's guard_policy. Null when the flag is off, the
 * policy is off, or the column is not there yet (a function deployed before its migration).
 */
export async function guardCheckFor(
  db: SupabaseClient,
  attempt: { id: string; project_id: string },
  headSha: string,
): Promise<GuardCheck | null> {
  try {
    if (!(await releaseFlagOn(db, attempt.project_id, BUG_GUARD_FLAGS.qualityGate))) return null
    const { data: settings, error: sErr } = await db.from('project_settings').select('guard_policy').eq('project_id', attempt.project_id).maybeSingle()
    if (sErr) return null
    const raw = (settings as { guard_policy?: unknown } | null)?.guard_policy
    const policy: GuardPolicy = GUARD_POLICIES.includes(raw as GuardPolicy) ? (raw as GuardPolicy) : 'warn'
    if (policy === 'off') return null
    const { data: rows } = await db
      .from('fix_merge_gates')
      .select('gates')
      .eq('fix_attempt_id', attempt.id)
      .eq('head_sha', headSha)
      .limit(1)
    const gates = ((rows ?? []) as Array<{ gates?: unknown }>)[0]?.gates
    const gate = Array.isArray(gates) ? ((gates as ProofGateLike[]).find((g) => (g as { id?: string })?.id === 'fail_to_pass') ?? null) : null
    return guardProofCheck(gate, policy, { workflowInstalled: gate?.status === 'not_set_up' ? false : null })
  } catch (err) {
    log.warn('Reading the guard check failed', { attemptId: attempt.id, err: errorForLog(err) })
    return null
  }
}

/**
 * A new widget report (fast-filter, flag guard_recurrence_link): store its error fingerprint, and
 * when a report closed as fixed has the same one, record it as a possible regression of that
 * report (`regression_of_report_id`). It never reopens: a console error in a widget report is not
 * proof that the reported bug is the old one (ADR 0129 §4, precision first). Never throws.
 */
export async function linkFingerprint(
  db: SupabaseClient,
  input: { projectId: string; reportId: string; consoleLogs: unknown },
): Promise<{ fingerprint: string | null; possibleOf: string | null }> {
  const out = { fingerprint: null as string | null, possibleOf: null as string | null }
  try {
    if (!(await releaseFlagOn(db, input.projectId, BUG_GUARD_FLAGS.recurrence))) return out
    const fp = fingerprintFromConsole(input.consoleLogs)
    if (!fp) return out
    out.fingerprint = await errorFingerprint(fp, sha256Hex)
    if (!out.fingerprint) return out
    const { data: earlier } = await db
      .from('reports')
      .select('id')
      .eq('project_id', input.projectId)
      .eq('error_fingerprint', out.fingerprint)
      .in('status', [...CLOSED_AS_FIXED])
      .neq('id', input.reportId)
      .order('created_at', { ascending: false })
      .limit(1)
    out.possibleOf = ((earlier ?? []) as Array<{ id: string }>)[0]?.id ?? null
    const { error } = await db
      .from('reports')
      .update({ error_fingerprint: out.fingerprint, ...(out.possibleOf ? { regression_of_report_id: out.possibleOf } : {}) })
      .eq('id', input.reportId)
      .eq('project_id', input.projectId)
    if (error && !isMissingRelation(error)) log.warn('Storing the error fingerprint failed', { reportId: input.reportId, err: errorForLog(error) })
  } catch (err) {
    log.warn('Fingerprint linking failed', { reportId: input.reportId, err: errorForLog(err) })
  }
  return out
}

/** Report statuses that mean "fixed" (the knowledge graph's regression rule). */
const CLOSED_AS_FIXED = ['fixed', 'resolved', 'verified'] as const

export interface GuardListRow {
  id: string
  reportId: string
  reportTitle: string | null
  repo: string
  testPath: string
  state: GuardState
  reasonChecked: boolean
  source: string
  proofHeadSha: string
  retiredReason: string | null
  retiredAt: string | null
  laxAt: string | null
  createdAt: string
}

const LIST_COLUMNS = 'id, report_id, repo, test_path, state, reason_checked, source, proof_head_sha, retired_reason, retired_at, lax_at, created_at, reports(summary)'

function toListRow(g: Record<string, unknown>): GuardListRow {
  const rep = g.reports as { summary?: string | null } | null | undefined
  return {
    id: String(g.id),
    reportId: String(g.report_id),
    reportTitle: rep?.summary ?? null,
    repo: String(g.repo),
    testPath: String(g.test_path),
    state: g.state as GuardState,
    reasonChecked: g.reason_checked === true,
    source: String(g.source),
    proofHeadSha: String(g.proof_head_sha),
    retiredReason: (g.retired_reason as string | null) ?? null,
    retiredAt: (g.retired_at as string | null) ?? null,
    laxAt: (g.lax_at as string | null) ?? null,
    createdAt: String(g.created_at),
  }
}

/** The console's Fixes tile: "X of Y fixed bugs guarded by a test" over `days`, and the lists behind it. */
export async function guardSummary(db: SupabaseClient, projectId: string, days = 90, now = new Date()): Promise<{ coverage: GuardCoverage; removed: GuardListRow[]; lax: GuardListRow[]; days: number }> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString()
  const [{ data: shipped }, { data: guards }] = await Promise.all([
    readRows('fix_attempts', (count) => db.from('fix_attempts').select('report_id, agent', { count }).eq('project_id', projectId).not('shipped_at', 'is', null).gte('shipped_at', since).not('report_id', 'is', null)),
    readRows('bug_guards', (count) => db.from('bug_guards').select(LIST_COLUMNS, { count }).eq('project_id', projectId).order('created_at', { ascending: false })),
  ])
  const rows = ((guards ?? []) as Array<Record<string, unknown>>).map(toListRow)
  const coverage = guardCoverage({
    shipped: ((shipped ?? []) as Array<{ report_id: string; agent?: string | null }>).filter(isBugFix).map((s) => ({ reportId: s.report_id })),
    guards: rows.map((g) => ({ reportId: g.reportId, state: g.state, reasonChecked: g.reasonChecked, retiredReason: g.retiredReason })),
  })
  return {
    coverage,
    removed: rows.filter((g) => g.state === 'retired').slice(0, 50),
    lax: rows.filter((g) => g.state === 'lax_suspect').slice(0, 50),
    days,
  }
}

/** One report's guards, newest first (the report page line and MCP get_bug_guards). */
export async function reportGuards(db: SupabaseClient, projectId: string, reportId: string): Promise<GuardListRow[]> {
  const { data, error } = await db.from('bug_guards').select(LIST_COLUMNS).eq('project_id', projectId).eq('report_id', reportId).order('created_at', { ascending: false }).limit(50)
  if (error) return []
  return ((data ?? []) as Array<Record<string, unknown>>).map(toListRow)
}
