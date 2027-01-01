// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/fix-per-bug-db.ts
 * PURPOSE: The reads and writes of a combined Cursor fix with one agent run per bug (ADR 0111
 *          amendment 2026-12-30; the rules are in fix-per-bug.ts). fix-worker makes the branch and
 *          starts the first agent (startPerBug) and returns; agent-status-poll moves it on every
 *          tick (advancePerBug): it reads the current run, starts the next bug's agent on the same
 *          branch, and after the last one opens the one pull request and closes the fix through
 *          applyCloudAgentOutcome, like any cloud fix. So CI, the AI review and the release rules
 *          see one finished pull request and never a half-done one.
 *
 *          A bug whose run left no commit is taken out before the pull request opens: its attempt
 *          stands alone and ends with its own reason, so a merge never marks it fixed. When that
 *          bug is the lead, the pull request's attempt moves to the first bug that was fixed.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { applyCloudAgentOutcome, type CloudAgentOutcome } from './agent-adapters.ts'
import { withAiGeneratedLine } from './ai-disclosure.ts'
import { noAgentStart } from './ai-scan/no-agent.ts'
import { cursorKeyForRun, OPEN_ATTEMPT_STATUSES } from './cloud-agent-stop.ts'
import { FixStoppedError, startCloudWriter } from './cloud-writer-start.ts'
import { cancelCursorRun, CursorApiError } from './cursor-cloud.ts'
import { readReadOnlyRun, type ReadOnlyRun } from './cursor-readonly-agent.ts'
import {
  endStep,
  leftOutReason,
  parsePerBugState,
  PER_BUG_LATE_PUSH_MS,
  PER_BUG_START_CLAIM_MS,
  PER_BUG_START_RETRY_MS,
  PER_BUG_TIMEOUT_MS,
  perBugPullRequest,
  runEnd,
  splitSteps,
  stopSteps,
  type PerBugState,
  type PerBugStep,
} from './fix-per-bug.ts'
import { GithubApiError } from './github-api-error.ts'
import { ghFetch, openPullRequestForBranch } from './github-pr.ts'
import { githubJobScope } from './github-job-scope.ts'
import { installationIdForRepo, resolveProjectGithubToken } from './github.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { markRouterRunStarted } from './model-router-db.ts'
import { canonicalPrUrl } from './pr-substance.ts'
import { safetyCheck } from './safety-stops.ts'

const plog = log.child('fix-per-bug')
const PER_BUG_BATCH = 10

/** The branch every run of one combined fix works on. */
interface PerBugGithub {
  /** Its newest commit; null when the branch is gone. Throws when GitHub cannot say. */
  head(branch: string): Promise<string | null>
  /** How `head` relates to `base`, and how many files differ. */
  compare(base: string, head: string): Promise<{ status: string; files: number }>
  create(branch: string, sha: string): Promise<void>
  move(branch: string, sha: string, force: boolean): Promise<void>
  openPr(input: { base: string; branch: string; title: string; body: string; headSha: string }): Promise<{ url: string; number: number }>
}

function perBugGithub(token: string, owner: string, repo: string): PerBugGithub {
  const api = `https://api.github.com/repos/${owner}/${repo}`
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' }
  return {
    async head(branch) {
      try {
        const ref = (await ghFetch(`${api}/git/ref/heads/${branch}`, { headers })) as { object?: { sha?: string } }
        return ref.object?.sha ?? null
      } catch (err) {
        if (err instanceof GithubApiError && err.status === 404) return null
        throw err
      }
    },
    async compare(base, head) {
      const c = (await ghFetch(`${api}/compare/${base}...${head}`, { headers })) as { status?: string; files?: unknown[] }
      return { status: c.status ?? 'unknown', files: c.files?.length ?? 0 }
    },
    async create(branch, sha) {
      await ghFetch(`${api}/git/refs`, { method: 'POST', headers, body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }) })
    },
    async move(branch, sha, force) {
      await ghFetch(`${api}/git/refs/heads/${branch}`, { method: 'PATCH', headers, body: JSON.stringify({ sha, force }) })
    },
    async openPr({ base, branch, title, body, headSha }) {
      // Draft, as a cloud agent's own pull request is: Mushi's merge paths make it ready.
      return await openPullRequestForBranch({ token, owner, repo, base, branch, title, body, headSha, markReady: false })
    },
  }
}

async function githubFor(db: SupabaseClient, projectId: string, owner: string, repo: string): Promise<PerBugGithub | null> {
  const fullName = `${owner}/${repo}`
  const installationId = await installationIdForRepo(db, projectId, fullName)
  const token = await resolveProjectGithubToken(db, projectId, installationId, installationId ? { scope: githubJobScope('fix_worker', fullName) } : {})
  return token ? perBugGithub(token, owner, repo) : null
}

interface PerBugRow {
  id: string
  project_id: string
  report_id: string
  external_agent_ref?: unknown
}

interface PerBugDeps {
  now?: Date
  github?: (projectId: string, owner: string, repo: string) => Promise<PerBugGithub | null>
  readRun?: (apiKey: string, agentId: string, runId: string | null) => Promise<ReadOnlyRun>
  keyFor?: (projectId: string, ref: unknown) => Promise<string | null>
}

/** Write the next state over the one that was read. Null when another tick moved it first, or the fix ended. */
async function save(db: SupabaseClient, attemptId: string, read: PerBugState, next: PerBugState, extra: Record<string, unknown> = {}): Promise<PerBugState | null> {
  const state = { ...next, rev: read.rev + 1 }
  const { data, error } = await db
    .from('fix_attempts')
    .update({ fix_plan: state, ...extra })
    .eq('id', attemptId)
    .eq('fix_plan->>rev', String(read.rev))
    .in('status', OPEN_ATTEMPT_STATUSES)
    .select('id')
  if (error) plog.warn('per-bug state not saved (next tick)', { attemptId, err: errorForLog(error) })
  return !error && data?.length ? state : null
}

const text = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 400)

/** Start the current bug's agent. Throws when it cannot start. */
async function startStep(db: SupabaseClient, row: PerBugRow, state: PerBugState, now: Date): Promise<PerBugState | null> {
  const step = state.steps[state.at]!
  const n = state.at + 1
  const { result } = await startCloudWriter(db, {
    projectId: row.project_id,
    reportId: step.report_id,
    dispatchId: state.dispatch_id,
    attemptId: row.id,
    agent: 'cursor_cloud',
    repoUrl: `https://github.com/${state.owner}/${state.repo}`,
    baseRef: state.branch,
    branchName: state.branch,
    prompt: step.prompt ?? '',
    ...(state.model ? { model: state.model } : {}),
    name: `Mushi Mushi fix ${step.report_id.slice(0, 8)} (${n} of ${state.steps.length})`,
    autoCreatePR: false,
    // The same id on a second try finds the agent that already started.
    perBug: { seed: `${state.dispatch_id}:bug:${n}`, n, of: state.steps.length, summary: step.summary },
    ...(state.pinned_key_id ? { pinnedCursorKeyId: state.pinned_key_id } : {}),
    ...(state.chosen_key_id ? { chosenCursorKeyId: state.chosen_key_id } : {}),
  })
  // The first run only: the meter's window then spans every run of this fix, not just the last.
  if (state.write_decision_id && !state.steps.some((s) => s.agent_id)) {
    await markRouterRunStarted(db, state.write_decision_id, result.externalAgentId, (result.ref as { key_id?: string | null } | undefined)?.key_id ?? null).catch(() => null)
  }
  const at = now.toISOString()
  const ref = { ...(result.ref ?? {}), kind: 'cursor_cloud', external_agent_id: result.externalAgentId, external_run_id: result.externalRunId ?? null, status_url: result.statusUrl ?? null, branch_name: state.branch }
  const steps = state.steps.map((s, i) => (i === state.at ? { ...s, prompt: null, agent_id: result.externalAgentId, run_id: result.externalRunId ?? null, ref, started_at: at } : s))
  return await save(db, row.id, state, { ...state, steps, phase: 'running', phase_since: at, note: null })
}

/**
 * Make the branch and start the first bug's agent. Null when the branch cannot be made: the caller
 * then runs one agent over every bug, as before. Throws when Cursor refuses the first agent.
 */
export async function startPerBug(
  db: SupabaseClient,
  row: PerBugRow,
  input: Omit<PerBugState, 'status' | 'rev' | 'phase' | 'phase_since' | 'at' | 'head_sha' | 'pr_url' | 'note'>,
  deps: PerBugDeps = {},
): Promise<PerBugState | null> {
  const now = deps.now ?? new Date()
  let headSha: string | null = null
  try {
    const gh = await (deps.github ?? ((p, o, r) => githubFor(db, p, o, r)))(row.project_id, input.owner, input.repo)
    headSha = gh ? await gh.head(input.base_ref) : null
    if (!gh || !headSha) throw new Error(gh ? `${input.base_ref} was not found` : 'no GitHub token')
    await gh.create(input.branch, headSha)
  } catch (err) {
    plog.warn('no branch for one run per bug; one agent takes every bug', { attemptId: row.id, err: errorForLog(err) })
    return null
  }
  const first = input.steps.findIndex((s) => !s.outcome)
  const state: PerBugState = { ...input, status: 'per_bug', rev: 1, phase: 'starting', phase_since: now.toISOString(), at: Math.max(0, first), head_sha: headSha }
  const { error } = await db.from('fix_attempts').update({ fix_plan: state, branch_name: state.branch, started_at: now.toISOString() }).eq('id', row.id)
  if (error) {
    // Before the fix_plan column there is nowhere to keep the runs.
    plog.warn('per-bug state not stored; one agent takes every bug', { attemptId: row.id, err: errorForLog(error) })
    return null
  }
  return (await startStep(db, row, state, now)) ?? state
}

/** The current run ended, or null while it works or GitHub cannot be read. */
async function readStep(db: SupabaseClient, row: PerBugRow, state: PerBugState, gh: PerBugGithub, now: Date, deps: PerBugDeps): Promise<PerBugState | null> {
  const step = state.steps[state.at]!
  const nowIso = now.toISOString()
  const apiKey = await (deps.keyFor ?? ((p, ref) => cursorKeyForRun(db, p, ref)))(row.project_id, step.ref).catch(() => null)
  let run: ReadOnlyRun | null = null
  if (apiKey && step.agent_id) {
    try {
      run = await (deps.readRun ?? readReadOnlyRun)(apiKey, step.agent_id, step.run_id ?? null)
    } catch (err) {
      plog.warn('per-bug run not read (next tick, or the time limit)', { attemptId: row.id, err: errorForLog(err) })
    }
  }
  const ended = runEnd(step, run, now)
  if (!ended) return null
  const runId = run?.runId ?? step.run_id ?? null
  if (ended === 'timed_out' && apiKey && step.agent_id && runId) await cancelCursorRun({ apiKey }, step.agent_id, runId).catch(() => null)

  let head = await gh.head(state.branch)
  if (!head) return stopSteps(endStep(state, { outcome: 'failed', why: 'The shared branch was deleted while its agent worked.', result: run?.result }, state.head_sha, nowIso), 'the shared branch is gone.', nowIso)
  // The platform gave the run a branch of its own: it started from ours, so take its commits over.
  if (head === state.head_sha && run?.branch && run.branch !== state.branch) {
    const own = await gh.head(run.branch)
    if (own && own !== head && (await gh.compare(head, own)).status === 'ahead') {
      await gh.move(state.branch, own, false)
      head = own
    }
  }
  if (head === state.head_sha) {
    // Its push may still be on the way, and the next agent's commits must not be mixed with it:
    // note when the run ended, and decide on a later tick.
    if (!step.ended_at) {
      await save(db, row.id, state, { ...state, steps: state.steps.map((s) => (s === step ? { ...s, ended_at: nowIso } : s)) })
      return null
    }
    if (now.getTime() - Date.parse(step.ended_at) < PER_BUG_LATE_PUSH_MS) return null
    if (ended === 'completed') return endStep(state, { outcome: 'no_change', why: null, result: run?.result }, head, nowIso)
    const late = Date.parse(step.ended_at) - Date.parse(step.started_at ?? step.ended_at) >= PER_BUG_TIMEOUT_MS
    return endStep(state, { outcome: 'failed', why: late ? `Its agent did not finish in ${PER_BUG_TIMEOUT_MS / 60_000} minutes.` : `Its agent run ended ${run?.raw ?? 'without an answer'}.`, result: run?.result }, head, nowIso)
  }
  const moved = await gh.compare(state.head_sha, head)
  if (moved.status !== 'ahead') {
    await gh.move(state.branch, state.head_sha, true)
    return endStep(state, { outcome: 'failed', why: 'Its agent rewrote the shared branch, so its change was taken back.', result: run?.result }, state.head_sha, nowIso)
  }
  if (moved.files === 0) return endStep(state, { outcome: 'no_change', why: null, result: run?.result }, head, nowIso)
  return endStep(state, { outcome: 'pushed', why: ended === 'completed' ? null : 'its agent stopped before it said it was done, so this change may be unfinished.', result: run?.result }, head, nowIso)
}

/** The other bugs' attempts, and the reports among them that were closed meanwhile (stopWorkOnClose cancels the attempt). */
async function readChildren(db: SupabaseClient, leadId: string): Promise<{ childOf: Map<string, string>; closed: Set<string> }> {
  const { data, error } = await db.from('fix_attempts').select('id, report_id, status').eq('combined_into', leadId)
  if (error) throw new Error(`the other bugs' attempts could not be read: ${error.message}`)
  const kids = (data ?? []) as Array<{ id: string; report_id: string; status: string }>
  return {
    childOf: new Map(kids.filter((k) => k.status !== 'cancelled').map((k) => [k.report_id, k.id])),
    closed: new Set(kids.filter((k) => k.status === 'cancelled').map((k) => k.report_id)),
  }
}

/** How a bug outside the pull request ended, for its own attempt. */
function aloneOutcome(step: PerBugStep): CloudAgentOutcome {
  return step.outcome === 'no_change' ? { kind: 'completed_no_pr', summary: step.result ?? null } : { kind: 'failed', error: leftOutReason(step) }
}

/** Every run is over: take out the bugs that were not fixed, open the pull request, close the fix. */
async function closeFix(db: SupabaseClient, row: PerBugRow, state: PerBugState, gh: PerBugGithub, now: Date): Promise<'pr_opened' | 'no_pr' | 'lost'> {
  const { childOf, closed } = await readChildren(db, row.id)
  const split = splitSteps(state, row.report_id, closed)

  /** One bug's own attempt: it ends with its own reason, and no merge of the pull request reaches it. */
  const alone = async (attemptId: string, step: PerBugStep) => {
    const { error: err } = await db
      .from('fix_attempts')
      // No branch: the indexer looks up a new pull request's owner by branch, and this is not it.
      .update({ combined_into: null, branch: null, branch_name: null, report_id: step.report_id, cursor_agent_id: step.agent_id ?? null, cursor_run_id: step.run_id ?? null, external_agent_ref: step.ref ?? null })
      .eq('id', attemptId)
    if (err) throw new Error(`a bug that was not fixed could not be taken out: ${err.message}`)
    await applyCloudAgentOutcome(db, { attemptId, projectId: row.project_id, reportId: step.report_id, agent: 'cursor_cloud' }, aloneOutcome(step))
  }

  let leadReport = row.report_id
  for (const step of split.leftOut) {
    const child = childOf.get(step.report_id)
    if (child) await alone(child, step)
    else if (step.report_id === row.report_id && split.owner) {
      // The lead was not fixed: it takes the attempt of the first bug that was, and that bug takes the pull request's.
      const other = childOf.get(split.owner)
      if (other) await alone(other, step)
      const { error: err } = await db.from('fix_attempts').update({ report_id: split.owner }).eq('id', row.id)
      if (err) throw new Error(`the pull request's owner could not be changed: ${err.message}`)
      leadReport = split.owner
    }
  }
  const target = { attemptId: row.id, projectId: row.project_id, reportId: leadReport, agent: 'cursor_cloud' }
  const done: PerBugState = { ...state, status: 'per_bug_done', note: null }

  if (!split.owner) {
    if (!(await save(db, row.id, state, done))) return 'lost'
    await applyCloudAgentOutcome(db, target, aloneOutcome(state.steps.find((s) => s.report_id === leadReport) ?? state.steps[0]!))
    return 'no_pr'
  }
  const pr = perBugPullRequest(state, split)
  const opened = await gh.openPr({ base: state.base_ref, branch: state.branch, title: pr.title, body: withAiGeneratedLine(pr.body), headSha: state.head_sha })
  // With the address on the row, a tick that stops here is finished by the poller's normal scan.
  if (!(await save(db, row.id, state, { ...done, pr_url: opened.url }, { pr_url: canonicalPrUrl(opened.url), pr_number: opened.number, pr_state: 'open' }))) return 'lost'
  await applyCloudAgentOutcome(db, target, { kind: 'pr_opened', prUrl: opened.url, branch: state.branch, summary: pr.summary, agentFinished: true })
  plog.info('per-bug.pr_opened', { attemptId: row.id, prUrl: opened.url, fixed: split.fixed.length, leftOut: split.leftOut.length, at: now.toISOString() })
  return 'pr_opened'
}

/** Cursor or the network, not a refusal: worth another try. */
const passing = (err: unknown) => (err instanceof CursorApiError ? err.status >= 500 || err.status === 429 : err instanceof TypeError || (err as { name?: string } | null)?.name === 'TimeoutError')

type Moved = 'waiting' | 'started' | 'pr_opened' | 'no_pr' | 'lost'

async function advanceOne(db: SupabaseClient, row: PerBugRow, read: PerBugState, deps: PerBugDeps): Promise<Moved> {
  const now = deps.now ?? new Date()
  let state = read
  /** This tick moved it to its phase, so nobody else is starting the agent. */
  let mine = false
  const go = async (next: PerBugState) => {
    const saved = await save(db, row.id, state, next)
    if (saved) state = saved
    mine = !!saved
    return !!saved
  }
  const gh = await (deps.github ?? ((p, o, r) => githubFor(db, p, o, r)))(row.project_id, state.owner, state.repo)
  if (!gh) throw new Error('no GitHub token')

  if (state.phase === 'running') {
    const next = await readStep(db, row, state, gh, now, deps)
    if (!next) return 'waiting'
    if (!(await go(next))) return 'lost'
  }
  if (state.phase === 'starting') {
    const age = now.getTime() - Date.parse(state.phase_since)
    if (!mine && age < PER_BUG_START_CLAIM_MS) return 'waiting'
    // Nobody pays for an agent on a bug that was closed since the fix began.
    const { closed } = await readChildren(db, row.id)
    while (state.phase === 'starting' && closed.has(state.steps[state.at]!.report_id)) {
      if (!(await go(endStep(state, { outcome: 'not_started', why: 'It was closed before its agent started.', result: null }, state.head_sha, now.toISOString())))) return 'lost'
    }
  }
  if (state.phase === 'starting') {
    const age = now.getTime() - Date.parse(state.phase_since)
    // Minutes passed since the last agent: the app's safety stops (ADR 0121) are asked again.
    const safety = await safetyCheck(db, row.project_id, 'fix', { tryAgain: true })
    const refused = safety.allowed ? (await noAgentStart(db, row.project_id))?.reason : safety.reason
    let why = refused ?? null
    if (!why) {
      try {
        return (await startStep(db, row, state, now)) ? 'started' : 'lost'
      } catch (err) {
        if (err instanceof FixStoppedError) return 'lost'
        if (passing(err) && age < PER_BUG_START_RETRY_MS) {
          plog.warn("the next bug's agent did not start (next tick)", { attemptId: row.id, err: errorForLog(err) })
          return 'waiting'
        }
        why = text(err)
      }
    }
    if (!(await go(stopSteps(state, why, now.toISOString())))) return 'lost'
  }
  return await closeFix(db, row, state, gh, now)
}

/**
 * fix_attempts_stuck_reaper fails a running attempt after 30 minutes when it has no dispatch job of
 * its own, and the other bugs' attempts have none (the job is the lead's). The runs one after
 * another take longer, so each tick says they are still at work.
 */
async function keepChildrenAlive(db: SupabaseClient, leadId: string, now: Date): Promise<void> {
  const { error } = await db
    .from('fix_attempts')
    .update({ status: 'running', started_at: now.toISOString(), completed_at: null, error: null })
    .eq('combined_into', leadId)
    .neq('status', 'cancelled')
  if (error) plog.warn("the other bugs' attempts not kept open", { leadId, err: errorForLog(error) })
}

export interface PerBugSummary {
  scanned: number
  waiting: number
  started: number
  prOpened: number
  noPr: number
  errors: number
}

/** One tick of every combined fix that runs one agent per bug (agent-status-poll). */
export async function advancePerBug(db: SupabaseClient, deps: PerBugDeps = {}): Promise<PerBugSummary> {
  const summary: PerBugSummary = { scanned: 0, waiting: 0, started: 0, prOpened: 0, noPr: 0, errors: 0 }
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, fix_plan')
    .eq('agent', 'cursor_cloud')
    .is('combined_into', null)
    .in('status', ['running', 'queued'])
    .eq('fix_plan->>status', 'per_bug')
    .order('updated_at', { ascending: true })
    .limit(PER_BUG_BATCH)
  if (error) {
    plog.warn('per-bug scan failed (next tick)', { err: errorForLog(error) })
    return summary
  }
  for (const row of (data ?? []) as Array<PerBugRow & { fix_plan: unknown }>) {
    summary.scanned++
    const state = parsePerBugState(row.fix_plan)
    if (!state) {
      summary.errors++
      plog.error('per-bug state unreadable', { attemptId: row.id })
      continue
    }
    try {
      const moved = await advanceOne(db, row, state, deps)
      if (moved === 'started') summary.started++
      else if (moved === 'pr_opened') summary.prOpened++
      else if (moved === 'no_pr') summary.noPr++
      else if (moved === 'waiting') summary.waiting++
      if (moved === 'started' || moved === 'waiting') await keepChildrenAlive(db, row.id, deps.now ?? new Date())
    } catch (err) {
      // GitHub or the database did not answer: the state is as it was, and the next tick goes on.
      summary.errors++
      plog.warn('per-bug fix not advanced (next tick)', { attemptId: row.id, err: errorForLog(err) })
      await keepChildrenAlive(db, row.id, deps.now ?? new Date())
    }
  }
  if (summary.scanned) plog.info('per-bug.advanced', { ...summary })
  return summary
}
