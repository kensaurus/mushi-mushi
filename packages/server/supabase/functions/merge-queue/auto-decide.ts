/**
 * FILE: packages/server/supabase/functions/merge-queue/auto-decide.ts
 * PURPOSE: "Decide for me" (ADR 0055) on each merge-queue tick: for apps that
 *          turned it on, read a batch of open agent fix PRs from GitHub, decide
 *          with `_shared/auto-decide.ts`, and act: queue an approved PR (the
 *          release train merges it), ask Opus about a new head, or close a PR
 *          with a comment and hand its report back to the fix lanes.
 *
 * `dryRun` decides without acting and returns every decision, so a person can
 * check the policy against GitHub before turning it on.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { recordFixDecision } from '../_shared/fix-decisions.ts'
import { applyDeferredAlreadyFixed } from '../_shared/agent-verdict.ts'
import type { GithubRepoRef, PullRequestDetails } from '../_shared/github.ts'
import { fixRiskOf, storedPathRisk, type PathRisk } from '../_shared/fix-risk.ts'
import { changeRisk } from '../_shared/quality-gate.ts'
import { OWNER_MERGES_MESSAGE, ownerMergesOnly } from '../_shared/owner-merges.ts'
import { failuresOnBase, type ChecksView } from '../_shared/merge-queue.ts'
import { fixesWithActiveAsk } from '../_shared/person-changes-db.ts'
import { upkeepAmongFixes } from '../_shared/upkeep-link-db.ts'
import { activeAutoPause, countFixAttempts, fixBudgetSpent } from '../_shared/report-auto-budget.ts'
import { storeAutoPause } from '../_shared/report-auto-budget-db.ts'
import type { requeueReviewForNewHead } from '../_shared/fix-review-db.ts'
import {
  closeComment,
  decideFix,
  gateQueue,
  keepForPerson,
  leaveToPerson,
  ownCi,
  pickKeeper,
  prRepoRef,
  PRS_PER_TICK,
  RECHECK_MS,
  type Decision,
  type QualityGateRow,
  type ReviewStatus,
  type Verdict,
} from '../_shared/auto-decide.ts'

const log = rootLog.child('auto-decide')

const CLOSED_REPORT = new Set(['fixed', 'dismissed', 'resolved', 'verified'])
const ACTIVE_QUEUE = ['queued', 'waiting', 'resolving', 'blocked', 'merged', 'removed']
const ACTIVE_REPAIR = ['queued', 'dispatched', 'running']

export interface AutoDecideDeps {
  now?: () => Date
  token: (db: SupabaseClient, attempt: AttemptRow) => Promise<string | null>
  pull: (token: string, ref: GithubRepoRef, n: number) => Promise<PullRequestDetails | null>
  checks: (token: string, ref: GithubRepoRef, sha: string) => Promise<ChecksView>
  /** false when GitHub refused to close it: the PR is then never recorded closed. */
  closePr: (token: string, ref: GithubRepoRef, n: number, comment: string) => Promise<boolean | void>
  /** The head commit of a branch; absent → red CI is never checked against the base. */
  baseSha?: (token: string, ref: GithubRepoRef, branch: string) => Promise<string | null>
  requeueReview: typeof requeueReviewForNewHead
  /** The PR's changed files, read only before a close: a high-risk fix waits for a person instead. */
  files?: (token: string, ref: GithubRepoRef, n: number) => Promise<{ files: Array<{ filename: string }>; complete: boolean } | null>
  /**
   * The quality gate (ADR 0102) for a PR head that would be queued: its stored
   * or fresh verdict, and whether the gate is on for the app. Absent → no gate.
   */
  quality?: (db: SupabaseClient, attempt: AttemptRow, token: string, ref: GithubRepoRef, headSha: string, title?: string | null) => Promise<{ gateOn: boolean; row: QualityGateRow | null }>
}

export interface AttemptRow {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
  repo_id: string | null
  summary: string | null
  created_at: string
  /** The stored expectation contract: its path risk stands in when GitHub's file list cannot be read. */
  expectation?: unknown
}

export interface DecisionLine {
  fixAttemptId: string
  projectId: string
  pr: string
  decision: Decision['do']
  reason: string
}

const ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, repo_id, summary, created_at, expectation'

async function fixEvent(db: SupabaseClient, a: AttemptRow, kind: 'merge_queue' | 'pr_state_changed', label: string, detail: string, decision: string) {
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: a.id,
    project_id: a.project_id,
    kind,
    status: 'ok',
    label,
    detail: detail.slice(0, 500),
    at: new Date().toISOString(),
    dedupe_key: `auto-decide:${a.id}:${decision}`,
    payload: { autoDecide: decision, pr: a.pr_url },
  })
  if (error && (error as { code?: string }).code !== '23505') log.warn('auto-decide event not written', { fixAttemptId: a.id, err: errorForLog(error) })
}

/** The report goes back to the fix lanes, or waits for a person, once it has no live PR. */
/**
 * This writes pr_state = 'closed' itself (not through finalizeFixClosedUnmerged),
 * so it finishes an "already fixed" verdict that waited for this PR here too
 * (ADR 0076). Never throws.
 */
async function resolveDeferredVerdict(db: SupabaseClient, a: AttemptRow) {
  if (!a.report_id) return
  await applyDeferredAlreadyFixed(db, { reportId: a.report_id, projectId: a.project_id, closedAttemptId: a.id })
}

async function handBack(db: SupabaseClient, a: AttemptRow, park: boolean, budgetSpent = false) {
  if (!a.report_id) return
  // Review r3 P1-2: the per-report budget is spent, so the stop is stored for every other automatic
  // path (the lanes, the cloud dispatch) and the bug says "Your decision" with the counts.
  const stop = async () => {
    if (budgetSpent && a.report_id) await storeAutoPause(db, { reportId: a.report_id, projectId: a.project_id, why: 'fix_budget' })
  }
  const { count } = await db
    .from('fix_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('report_id', a.report_id)
    .neq('id', a.id)
    .is('merged_at', null)
    .or('status.in.(queued,running),pr_state.in.(open,draft)')
  if ((count ?? 0) > 0) return stop()
  // Compare-and-set on the status: only a report still "fixing" moves.
  await db
    .from('reports')
    .update({ status: park ? 'triaged' : 'classified', updated_at: new Date().toISOString() })
    .eq('id', a.report_id)
    .eq('project_id', a.project_id)
    .eq('status', 'fixing')
  await stop()
}

export async function runAutoDecide(
  db: SupabaseClient,
  deps: AutoDecideDeps,
  opts: { projectId?: string; dryRun?: boolean; limit?: number } = {},
): Promise<{ tally: Record<string, number>; decisions: DecisionLine[] }> {
  const now = (deps.now ?? (() => new Date()))()
  const tally: Record<string, number> = {}
  const decisions: DecisionLine[] = []

  let sq = db.from('project_settings').select('project_id').eq('auto_decide_enabled', true)
  if (opts.projectId) sq = sq.eq('project_id', opts.projectId)
  const { data: on, error: onErr } = await sq
  if (onErr) throw new Error(`auto-decide settings read failed: ${onErr.message}`)
  // A dry run may look at an app that has not turned it on yet.
  const projectIds = opts.dryRun && opts.projectId ? [opts.projectId] : ((on ?? []) as Array<{ project_id: string }>).map((r) => r.project_id)
  if (projectIds.length === 0) return { tally, decisions }

  const stale = new Date(now.getTime() - RECHECK_MS).toISOString()
  const { data: rows, error } = await db
    .from('fix_attempts')
    .select(ATTEMPT_COLUMNS)
    .in('project_id', projectIds)
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    // One decision per PR: a combined fix's lead (ADR 0111).
    .is('combined_into', null)
    .or('pr_state.is.null,pr_state.in.(open,draft)')
    .or(`auto_decide_checked_at.is.null,auto_decide_checked_at.lt.${stale}`)
    .order('auto_decide_checked_at', { ascending: true, nullsFirst: true })
    .limit(opts.limit ?? PRS_PER_TICK)
  if (error) throw new Error(`auto-decide attempts read failed: ${error.message}`)
  const attempts = (rows ?? []) as AttemptRow[]
  if (attempts.length === 0) return { tally, decisions }
  const ids = attempts.map((a) => a.id)
  // "Only the owner merges" wins over this switch: an approved fix there is never queued. One read an app.
  const rules = new Map<string, ReturnType<typeof ownerMergesOnly>>()
  const ownerRule = (p: string) => rules.get(p) ?? rules.set(p, ownerMergesOnly(db, p)).get(p)!
  const reportIds = [...new Set(attempts.map((a) => a.report_id).filter((x): x is string => !!x))]

  const reviewCols = 'id, fix_attempt_id, status, verdict, head_sha, fixes_report, skip_reason, completed_at, comment_url, created_at, needs_human_decision, risk'
  const readReviews = async () => {
    // possibly_already_fixed arrives with migration 20261216160000; before it, every review reads as "no".
    const res = await db.from('fix_reviews').select(`${reviewCols}, possibly_already_fixed`).in('fix_attempt_id', ids).order('created_at', { ascending: false })
    if ((res.error as { code?: string } | null)?.code === '42703') return db.from('fix_reviews').select(reviewCols).in('fix_attempt_id', ids).order('created_at', { ascending: false })
    return res
  }
  const [queueRes, reviewRes, repairRes, reportRes, siblingRes, allAttemptsRes] = await Promise.all([
    db.from('fix_merge_queue').select('fix_attempt_id, state').in('fix_attempt_id', ids).in('state', ACTIVE_QUEUE),
    readReviews(),
    db.from('fix_review_followups').select('fix_attempt_id').in('fix_attempt_id', ids).in('status', ACTIVE_REPAIR),
    reportIds.length ? db.from('reports').select('id, status, custom_metadata, reopened_at').in('id', reportIds) : Promise.resolve({ data: [], error: null }),
    reportIds.length
      ? db.from('fix_attempts').select('id, report_id, pr_url, pr_state, merged_at, created_at').in('report_id', reportIds).not('pr_url', 'is', null)
      : Promise.resolve({ data: [], error: null }),
    // Every fix attempt of these reports, with or without a PR: the per-report budget (review r3 P1-2).
    reportIds.length ? db.from('fix_attempts').select('report_id, status, created_at').in('report_id', reportIds) : Promise.resolve({ data: [], error: null }),
  ])
  for (const r of [queueRes, reviewRes, repairRes, reportRes, siblingRes, allAttemptsRes]) if (r.error) throw new Error(`auto-decide read failed: ${r.error.message}`)

  // An ask for changes holds its PR (MB-007); a failed read stops the tick rather than close one.
  const asked = await fixesWithActiveAsk(db, ids, now)
  // Upkeep is a person's to decide (ADR 0161), and so is what calls itself upkeep while its run cannot be read.
  const { upkeep } = await upkeepAmongFixes(db, attempts)

  // A PR the queue knows (queued, merged, or taken out by a person) is not ours to decide.
  const queued = new Set(((queueRes.data ?? []) as Array<{ fix_attempt_id: string }>).map((r) => r.fix_attempt_id))
  const latestReview = new Map<string, Record<string, unknown>>()
  for (const r of (reviewRes.data ?? []) as Array<Record<string, unknown>>) {
    if (!latestReview.has(r.fix_attempt_id as string)) latestReview.set(r.fix_attempt_id as string, r)
  }
  const repairing = new Set(((repairRes.data ?? []) as Array<{ fix_attempt_id: string }>).map((r) => r.fix_attempt_id))
  const reportStatus = new Map(((reportRes.data ?? []) as Array<{ id: string; status: string }>).map((r) => [r.id, r.status]))
  // The budget window starts at the report's last reopen; a stop from before it no longer applies.
  const reopenedAt = new Map(((reportRes.data ?? []) as Array<{ id: string; reopened_at?: string | null }>).map((r) => [r.id, r.reopened_at ?? null]))
  const reportPaused = new Set(((reportRes.data ?? []) as Array<{ id: string; custom_metadata?: unknown; reopened_at?: string | null }>).filter((r) => activeAutoPause(r.custom_metadata, r.reopened_at ?? null) != null).map((r) => r.id))
  const attemptsByReport = new Map<string, Array<{ status: string | null; created_at: string | null }>>()
  for (const r of (allAttemptsRes.data ?? []) as Array<{ report_id: string; status: string | null; created_at: string | null }>) attemptsByReport.set(r.report_id, [...(attemptsByReport.get(r.report_id) ?? []), r])
  const siblings = new Map<string, Array<{ id: string; pr_state: string | null; merged_at: string | null; created_at: string }>>()
  for (const s of (siblingRes.data ?? []) as Array<{ id: string; report_id: string; pr_state: string | null; merged_at: string | null; created_at: string }>) {
    siblings.set(s.report_id, [...(siblings.get(s.report_id) ?? []), s])
  }
  // At least the PRs it had: every PR is a fix attempt, so a short read never lowers the count.
  const fixCount = (reportId: string | null) => {
    if (!reportId) return 1
    const since = reopenedAt.get(reportId) ?? null
    const prs = countFixAttempts((siblings.get(reportId) ?? []).map((s) => ({ status: null, created_at: s.created_at })), since)
    return Math.max(countFixAttempts(attemptsByReport.get(reportId) ?? [], since), prs)
  }
  /** Park instead of handing the report back to the fix lanes: stopped, or the budget is spent. */
  const budgetSpentFor = (reportId: string | null) => fixBudgetSpent(fixCount(reportId))
  const parkFor = (reportId: string | null) => (reportId != null && reportPaused.has(reportId)) || budgetSpentFor(reportId)
  // Verdicts of the open siblings, for "is another PR further along".
  const openSiblingIds = [...siblings.values()].flat().filter((s) => !s.merged_at && (s.pr_state === null || s.pr_state === 'open' || s.pr_state === 'draft')).map((s) => s.id)
  const siblingVerdict = new Map<string, Verdict | null>()
  if (openSiblingIds.length) {
    const { data: sv } = await db.from('fix_reviews').select('fix_attempt_id, verdict, status, created_at').in('fix_attempt_id', openSiblingIds).order('created_at', { ascending: false })
    for (const r of (sv ?? []) as Array<{ fix_attempt_id: string; verdict: Verdict | null; status: string }>) {
      if (!siblingVerdict.has(r.fix_attempt_id)) siblingVerdict.set(r.fix_attempt_id, r.status === 'completed' ? r.verdict : null)
    }
  }

  // Attempts looked at with nothing to write: stamped together after the loop
  // in one PATCH (BL-256; one PATCH per attempt every tick was ~3k a day).
  const touched: string[] = []
  for (const a of attempts) {
    const ref = prRepoRef(a.pr_url)
    const line = (d: Decision) => {
      decisions.push({ fixAttemptId: a.id, projectId: a.project_id, pr: a.pr_url ?? '', decision: d.do, reason: d.reason })
      tally[d.do] = (tally[d.do] ?? 0) + 1
    }
    const touch = (): Promise<void> => {
      if (!opts.dryRun) touched.push(a.id)
      return Promise.resolve()
    }
    if (queued.has(a.id)) {
      await touch()
      continue
    }
    if (upkeep.has(a.id)) {
      line({ do: 'wait', reason: 'This is upkeep: only a person sends it on or closes it.' })
      await touch()
      continue
    }
    if (!ref || !a.pr_number) {
      line({ do: 'wait', reason: 'No pull request number.' })
      await touch()
      continue
    }
    let decision: Decision
    let token: string | null = null
    let headSha: string | null = null
    try {
      token = await deps.token(db, a)
      if (!token) {
        line({ do: 'wait', reason: 'No GitHub token for this repo.' })
        await touch()
        continue
      }
      const pr = await deps.pull(token, ref, a.pr_number)
      if (!pr) {
        line({ do: 'wait', reason: 'GitHub did not return the pull request.' })
        await touch()
        continue
      }
      headSha = pr.headSha
      const open = pr.state === 'open'
      const rv = latestReview.get(a.id) ?? null
      const sibs = (a.report_id ? siblings.get(a.report_id) ?? [] : []).filter((s) => !s.merged_at && (s.pr_state === null || s.pr_state === 'open' || s.pr_state === 'draft'))
      const keeper = pickKeeper(sibs.map((s) => ({ id: s.id, verdict: siblingVerdict.get(s.id) ?? null, createdAt: s.created_at })))
      const checks = open && !pr.merged && headSha ? await deps.checks(token, ref, headSha) : { pending: 0, failed: [] }
      let ci = ownCi(checks)
      // A check that fails on the base branch too is not this PR's fault: never
      // close an approved PR because main is red (the merge queue's rule).
      if (ci === 'red' && deps.baseSha && pr.baseRef) {
        const baseHead = await deps.baseSha(token, ref, pr.baseRef)
        if (baseHead && failuresOnBase(checks.failed, await deps.checks(token, ref, baseHead))) ci = 'pending'
      }
      decision = decideFix({
        pr: { open, merged: pr.merged, headSha },
        report: { closed: CLOSED_REPORT.has(reportStatus.get(a.report_id ?? '') ?? '') },
        superseded: sibs.length > 1 && keeper !== null && keeper.id !== a.id,
        review: rv
          ? {
              status: rv.status as ReviewStatus,
              verdict: (rv.verdict as Verdict | null) ?? null,
              headSha: (rv.head_sha as string | null) ?? null,
              fixesReport: (rv.fixes_report as boolean | null) ?? null,
              skipReason: (rv.skip_reason as string | null) ?? null,
              completedAt: (rv.completed_at as string | null) ?? null,
              needs_human_decision: (rv.needs_human_decision as string | null) ?? null,
              possiblyAlreadyFixed: rv.possibly_already_fixed === true,
            }
          : null,
        ci,
        repairActive: repairing.has(a.id),
        askActive: asked.has(a.id),
        prAttempts: a.report_id ? (siblings.get(a.report_id) ?? []).length : 1,
        fixAttempts: fixCount(a.report_id),
        paused: a.report_id != null && reportPaused.has(a.report_id),
        now,
      })
      // A draft is not done: it is queued once someone marks it ready (GitHub's live flag, every tick).
      if (decision.do === 'queue' && pr.draft) decision = { do: 'wait', reason: 'The AI review says merge, but it is a draft: it is queued once someone marks it ready for review on GitHub.' }
      // The quality gate (ADR 0102): only a ship, or a head a person approved, is queued.
      if (decision.do === 'queue' && deps.quality && headSha) {
        const q = await deps.quality(db, a, token, ref, headSha, (pr as { title?: string | null }).title ?? null)
        decision = gateQueue(decision, q.row, q.gateOn)
      }
      decision = leaveToPerson(decision, a.agent)
      if (decision.do === 'queue' && (await ownerRule(a.project_id)) !== 'off') decision = { do: 'wait', reason: OWNER_MERGES_MESSAGE }
      // A high-risk fix waits for a person's read: never closed here (owner, 2026-12-17).
      if (decision.do === 'close_redo' || decision.do === 'close_park') {
        const listed = deps.files ? await deps.files(token, ref, a.pr_number).catch(() => null) : null
        const path: PathRisk | null = listed ? changeRisk(listed.files.map((f) => ({ filename: f.filename, patch: null })), listed.complete).tier : storedPathRisk(a.expectation)
        decision = keepForPerson(decision, path === null ? 'unknown' : fixRiskOf({ path, review: rv?.risk as string | null | undefined }))
      }
      line(decision)
      if (opts.dryRun) continue

      if (decision.do === 'synced') {
        await db.from('fix_attempts').update({ pr_state: pr.merged ? 'merged' : 'closed', auto_decide_checked_at: now.toISOString() }).eq('id', a.id)
        if (!pr.merged) {
          await handBack(db, a, parkFor(a.report_id), budgetSpentFor(a.report_id))
          await resolveDeferredVerdict(db, a)
        }
        continue
      }
      if (decision.do === 'rereview') {
        await deps.requeueReview(db, { fixAttemptId: a.id, projectId: a.project_id, reportId: a.report_id, prUrl: a.pr_url }, headSha, now)
      } else if (decision.do === 'queue') {
        const repo = `${ref.owner}/${ref.repo}`.toLowerCase()
        // ignoreDuplicates: a row a person took out stays out.
        const { error: qErr } = await db.from('fix_merge_queue').upsert(
          {
            fix_attempt_id: a.id,
            project_id: a.project_id,
            repo,
            pr_number: a.pr_number,
            state: 'queued',
            detail: 'Queued by "Decide for me": The AI review says merge.',
            queued_by: null,
            queued_at: now.toISOString(),
            updated_at: now.toISOString(),
          },
          { onConflict: 'fix_attempt_id', ignoreDuplicates: true },
        )
        if (qErr) throw new Error(`queue insert failed: ${qErr.message}`)
        await fixEvent(db, a, 'merge_queue', 'Queued to merge on its own', decision.reason, 'queue')
      } else if (decision.do === 'hold_quality') {
        // Neither queued nor closed: it waits for a better commit or a person. One event per head.
        await fixEvent(db, a, 'merge_queue', 'Held by the quality gate', decision.reason, `hold_quality:${headSha ?? ''}`)
      } else if (decision.do === 'close_superseded' || decision.do === 'close_redo' || decision.do === 'close_park') {
        const rv = latestReview.get(a.id)
        const closed = await deps.closePr(token, ref, a.pr_number, closeComment(decision, (rv?.comment_url as string | null) ?? null))
        // GitHub refused (a token without pull request write, a rate limit): the PR is still open, so
        // it must not read closed here, or the report says "no fix" while its PR waits on GitHub.
        if (closed === false) throw new Error('GitHub did not close the pull request')
        await db.from('fix_attempts').update({ pr_state: 'closed', auto_decide_checked_at: now.toISOString() }).eq('id', a.id)
        // Who decided (ADR 0124): Mushi's own policy. Never throws.
        await recordFixDecision(
          db,
          a.id,
          {
            decision: decision.do === 'close_superseded' ? 'superseded' : 'closed_by_policy',
            decider: { kind: 'mushi_policy', evidence: 'mushi_app' },
            source: 'auto_decide',
          },
          { decidedAt: now.toISOString(), prNumber: a.pr_number },
        )
        await fixEvent(
          db,
          a,
          'pr_state_changed',
          decision.do === 'close_superseded' ? 'Closed: superseded' : decision.do === 'close_park' ? 'Closed: waits for a person' : 'Closed: back in line for a new fix',
          decision.reason,
          decision.do,
        )
        if (decision.do !== 'close_superseded') await handBack(db, a, decision.do === 'close_park', decision.do === 'close_park' && budgetSpentFor(a.report_id))
        await resolveDeferredVerdict(db, a)
        continue
      }
      await touch()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log.warn('auto-decide PR failed', { fixAttemptId: a.id, err: message.slice(0, 200) })
      line({ do: 'wait', reason: `Will retry: ${message.slice(0, 160)}` })
      await touch()
    }
  }
  if (touched.length) {
    const { error: touchErr } = await db.from('fix_attempts').update({ auto_decide_checked_at: now.toISOString() }).in('id', touched)
    if (touchErr) log.warn('auto-decide stamp failed', { count: touched.length, err: errorForLog(touchErr) })
  }
  return { tally, decisions }
}
