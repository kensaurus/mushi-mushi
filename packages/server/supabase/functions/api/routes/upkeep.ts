/**
 * FILE: packages/server/supabase/functions/api/routes/upkeep.ts
 * PURPOSE: Upkeep (ADR 0161), served by `api-repo` (`api` forwards these paths): the list of a tool in, one job
 *          out, its commit and its proof back.
 *
 *   GET  /v1/admin/projects/:id/upkeep                        the list, the open run and what comes next
 *   POST /v1/admin/projects/:id/upkeep/items                  { commit, items, missing?, listedOnly? }
 *   POST /v1/admin/projects/:id/upkeep/next                   the next job, or why there is none now
 *   POST /v1/admin/projects/:id/upkeep/jobs/:jobId/send       { holdId, commit }
 *   POST /v1/admin/projects/:id/upkeep/jobs/:jobId/prove      { commit, result, holdId? }
 *   POST /v1/admin/projects/:id/upkeep/jobs/:jobId/give-back  { holdId, reason, detail?, nothingToDo? }
 *   PUT  /v1/admin/projects/:id/upkeep/settings               console only; a worker that does more needs a fresh check
 *   POST /v1/admin/projects/:id/upkeep/close                  { how? } how the run ends; console only
 *   POST /v1/admin/projects/:id/upkeep/put-back               { findingId } undoes "Leave this one alone"; console only
 *
 * Who: an app's SDK key stands in public web pages, so it reaches nothing here, not even the reading. A key needs
 * mcp:write or worker:run, and upkeep has to be on. Jobs go to keys only, because a job belongs to the key that
 * holds it. Turning upkeep on, its limits and closing a run are for a person in the console.
 *
 * `send` needs the hold and the key that holds it. `prove` may come from another machine with another key of the
 * app: it names the commit, and a job that changed hands has no commit or another one.
 *
 * TRUST: everything in a body is what a machine told us. "accepted" needs the server's own reading of the commit.
 */

import type { Context, Hono } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { logAudit } from '../../_shared/audit.ts'
import { adminOrApiKey, jwtAuth } from '../../_shared/auth.ts'
import { runInBackground } from '../../_shared/background.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { boundedArray, boundedRecord } from '../../_shared/bounded-array.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { OWNER_MERGES_MESSAGE, ownerMergesOnly } from '../../_shared/owner-merges.ts'
import { upkeepTask } from '../../_shared/upkeep.ts'
import { loosens, upkeepWorkerValue } from '../../_shared/setting-marks.ts'
import { guardSettings, markSettings } from '../../_shared/setting-marks-db.ts'
import { UPKEEP_MOVED_ON, UPKEEP_PERSON_ONLY } from '../../_shared/upkeep-link.ts'
import { readUpkeepCommit, upkeepRepo } from '../../_shared/upkeep-github.ts'
import { givenJob, nextUpkeepJob } from '../../_shared/upkeep-next.ts'
import { noUpkeepWorker } from '../../_shared/upkeep-lane.ts'
import { chooseFromList, isKept, nextUpkeepStep, UPKEEP_JOBS_PER_DAY, upkeepHead, upkeepJobBranch, upkeepJobName, utc, type UpkeepJobRow, type UpkeepRunRow, type UpkeepSettings } from '../../_shared/upkeep-queue.ts'
import {
  acceptJob, awaitProof, changeUpkeepEnd, closeUpkeepRun, endJob, endWorkerClaim, filesInOpenFixes, giveBackOpenJobs, keyNames, newestUpkeepList, noteUpkeepHead, openUpkeepRun,
  putBackUpkeep, storeUpkeepList, UpkeepDbError, upkeepJob, upkeepJobs, upkeepSettings, workerHoldsJob, type HeldRow,
} from '../../_shared/upkeep-store.ts'
import { callerCanAccessProject, dbError, jsonError, jsonNotFound, jsonValidationError, parseUuidParam } from '../shared.ts'
import type { Variables } from '../types.ts'
import { denyViewerWrite } from '../viewer-gate.ts'

const ulog = log.child('upkeep-routes')
type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const keyOrPerson = adminOrApiKey({ scope: ['mcp:write', 'worker:run'] })
const LISTS_PER_HOUR = 30
const LIST_SHOWN = 500

// ── What a body may hold ────────────────────────────────────────────────────

// deno-lint-ignore no-control-regex
const line = (max: number) => z.string().max(max).regex(/^[^\u0000-\u001f\u007f]*$/).regex(/\S/, 'must not be empty')
const commitSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'the full commit')
const kind = z.enum(['unused', 'copied', 'large_file', 'backlog'])
const reasonCode = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, 'a short code such as tests_red_after')
const amount = z.number().int().min(0).max(10_000_000)

const itemBody = z.object({
  kind,
  names: boundedArray(line(200), 100).default([]),
  files: boundedArray(line(500), 50, { min: 1 }),
  size: z.number().min(0).max(10_000_000).default(0),
  hash: line(128).nullish(),
  line: amount.nullish(),
  wholeFile: z.boolean().optional(),
  usedInFile: z.boolean().optional(),
  forPerson: z.object({ name: line(200), word: line(40) }).optional(),
  tool: line(60).default('own'),
  rule: line(60).default('own'),
}).strip().refine((i) => JSON.stringify(i).length <= 12_000, 'one entry is too long')

const listBody = z.object({
  commit: commitSha,
  items: boundedArray(itemBody, 5_000),
  missing: boundedArray(line(300), 20).default([]),
  listedOnly: z.boolean().default(false),
}).strict()

const sendBody = z.object({ holdId: z.string().uuid(), commit: commitSha }).strict()

const measured = z.object({ typecheck: z.boolean().nullable(), tests: z.boolean().nullable(), found: boundedRecord(kind, amount, kind.options.length) }).strip()
const removedAssertions = boundedArray(z.object({ file: line(500), count: amount, names: boundedArray(line(200), 100) }).strip(), 50)
/** Why a proof is a no: the change does not pass, or nothing could be measured. */
const noProof = { reason: reasonCode, problems: boundedArray(z.string().max(2_000), 100).default([]), detail: z.string().max(100_000).optional() }
const proofBody = z.object({
  holdId: z.string().uuid().optional(),
  commit: commitSha,
  result: z.discriminatedUnion('outcome', [
    z.object({
      outcome: z.literal('ok'),
      start: commitSha,
      commit: commitSha,
      numbers: z.object({ lines: amount, movedLines: amount, testLines: amount, files: amount, removedAssertions }).strip(),
      before: measured,
      after: measured,
      usedBy: boundedArray(z.object({ file: line(500), word: line(40) }).strip(), 200).default([]),
    }).strip(),
    z.object({ outcome: z.literal('refused'), ...noProof }).strip(),
    z.object({ outcome: z.literal('given_back'), ...noProof }).strip(),
  ]),
}).strict()
type GreenProof = Extract<z.output<typeof proofBody>['result'], { outcome: 'ok' }>

const giveBackBody = z.object({ holdId: z.string().uuid().optional(), reason: reasonCode, detail: z.string().max(100_000).optional(), nothingToDo: z.boolean().default(false) }).strict()

/** pull_request: its own. release: the same, and into the merge queue. by_hand: a person merges the branch. drop: nothing goes out. */
const closeBody = z.object({ how: z.enum(['pull_request', 'release', 'by_hand', 'drop']).default('pull_request'), commit: z.string().max(64).optional() }).strict()

const putBackBody = z.object({ findingId: z.string().uuid() }).strict()

const settingsBody = z.object({
  enabled: z.boolean(),
  kinds: boundedArray(z.enum(['unused', 'copied']), 2, { min: 1 }),
  runOn: z.enum(['own_agent', 'lane']),
  jobsPerDay: z.number().int().min(UPKEEP_JOBS_PER_DAY.min).max(UPKEEP_JOBS_PER_DAY.max),
}).partial().strict().refine((b) => Object.keys(b).length > 0, 'nothing to change')
const SETTING_COLUMN: Record<keyof z.infer<typeof settingsBody>, string> = {
  enabled: 'upkeep_enabled', kinds: 'upkeep_kinds', runOn: 'upkeep_run_on', jobsPerDay: 'upkeep_jobs_per_day',
}

/**
 * Saves over exactly the settings it judged. Whoever changed one of them meanwhile is not overwritten: the change is
 * judged again on what is stored now, and a check that was claimed for the old values does not pass for the new ones.
 */
async function saveSettings(c: Ctx, me: { db: Db; projectId: string; userId: string }, body: z.infer<typeof settingsBody>): Promise<UpkeepSettings | Response> {
  const { db, projectId } = me
  const patch = Object.fromEntries(Object.entries(body).map(([k, v]) => [SETTING_COLUMN[k as keyof typeof SETTING_COLUMN], v]))
  for (let tries = 0; tries < 3; tries++) {
    const was = await upkeepSettings(db, projectId)
    const value = (s: Pick<UpkeepSettings, 'enabled' | 'runOn' | 'jobsPerDay'>) => upkeepWorkerValue(s.enabled, s.runOn, s.jobsPerDay)
    const change = { key: 'upkeep_worker', from: value(was), to: value({ ...was, ...body }) } as const
    if (loosens(change) && body.jobsPerDay === undefined) return jsonError(c, 'JOBS_PER_DAY_NEEDED', 'Say how many jobs a day the worker may do: send jobsPerDay with this change.', 400)
    const owner = { projectId, userId: me.userId }
    const guard = await guardSettings(c, db, owner, [change])
    if (guard instanceof Response) return guard
    const { data, error } = await db.from('project_settings').update(patch)
      .eq('project_id', projectId).eq('upkeep_enabled', was.enabled).eq('upkeep_run_on', was.runOn).eq('upkeep_jobs_per_day', was.jobsPerDay).select('project_id')
    if (error) return dbError(c, error)
    if (!data?.length) {
      // No row yet, or not the one that was read: then the insert meets it.
      const made = await db.from('project_settings').insert({ project_id: projectId, ...patch })
      if (made.error?.code === '23505') continue
      if (made.error) return dbError(c, made.error)
    }
    await markSettings(db, owner, [change], guard.proofId)
    return was
  }
  return jsonError(c, 'BUSY', 'Somebody else is changing these settings right now. Load the page again.', 409)
}

async function bodyOf<S extends z.ZodTypeAny>(c: Ctx, schema: S): Promise<{ ok: true; value: z.output<S> } | { ok: false; response: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null))
  if (parsed.success) return { ok: true, value: parsed.data }
  const first = parsed.error.issues[0]
  return { ok: false, response: jsonValidationError(c, `${first?.path.length ? `${first.path.join('.')}: ` : ''}${first?.message ?? 'The body is not valid JSON.'}`) }
}

// ── Who may do what ─────────────────────────────────────────────────────────

interface Caller {
  db: Db
  projectId: string
  userId: string
  /** Null: a person in the console. */
  keyId: string | null
  settings: UpkeepSettings
}

const isKeyCall = (c: Ctx) => c.get('authMethod') === 'apiKey'

/** The app, if this caller may reach it, and for a key only while upkeep is on. `action` null: it only reads. */
async function callerOf(c: Ctx, action: string | null): Promise<Caller | Response> {
  const parsed = parseUuidParam(c)
  if (!parsed.ok) return parsed.error
  const db = getServiceClient()
  const userId = c.get('userId') as string
  const access = await callerCanAccessProject(c, db, userId, parsed.value)
  if (!access.allowed) return jsonNotFound(c, 'Project not found')
  const denied = action && denyViewerWrite(c, access.role, action)
  if (denied) return denied
  const settings = await upkeepSettings(db, parsed.value)
  if (isKeyCall(c) && !settings.enabled) return jsonError(c, 'UPKEEP_OFF', 'Clean-up is off for this app. A person can turn it on in the console, under Improve, Code clean-up.', 409)
  return { db, projectId: parsed.value, userId, keyId: isKeyCall(c) ? ((c.get('apiKeyId') as string | undefined) ?? null) : null, settings }
}

const needsKey = (c: Ctx) => jsonError(c, 'KEY_NEEDED', 'A job belongs to the key that asks for it. Call this with a key of the app that has mcp:write or worker:run.', 403)
const taken = (c: Ctx) => jsonError(c, 'HOLD_GONE', 'This job is not yours any more: its time ran out and somebody else took it over, or it is finished. Nothing was changed. Ask for the next job.', 409)

/** The job in the address, for the one who holds it: the hold and the key both have to match. */
async function heldJob(c: Ctx, me: Caller, holdId: string): Promise<HeldRow | Response> {
  const jobId = parseUuidParam(c, 'jobId')
  if (!jobId.ok) return jobId.error
  const job = await upkeepJob(me.db, me.projectId, jobId.value)
  if (!job) return jsonNotFound(c, 'This app has no such upkeep job.')
  // An empty key never matches: the key that held the job may have been deleted.
  const mine = me.keyId !== null && (job.held_by === 'worker' ? await workerHoldsJob(me.db, job.id, me.keyId, new Date()) : job.held_by_key === me.keyId)
  if (!mine) return jsonError(c, 'OTHER_KEY', 'Another key holds this job. Only the key that asked for it can do this.', 403)
  if (job.hold_id !== holdId) return taken(c)
  return job
}

/** The run's pull request comes from the function `skill-runs`. It also comes by itself within 10 minutes. */
function endSoon(runId: string): void {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return
  runInBackground(
    fetch(`${url}/functions/v1/skill-runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ runId }) })
      .then(() => undefined)
      .catch((err) => ulog.warn('upkeep: skill-runs was not started', { err: errorForLog(err) })),
    'upkeep-end',
  )
}

/** The pull request of a run, with the commit it had when it was looked at last. */
async function pullRequestOf(db: Db, run: UpkeepRunRow): Promise<{ url: string; number: number; state: string | null; commit: string | null } | null> {
  if (!run.current_report_id) return null
  const { data, error } = await db.from('fix_attempts').select('pr_url, pr_number, pr_state, commit_sha').eq('id', run.id).maybeSingle()
  if (error) throw new UpkeepDbError({ message: error.message, code: error.code })
  const f = data as { pr_url: string; pr_number: number; pr_state: string | null; commit_sha: string | null } | null
  return f && { url: f.pr_url, number: f.pr_number, state: f.pr_state, commit: f.commit_sha }
}

/** Runs a handler; what the database refuses is answered as everywhere else. */
const safely = (handler: (c: Ctx) => Promise<Response>) => async (c: Ctx) => {
  try {
    return await handler(c)
  } catch (err) {
    if (err instanceof UpkeepDbError) return dbError(c, err.cause)
    throw err
  }
}

// ── What is shown ───────────────────────────────────────────────────────────

/** `checkedBy` keeps the two kinds of evidence apart wherever a job is shown. */
const shownJob = (keys: ReadonlyMap<string, string>) => (j: UpkeepJobRow) => ({
  id: j.id,
  number: j.job,
  // What its branch and its folder on a machine are called.
  name: upkeepJobName(j),
  item: j.item,
  state: j.state,
  checkedBy: j.state === 'accepted' ? 'server_and_machine' : j.state === 'machine_only' ? 'machine_only' : null,
  reason: j.reason,
  detail: j.detail,
  heldUntil: j.held_until,
  start: j.start_sha,
  commit: j.commit_sha,
  branch: j.branch ?? (j.state === 'held' ? upkeepJobBranch(upkeepJobName(j)) : null),
  serverCheck: j.server_check,
  machineProof: j.machine_proof,
  // Beside the proof, so nobody takes it for something the server saw. Null key: it was deleted since.
  provenBy: j.proof_at ? { key: (j.proof_by_key && keys.get(j.proof_by_key)) || null, at: j.proof_at } : null,
  createdAt: j.created_at,
  finishedAt: j.finished_at,
})

export function registerUpkeepRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/upkeep', keyOrPerson, safely(async (c) => {
    const me = await callerOf(c, null)
    if (me instanceof Response) return me
    const now = new Date()
    const [run, list, forJobs, openFiles] = await Promise.all([openUpkeepRun(me.db, me.projectId), newestUpkeepList(me.db, me.projectId, false), newestUpkeepList(me.db, me.projectId, true), filesInOpenFixes(me.db, me.projectId)])
    const jobs = await upkeepJobs(me.db, me.projectId, run, now)
    const step = nextUpkeepStep({ settings: me.settings, by: me.settings.runOn, run, jobs, list: forJobs, openFiles, now })
    const ofRun = run ? jobs.filter((j) => j.skill_run_id === run.id).sort((a, b) => a.job - b.job) : []
    const head = run ? upkeepHead(run, ofRun) : null
    // The ones a job can take come first, so a long list does not cut them off.
    const { why } = chooseFromList({ settings: me.settings, jobs, openFiles, now }, list?.items ?? [])
    const shown = [...(list?.items ?? [])].sort((a, b) => Number(why.has(a.id)) - Number(why.has(b.id))).slice(0, LIST_SHOWN)
    const waitsForLane = me.settings.enabled && me.settings.runOn === 'lane' && step.do !== 'wait'
    const [keys, pullRequest, noWorker] = await Promise.all([keyNames(me.db, me.projectId, ofRun.flatMap((j) => j.proof_by_key ?? [])), run ? pullRequestOf(me.db, run) : null, waitsForLane ? noUpkeepWorker(me.db, me.projectId, now) : null])
    return c.json({
      ok: true,
      data: {
        settings: me.settings,
        list: list && {
          commit: list.commit,
          at: list.at,
          missing: list.missing,
          listedOnly: list.listedOnly,
          total: list.items.length,
          items: shown.map((l) => ({ findingId: l.id, ...l.item, leftAlone: l.leftAlone, why: why.get(l.id) ?? null })),
        },
        run: run && { id: run.id, base: run.base_sha, head: head?.sha ?? null, branch: head?.branch ?? null, closed: run.sealed_at !== null, closedAs: run.end_as, note: run.stop_reason,
          // The proof is about the run's last commit, so a pull request that moved on says so.
          pullRequest: pullRequest && { url: pullRequest.url, number: pullRequest.number, state: pullRequest.state, isProvenCommit: pullRequest.commit === head!.sha },
          jobs: ofRun.map(shownJob(keys)),
        },
        next: !me.settings.enabled ? { ready: false, why: 'off', text: 'Clean-up is off for this app.' } : noWorker ? { ready: false, why: 'no_worker', text: noWorker } : step.do === 'job' ? { ready: true, item: step.listed.item, kept: step.kept } : step.do === 'take_over' ? { ready: true, item: step.job.item } : { ready: false, why: step.why, text: step.text, kept: step.kept },
      },
    })
  }))

  app.post('/v1/admin/projects/:id/upkeep/items', keyOrPerson, limitBody('ci'), safely(async (c) => {
    const me = await callerOf(c, 'send upkeep lists')
    if (me instanceof Response) return me
    const body = await bodyOf(c, listBody)
    if (!body.ok) return body.response
    const { error } = await me.db.rpc('scoped_rate_limit_claim', { p_user_id: me.projectId, p_scope: 'upkeep_list', p_max_per_window: LISTS_PER_HOUR, p_window: '1 hour' })
    if (error) {
      if (!(error.message ?? '').includes('rate_limit_exceeded')) return dbError(c, error)
      c.header('Retry-After', '3600')
      return jsonError(c, 'RATE_LIMITED', `This app got ${LISTS_PER_HOUR} upkeep lists in the last hour. Try again later.`, 429)
    }
    const kept = await storeUpkeepList(me.db, me.projectId, body.value, me.keyId ? 'api_key' : 'console')
    return c.json({ ok: true, data: { listId: kept.id, stored: kept.stored } }, 201)
  }))

  app.post('/v1/admin/projects/:id/upkeep/next', keyOrPerson, safely(async (c) => {
    const me = await callerOf(c, 'start upkeep jobs')
    if (me instanceof Response) return me
    if (!me.keyId) return needsKey(c)
    const got = await nextUpkeepJob(me.db, me.projectId, me.settings, { runOn: 'own_agent', key: me.keyId, userId: me.userId })
    if (!got.job) return c.json({ ok: true, data: { job: null, why: got.why, text: got.text, ...(got.kept ? { kept: got.kept } : {}) } })
    return c.json({ ok: true, data: { job: { ...givenJob(got.job), task: upkeepTask(got.job.item) }, ...(got.again ? { again: true } : {}) } }, got.again ? 200 : 201)
  }))

  app.post('/v1/admin/projects/:id/upkeep/jobs/:jobId/send', keyOrPerson, safely(async (c) => {
    const me = await callerOf(c, 'send upkeep changes')
    if (me instanceof Response) return me
    if (!me.keyId) return needsKey(c)
    const body = await bodyOf(c, sendBody)
    if (!body.ok) return body.response
    const job = await heldJob(c, me, body.value.holdId)
    if (job instanceof Response) return job
    const { commit } = body.value
    const answer = (by: 'server' | 'machine_only', until: string) => c.json({
      ok: true,
      data: {
        state: 'awaiting_proof',
        commit,
        checkedBy: by,
        provedBy: until,
        text: `${by === 'server' ? 'The commit keeps its limits.' : 'This app has no GitHub connection, so the server cannot read the commit. The job will say "checked on your machine".'} Now it needs its proof until ${utc(until)}. Run this on a machine that can run your tests: mushi upkeep prove ${job.job} ${commit.slice(0, 12)}`,
      },
    })
    // A result, not an error: the problems name files, and an agent's tool marks only results as data.
    const refused = (reason: string | null, detail: string | null) => c.json({
      ok: true,
      data: { state: 'refused', commit, reason, problems: (detail ?? '').split('\n').filter(Boolean).slice(0, 20), text: 'The commit does not keep the limits of a job, so this job is over. Ask for the next one.' },
    })
    // The same call again, because its answer got lost.
    if (job.commit_sha === commit) {
      if (job.state === 'awaiting_proof') return answer(job.server_check ? 'server' : 'machine_only', job.held_until!)
      if (job.state === 'refused') return refused(job.reason, job.detail)
      if (isKept(job)) return c.json({ ok: true, data: { state: job.state, commit } })
    }
    if (job.state !== 'held') return taken(c)
    if (commit === job.start_sha) return jsonValidationError(c, 'This is the commit the job started from. Send the commit with the change.')

    const repo = await upkeepRepo(me.db, me.projectId)
    const branch = upkeepJobBranch(upkeepJobName(job))
    const now = () => new Date()
    if (repo.kind === 'none') {
      return (await awaitProof(me.db, job, commit, null, now())) ? answer('machine_only', new Date(Date.now() + 24 * 60 * 60_000).toISOString()) : taken(c)
    }
    const read = repo.kind === 'ok' ? await readUpkeepCommit(repo, { item: job.item, start: job.start_sha, branch }, commit) : repo
    if (read.kind === 'unreadable') return jsonError(c, 'GITHUB_UNREADABLE', `The server could not read this commit on GitHub just now (${read.why}). The job stays yours. Send it again in a moment.`, 503)
    if (read.kind === 'not_pushed') return jsonError(c, 'NOT_PUSHED', `The branch ${branch} on GitHub does not end in this commit. Push it there, then send again. The job stays yours.`, 409)
    const check = { ...read.numbers, changed: read.files }
    if (read.problems.length > 0) {
      const reason = read.problems[0]!.code
      const detail = read.problems.map((p) => p.text).join('\n')
      const done = await endJob(me.db, job, 'refused', { reason, detail, commit, check: { ...check, problems: read.problems } }, now())
      return done ? refused(reason, detail) : taken(c)
    }
    return (await awaitProof(me.db, job, commit, check, now())) ? answer('server', new Date(Date.now() + 24 * 60 * 60_000).toISOString()) : taken(c)
  }))

  app.post('/v1/admin/projects/:id/upkeep/jobs/:jobId/prove', keyOrPerson, limitBody('ci'), safely(async (c) => {
    const me = await callerOf(c, 'prove upkeep changes')
    if (me instanceof Response) return me
    if (!me.keyId) return needsKey(c)
    const jobId = parseUuidParam(c, 'jobId')
    if (!jobId.ok) return jobId.error
    const body = await bodyOf(c, proofBody)
    if (!body.ok) return body.response
    const { commit, holdId, result } = body.value
    const job = await upkeepJob(me.db, me.projectId, jobId.value)
    if (!job) return jsonNotFound(c, 'This app has no such upkeep job.')
    if (holdId && holdId !== job.hold_id) return taken(c)
    // Who has an old hold has an old commit: a job that changed hands holds none, or the new holder's.
    if (job.commit_sha !== commit) return job.commit_sha ? jsonError(c, 'OTHER_COMMIT', 'This proof is about another commit than the one this job has now. Nothing was changed.', 409) : taken(c)
    if (isKept(job) && result.outcome === 'ok') return c.json({ ok: true, data: { state: job.state } })
    if (job.state !== 'awaiting_proof') return taken(c)

    const now = new Date()
    if (result.outcome !== 'ok') {
      const done = await endJob(me.db, job, result.outcome, { reason: result.reason, detail: [...result.problems, result.detail ?? ''].filter(Boolean).join('\n') }, now)
      return done ? c.json({ ok: true, data: { state: result.outcome, reason: result.reason } }) : taken(c)
    }
    const wrong = proofFault(job, commit, result)
    if (wrong) return jsonError(c, 'PROOF_INCOMPLETE', wrong, 422)
    const { outcome: _outcome, start: _start, commit: _commit, ...proof } = result
    const state = await acceptJob(me.db, job, proof, me.keyId, now)
    if (!state) return taken(c)
    // The jobs are the truth about the run's last commit; its note is made good at the next request if this fails.
    try {
      const run = await openUpkeepRun(me.db, me.projectId)
      if (run) await noteUpkeepHead(me.db, run, await upkeepJobs(me.db, me.projectId, run, now))
    } catch (err) {
      ulog.warn('upkeep: the note of the last commit was not written', { projectId: me.projectId, err: errorForLog(err) })
    }
    return c.json({ ok: true, data: { state, checkedBy: state === 'accepted' ? 'server_and_machine' : 'machine_only', text: state === 'accepted' ? 'The server read the commit, and your machine proved it. Merging still needs your CI and the usual check.' : 'Checked on your machine only: the server cannot read this repository. Merging still needs your CI.' } })
  }))

  app.post('/v1/admin/projects/:id/upkeep/jobs/:jobId/give-back', keyOrPerson, safely(async (c) => {
    const me = await callerOf(c, 'give back upkeep jobs')
    if (me instanceof Response) return me
    const body = await bodyOf(c, giveBackBody)
    if (!body.ok) return body.response
    const { holdId, reason, detail, nothingToDo } = body.value
    if (isKeyCall(c)) {
      if (!holdId) return jsonValidationError(c, 'holdId: the one that came with the job.')
      const job = await heldJob(c, me, holdId)
      if (job instanceof Response) return job
      // The same call again, because its answer got lost.
      if ((job.state === 'nothing_to_do' || job.state === 'given_back') && job.reason === reason) return c.json({ ok: true, data: { state: job.state } })
      if (job.state !== 'held' && job.state !== 'awaiting_proof') return taken(c)
      const state = nothingToDo && job.state === 'held' ? 'nothing_to_do' : 'given_back'
      return (await endJob(me.db, job, state, { reason, detail }, new Date())) ? c.json({ ok: true, data: { state } }) : taken(c)
    }
    // A person in the console needs no hold: whoever had the job may be gone.
    const jobId = parseUuidParam(c, 'jobId')
    if (!jobId.ok) return jobId.error
    const job = await upkeepJob(me.db, me.projectId, jobId.value)
    if (!job) return jsonNotFound(c, 'This app has no such upkeep job.')
    if (job.state !== 'held' && job.state !== 'awaiting_proof') return taken(c)
    if (!(await endJob(me.db, job, 'given_back', { reason: 'stopped_by_person', detail }, new Date()))) return taken(c)
    await endWorkerClaim(me.db, job.id, new Date())
    await logAudit(me.db, me.projectId, me.userId, 'settings.updated', 'upkeep_job', job.id, { stopped: true }).catch(() => {})
    return c.json({ ok: true, data: { state: 'given_back' } })
  }))

  app.put('/v1/admin/projects/:id/upkeep/settings', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'change upkeep')
    if (me instanceof Response) return me
    const body = await bodyOf(c, settingsBody)
    if (!body.ok) return body.response
    const saved = await saveSettings(c, me, body.value)
    if (saved instanceof Response) return saved
    const givenBack = body.value.enabled === false ? await giveBackOpenJobs(me.db, me.projectId, 'turned_off', new Date()) : 0
    await logAudit(me.db, me.projectId, me.userId, 'settings.updated', 'upkeep', me.projectId, { ...body.value, ...(givenBack ? { givenBack } : {}) }).catch(() => {})
    return c.json({ ok: true, data: { settings: { ...saved, ...body.value }, givenBack } })
  }))

  app.post('/v1/admin/projects/:id/upkeep/put-back', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'put upkeep entries back')
    if (me instanceof Response) return me
    if (isAgentAccount(me.userId)) return jsonError(c, 'PERSON_ONLY', 'Only a person can put back what was left alone. Please ask them to do it on the Code clean-up page.', 403)
    const body = await bodyOf(c, putBackBody)
    if (!body.ok) return body.response
    const done = await putBackUpkeep(me.db, me.projectId, body.value.findingId)
    if (!done) return jsonNotFound(c, 'This app has no such upkeep entry.')
    if (done.changed) await logAudit(me.db, me.projectId, me.userId, 'gate_finding.put_back', 'gate_finding', body.value.findingId).catch(() => {})
    return c.json({ ok: true, data: { leftAlone: false } })
  }))

  app.post('/v1/admin/projects/:id/upkeep/close', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'close upkeep runs')
    if (me instanceof Response) return me
    const body = await bodyOf(c, closeBody)
    if (!body.ok) return body.response
    const { db, projectId } = me
    const run = await openUpkeepRun(db, projectId)
    if (!run) return jsonNotFound(c, 'This app has no open upkeep run.')
    const now = new Date()
    const jobs = (await upkeepJobs(db, projectId, run, now)).filter((j) => j.skill_run_id === run.id)
    const took = jobs.filter(isKept).length
    const head = upkeepHead(run, jobs)
    const answer = (as: string | null) => c.json({ ok: true, data: { closed: true, how: as, changes: took, branch: head.branch, commit: took ? head.sha : null } })
    if (run.current_report_id) return jsonError(c, 'HAS_PULL_REQUEST', 'The pull request of this run is open already. Queue it, merge it or close it like any other; that ends the run.', 409)
    // A run that took nothing in has nothing to bring out.
    const how = took === 0 ? 'drop' : body.value.how
    if (how === 'release' && isAgentAccount(me.userId)) return jsonError(c, 'PERSON_ONLY', UPKEEP_PERSON_ONLY, 403)
    if (run.sealed_at && run.end_as === how) return answer(how)
    if (how === 'pull_request' || how === 'release') {
      if (!me.settings.enabled) return jsonError(c, 'UPKEEP_OFF', 'Clean-up is off for this app, so no pull request is opened. Turn it on, or drop this run.', 409)
      // Their yes is for the commit the page showed.
      if (how === 'release' && body.value.commit !== head.sha) return jsonError(c, 'NEW_COMMIT', UPKEEP_MOVED_ON, 409)
      if (how === 'release' && (await ownerMergesOnly(db, projectId)) !== 'off') return jsonError(c, 'OWNER_MERGES', OWNER_MERGES_MESSAGE, 409)
    }
    const note = took === 0 ? 'Closed by a person. It held no change.' : how === 'drop' ? 'Dropped by a person.' : how === 'by_hand' ? `A person merges the branch ${head.branch} by hand.` : null
    const end = { as: how, by: me.userId, note } as const
    if (!run.sealed_at) {
      await noteUpkeepHead(db, run, jobs)
      const said = await closeUpkeepRun(db, projectId, run.id, how === 'release' ? { ...end, as: 'pull_request' } : end)
      if (said === 'job_open') return jsonError(c, 'JOB_OPEN', 'Somebody is working on a job of this run. Wait for it, or stop that job first.', 409)
      if (said === 'not_open') return jsonError(c, 'NOT_OPEN', 'This run was closed at the same moment. Load the page again.', 409)
      // A job may have come in while it closed, and only now can none come any more. So a run closes with its own
      // pull request first, and goes with the release only if its last commit is still the one the page showed.
      if (how === 'release') {
        const last = upkeepHead(run, (await upkeepJobs(db, projectId, run, now)).filter((j) => j.skill_run_id === run.id))
        if (last.sha !== head.sha) {
          await logAudit(db, projectId, me.userId, 'settings.updated', 'upkeep_run', run.id, { closed: true, how: 'pull_request' }).catch(() => {})
          return jsonError(c, 'NEW_COMMIT', UPKEEP_MOVED_ON, 409)
        }
      }
    }
    if ((run.sealed_at || how === 'release') && !(await changeUpkeepEnd(db, projectId, run.id, end, now))) {
      return jsonError(c, 'BUSY', 'The pull request of this run is being opened right now. Load the page again in a minute.', 409)
    }
    await logAudit(db, projectId, me.userId, 'settings.updated', 'upkeep_run', run.id, { closed: true, how, changes: took }).catch(() => {})
    if (how === 'pull_request' || how === 'release') endSoon(run.id)
    return answer(how)
  }))
}

/** What a "yes" from a machine has to show. It is still only what the machine says; this catches an answer that contradicts itself. */
function proofFault(job: HeldRow, commit: string, p: GreenProof): string | null {
  if (p.commit !== commit || p.start !== job.start_sha) return 'This proof measured other commits than the start and the change of this job.'
  const runs = job.item_kind !== 'backlog'
  if (runs && (p.before.tests !== true || p.after.tests !== true)) return 'This proof has no green tests before and after the change.'
  if (p.before.typecheck === false || p.after.typecheck === false) return 'The type check in this proof is red.'
  const grew = Object.entries(p.after.found).find(([k, n]) => (n ?? 0) > (p.before.found[k as keyof typeof p.before.found] ?? 0))
  return grew ? `The list of kind ${grew[0]} grew in this proof.` : null
}
