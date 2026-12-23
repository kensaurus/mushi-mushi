/**
 * FILE: packages/server/supabase/functions/_shared/work-asks.ts
 * PURPOSE: "Ask for changes" on a person's own worker lane (MB-007).
 *
 *          The lane's queue row and its claim name the ask
 *          (`person_answer: { kind: 'changes', ask: <id> }`) and never carry
 *          the person's words, so erasing the ask leaves no copy there. The
 *          claim checks the pull request and hands the daemon its prompt, its
 *          branch and the commit to build on. Only a daemon that takes
 *          `continue_pr` gets one.
 *
 *          A run that did not push goes to the person. It is never put back
 *          in the queue on its own: two pushes of one ask would be one too many.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { parsePullRequestUrl } from './pr-substance.ts'
import { buildPersonChangesPrompt } from './person-changes.ts'
import { askIsActive } from './person-changes-status.ts'
import { screenFindings, type FollowupFinding } from './review-followup.ts'
import { agentNoticeForReports } from './ai-addressed-text.ts'
import { sanitizeForLLM } from './sanitize.ts'
import { localWorkClaims } from './work-claims.ts'

const log = rootLog.child('work-asks')

/** The ask a queue row or a claim is for, or null. */
export function askIdOf(personAnswer: unknown): string | null {
  const id = (personAnswer as { ask?: unknown } | null | undefined)?.ask
  return typeof id === 'string' && id ? id : null
}

/** A local follow-up that never reported back stops counting after this long (its agent is stopped after 30 minutes). */
const LOCAL_ROUND_MS = 2 * 60 * 60_000
const LIVE_FIX = ['pending', 'queued', 'running']

/**
 * Whether another agent may push to this pull request's branch now: a review
 * follow-up (cloud or local), a conflict agent, or a fix of one of its
 * reports, its own first run included. They check for an active ask before
 * they start, so each side waits for the other. A failed read counts as busy.
 */
export async function branchBusy(db: SupabaseClient, askId: string, fixId: string, now: Date): Promise<boolean> {
  const { data: links, error: linksErr } = await db.from('fix_change_request_reports').select('report_id').eq('request_id', askId)
  if (linksErr) return true
  const reports = ((links ?? []) as Array<{ report_id: string }>).map((l) => l.report_id)
  const [rounds, conflicts, jobs, local, claims, fixes] = await Promise.all([
    db.from('fix_review_followups').select('id').eq('fix_attempt_id', fixId).in('status', ['dispatched', 'running']),
    db.from('fix_merge_queue').select('cursor_agent_id, local_claim_id').eq('fix_attempt_id', fixId).eq('state', 'resolving'),
    reports.length ? db.from('fix_dispatch_jobs').select('id').in('report_id', reports).in('status', ['queued', 'running']) : { data: [], error: null },
    db.from('fix_events').select('dedupe_key').eq('fix_attempt_id', fixId).eq('kind', 'followup').gte('at', new Date(now.getTime() - LOCAL_ROUND_MS).toISOString()),
    localWorkClaims(db as never, reports, now),
    // The fix's own agent can still be running after it opened the pull request.
    db.from('fix_attempts').select('id').in('report_id', reports).in('status', LIVE_FIX),
  ])
  if (rounds.error || conflicts.error || jobs.error || local.error || fixes.error || 'error' in claims) return true
  const keys = new Set(((local.data ?? []) as Array<{ dedupe_key: string | null }>).map((e) => e.dedupe_key ?? ''))
  const localOpen = [...keys].some((k) => k.startsWith('local-followup:') && !keys.has(k.replace('local-followup:', 'local-followup-done:')))
  const resolving = ((conflicts.data ?? []) as Array<{ cursor_agent_id: string | null; local_claim_id: string | null }>).some((c) => c.cursor_agent_id || c.local_claim_id)
  return !!rounds.data?.length || resolving || !!jobs.data?.length || localOpen || !!fixes.data?.length || claims.ids.size > 0
}

interface AskRow {
  id: string
  project_id: string
  fix_attempt_id: string | null
  report_id: string | null
  lane_id: string | null
  pr_url: string
  body: string | null
  status: string
  created_at: string
}

/** What the daemon needs to continue the pull request. */
export interface ContinueTarget {
  fixId: string
  prUrl: string
  branch: string
  headSha: string
  prompt: string
}

/** The pull request as GitHub has it, and its changed files; null when it cannot be read. */
export type ReadPull = (
  db: SupabaseClient,
  fix: { project_id: string; pr_url: string | null; repo_id: string | null },
) => Promise<{ open: boolean; headSha: string | null; headRef: string | null; headRepoId: number | null; baseRepoId: number | null; /** False: it conflicts with its base; null: GitHub has not said yet. */ mergeable?: boolean | null; files: Parameters<typeof screenFindings>[1] | null } | null>

export const readPullLive: ReadPull = async (db, fix) => {
  const pr = fix.pr_url ? parsePullRequestUrl(fix.pr_url) : null
  if (!pr) return null
  try {
    const gh = await import('./github.ts')
    const token = await gh.resolveProjectGithubToken(db as never, fix.project_id, await gh.installationIdForAttempt(db as never, fix))
    const ref = { owner: pr.owner, repo: pr.repo }
    const live = token ? await gh.fetchPullRequestDetails(token, ref, pr.number) : null
    if (!token || !live) return null
    const listed = await gh.fetchPullRequestFiles(token, ref, pr.number).catch(() => null)
    return {
      open: live.state === 'open' && !live.merged,
      headSha: live.headSha ?? null,
      headRef: live.headRef ?? null,
      headRepoId: live.headRepoId ?? null,
      baseRepoId: live.baseRepoId ?? null,
      mergeable: live.mergeable ?? null,
      files: listed && { files: listed.files.map((f) => ({ filename: f.filename, previousFilename: f.previousFilename ?? null })), complete: listed.complete, patches: listed.files.map((f) => f.patch ?? '') },
    }
  } catch (err) {
    log.warn('ask: pull request not read', { err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** End an ask that could not be made: the person decides. The pull request is left as it is. */
async function toPerson(db: SupabaseClient, ask: { id: string; project_id: string; fix_attempt_id: string | null }, why: string, now: Date): Promise<void> {
  const at = now.toISOString()
  const { data } = await db
    .from('fix_change_requests')
    .update({ status: 'needs_person', reason: why.slice(0, 1000), finished_at: at, updated_at: at })
    .eq('id', ask.id)
    .in('status', ['queued', 'dispatched', 'running'])
    .select('id')
  if (data?.length) await event(db, ask, 'fail', 'Changes not made: needs you', why, 'needs-person', now)
}

async function event(db: SupabaseClient, ask: { id: string; project_id: string; fix_attempt_id: string | null }, status: 'ok' | 'fail' | 'pending', label: string, detail: string, step: string, now: Date): Promise<void> {
  if (!ask.fix_attempt_id) return
  const { error } = await db.from('fix_events').insert({
    fix_attempt_id: ask.fix_attempt_id, project_id: ask.project_id, kind: 'followup', status, label,
    detail: detail.slice(0, 500), at: now.toISOString(), dedupe_key: `ask-${step}:${ask.id}`, payload: { askId: ask.id },
  })
  if (error && error.code !== '23505') log.warn('ask event not saved', { askId: ask.id, err: error.message })
}

/**
 * Take one queued ask for a lane. `insertClaim` stores the work claim (null:
 * another worker has the report). Null: nothing to run now; the row stays in
 * the queue while something else works on the branch or GitHub is down, and
 * leaves it once the ask is over.
 */
export async function claimAsk(
  db: SupabaseClient,
  lane: { id: string; name: string },
  queued: { askId: string; reportId: string },
  now: Date,
  insertClaim: () => Promise<string | null>,
  readPull: ReadPull = readPullLive,
): Promise<{ claimId: string; target: ContinueTarget } | null> {
  const leaveQueue = async () => {
    await db.from('work_queue').delete().eq('lane_id', lane.id).eq('report_id', queued.reportId)
  }
  const { data, error } = await db.from('fix_change_requests').select('id, project_id, fix_attempt_id, report_id, lane_id, pr_url, body, status, created_at').eq('id', queued.askId).maybeSingle()
  if (error) return null
  const ask = data as AskRow | null
  if (!ask || ask.status !== 'queued' || ask.lane_id !== lane.id || !ask.fix_attempt_id || !askIsActive(ask, now)) {
    await leaveQueue()
    return null
  }
  const over = async (why: string) => {
    await toPerson(db, ask, why, now)
    await leaveQueue()
    return null
  }
  if (!ask.body) return over('The changes were not started: what you asked for was erased with a deleted report. Ask again. The pull request is still open.')
  if (await branchBusy(db, ask.id, ask.fix_attempt_id, now)) return null
  const [{ data: fixRow }, { data: review }, { data: report }] = await Promise.all([
    db.from('fix_attempts').select('id, project_id, pr_url, repo_id, branch, branch_name').eq('id', ask.fix_attempt_id).maybeSingle(),
    db.from('fix_reviews').select('findings').eq('fix_attempt_id', ask.fix_attempt_id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ask.report_id ? db.from('reports').select('summary, component, stage2_analysis, description, environment, breadcrumbs, console_logs, network_logs').eq('id', ask.report_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const fix = fixRow as { project_id: string; pr_url: string | null; repo_id: string | null; branch: string | null; branch_name: string | null } | null
  const live = fix ? await readPull(db, fix) : null
  if (!fix || !live?.headSha || !live.headRef) return null
  if (!live.open) return over('The pull request was closed or merged before the changes were made.')
  if (!live.headRepoId || live.headRepoId !== live.baseRepoId || ![fix.branch, fix.branch_name].includes(live.headRef)) {
    return over("The pull request is not on the fix's own branch any more, so Mushi Mushi does not push to it. The pull request is still open.")
  }
  const claimId = await insertClaim()
  if (!claimId) return null
  const at = now.toISOString()
  const { data: won } = await db
    .from('fix_change_requests')
    .update({ status: 'running', head_sha_before: live.headSha, dispatched_at: at, updated_at: at, reason: null })
    .eq('id', ask.id)
    .eq('status', 'queued')
    .select('id')
  await leaveQueue()
  if (!won?.length) {
    await db.from('work_claims').update({ status: 'done', outcome: 'stopped', finished_at: at, updated_at: at, detail: 'The ask ended before the worker started.' }).eq('id', claimId)
    return null
  }
  await event(db, ask, 'pending', 'Making the changes you asked for', `Your worker lane ${lane.name} is working on the pull request's own branch.`, 'dispatched', now)
  const r = report as { summary?: string | null; component?: string | null; stage2_analysis?: { rootCause?: unknown } | null } | null
  const raw = (review as { findings?: unknown } | null)?.findings
  const findings = (Array.isArray(raw) ? raw : [])
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { issue?: unknown }).issue === 'string')
    .map((f): FollowupFinding => ({ severity: String(f.severity ?? 'minor'), file: String(f.file ?? '(general)'), line: typeof f.line === 'number' ? f.line : null, issue: String(f.issue), suggested_fix: String(f.suggested_fix ?? '') }))
  return {
    claimId,
    target: {
      fixId: ask.fix_attempt_id,
      prUrl: ask.pr_url,
      branch: live.headRef,
      headSha: live.headSha,
      prompt: buildPersonChangesPrompt({
        prUrl: ask.pr_url,
        branch: live.headRef,
        headSha: live.headSha,
        text: ask.body,
        report: { summary: r?.summary ?? null, component: r?.component ?? null, rootCause: typeof r?.stage2_analysis?.rootCause === 'string' ? r.stage2_analysis.rootCause : null, suggestedFix: null },
        agentNotice: agentNoticeForReports(report ? [report] : []),
        findings: live.files ? screenFindings(findings, live.files, { ciInfra: false }).kept : [],
        scrub: (t) => sanitizeForLLM(t).text,
        local: true,
      }),
    },
  }
}

/** A worker's run on an ask ended (or its lease did): done when it pushed, the person's otherwise. */
export async function settleAskClaim(db: SupabaseClient, askId: string, run: { headAfter: string | null; detail: string | null }, now: Date): Promise<void> {
  const { data } = await db.from('fix_change_requests').select('id, project_id, fix_attempt_id, report_id, pr_url, head_sha_before').eq('id', askId).maybeSingle()
  const ask = data as { id: string; project_id: string; fix_attempt_id: string | null; report_id: string | null; pr_url: string; head_sha_before: string } | null
  if (!ask) return
  if (!run.headAfter || run.headAfter === ask.head_sha_before) {
    await toPerson(db, ask, `Your worker did not make the changes: ${sanitizeForLLM(run.detail ?? 'it stopped.').text.slice(0, 500)} The pull request is still open.`, now)
    return
  }
  const at = now.toISOString()
  // A push counts even when the person started over meanwhile: only an active ask is marked done.
  const { data: done } = await db
    .from('fix_change_requests')
    .update({ status: 'completed', head_sha_after: run.headAfter, reason: null, finished_at: at, updated_at: at })
    .eq('id', ask.id)
    .in('status', ['queued', 'dispatched', 'running'])
    .select('id')
  if (!done?.length || !ask.fix_attempt_id) return
  await event(db, ask, 'ok', 'Changes pushed', `Your worker pushed ${run.headAfter.slice(0, 7)} to the pull request; AI reviews it again.`, 'pushed', now)
  const { enqueueFixReview } = await import('./fix-review-db.ts')
  const res = await enqueueFixReview(db as never, { fixAttemptId: ask.fix_attempt_id, projectId: ask.project_id, reportId: ask.report_id, prUrl: ask.pr_url }, { force: true, now, person: true, headSha: run.headAfter })
  if (!res.queued) log.warn('re-review not queued after an ask', { askId: ask.id, err: res.error ?? null })
}

/** A person ended a worker's ask by starting over: free its reports, so the new fix can start. The daemon drops the lost claim. */
export async function releaseAskWork(db: SupabaseClient, askId: string, now: Date): Promise<void> {
  const { data: links } = await db.from('fix_change_request_reports').select('report_id').eq('request_id', askId)
  const reports = ((links ?? []) as Array<{ report_id: string }>).map((l) => l.report_id)
  if (!reports.length) return
  const at = now.toISOString()
  const { data: claims } = await db.from('work_claims').select('id, person_answer').in('report_id', reports).eq('status', 'active')
  const mine = ((claims ?? []) as Array<{ id: string; person_answer?: unknown }>).filter((c) => askIdOf(c.person_answer) === askId).map((c) => c.id)
  if (mine.length) await db.from('work_claims').update({ status: 'done', outcome: 'stopped', finished_at: at, updated_at: at, detail: 'A person started this fix over.' }).in('id', mine)
  const { data: rows } = await db.from('work_queue').select('id, person_answer').in('report_id', reports)
  const queued = ((rows ?? []) as Array<{ id: string; person_answer?: unknown }>).filter((r) => askIdOf(r.person_answer) === askId).map((r) => r.id)
  if (queued.length) await db.from('work_queue').delete().in('id', queued)
}
