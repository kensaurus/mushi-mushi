/**
 * "Ask for changes" on a fix's open pull request (MB-007), the Cursor side.
 * Each review-followup tick takes the active fix_change_requests rows:
 *
 *   - an ask past its age limit, whoever works on it, goes to the person, so
 *     a crashed worker never leaves one active;
 *   - a queued Cursor ask starts a NEW agent on the pull request's own branch
 *     (`prUrl`, `workOnCurrentBranch`), with the person's words and the AI
 *     review's findings;
 *   - a finished run that pushed is done and reviewed again. A run that
 *     failed with no message is queued once more on the fallback model
 *     (person-changes.ts afterRun). Anything else goes to the person.
 *
 * The account that pays is the one on the row, for the retry too. When it
 * cannot be used the person decides; another account is never used instead.
 * Nothing here closes or merges a pull request.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from '../_shared/logger.ts'
import { sanitizeForLLM } from '../_shared/sanitize.ts'
import { CursorApiError, deterministicCursorAgentId, type CursorRun } from '../_shared/cursor-cloud.ts'
import { markCursorKeyExhausted } from '../_shared/agent-adapters.ts'
import { isCursorKeyLimitError } from '../_shared/spend-down.ts'
import { asksTableMissing } from '../_shared/person-changes-db.ts'
import { afterRun, buildPersonChangesPrompt, fallbackModelFor } from '../_shared/person-changes.ts'
import { askIsActive } from '../_shared/person-changes-status.ts'
import { clipAtBoundary } from '../_shared/clip-text.ts'
import {
  FOLLOWUP_CLAIM_STALE_MS,
  FOLLOWUP_REASONS,
  FOLLOWUP_RUN_TIMEOUT_MS,
  followupAgentInput,
  repoUrlFromPrUrl,
  screenFindings,
  validateCursorModel,
  type FollowupFinding,
  type LivePr,
  type PrFilesForScreen,
} from '../_shared/review-followup.ts'
import { parsePullRequestUrl } from '../_shared/pr-substance.ts'
import { branchBusy } from '../_shared/work-asks.ts'
import { cursorModelsCached, loadFollowupSettings, orgFollowupsToday, type FollowupKey } from '../_shared/review-followup-db.ts'
import { legacyKeyFingerprint } from '../_shared/cursor-payer.ts'
import type { FollowupDeps } from './index.ts'

const log = rootLog.child('person-changes')
const BATCH = 20
const COLUMNS =
  'id, project_id, fix_attempt_id, report_id, report_count, pr_url, body, runner, status, head_sha_before, model, failed_model, retried, cursor_agent_id, cursor_run_id, key_id, key_kind, source, legacy_key_sha256, dispatched_at, created_at, updated_at, finished_at'

export interface AskRow {
  id: string
  project_id: string
  /** Null once the fix went with its deleted report; the row only holds the pull request then. */
  fix_attempt_id: string | null
  report_id: string | null
  report_count: number
  pr_url: string
  /** Null once erased with a linked report. */
  body: string | null
  runner: 'cursor_cloud' | 'worker' | 'builtin'
  status: 'queued' | 'dispatched' | 'running'
  head_sha_before: string
  model: string | null
  retried: boolean
  cursor_agent_id: string | null
  /** The Cursor run; for the built-in fixer, its fix_dispatch_jobs id. */
  cursor_run_id: string | null
  /** The account that pays. `key_kind` null: nobody chose one yet, so Mushi picks. */
  key_id: string | null
  key_kind: 'pool' | 'legacy' | null
  /** console or github_comment. A comment-started legacy ask keeps the original key fingerprint. */
  source?: 'console' | 'github_comment' | null
  legacy_key_sha256?: string | null
  dispatched_at: string | null
  created_at: string
  updated_at: string
  /** On a queued retry: when the first run was judged failed. Written once, cleared when the retry starts. */
  finished_at: string | null
  failed_model: string | null
}

type Attempt = { id: string; project_id: string; branch_name: string | null; branch?: string | null; pr_url: string | null }
type ProjectContext = { organizationId: string | null; settings: Record<string, unknown> | null; error: string | null }

/** The review-followup worker's own reads, handed in so both loops share one definition. */
export interface AskHelpers<A extends Attempt = Attempt> {
  deps: Required<FollowupDeps>
  readAttempt: (db: SupabaseClient, id: string) => Promise<A | null>
  livePr: (db: SupabaseClient, attempt: A) => Promise<LivePr | null>
  changedFiles: (db: SupabaseClient, attempt: A) => Promise<PrFilesForScreen | null>
  projectContext: (db: SupabaseClient, projectId: string) => Promise<ProjectContext>
  asFindings: (raw: unknown) => FollowupFinding[]
}

export type AskOutcome = 'dispatched' | 'waiting' | 'running' | 'pushed' | 'retry' | 'needs_person' | 'not_claimed'

/** Cursor can report a failure and push anyway (#1415: two minutes later), so a retry waits this long. */
const LATE_PUSH_MS = 5 * 60_000
const ERASED = 'what you asked for was erased with a deleted report. Ask again.'
const text = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300)
const model = (spec: string | null) => (spec ? spec.split('?')[0] : 'its default model')

async function stepAsk<A extends Attempt>(db: SupabaseClient, row: AskRow, h: AskHelpers<A>): Promise<AskOutcome> {
  const d = h.deps
  const now = d.now()
  const nowIso = now.toISOString()
  const runId = d.newRunId()
  // A retry's wait starts here. updated_at, which every tick writes, is only for a row from before finished_at was set.
  const failedAt = row.finished_at ?? row.updated_at
  const { data: claimed, error: claimErr } = await db
    .from('fix_change_requests')
    .update({ run_id: runId, claimed_at: nowIso, updated_at: nowIso })
    .eq('id', row.id)
    .eq('status', row.status)
    .or(`claimed_at.is.null,claimed_at.lt.${new Date(now.getTime() - FOLLOWUP_CLAIM_STALE_MS).toISOString()}`)
    .select('id')
  if (claimErr || !claimed?.length) return 'not_claimed'

  /** A write of this tick, guarded on its claim; it releases the claim. */
  const save = async (patch: Record<string, unknown>): Promise<boolean> => {
    const { data, error } = await db
      .from('fix_change_requests')
      .update({ ...patch, run_id: null, claimed_at: null, updated_at: nowIso })
      .eq('id', row.id)
      .eq('run_id', runId)
      .select('id')
    if (error) log.warn('ask not saved', { askId: row.id, err: error.message })
    return !error && !!data?.length
  }
  const event = async (status: 'ok' | 'fail' | 'pending', label: string, detail: string, step: string) => {
    if (!row.fix_attempt_id) return
    const { error } = await db.from('fix_events').insert({
      fix_attempt_id: row.fix_attempt_id, project_id: row.project_id, kind: 'followup', status, label,
      detail: clipAtBoundary(detail, 500), at: nowIso, dedupe_key: `ask-${step}:${row.id}`, payload: { askId: row.id },
    })
    if (error && error.code !== '23505') log.warn('ask event not saved', { askId: row.id, err: error.message })
  }
  const wait = async (reason: string): Promise<AskOutcome> => {
    await save({ reason: reason.slice(0, 1000) })
    return 'waiting'
  }
  const needsPerson = async (why: string, extra: Record<string, unknown> = {}): Promise<AskOutcome> => {
    const reason = `${why} The pull request is still open.`
    if (!(await save({ status: 'needs_person', reason: reason.slice(0, 1000), finished_at: nowIso, ...extra }))) return 'not_claimed'
    await event('fail', 'Changes not made: needs you', reason, 'needs-person')
    return 'needs_person'
  }

  const ctx = await h.projectContext(db, row.project_id)
  /** True when no agent can push any more: none was started, or Cursor accepted the cancel. */
  const cancelRun = async (): Promise<boolean> => {
    if (!row.cursor_agent_id) return true
    if (!row.cursor_run_id || !ctx.organizationId) return false
    try {
      const key = await d.keyForRun(db, row as never, ctx.organizationId)
      if (!key.ok) return false
      await d.cancelRun(key.apiKey, row.cursor_agent_id, row.cursor_run_id)
      return true
    } catch (err) {
      log.warn('ask run not cancelled', { askId: row.id, err: text(err) })
      return false
    }
  }
  if (!askIsActive(row, now)) {
    await cancelRun()
    return needsPerson('The changes were not finished in time.')
  }
  const fixId = row.fix_attempt_id
  if (!fixId) {
    // Its report and fix were deleted. Stop the agent; the row holds the pull request until it has stopped.
    if (row.runner !== 'cursor_cloud' || !(await cancelRun())) return wait('The fix was deleted; waiting for its agent to stop.')
    return (await save({ status: 'needs_person', reason: 'The fix was deleted.', finished_at: nowIso })) ? 'needs_person' : 'not_claimed'
  }
  // A worker lane takes its own ask from its queue.
  if (row.runner === 'worker') return (await save({})) ? 'running' : 'not_claimed'
  if (row.runner === 'builtin' && row.status !== 'queued') {
    // fix-worker ends the ask itself when it pushes; a job that ended any other way goes to the person.
    const { data: job, error: jobErr } = await db.from('fix_dispatch_jobs').select('status, error').eq('id', row.cursor_run_id ?? '').maybeSingle()
    const j = job as { status: string; error: string | null } | null
    if (jobErr || j?.status === 'queued' || j?.status === 'running') return (await save({})) ? 'running' : 'not_claimed'
    if (j?.status === 'completed') return (await save({ status: 'completed', reason: null, finished_at: nowIso })) ? 'pushed' : 'not_claimed'
    return needsPerson(`Mushi Mushi's fixer did not make the changes: ${j?.error ?? 'its job is gone.'}`)
  }
  if (ctx.error || !ctx.organizationId) return wait('The app could not be read.')
  const organizationId = ctx.organizationId
  const attempt = await h.readAttempt(db, fixId)
  if (!attempt) return wait('The fix could not be read.')

  // ── A run is out: how did it end? ──────────────────────────────────────────
  if (row.status !== 'queued') {
    const key = await d.keyForRun(db, row as never, organizationId)
    if (!key.ok) return needsPerson(`Mushi Mushi can no longer watch the agent: ${FOLLOWUP_REASONS[key.reason]}`)
    let run: CursorRun | null = null
    let cursorRunId = row.cursor_run_id
    try {
      cursorRunId ??= (await d.getAgent(key.apiKey, row.cursor_agent_id!)).latestRunId ?? null
      if (cursorRunId) run = await d.getRun(key.apiKey, row.cursor_agent_id!, cursorRunId)
    } catch (err) {
      log.warn('ask run not read', { askId: row.id, err: text(err) })
    }
    const status = run?.status ? String(run.status).toUpperCase() : null
    const ended = status === 'FINISHED' || status === 'ERROR' || status === 'CANCELLED' || status === 'EXPIRED'
    const timedOut = now.getTime() - Date.parse(row.dispatched_at ?? row.created_at) >= FOLLOWUP_RUN_TIMEOUT_MS
    if (!ended && !timedOut) {
      await save({ ...(status === 'RUNNING' ? { status: 'running' } : {}), cursor_run_id: cursorRunId })
      return 'running'
    }
    if (!ended) await cancelRun()
    // The head decides whether it pushed: read again next tick rather than guess.
    const live = await h.livePr(db, attempt)
    if (!live?.headSha) return wait('The agent ended. GitHub could not be read to see whether it pushed.')
    const head = live.headSha
    const { next, ...rest } = await decideNext(head)
    if (next === 'done') {
      const pr = parsePullRequestUrl(row.pr_url)
      const token = pr ? await d.resolveGithubToken(db, attempt as never).catch(() => null) : null
      const also = row.retried ? failedRunToo(pr && token ? await d.countCommits(token, { owner: pr.owner, repo: pr.repo }, row.head_sha_before, head).catch(() => null) : null) : null
      if (!(await save({ status: 'completed', head_sha_after: head, reason: also, finished_at: nowIso }))) return 'not_claimed'
      await event('ok', 'Changes pushed', `${also ? `${head.slice(0, 7)} is on the pull request. ${also}` : `${model(row.model)} pushed ${head.slice(0, 7)} to the pull request;`} AI reviews it again.`, 'pushed')
      // Says which model ran on the pull request itself. The repository may be public: never the person's words.
      try {
        if (pr && token) await d.commentPr(token, { owner: pr.owner, repo: pr.repo }, pr.number, also ? `${head.slice(0, 7)} has changes a person asked for in the Mushi Mushi console. ${also}` : `Cursor (${model(row.model)}) pushed ${head.slice(0, 7)} with the changes a person asked for in the Mushi Mushi console.`)
      } catch (err) {
        log.warn('ask comment not posted', { askId: row.id, err: text(err) })
      }
      // A person asked for these changes: past the automatic round cap, and on the head just pushed (P2-14).
      const res = await d.enqueueReview(db, { fixAttemptId: fixId, projectId: row.project_id, reportId: row.report_id, prUrl: row.pr_url }, { force: true, now, person: true, headSha: head })
      if (!res.queued) log.warn('re-review not queued after an ask', { askId: row.id, err: res.error ?? null })
      return 'pushed'
    }
    if (next === 'retry') {
      const saved = await save({
        status: 'queued', retried: true, failed_model: row.model, model: rest.model, head_sha_before: head,
        cursor_agent_id: null, cursor_run_id: null, cursor_agent_url: null, dispatched_at: null, finished_at: nowIso,
        reason: `${model(row.model)} failed with no message. Trying ${model(rest.model!)}.`,
      })
      if (!saved) return 'not_claimed'
      await event('pending', 'Trying another model', `${model(row.model)} failed with no message, so ${model(rest.model!)} tries next.`, 'retry')
      return 'retry'
    }
    return needsPerson(rest.why!, { head_sha_after: head })

    /** After a retry: the failed run may have pushed as well. Both runs push as Cursor, so nothing can prove which. */
    function failedRunToo(commits: number | null): string | null {
      const first = model(row.failed_model)
      if (status !== 'FINISHED') return `${model(row.model)} failed too, so this commit may be from ${first}, which failed first. Check what it changes.`
      if (commits === null) return `Mushi Mushi could not count the new commits. One may be from ${first}, which failed first.`
      return commits > 1 ? `The branch got ${commits} new commits. One may be from ${first}, which failed first: check that they fit together.` : null
    }

    async function decideNext(headNow: string): Promise<{ next: 'done' | 'retry' | 'needs_person'; model?: string; why?: string }> {
      const result = typeof run?.result === 'string' ? sanitizeForLLM(run.result).text : null
      const ends = (fallback: string | null) =>
        afterRun({ runStatus: ended ? status : 'TIMED_OUT', pushed: headNow !== row.head_sha_before, result, model: row.model, fallback, retried: row.retried })
      if (!row.body && ends('any-other-model').next === 'retry') return { next: 'needs_person', why: `${model(row.model)} failed with no message, and ${ERASED}` }
      // The fallback is read only when it can matter; unreadable (before the migration) is none.
      if (ends('any-other-model').next !== 'retry') return ends(null)
      const { data: own } = await db.from('project_settings').select('cursor_fallback_model').eq('project_id', row.project_id).maybeSingle()
      const team = await loadFollowupSettings(db, organizationId).catch(() => null)
      const decided = ends(fallbackModelFor({ app: (own as { cursor_fallback_model?: string | null } | null)?.cursor_fallback_model ?? null, teamEscalation: team?.escalationModel ?? null }))
      if (decided.next !== 'retry') return decided
      // Mushi starts the retry on its own, so the automatic caps apply to it.
      const s = ctx.settings ?? {}
      try {
        const { data: apps, error } = await db.from('projects').select('id').eq('organization_id', organizationId)
        if (error || !team) throw new Error('limits unreadable')
        const used = await orgFollowupsToday(db, ((apps ?? []) as Array<{ id: string }>).map((p) => p.id), now)
        const budget = await d.checkBudget(db, row.project_id, {
          autofix_max_spend_usd: (s.autofix_max_spend_usd as number | null) ?? null,
          autofix_max_dispatches_per_day: (s.autofix_max_dispatches_per_day as number | null) ?? null,
          autofix_approval_cost_threshold_usd: (s.autofix_approval_cost_threshold_usd as number | null) ?? null,
        })
        if (used < team.dailyLimit && budget.allowed) return decided
        return { next: 'needs_person', why: `${model(row.model)} failed with no message, and today's limit for automatic runs is used up.` }
      } catch {
        return { next: 'needs_person', why: `${model(row.model)} failed with no message, and Mushi Mushi could not check the limits for another try.` }
      }
    }
  }

  // ── Start the agent ────────────────────────────────────────────────────────
  const words = row.body
  if (!words) return needsPerson(`The changes were not started: ${ERASED}`)
  const live = await h.livePr(db, attempt)
  if (!live?.headSha) return wait('GitHub could not be read.')
  if (!live.open) return needsClosed()
  if (!live.headRepoId || live.headRepoId !== live.baseRepoId || !live.headRef || ![attempt.branch_name, attempt.branch].includes(live.headRef)) {
    return needsPerson("The pull request is not on the fix's own branch any more, so Mushi Mushi does not push to it.")
  }
  if (row.retried && live.headSha !== row.head_sha_before) {
    // The failed agent may have pushed after all: a second one would redo or undo its work. The ask
    // ended when that run failed, so the console reads this commit as pushed after it.
    const done = await needsPerson(`A commit arrived after ${model(row.failed_model)} failed, so no other model was tried. Check whether it has your changes.`, { finished_at: failedAt })
    if (done === 'needs_person') {
      const res = await d.enqueueReview(db, { fixAttemptId: fixId, projectId: row.project_id, reportId: row.report_id, prUrl: row.pr_url }, { force: true, now, person: true, headSha: live.headSha })
      if (!res.queued) log.warn('late push not queued for review', { askId: row.id, err: res.error ?? null })
    }
    return done
  }
  if (row.retried && now.getTime() - Date.parse(failedAt) < LATE_PUSH_MS) return wait(`${model(row.failed_model)} failed. Waiting a few minutes in case it still pushes, then trying ${model(row.model)}.`)
  if (await branchBusy(db, row.id, fixId, now)) return wait('An agent is already working on this pull request.')
  const safety = await d.safety(db, row.project_id)
  if (!safety.allowed) return wait(safety.reason)

  if (row.runner === 'builtin') {
    // Its push moves the pull request to a new fix record, which would cut a combined fix from its other reports.
    if (row.report_count > 1 || !row.report_id) return needsPerson("Mushi Mushi's fixer cannot continue a pull request that fixes several reports. Ask again with Cursor or your worker, or start over.")
    const { data: job, error: jobErr } = await db
      .from('fix_dispatch_jobs')
      .insert({ project_id: row.project_id, report_id: row.report_id, status: 'queued', dispatch_metadata: { trigger: 'manual', source: 'ask_for_changes', ask_id: row.id, agent_override: 'claude_code' } })
      .select('id')
      .single()
    if (jobErr || !job) return wait(`The fix could not be queued: ${text(jobErr)}`)
    const jobId = (job as { id: string }).id
    if (!(await save({ status: 'dispatched', cursor_run_id: jobId, head_sha_before: live.headSha, dispatched_at: nowIso, reason: null }))) return 'not_claimed'
    await event('pending', 'Making the changes you asked for', "Mushi Mushi's fixer is working on the pull request's own branch.", 'dispatched')
    await d.invokeFixWorker(jobId)
    return 'dispatched'
  }

  // The account on the row, and only that one. A chosen account that was deleted leaves key_kind without key_id.
  const key: FollowupKey = row.key_kind && !row.key_id
    ? await d.keyForRun(db, row as never, organizationId)
    : await d.resolveKey(db, { projectId: row.project_id, organizationId, keyId: row.key_id })
  if (!key.ok) return needsPerson(`The Cursor account for this cannot be used: ${FOLLOWUP_REASONS[key.reason]}`)
  if (row.source === 'github_comment' && row.key_kind === 'legacy') {
    const stored = typeof row.legacy_key_sha256 === 'string' ? row.legacy_key_sha256 : ''
    const current = key.apiKey ? await legacyKeyFingerprint(key.apiKey) : ''
    if (!/^[0-9a-f]{64}$/.test(stored) || current !== stored) {
      return needsPerson('The Cursor account that paid for this fix is no longer the one connected.')
    }
  }
  const spec = row.model ?? ((ctx.settings?.cursor_default_model as string | null | undefined)?.trim() || null)
  if (!spec) return needsPerson('No Cursor model is set for this app. Choose one in Integrations.')
  let checked: ReturnType<typeof validateCursorModel>
  try {
    checked = validateCursorModel(spec, await cursorModelsCached(key.cacheKey, key.apiKey, now, d.listModels))
  } catch (err) {
    return wait(`Cursor's model list could not be read: ${text(err)}`)
  }
  if (!checked.ok) return needsPerson(`The model cannot run on this account: ${checked.detail ?? spec}`)

  const repoUrl = repoUrlFromPrUrl(row.pr_url)
  if (!repoUrl) return needsPerson('The pull request address could not be read.')
  const [{ data: report }, { data: review }, files] = await Promise.all([
    row.report_id ? db.from('reports').select('summary, component, stage2_analysis').eq('id', row.report_id).maybeSingle() : Promise.resolve({ data: null }),
    db.from('fix_reviews').select('findings').eq('fix_attempt_id', fixId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    h.changedFiles(db, attempt),
  ])
  const r = report as { summary?: string | null; component?: string | null; stage2_analysis?: { rootCause?: unknown } | null } | null
  const prompt = buildPersonChangesPrompt({
    prUrl: row.pr_url,
    branch: live.headRef ?? null,
    headSha: live.headSha,
    text: words,
    report: { summary: r?.summary ?? null, component: r?.component ?? null, rootCause: typeof r?.stage2_analysis?.rootCause === 'string' ? r.stage2_analysis.rootCause : null, suggestedFix: null },
    // Model output about agent-written code: the same screen as a review follow-up, and none when the files are unreadable.
    findings: files ? screenFindings(h.asFindings((review as { findings?: unknown } | null)?.findings), files, { ciInfra: false }).kept : [],
    scrub: (t) => sanitizeForLLM(t).text,
  })
  const agentId = await deterministicCursorAgentId(`person-changes:${row.id}:${row.retried ? 2 : 1}`)
  let created: { runId: string | null; url: string | null }
  try {
    const res = await d.createAgent(key.apiKey, followupAgentInput({ prompt, repoUrl, prUrl: row.pr_url, agentId, model: checked.model, reportId: row.report_id }))
    created = { runId: res.run.id, url: res.agent.url ?? null }
  } catch (err) {
    if (!(err instanceof CursorApiError)) return wait(`Cursor could not be reached: ${text(err)}`)
    if (err.status === 409 && err.code === 'agent_id_conflict') {
      // A lost response or a retried tick: the agent exists, adopt it.
      try {
        const existing = await d.getAgent(key.apiKey, agentId)
        created = { runId: existing.latestRunId ?? null, url: existing.url ?? null }
      } catch (readErr) {
        return wait(`Cursor could not be read: ${text(readErr)}`)
      }
    } else if (isCursorKeyLimitError(err.message)) {
      if (key.keyId) await markCursorKeyExhausted(db, key.keyId, err.message)
      return needsPerson('The Cursor account for this is out of credit. Ask again with another account.')
    } else if (err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 409) {
      return needsPerson(`Cursor refused the run: ${text(err)}`)
    } else return wait(`Cursor is busy: ${text(err)}`)
  }
  const saved = await save({
    status: 'dispatched', cursor_agent_id: agentId, cursor_run_id: created.runId, cursor_agent_url: created.url,
    key_id: key.keyId, key_kind: key.source, model: checked.model, head_sha_before: live.headSha, dispatched_at: nowIso, finished_at: null, reason: null,
  })
  if (!saved) return 'not_claimed'
  await event('pending', 'Making the changes you asked for', `${model(checked.model)} on Cursor is working on the pull request's own branch.`, row.retried ? 'dispatched-2' : 'dispatched')
  return 'dispatched'

  async function needsClosed(): Promise<AskOutcome> {
    const why = 'The pull request was closed or merged before the changes were made.'
    if (!(await save({ status: 'needs_person', reason: why, finished_at: nowIso }))) return 'not_claimed'
    await event('fail', 'Changes not made', why, 'needs-person')
    return 'needs_person'
  }
}

/** One tick over the active asks. A server without the table has none. */
export async function runPersonChanges<A extends Attempt>(db: SupabaseClient, h: AskHelpers<A>): Promise<Array<{ askId: string; outcome: AskOutcome }>> {
  const { data, error } = await db
    .from('fix_change_requests')
    .select(COLUMNS)
    .in('status', ['queued', 'dispatched', 'running'])
    .order('updated_at', { ascending: true })
    .limit(BATCH)
  if (error) {
    if (!asksTableMissing(error)) log.warn('asks not read (next tick)', { err: error.message })
    return []
  }
  const out: Array<{ askId: string; outcome: AskOutcome }> = []
  for (const row of (data ?? []) as unknown as AskRow[]) {
    try {
      out.push({ askId: row.id, outcome: await stepAsk(db, row, h) })
    } catch (err) {
      // The claim expires after 15 minutes and the ask is tried again.
      log.warn('ask failed unexpectedly', { askId: row.id, err: text(err) })
    }
  }
  if (out.length) log.info('person-changes.done', { asks: out })
  return out
}
