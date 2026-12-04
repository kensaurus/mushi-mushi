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
import { newLocalRunId } from './fresh-eyes-queue.ts'
import { releaseRunBudget, reserveRunBudget, scorecardReserveUsd } from './llm-reservations.ts'
import { UX_SCORECARD_PROMPT_VERSION } from './ux-scorecard.ts'
import { pageVisits } from './screens-capture-plan.ts'
import { BRANCH_CAPTURE_MAX_PAGES, newBranchCaptureProgress, pagesForDiff, type BranchCaptureProgress } from './branch-capture.ts'

type Db = ReturnType<typeof getServiceClient>
const qlog = log.child('branch-capture')

/** An owner's standing sign-in grant may run this long at most (lead, 2026-12-04). */
export const SIGNIN_GRANT_MAX_DAYS = 30

export type BranchQueueResult =
  | { ok: true; runId: string; created: boolean }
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

export async function queueBranchCapture(
  db: Db,
  input: {
    projectId: string
    attempt: { id: string; branch: string | null; pr_url: string | null }
    headSha: string
    baseRef: string | null
    files: readonly string[]
    requestedBy: string | null
    /** A person pressed Score this fix's screens (ADR 0110's grant on the run); else the standing grant decides. */
    pressedBy?: string | null
    /** Score again: queue even when this head was captured before. */
    again?: boolean
    now: Date
  },
): Promise<BranchQueueResult> {
  const repo = repoOfPrUrl(input.attempt.pr_url)
  if (!repo) return { ok: false, code: 'NO_REPO', message: 'This fix has no pull request on GitHub, so there is no branch to score.' }
  const { data: settings, error: sErr } = await db
    .from('project_settings')
    .select('screens_serve_command, screens_signin_grant_until, screens_signin_grant_by, ux_scorecard_viewport')
    .eq('project_id', input.projectId)
    .maybeSingle()
  if (sErr) return { ok: false, code: 'DB_ERROR', message: 'The app settings could not be read. Try again in a minute.' }
  const s = (settings ?? {}) as { screens_serve_command?: string | null; screens_signin_grant_until?: string | null; screens_signin_grant_by?: string | null; ux_scorecard_viewport?: { width?: number; height?: number } | null }
  const serve = s.screens_serve_command?.trim()
  if (!serve) {
    return { ok: false, code: 'NO_SERVE_COMMAND', message: "Set how your app is served locally (Settings, Quality gate), so a worker can score this fix's screens." }
  }
  if (!input.again) {
    const { data: prior } = await db
      .from('ux_runs')
      .select('id, local_run_id')
      .eq('project_id', input.projectId)
      .eq('kind', 'scorecard')
      .eq('current_progress->>kind', 'branch_capture')
      .eq('current_progress->>fix_attempt_id', input.attempt.id)
      .eq('current_progress->>head_sha', input.headSha)
      .limit(1)
    const p = (prior ?? [])[0] as { id: string; local_run_id: string } | undefined
    if (p) return { ok: true, runId: p.local_run_id, created: false }
  }
  const visits = await pageVisits(db, input.projectId, input.now).catch(() => [])
  const paths = pagesForDiff(input.files, visits.map((v) => v.route), BRANCH_CAPTURE_MAX_PAGES)
  const signIn = input.pressedBy ? 'pressed' : standingSignInGrant(s, input.now) ? 'standing' : null
  const v = s.ux_scorecard_viewport
  const progress: BranchCaptureProgress = newBranchCaptureProgress({
    fixAttemptId: input.attempt.id,
    headSha: input.headSha,
    baseRef: input.baseRef,
    repo,
    branch: input.attempt.branch,
    paths,
    viewport: v && typeof v.width === 'number' && typeof v.height === 'number' ? { width: v.width, height: v.height } : null,
    serveCommand: serve,
    signIn,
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
    device: 'Fix branch (base and head)',
    detail: `Screens of this fix: its base and head, ${progress.pages.length} page${progress.pages.length === 1 ? '' : 's'}`,
    branch: input.attempt.branch,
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
    if ((error as { code?: string }).code === '23505') return { ok: false, code: 'ALREADY_CAPTURED', message: 'A capture of this fix is already waiting for a worker.' }
    qlog.warn('branch capture not queued', { projectId: input.projectId, err: error.message })
    return { ok: false, code: 'DB_ERROR', message: 'The capture could not be queued. Try again in a minute.' }
  }
  return { ok: true, runId: localRunId, created: true }
}
