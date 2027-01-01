/**
 * FILE: packages/server/supabase/functions/_shared/branch-capture-queue.ts
 * PURPOSE: Queue a fix's branch capture (ADR 0112): when a fix changes
 *          screens and its head has no capture yet, the quality gate (or a
 *          person's "Score this fix's screens") queues one run for a local
 *          worker of the app. One per fix and head (a unique index); the AI
 *          budget for both sides and a second look is reserved first. With no
 *          serve command the app cannot be served, and the reason is returned
 *          for the fix row instead of a run.
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { newLocalRunId } from './fresh-eyes-queue.ts'
import { releaseRunBudget, reserveRunBudget, scorecardReserveUsd } from './llm-reservations.ts'
import { UX_SCORECARD_PROMPT_VERSION } from './ux-scorecard.ts'
import { pageVisits } from './screens-capture-plan.ts'
import { phoneAppAddresses, phoneAppFolders } from './code-routes.ts'
import { BRANCH_CAPTURE_MAX_PAGES, newBranchCaptureProgress, planPages, type BranchCaptureProgress } from './branch-capture.ts'

type Db = ReturnType<typeof getServiceClient>
const qlog = log.child('branch-capture')

/** An owner's standing sign-in grant may run this long at most (lead, 2026-12-04). */
export const SIGNIN_GRANT_MAX_DAYS = 30

export type BranchQueueResult =
  | { ok: true; runId: string; uxRunId: string; created: boolean }
  | { ok: false; code: 'NO_SERVE_COMMAND' | 'NO_REPO' | 'ALREADY_CAPTURED' | 'BUDGET' | 'DB_ERROR'; message: string }

/** Pure: the app's standing sign-in grant if it is on now; else null. */
export function standingSignInGrant(row: { screens_signin_grant_until?: string | null; screens_signin_grant_by?: string | null } | null, now: Date): { by: string; until: string } | null {
  const until = row?.screens_signin_grant_until ?? null
  const by = row?.screens_signin_grant_by ?? null
  if (!until || !by || !(Date.parse(until) > now.getTime())) return null
  return { by, until }
}

/** Pure: owner/repo of a GitHub pull request address, or null. */
export function repoOfPrUrl(prUrl: string | null | undefined): string | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})\/pull\/\d+/.exec(prUrl ?? '')
  return m ? `${m[1]}/${m[2]}` : null
}

type QueueInput = {
  projectId: string
  headSha: string
  baseRef: string | null
  files: readonly string[]
  requestedBy: string | null
  /** A person pressed Score this fix's screens (ADR 0110's grant on the run); else the standing grant decides. */
  pressedBy?: string | null
  /** Score again: queue even when this head was captured before. */
  again?: boolean
  /** Reuse an earlier capture of this head only if it did not fail or stop (a person pressed Check again). */
  retryFailed?: boolean
  now: Date
}

/** A fix's capture (ADR 0112). */
export async function queueBranchCapture(
  db: Db,
  input: QueueInput & { attempt: { id: string; branch: string | null; pr_url: string | null } },
): Promise<BranchQueueResult> {
  const repo = repoOfPrUrl(input.attempt.pr_url)
  if (!repo) return { ok: false, code: 'NO_REPO', message: 'This fix has no pull request on GitHub, so there is no branch to score.' }
  return queueCapture(db, { ...input, subject: { fixAttemptId: input.attempt.id }, repo, branch: input.attempt.branch })
}

/** A pull request's capture for its Mushi check (ADR 0116): any PR of a connected repo, the same plan as a fix's. */
export async function queuePrBranchCapture(
  db: Db,
  input: QueueInput & { prCheckId: string; repo: string; branch: string | null },
): Promise<BranchQueueResult> {
  return queueCapture(db, { ...input, subject: { prCheckId: input.prCheckId } })
}

/** Rows one read returns at most (the API's own limit): a full answer may miss a page. */
const ROUTE_ROWS = 1000

/**
 * The visited addresses that are screens of a phone app in the same repository, from the indexed file
 * paths. Best effort: none when the app has no index, a read fails or may be cut, or it is not sure which
 * web app is served (phoneAppAddresses).
 */
async function phoneAddresses(db: Db, projectId: string, serve: string, known: readonly string[]): Promise<Map<string, string>> {
  const none = new Map<string, string>()
  if (known.length === 0) return none
  const read = async (like: string): Promise<string[] | null> => {
    const { data, error } = await db.from('project_codebase_files').select('file_path').eq('project_id', projectId).is('tombstoned_at', null).like('file_path', like).limit(ROUTE_ROWS)
    if (error) qlog.warn('route files unreadable; no address is left out', { projectId, err: errorForLog(error) })
    return error ? null : ((data ?? []) as Array<{ file_path: string }>).map((r) => r.file_path)
  }
  const layouts = await read('%app/\\_layout.%')
  const folders = phoneAppFolders(layouts ?? [])
  if (folders.length === 0) return none
  const web = await read('%page%')
  const configs = await read('%config.%')
  if (!web || web.length >= ROUTE_ROWS || !configs || configs.length >= ROUTE_ROWS) return none
  const screens = await Promise.all(folders.slice(0, 3).map((f) => read(`${f ? `${f}/` : ''}app/%`)))
  return phoneAppAddresses(known, [...layouts!, ...web, ...configs, ...screens.flatMap((s) => s ?? [])], serve)
}

/** A capture its computer could not take (no browser, no disk) runs again by itself, this often at most for one commit. */
const MACHINE_TRIES = 3
const MACHINE_RETRY_MS = 30 * 60_000

type PriorCapture = { id: string; local_run_id: string; status?: string; finished_at?: string | null }

/** True when the newest capture of this commit failed on the worker's computer and may be tried again now. Newest first. */
async function mayTryAgain(db: Db, prior: readonly PriorCapture[], now: Date): Promise<boolean> {
  const last = prior[0]
  if (last?.status !== 'failed' || prior.length >= MACHINE_TRIES) return false
  if (!(now.getTime() - Date.parse(last.finished_at ?? '') >= MACHINE_RETRY_MS)) return false
  const { data } = await db.from('work_claims').select('failure_kind').eq('ux_run_id', last.id).order('claimed_at', { ascending: false }).limit(1)
  return ((data ?? []) as Array<{ failure_kind?: string | null }>)[0]?.failure_kind === 'infra'
}

async function queueCapture(
  db: Db,
  input: QueueInput & { subject: { fixAttemptId: string } | { prCheckId: string }; repo: string; branch: string | null },
): Promise<BranchQueueResult> {
  const repo = input.repo
  const isFix = 'fixAttemptId' in input.subject
  const subjectKey = isFix ? 'fix_attempt_id' : 'pr_check_id'
  const subjectId = 'fixAttemptId' in input.subject ? input.subject.fixAttemptId : input.subject.prCheckId
  const { data: settings, error: sErr } = await db
    .from('project_settings')
    .select('screens_serve_command, screens_signin_grant_until, screens_signin_grant_by, ux_scorecard_viewport')
    .eq('project_id', input.projectId)
    .maybeSingle()
  if (sErr) return { ok: false, code: 'DB_ERROR', message: 'The app settings could not be read. Try again in a minute.' }
  const s = (settings ?? {}) as { screens_serve_command?: string | null; screens_signin_grant_until?: string | null; screens_signin_grant_by?: string | null; ux_scorecard_viewport?: { width?: number; height?: number } | null }
  const serve = s.screens_serve_command?.trim()
  if (!serve) {
    return { ok: false, code: 'NO_SERVE_COMMAND', message: `Set how your app is served locally (Fixes → Quality gate), so a worker can score this ${isFix ? 'fix' : 'pull request'}'s screens.` }
  }
  if (!input.again) {
    let q = db
      .from('ux_runs')
      .select('id, local_run_id, status, finished_at')
      .eq('project_id', input.projectId)
      .eq('kind', 'scorecard')
      .eq('current_progress->>kind', 'branch_capture')
      .eq(`current_progress->>${subjectKey}`, subjectId)
      .eq('current_progress->>head_sha', input.headSha)
    if (input.retryFailed) q = q.in('status', ['queued', 'running', 'done'])
    const { data: prior } = await q.order('started_at', { ascending: false }).limit(MACHINE_TRIES)
    const rows = (prior ?? []) as PriorCapture[]
    const p = rows[0]
    if (p && !(await mayTryAgain(db, rows, input.now))) return { ok: true, runId: p.local_run_id, uxRunId: p.id, created: false }
  }
  const visits = await pageVisits(db, input.projectId, input.now).catch(() => [])
  const known = visits.map((v) => v.route)
  const { paths, leftOut } = planPages(input.files, known, await phoneAddresses(db, input.projectId, serve, known), BRANCH_CAPTURE_MAX_PAGES)
  const signIn = input.pressedBy ? 'pressed' : standingSignInGrant(s, input.now) ? 'standing' : null
  const v = s.ux_scorecard_viewport
  const progress: BranchCaptureProgress = newBranchCaptureProgress({
    subject: input.subject,
    headSha: input.headSha,
    baseRef: input.baseRef,
    repo,
    branch: input.branch,
    paths,
    viewport: v && typeof v.width === 'number' && typeof v.height === 'number' ? { width: v.width, height: v.height } : null,
    serveCommand: serve,
    signIn,
    leftOut,
  })
  const id = crypto.randomUUID()
  const localRunId = newLocalRunId(input.now, crypto.getRandomValues(new Uint8Array(4)))
  // Both sides, and a second look at the pages that fell.
  const held = await reserveRunBudget(db, { projectId: input.projectId, uxRunId: id, kind: 'scorecard', usd: scorecardReserveUsd(progress.pages.length * 3), createdBy: input.requestedBy, now: input.now })
  if (!held.ok) return { ok: false, code: 'BUDGET', message: held.message }
  const at = input.now.toISOString()
  const { error } = await db.from('ux_runs').insert({
    id,
    project_id: input.projectId,
    local_run_id: localRunId,
    created_by: input.requestedBy,
    requested_by: input.requestedBy,
    kind: 'scorecard',
    mode: 'local',
    agent: 'ux-scorecard',
    model: 'server',
    status: 'queued',
    start_url: 'http://127.0.0.1/',
    platform: 'web',
    capture_source: 'playwright',
    device: isFix ? 'Fix branch (base and head)' : 'Pull request (base and head)',
    detail: `Screens of this ${isFix ? 'fix' : 'pull request'}: its base and head, ${progress.pages.length} page${progress.pages.length === 1 ? '' : 's'}`,
    branch: input.branch,
    commit_sha: input.headSha,
    counts: { pages: progress.pages.length * 2, scored: 0, failed: 0, mean: null, causes: 0, prompt: UX_SCORECARD_PROMPT_VERSION },
    current_progress: progress,
    // A pressed Score carries ADR 0110's grant: the person's own computer, within 2 hours.
    account_granted_by: input.pressedBy ?? null,
    account_grant_until: input.pressedBy ? new Date(input.now.getTime() + 2 * 3600_000).toISOString() : null,
    started_at: at,
    finished_at: null,
    updated_at: at,
  })
  if (error) {
    await releaseRunBudget(db, id)
    if ((error as { code?: string }).code === '23505') return { ok: false, code: 'ALREADY_CAPTURED', message: `A capture of this ${isFix ? 'fix' : 'pull request'} is already waiting for a worker.` }
    qlog.warn('branch capture not queued', { projectId: input.projectId, err: errorForLog(error) })
    return { ok: false, code: 'DB_ERROR', message: 'The capture could not be queued. Try again in a minute.' }
  }
  return { ok: true, runId: localRunId, uxRunId: id, created: true }
}
