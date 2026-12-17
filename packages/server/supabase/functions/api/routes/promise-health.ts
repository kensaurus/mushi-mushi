/**
 * FILE: packages/server/supabase/functions/api/routes/promise-health.ts
 * PURPOSE: GET /v1/admin/projects/:id/promise-health — the Judge page's "Promise health" section
 *          (owner's review 2026-12-09, P1-8; ADR 0131): for N1–N7, each metric in
 *          docs/experience/promise-map.md with its current value and whether it produced a value
 *          in the last 7 days. CI has no database, so this route is the promise map's
 *          "value in the last 7 days" check (`pnpm check:promise-map` checks the rest).
 *
 *          Console session of a project member (jwtAuth + userCanAccessProject). The reads use
 *          the service client after that check, because `report_repair`, `fix_decisions` and
 *          `cron_runs` are service-role only (promise-health-db.ts).
 *
 *          Whose reports (review r7 S2): `promises` counts the report-based numbers over Your users
 *          (the stored reporter_kind end_user, Home's default), `everyone` over every report; one
 *          read, both answers, so the console's switch needs no second call.
 *          `?own_displays=1` (the console sends it only on the Mushi Mushi app itself,
 *          isMushiSelfProject): N4 also counts Mushi Mushi's own displays (review r7 S1).
 *          `predicted` (North Star spec 2026-12-14, §1.5, §3.1): N4's numbers estimated from the code
 *          (Health › Code size's weekly count, _shared/promise-predicted.ts), beside the promises and
 *          never in their metrics, so they never count toward a state. Null when the read failed.
 *
 *          PUT /v1/admin/projects/:id/promise-targets  { high, other }  (review r4 P1-6, 2026-12-15)
 *          The owner's own targets for N6's verified-person numbers, as shares 0..1 (null clears one):
 *          `high` for high-risk "fine" decisions made after opening the diff, `other` for fix
 *          decisions made by a verified person. Owner only, audited first (ADR 0090). Until the owner
 *          sets one, its number reads Needs you, "no target set by the owner": nothing picks it for them.
 *          The GET says `canSetTargets` so the console offers the control only to the owner.
 *
 *          `readInCode` (ADR 0143): the app's open findings worked out from code or settings, by how sure
 *          each is. They are in no promise's count. Null when it could not be read.
 *
 *          GET /v1/admin/projects/:id/security-line (ADR 0143): the app's open security findings by how
 *          sure each is, and how many are held, being fixed or waiting for a release. Counts only.
 *
 *          The three PUTs below bind agents (ADR 0144, setting-marks.ts): a change that loosens (more
 *          minutes, a lower share for waiting fixes, a lower target, another baseline app) needs a fresh
 *          authenticator check for that exact change, else 403 PERSON_PROOF_REQUIRED with `changes`. A
 *          change that tightens saves at once.
 *
 *          GET /v1/admin/projects/:id/detectors (ADR 0145): each detector's record over the owner's apps
 *          in 90 days: how many it filed, how many nobody acted on, and the share (null under 10 settled).
 *          POST /v1/internal/setting-guard  { projectId, changes }  (the person's own sign-in)
 *          POST /v1/internal/setting-marks  { projectId, userId, changes, proofId }  (service role only)
 *          The same check and marks for the settings other functions save (setting-guard.ts): Decide for
 *          me, early access, release flags and AI spend limits.
 *
 *          GET /v1/admin/projects/:id/setting-marks (ADR 0144): who last set each of those settings,
 *          when, and whether it was verified. A setting with no mark is not verified.
 *
 *          GET /v1/admin/projects/:id/promise-owner (PR 5 of the same audit): `attention` and `baseline`
 *          below, read apart from promise-health so the tiles never wait on them.
 *
 *          `attention` (owner's console audit, 2026-12-16): the app owner's supervision debt, weekly
 *          reading time and the automatic fixes that waited for it (attention-budget-db.ts), the one
 *          number the gate uses. Null when it could not be read.
 *
 *          PUT /v1/admin/projects/:id/attention-budget  { weeklyMinutes?, backlogShare? }  (same audit):
 *          the app owner sets their own minutes a week for reading fixes (15 to 10,080), or null to
 *          clear it, and the share of them (0 to 1) kept for fixes that already wait (ADR 0142). Owner
 *          only, audited first. Unset, nothing waits.
 *
 *          POST /v1/internal/attention-verdict  { projectId, reportIds, reserve, claimed, each }  (service role only):
 *          { wait }, why an app's next automatic fix waits for the owner's time, or null to start it,
 *          for the gate where fixes start (attention-gate.ts in api, api-ext and api-loop, which cannot
 *          carry the debt computation). The waits are recorded for Home.
 *
 *          `baseline` (owner's console audit, 2026-12-16): the app whose numbers stand for "your users"
 *          (north-star-baseline.ts): the owner's choice, else their app with the most reports from its
 *          users in 30 days, and whether this app is it. Null when it could not be read.
 *
 *          PUT /v1/admin/projects/:id/north-star-baseline  { baselineProjectId }  (same audit): the
 *          app owner picks one of their apps as the baseline, or null to go back to the data's pick.
 *          Owner only, audited first.
 *
 *          Served by api-repo since 2026-12-16 (api, api-ext, api-loop and api-more are at their upload
 *          budgets); `api` forwards the paths.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth, requireServiceRoleAuth } from '../../_shared/auth.ts'
import { buildPromiseHealth } from '../../_shared/promise-health.ts'
import { loadPromiseHealthInputs } from '../../_shared/promise-health-db.ts'
import { readPredicted } from '../../_shared/promise-predicted.ts'
import { jsonError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { attentionSummary, gateAnswer, gateAnswers, readBudget, writeBudget } from '../../_shared/attention-budget-db.ts'
import { ATTENTION_VERDICT_PATH } from '../../_shared/attention-gate.ts'
import { parseBacklogShare, parseBudgetMinutes } from '../../_shared/attention-budget.ts'
import { detectorsFor } from '../../_shared/filing-limit-db.ts'
import { guardSettings, markSettings, readMarks } from '../../_shared/setting-marks-db.ts'
import { SETTING_GUARD_PATH, SETTING_MARKS_PATH, type SettingChange } from '../../_shared/setting-guard.ts'
import { parseChanges } from '../../_shared/setting-marks.ts'
import { readInCode, securityLine } from '../../_shared/security-line.ts'
import { northStarBaseline, readChoice, writeBaseline } from '../../_shared/north-star-baseline.ts'

/** A share 0..1, or null to clear it; undefined when the body did not say (left as it is). */
function targetOf(v: unknown): number | null | undefined | 'bad' {
  if (v === undefined) return undefined
  if (v === null) return null
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 1000) / 1000 : 'bad'
}

type Ctx = Context<{ Variables: Variables }>

const NOT_READ = 'Mushi Mushi could not read what is set now, so it changed nothing. Try again.'

export function registerPromiseHealthRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/promise-health', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)
    const now = new Date()
    const [inputs, predicted, inCode] = await Promise.all([
      loadPromiseHealthInputs(db, projectId, now, { ownDisplays: c.req.query('own_displays') === '1' }),
      readPredicted(db, projectId, now.getTime()),
      readInCode(db, projectId).catch(() => null),
    ])
    const everyone = buildPromiseHealth(inputs, now, 'everyone')
    // Predicted numbers ride beside the promises, never in their metrics: they never count toward a state.
    return c.json({ ok: true, data: { projectId, ...buildPromiseHealth(inputs, now, 'users'), everyone: everyone.promises, predicted, readInCode: inCode, canSetTargets: access.role === 'owner' } })
  })

  // The owner's side of the promise numbers, read apart so Home's tiles never wait on it (owner's console
  // audit, 2026-12-16, PR 5: summing the debt across 11 apps put promise-health at 2.4 s cold and Home's
  // LCP at 4.8 s). `attention` and `baseline`, each null when it could not be read.
  app.get('/v1/admin/projects/:id/promise-owner', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)
    const [attention, baseline] = await Promise.all([
      attentionSummary(db, userId, projectId).catch(() => null),
      northStarBaseline(db, userId, projectId).catch(() => null),
    ])
    return c.json({ ok: true, data: { projectId, attention, baseline } })
  })

  app.get('/v1/admin/projects/:id/security-line', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    return c.json({ ok: true, data: { projectId: parsed.value, securityLine: await securityLine(db, parsed.value).catch(() => null) } })
  })

  app.get('/v1/admin/projects/:id/detectors', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    // The record covers every app of the owner, so only the owner sees it.
    if (access.role !== 'owner') return jsonError(c, 'FORBIDDEN', "Only the app's owner sees this: it counts across their apps.", 403)
    const detectors = await detectorsFor(db, parsed.value)
    if (!detectors) return jsonError(c, 'READ_FAILED', 'Mushi Mushi could not read the detectors. Try again.', 503)
    return c.json({ ok: true, data: { projectId: parsed.value, detectors } })
  })

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const changeOf = async (c: Ctx) => {
    const b = (await c.req.json().catch(() => null)) as { projectId?: unknown; userId?: unknown; changes?: unknown; proofId?: unknown } | null
    const projectId = b?.projectId === null ? null : typeof b?.projectId === 'string' && UUID.test(b.projectId) ? b.projectId : undefined
    const changes = parseChanges(b?.changes)
    return b && projectId !== undefined && changes ? { projectId, changes, userId: b.userId, proofId: b.proofId } : null
  }

  app.post(SETTING_GUARD_PATH, jwtAuth, async (c: Ctx) => {
    const b = await changeOf(c)
    if (!b) return jsonError(c, 'VALIDATION_ERROR', 'Send projectId and changes.', 400)
    const guard = await guardSettings(c, getServiceClient(), { projectId: b.projectId, userId: c.get('userId') as string }, b.changes)
    return guard instanceof Response ? guard : c.json({ ok: true, data: guard })
  })

  app.post(SETTING_MARKS_PATH, async (c: Ctx) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const b = await changeOf(c)
    if (!b || typeof b.userId !== 'string' || !UUID.test(b.userId)) return jsonError(c, 'VALIDATION_ERROR', 'Send projectId, userId and changes.', 400)
    await markSettings(getServiceClient(), { projectId: b.projectId, userId: b.userId }, b.changes, typeof b.proofId === 'string' && UUID.test(b.proofId) ? b.proofId : null)
    return c.json({ ok: true, data: {} })
  })

  app.get('/v1/admin/projects/:id/setting-marks', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    const { data: app, error } = await db.from('projects').select('owner_id').eq('id', parsed.value).maybeSingle()
    const marks = error ? null : await readMarks(db, parsed.value, (app as { owner_id?: string | null } | null)?.owner_id ?? null)
    if (!marks) return jsonError(c, 'READ_FAILED', NOT_READ, 503)
    return c.json({ ok: true, data: { projectId: parsed.value, marks } })
  })

  app.put('/v1/admin/projects/:id/promise-targets', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    if (access.role !== 'owner') return jsonError(c, 'FORBIDDEN', "Only the app's owner sets these targets.", 403)
    const body = (await c.req.json().catch(() => null)) as { high?: unknown; other?: unknown } | null
    const high = targetOf(body?.high)
    const other = targetOf(body?.other)
    if (high === 'bad' || other === 'bad' || (high === undefined && other === undefined)) {
      return jsonError(c, 'VALIDATION_ERROR', 'Send high and other as shares from 0 to 1 (null clears one).', 400)
    }
    const { data: now, error: nowError } = await db.from('project_settings').select('verified_decision_target_high, verified_decision_target_other').eq('project_id', projectId).maybeSingle()
    if (nowError) return jsonError(c, 'READ_FAILED', NOT_READ, 503)
    const stored = (now ?? {}) as { verified_decision_target_high?: number | string | null; verified_decision_target_other?: number | string | null }
    const share = (v: number | string | null | undefined) => (v == null ? null : Number(v))
    const changes: SettingChange[] = [
      ...(high !== undefined ? [{ key: 'promise_target_high' as const, from: share(stored.verified_decision_target_high), to: high }] : []),
      ...(other !== undefined ? [{ key: 'promise_target_other' as const, from: share(stored.verified_decision_target_other), to: other }] : []),
    ]
    const guard = await guardSettings(c, db, { projectId, userId }, changes)
    if (guard instanceof Response) return guard
    const patch: Record<string, unknown> = { verified_decision_targets_set_by: userId, verified_decision_targets_set_at: new Date().toISOString() }
    if (high !== undefined) patch.verified_decision_target_high = high
    if (other !== undefined) patch.verified_decision_target_other = other
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'project_settings',
      resourceId: projectId,
      metadata: { promise_targets: { ...(high !== undefined ? { high } : {}), ...(other !== undefined ? { other } : {}) } },
    })
    if (refused) return refused
    const { error } = await db.from('project_settings').update(patch).eq('project_id', projectId)
    if (error) return jsonError(c, 'NOT_SAVED', 'Mushi Mushi could not save the targets. Try again.', 503)
    await markSettings(db, { projectId, userId }, changes, guard.proofId)
    return c.json({ ok: true, data: { projectId, ...(high !== undefined ? { high } : {}), ...(other !== undefined ? { other } : {}) } })
  })

  app.post(ATTENTION_VERDICT_PATH, async (c: Ctx) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const body = (await c.req.json().catch(() => null)) as { projectId?: unknown; reportIds?: unknown; reserve?: unknown; claimed?: unknown; each?: unknown } | null
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    const projectId = typeof body?.projectId === 'string' && uuid.test(body.projectId) ? body.projectId : null
    if (!projectId) return jsonError(c, 'VALIDATION_ERROR', 'Send a projectId.', 400)
    const reportIds = Array.isArray(body?.reportIds) ? body.reportIds.filter((r): r is string => typeof r === 'string' && uuid.test(r)).slice(0, 200) : []
    // Several separate fixes (spend-down's candidates, a lane's picks): why each waits.
    if (body?.each === true) return c.json({ ok: true, data: { waits: await gateAnswers(getServiceClient(), { projectId, reportIds }) } })
    const wait = await gateAnswer(getServiceClient(), { projectId, reportIds, reserve: body?.reserve === true, claimed: body?.claimed === true })
    return c.json({ ok: true, data: { wait } })
  })

  app.put('/v1/admin/projects/:id/north-star-baseline', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    if (access.role !== 'owner') return jsonError(c, 'FORBIDDEN', "Only the app's owner picks the baseline app.", 403)
    const body = (await c.req.json().catch(() => null)) as { baselineProjectId?: unknown } | null
    const raw = body?.baselineProjectId
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (raw !== null && !(typeof raw === 'string' && uuid.test(raw))) return jsonError(c, 'VALIDATION_ERROR', 'Send one of your app ids, or null to let the data pick.', 400)
    const before = await readChoice(db, userId)
    if (before === undefined) return jsonError(c, 'READ_FAILED', NOT_READ, 503)
    const changes: SettingChange[] = [{ key: 'north_star_baseline', from: before, to: raw as string | null }]
    const guard = await guardSettings(c, db, { projectId, userId }, changes)
    if (guard instanceof Response) return guard
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'owner_console_settings',
      resourceId: userId,
      metadata: { north_star_baseline: raw },
    })
    if (refused) return refused
    const out = await writeBaseline(db, userId, raw as string | null)
    if (out === 'not_theirs') return jsonError(c, 'NOT_FOUND', 'That app is not one of yours.', 404)
    if (out === 'failed') return jsonError(c, 'NOT_SAVED', 'Mushi Mushi could not save the baseline app. Try again.', 503)
    await markSettings(db, { projectId, userId }, changes, guard.proofId)
    return c.json({ ok: true, data: { projectId, baselineProjectId: raw } })
  })

  app.put('/v1/admin/projects/:id/attention-budget', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const access = await userCanAccessProject(db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
    // The budget is the app owner's own time: nobody else sets it for them.
    if (access.role !== 'owner') return jsonError(c, 'FORBIDDEN', "Only the app's owner sets their weekly reading time.", 403)
    const body = (await c.req.json().catch(() => null)) as { weeklyMinutes?: unknown; backlogShare?: unknown } | null
    if (body?.weeklyMinutes === undefined && body?.backlogShare === undefined) return jsonError(c, 'VALIDATION_ERROR', 'Send weeklyMinutes, backlogShare or both.', 400)
    const minutes = body.weeklyMinutes === undefined ? null : parseBudgetMinutes(body.weeklyMinutes)
    if (minutes && !minutes.ok) return jsonError(c, 'VALIDATION_ERROR', minutes.message, 400)
    const share = body.backlogShare === undefined ? null : parseBacklogShare(body.backlogShare)
    if (share && !share.ok) return jsonError(c, 'VALIDATION_ERROR', share.message, 400)
    const before = await readBudget(db, userId, { fresh: true })
    if (!before) return jsonError(c, 'READ_FAILED', NOT_READ, 503)
    const changes: SettingChange[] = [
      ...(minutes ? [{ key: 'attention_budget' as const, from: before.minutes, to: minutes.minutes }] : []),
      ...(share ? [{ key: 'backlog_share' as const, from: before.backlogPercent / 100, to: share.percent / 100 }] : []),
    ]
    const guard = await guardSettings(c, db, { projectId, userId }, changes)
    if (guard instanceof Response) return guard
    const refused = await requireAudit(c, db, {
      projectId,
      actorId: userId,
      action: 'settings.updated',
      resourceType: 'owner_attention_budget',
      resourceId: userId,
      metadata: { attention_budget: { ...(minutes ? { weekly_minutes: minutes.minutes } : {}), ...(share ? { backlog_percent: share.percent } : {}) } },
    })
    if (refused) return refused
    if (!(await writeBudget(db, userId, { minutes: minutes?.minutes, backlogPercent: share?.percent }))) return jsonError(c, 'NOT_SAVED', 'Mushi Mushi could not save your weekly reading time. Try again.', 503)
    await markSettings(db, { projectId, userId }, changes, guard.proofId)
    return c.json({ ok: true, data: { projectId, ...(minutes ? { weeklyMinutes: minutes.minutes } : {}), ...(share ? { backlogShare: share.percent / 100 } : {}) } })
  })
}
