/**
 * FILE: packages/server/supabase/functions/api/routes/ci-upkeep.ts
 * PURPOSE: What upkeep finds in an app's CI by itself (ADR 0162): the newest list, the switch, the answers of
 *          people, and "Check now". The daily looks run in the cron of the CI collector (_shared/ci-upkeep-look.ts).
 *
 *   GET  /v1/admin/orgs/:orgId/ci-upkeep                  one line for each app that the caller may see
 *   GET  /v1/admin/projects/:id/ci-upkeep                 the switch, the newest look, its finds and the rules
 *   POST /v1/admin/projects/:id/ci-upkeep/look            starts a look now, also when the daily one is off
 *   PUT  /v1/admin/projects/:id/ci-upkeep/settings        { enabled }
 *   POST /v1/admin/projects/:id/ci-upkeep/answers         { findingId, answer: 'useful' | 'not_useful' }
 *   POST /v1/admin/projects/:id/ci-upkeep/rules/:rule/on  switches a rule on again that had switched itself off
 *
 * Who: people in the console. Members read, whoever may change the app switches and answers. An agent account may do
 * neither: whether a find was useful is what a person thinks of it. No key reaches these routes.
 *
 * A look takes about a minute (41 s and 51 s for two busy repositories, 2026-12-26), so the request answers 202 at once
 * and the look goes on behind it. Its row in gate_runs is what the console reads, also after a reload.
 */

import type { Context, Hono } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { logAudit } from '../../_shared/audit.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { CI_RULE_ID, CI_RULES, ruleStandings, type CiAnswerRow, type RuleStanding } from '../../_shared/ci-upkeep-answers.ts'
import { boundRepos } from '../../_shared/ci-collector.ts'
import { runInBackground } from '../../_shared/background.ts'
import { CI_LOOK, dueApps, finishLook, startLook, type CiLookSummary, type CiLookWhy, type StoredCiFind } from '../../_shared/ci-upkeep-look.ts'
import { ciLookDeps } from '../../_shared/ci-upkeep-look-deps.ts'
import type { CiFindRule } from '../../_shared/ci-upkeep-rules.ts'
import { ciFixPrompt, runUrl } from '../../_shared/ci-upkeep-prompt.ts'
import { ciFindText } from '../../_shared/ci-upkeep-text.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { CI_UPKEEP_GATE } from '../../_shared/gate-ids.ts'
import { log } from '../../_shared/logger.ts'
import { readAllPages } from '../../_shared/paged-read.ts'
import { retryAfter } from '../../_shared/retry-after.ts'
import { callerCanAccessProject, callerCanAccessProjects, dbError, jsonError, jsonNotFound, jsonValidationError, parseUuidParam } from '../shared.ts'
import type { Variables } from '../types.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { portfolioAccess } from './portfolio-access.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>
interface Caller { db: Db; projectId: string; userId: string }

const settingsBody = z.object({ enabled: z.boolean() }).strict()
const answerBody = z.object({ findingId: z.string().uuid(), answer: z.enum(['useful', 'not_useful']) }).strict()

class Refused extends Error {
  constructor(readonly cause_: { message: string; code?: string }) {
    super(cause_.message)
  }
}
function must<T>(r: { data: unknown; error: { message: string; code?: string } | null }): T {
  if (r.error) throw new Refused(r.error)
  return r.data as T
}

/** `action` null: it only reads. */
async function callerOf(c: Ctx, action: string | null): Promise<Caller | Response> {
  const id = parseUuidParam(c)
  if (!id.ok) return id.error
  const db = getServiceClient()
  const userId = c.get('userId') as string
  const access = await callerCanAccessProject(c, db, userId, id.value)
  if (!access.allowed) return jsonNotFound(c, 'Project not found')
  const denied = action && denyViewerWrite(c, access.role, action)
  if (denied) return denied
  if (action && isAgentAccount(userId)) return jsonError(c, 'PERSON_ONLY', 'Only a person can do this. Please ask them to do it on the page Wasted check time.', 403)
  return { db, projectId: id.value, userId }
}

/** What the people of this app's organization said about each rule. */
async function standings(db: Db, projectId: string): Promise<RuleStanding[]> {
  const org = must<{ organization_id: string | null } | null>(await db.from('projects').select('organization_id').eq('id', projectId).maybeSingle())?.organization_id
  const apps = org ? must<Array<{ id: string }>>(await db.from('projects').select('id').eq('organization_id', org)).map((p) => p.id) : [projectId]
  const read = await readAllPages<CiAnswerRow>(
    (lo, hi, count) => db.from('ci_upkeep_answers').select('rule, answer, answered_at', { count }).in('project_id', apps).order('id', { ascending: true }).range(lo, hi) as never,
    { what: 'answers', maxRows: 50_000 },
  )
  return ruleStandings(read.rows)
}

interface LookRow { id: string; project_id: string; status: string; started_at: string; completed_at: string | null }
type Summary = CiLookSummary & { why?: CiLookWhy }

/** Where the looks at one app stand. */
interface Standing {
  running: { startedAt: string } | null
  /** The newest look that counts. */
  look: { id: string; at: string; summary: CiLookSummary } | null
  /** Newer than that one: a look that could not read everything, or that never ended. */
  failed: { at: string; why: CiLookWhy | 'unknown' } | null
  /** Until then a new look would see the same: the last one has only just ended. */
  restUntil: string | null
}

async function standingsOfLooks(db: Db, projectIds: string[], now: number): Promise<Map<string, Standing>> {
  // The summaries come after this, for the few rows that are shown: a week of failed looks is many rows.
  const { rows } = await readAllPages<LookRow>(
    (lo, hi, count) => db.from('gate_runs').select('id, project_id, status, started_at, completed_at', { count }).in('project_id', projectIds).eq('gate', CI_UPKEEP_GATE).in('status', ['pass', 'error', 'running']).order('started_at', { ascending: false }).order('id', { ascending: true }).range(lo, hi) as never,
    { what: 'looks', maxRows: 50_000 },
  )
  const newest = new Map<string, { last: LookRow; pass: LookRow | null }>()
  for (const r of rows) {
    const seen = newest.get(r.project_id) ?? { last: r, pass: null }
    if (r.status === 'pass') seen.pass ??= r
    newest.set(r.project_id, seen)
  }
  const shown = [...newest.values()].flatMap(({ last, pass }) => [...(pass ? [pass.id] : []), ...(last.status === 'error' ? [last.id] : [])])
  const summaries = new Map(shown.length ? must<Array<{ id: string; summary: Summary | null }>>(await db.from('gate_runs').select('id, summary').in('id', shown)).map((r) => [r.id, r.summary]) : [])
  return new Map(projectIds.map((id) => {
    const { last, pass } = newest.get(id) ?? { last: null, pass: null }
    const running = last?.status === 'running' && Date.parse(last.started_at) >= now - CI_LOOK.stuckMs
    const rest = last && last.status !== 'running' ? Date.parse(last.completed_at ?? last.started_at) + CI_LOOK.restMs : 0
    return [id, {
      running: running ? { startedAt: last.started_at } : null,
      look: pass && { id: pass.id, at: pass.completed_at ?? pass.started_at, summary: summaries.get(pass.id) as CiLookSummary },
      failed: !last || last.status === 'pass' || running ? null : { at: last.started_at, why: last.status === 'running' ? 'never_ended' : summaries.get(last.id)?.why ?? 'unknown' },
      restUntil: rest > now ? new Date(rest).toISOString() : null,
    } satisfies Standing]
  }))
}

interface FindRow { id: string; gate_run_id: string; rule_id: string; finding_key: string; suggested_fix: { find: StoredCiFind } }

/** The finds of these lists, without those of a rule that is off: they count nowhere. */
async function findsOf(db: Db, projectIds: string[], lookIds: string[], rules: RuleStanding[]): Promise<FindRow[]> {
  if (lookIds.length === 0) return []
  const off = new Set(rules.filter((r) => r.off).map((r) => r.rule))
  const { rows } = await readAllPages<FindRow>(
    (lo, hi, count) => db.from('gate_findings').select('id, gate_run_id, rule_id, finding_key, suggested_fix', { count }).in('project_id', projectIds).in('gate_run_id', lookIds).order('id', { ascending: true }).range(lo, hi) as never,
    { what: 'finds', maxRows: 50_000 },
  )
  return rows.filter((r) => !off.has(r.suggested_fix.find.rule))
}

/** Machine hours a week of these finds. A job that two rules found has its hours only once. */
function hoursOf(finds: StoredCiFind[]): number {
  const jobs = new Map<string, number>()
  for (const f of finds) {
    const job = JSON.stringify([f.repo.toLowerCase(), f.workflow, f.job])
    jobs.set(job, Math.max(jobs.get(job) ?? 0, f.machineHoursWeek))
  }
  return [...jobs.values()].reduce((sum, h) => sum + h, 0)
}

async function view(me: Caller) {
  const { db, projectId } = me
  const now = new Date()
  const [settings, looks, rules, repos] = await Promise.all([
    db.from('project_settings').select('ci_upkeep_enabled').eq('project_id', projectId).maybeSingle().then((r) => must<{ ci_upkeep_enabled: boolean } | null>(r)),
    standingsOfLooks(db, [projectId], now.getTime()),
    standings(db, projectId),
    boundRepos(db as never, [projectId]),
  ])
  const enabled = settings?.ci_upkeep_enabled === true
  const { look, running, failed, restUntil } = looks.get(projectId)!
  const [rows, said, due] = await Promise.all([
    findsOf(db, [projectId], look ? [look.id] : [], rules),
    readAllPages<{ rule: string; finding_key: string; answer: 'useful' | 'not_useful' }>(
      (lo, hi, count) => db.from('ci_upkeep_answers').select('rule, finding_key, answer', { count }).eq('project_id', projectId).not('finding_key', 'is', null).order('id', { ascending: true }).range(lo, hi) as never,
      { what: 'answers', maxRows: 50_000 },
    ),
    // This reads the looks of every app, so only for one that may be waiting. The page is told a number, no names.
    enabled && !running && !(look && Date.parse(look.at) > now.getTime() - CI_LOOK.everyMs) ? dueApps(db as never, now) : Promise.resolve<string[]>([]),
  ])
  const answerOf = new Map(said.rows.map((a) => [`${a.rule} ${a.finding_key}`, a.answer]))
  const finds = rows
    .map((r) => {
      const f = r.suggested_fix.find
      return {
        findingId: r.id, rule: f.rule, repo: f.repo, workflow: f.workflow, job: f.job,
        machineHoursWeek: f.machineHoursWeek, earlierHoursWeek: f.earlierHoursWeek, waitingHoursWeek: f.waitingHoursWeek,
        ...ciFindText(f), fixPrompt: ciFixPrompt(f), runs: f.runs.flatMap((r) => { const url = runUrl(f.repo, r); return url ? [{ id: r.id, attempt: r.attempt, url }] : [] }),
        drawn: f.drawn ?? [], ...(f.limitMinutes ? { limitMinutes: f.limitMinutes } : {}), ...(f.waitSeconds !== undefined ? { waitSeconds: f.waitSeconds, runSeconds: f.medianSeconds } : {}),
        answer: answerOf.get(`${r.rule_id} ${r.finding_key}`) ?? null,
      }
    })
    // What somebody has no use for goes to the end; the rest by the number its line shows.
    .sort((a, b) => Number(a.answer === 'not_useful') - Number(b.answer === 'not_useful') || b.machineHoursWeek - a.machineHoursWeek || b.earlierHoursWeek - a.earlierHoursWeek)
  const ahead = due.indexOf(projectId)
  return {
    enabled,
    /** False: there is no repository to look at. */
    connected: repos.length > 0,
    look: look && { at: look.at, ...look.summary },
    running,
    restUntil,
    /** It waits for the daily look: how many other apps come first. The cron looks at one every ten minutes. */
    queue: ahead < 0 ? null : { ahead },
    // Newer than the list. With the daily look on, the next try comes within the hour.
    failedAt: failed?.at ?? null,
    failedWhy: failed?.why ?? null,
    finds,
    rules,
  }
}

/** One line for each app. The numbers are made as for the app's own page, so both say the same. */
async function appLines(c: Ctx, db: Db, userId: string, ids: string[]) {
  if (ids.length === 0) return []
  const [roles, projects, settings, looks, rules, repos] = await Promise.all([
    callerCanAccessProjects(c, db, userId, ids),
    db.from('projects').select('id, name, slug').in('id', ids).then((r) => must<Array<{ id: string; name: string | null; slug: string | null }>>(r)),
    db.from('project_settings').select('project_id, ci_upkeep_enabled').in('project_id', ids).then((r) => must<Array<{ project_id: string; ci_upkeep_enabled: boolean }>>(r)),
    standingsOfLooks(db, ids, Date.now()),
    // The answers of all apps of one organization count together, so any of them will do.
    standings(db, ids[0]!),
    boundRepos(db as never, ids),
  ])
  const on = new Set(settings.filter((s) => s.ci_upkeep_enabled).map((s) => s.project_id))
  const connected = new Set(repos.map((r) => r.projectId))
  const rows = await findsOf(db, ids, [...looks.values()].flatMap((l) => (l.look ? [l.look.id] : [])), rules)
  const agent = isAgentAccount(userId)
  return projects
    .filter((p) => roles.get(p.id)?.allowed)
    .map((p) => {
      const { look, running, failed, restUntil } = looks.get(p.id)!
      const finds = rows.filter((r) => r.gate_run_id === look?.id).map((r) => r.suggested_fix.find)
      return {
        projectId: p.id, name: p.name, slug: p.slug, enabled: on.has(p.id), connected: connected.has(p.id), mayChange: roles.get(p.id)?.role !== 'viewer' && !agent,
        running, restUntil, failed,
        look: look && { at: look.at, jobs: look.summary?.jobs ?? 0, ...(look.summary?.tooManyJobs ? { tooManyJobs: true } : {}) },
        finds: finds.length,
        machineHoursWeek: hoursOf(finds),
      }
    })
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.projectId.localeCompare(b.projectId))
}

const safely = (handler: (c: Ctx) => Promise<Response>) => async (c: Ctx) => {
  try {
    return await handler(c)
  } catch (err) {
    if (err instanceof Refused) return dbError(c, err.cause_)
    throw err
  }
}

export function registerCiUpkeepRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/ci-upkeep', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, null)
    return me instanceof Response ? me : c.json({ ok: true, data: await view(me) })
  }))

  app.get('/v1/admin/orgs/:orgId/ci-upkeep', jwtAuth, safely(async (c) => {
    const db = getServiceClient()
    const team = await portfolioAccess(c, db, c.req.param('orgId') ?? '')
    return team.ok ? c.json({ ok: true, data: { apps: await appLines(c, db, c.get('userId') as string, team.projectIds) } }) : team.response
  }))

  app.post('/v1/admin/projects/:id/ci-upkeep/look', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'check the CI')
    if (me instanceof Response) return me
    const now = new Date()
    const running = () => jsonError(c, 'TASK_ALREADY_RUNNING', 'Mushi Mushi is looking at this app already. The result shows on this page.', 409)
    const [looks, repos] = await Promise.all([standingsOfLooks(me.db, [me.projectId], now.getTime()), boundRepos(me.db as never, [me.projectId])])
    const { running: going, restUntil } = looks.get(me.projectId)!
    if (going) return running()
    if (repos.length === 0) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'This app has no GitHub repository yet. Connect one under Integrations, then check again.', 409)
    if (restUntil) {
      const seconds = Math.ceil((Date.parse(restUntil) - now.getTime()) / 1000)
      return retryAfter(seconds, jsonError(c, 'RATE_LIMITED', `This app was checked just now. You can check it again in ${seconds > 60 ? '2 minutes' : 'a minute'}.`, 429))
    }
    const run = await startLook(me.db as never, me.projectId, 'person', now)
    if (!run) return running()
    runInBackground(finishLook(me.db as never, ciLookDeps, run, now).then((r) => { if (r.error) log.warn('a look that a person started failed', { projectId: r.projectId, err: r.error }) }), 'ci upkeep look')
    await logAudit(me.db, me.projectId, me.userId, 'inventory.gates_run', 'ci_upkeep', run.id, { by: 'person' }).catch(() => {})
    return c.json({ ok: true, data: { running: { startedAt: run.startedAt } } }, 202)
  }))

  app.put('/v1/admin/projects/:id/ci-upkeep/settings', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'change upkeep')
    if (me instanceof Response) return me
    const body = settingsBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return jsonValidationError(c, 'Send { "enabled": true } or { "enabled": false }.')
    const { enabled } = body.data
    must(await me.db.from('project_settings').upsert({ project_id: me.projectId, ci_upkeep_enabled: enabled }, { onConflict: 'project_id' }))
    await logAudit(me.db, me.projectId, me.userId, 'settings.updated', 'ci_upkeep', me.projectId, { enabled }).catch(() => {})
    return c.json({ ok: true, data: { enabled } })
  }))

  app.post('/v1/admin/projects/:id/ci-upkeep/answers', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'answer upkeep finds')
    if (me instanceof Response) return me
    const body = answerBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return jsonValidationError(c, 'Send the findingId, and "useful" or "not_useful" as the answer.')
    const { findingId, answer } = body.data
    const row = must<{ rule_id: string; finding_key: string | null } | null>(await me.db.from('gate_findings').select('rule_id, finding_key').eq('id', findingId).eq('project_id', me.projectId).maybeSingle())
    const rule = row?.finding_key ? CI_RULES.find((r) => CI_RULE_ID[r] === row.rule_id) : undefined
    if (!row || !rule) return jsonNotFound(c, 'This app has no such find, or its list is gone. Load the page again.')
    must(await me.db.from('ci_upkeep_answers').upsert(
      { project_id: me.projectId, rule: row.rule_id, finding_key: row.finding_key, answer, answered_by: me.userId, answered_at: new Date().toISOString() },
      { onConflict: 'project_id,rule,finding_key' },
    ))
    return c.json({ ok: true, data: { answer, rule: (await standings(me.db, me.projectId)).find((r) => r.rule === rule) } })
  }))

  app.post('/v1/admin/projects/:id/ci-upkeep/rules/:rule/on', jwtAuth, safely(async (c) => {
    const me = await callerOf(c, 'switch upkeep rules on')
    if (me instanceof Response) return me
    const rule = CI_RULES.find((r) => r === c.req.param('rule')) as CiFindRule | undefined
    if (!rule) return jsonNotFound(c, 'There is no such rule.')
    // Only one that is off: otherwise this would throw away answers that still count.
    if ((await standings(me.db, me.projectId)).some((r) => r.rule === rule && r.off)) {
      must(await me.db.from('ci_upkeep_answers').insert({ project_id: me.projectId, rule: CI_RULE_ID[rule], answer: 'rule_on', answered_by: me.userId, answered_at: new Date().toISOString() }))
      await logAudit(me.db, me.projectId, me.userId, 'settings.updated', 'ci_upkeep_rule', me.projectId, { rule, on: true }).catch(() => {})
    }
    return c.json({ ok: true, data: { rule: (await standings(me.db, me.projectId)).find((r) => r.rule === rule) } })
  }))
}
