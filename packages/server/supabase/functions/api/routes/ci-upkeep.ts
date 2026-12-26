/**
 * FILE: packages/server/supabase/functions/api/routes/ci-upkeep.ts
 * PURPOSE: What upkeep finds in an app's CI by itself (ADR 0162): the newest list, the switch, and the answers of
 *          people. The looks themselves run in the cron of the CI collector (_shared/ci-upkeep-look.ts).
 *
 *   GET  /v1/admin/projects/:id/ci-upkeep                 the switch, the newest look, its finds and the rules
 *   PUT  /v1/admin/projects/:id/ci-upkeep/settings        { enabled }
 *   POST /v1/admin/projects/:id/ci-upkeep/answers         { findingId, answer: 'useful' | 'not_useful' }
 *   POST /v1/admin/projects/:id/ci-upkeep/rules/:rule/on  switches a rule on again that had switched itself off
 *
 * Who: people in the console. Members read, whoever may change the app switches and answers. An agent account may do
 * neither: whether a find was useful is what a person thinks of it. No key reaches these routes.
 */

import type { Context, Hono } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import { logAudit } from '../../_shared/audit.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { CI_RULE_ID, CI_RULES, ruleStandings, type CiAnswerRow, type RuleStanding } from '../../_shared/ci-upkeep-answers.ts'
import type { CiLookSummary, StoredCiFind } from '../../_shared/ci-upkeep-look.ts'
import type { CiFindRule } from '../../_shared/ci-upkeep-rules.ts'
import { ciFixPrompt, runUrl } from '../../_shared/ci-upkeep-prompt.ts'
import { ciFindText } from '../../_shared/ci-upkeep-text.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { CI_UPKEEP_GATE } from '../../_shared/gate-ids.ts'
import { readAllPages } from '../../_shared/paged-read.ts'
import { callerCanAccessProject, dbError, jsonError, jsonNotFound, jsonValidationError, parseUuidParam } from '../shared.ts'
import type { Variables } from '../types.ts'
import { denyViewerWrite } from '../viewer-gate.ts'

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
  if (action && isAgentAccount(userId)) return jsonError(c, 'PERSON_ONLY', 'Only a person can do this. Please ask them to do it on the Upkeep page.', 403)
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

/** A look takes seconds, so one that is still running after an hour never ended. */
const NEVER_ENDED_MS = 60 * 60_000

interface LookRow { id: string; status: string; started_at: string; completed_at: string | null; summary: CiLookSummary | null }

async function view(me: Caller) {
  const { db, projectId } = me
  const newest = (status: string[]) =>
    db.from('gate_runs').select('id, status, started_at, completed_at, summary').eq('project_id', projectId).eq('gate', CI_UPKEEP_GATE).in('status', status).order('started_at', { ascending: false }).limit(1).then((r) => must<LookRow[]>(r)[0] ?? null)
  const [settings, look, last, rules] = await Promise.all([
    db.from('project_settings').select('ci_upkeep_enabled').eq('project_id', projectId).maybeSingle().then((r) => must<{ ci_upkeep_enabled: boolean } | null>(r)),
    newest(['pass']),
    newest(['pass', 'error', 'running']),
    standings(db, projectId),
  ])
  const rows = look ? must<Array<{ id: string; rule_id: string; finding_key: string; suggested_fix: { find: StoredCiFind } }>>(await db.from('gate_findings').select('id, rule_id, finding_key, suggested_fix').eq('project_id', projectId).eq('gate_run_id', look.id).order('id').limit(500)) : []
  const said = await readAllPages<{ rule: string; finding_key: string; answer: 'useful' | 'not_useful' }>(
    (lo, hi, count) => db.from('ci_upkeep_answers').select('rule, finding_key, answer', { count }).eq('project_id', projectId).not('finding_key', 'is', null).order('id', { ascending: true }).range(lo, hi) as never,
    { what: 'answers', maxRows: 50_000 },
  )
  const answerOf = new Map(said.rows.map((a) => [`${a.rule} ${a.finding_key}`, a.answer]))
  const off = new Set(rules.filter((r) => r.off).map((r) => r.rule))
  const finds = rows
    .filter((r) => !off.has(r.suggested_fix.find.rule))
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
  return {
    enabled: settings?.ci_upkeep_enabled === true,
    look: look && { at: look.completed_at ?? look.started_at, ...look.summary },
    // Newer than the list: the last look could not read everything, or never ended. The next one comes within the hour.
    failedAt: last && (last.status === 'error' || (last.status === 'running' && Date.parse(last.started_at) < Date.now() - NEVER_ENDED_MS)) ? last.started_at : null,
    finds,
    rules,
  }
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
