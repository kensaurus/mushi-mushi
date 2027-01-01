/**
 * FILE: packages/server/supabase/functions/api/routes/fix-together.ts
 * PURPOSE: "Fix selected together" (ADR 0111). A person ticks several
 *          findings on Bugs or Security and gets ONE pull request: on their
 *          own worker lane (queued as one combined fix) or on Mushi's cloud
 *          fix-worker (one dispatch whose metadata names the other reports).
 *          A team member with no lane of their own for the app may send it to
 *          one of the app's lanes on a teammate's machine (2026-12-10), as
 *          they may queue single reports there; `lane.mine` says whose it is.
 *
 *   POST /v1/admin/projects/:id/fixes/together
 *     { reportIds: string[], via?: 'auto' | 'worker' | 'cloud', laneId?: string }
 *   → { via, lane: { id, name, mine } | null, agent (cloud: the app's agent), groups: [{ leadReportId, reportIds, dispatchId? }],
 *       skipped: [{ reportId, code, reason }], splitReason, notStarted? }
 *
 * The answer is the console's result panel: what went in (one line per pull
 * request), what was skipped and why, and the split when it did not fit in
 * one. One audit row per report. Console session only: a key asks through
 * approvals (ADR 0088) for one report at a time.
 *
 *   POST /v1/admin/projects/:id/fixes/redo
 *     { fixId: string, answer: string, via?: 'auto' | 'worker' | 'cloud', laneId?: string }
 *   → the same answer, plus replaced: { number, url }
 *
 * "Ask for changes" (2026-12-05): a fix whose pull request is open (one
 * report's, or a combined fix's) is closed and started again, for the same
 * reports, with what the person wants changed (person-answer.ts, kind
 * 'changes'). By default it goes back to whoever made the PR: the worker
 * lane, or Mushi cloud when no lane of the person's did. A lane whose
 * machine cannot read the text (no `person_answer` take) is refused, never
 * swapped for another agent behind the person's back. The
 * way is checked BEFORE the PR is closed, so a refusal leaves it open.
 *
 * Served by `api-more` (upload budgets); `api` forwards the path.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { invokeFixWorker } from '../../_shared/dispatch.ts'
import { safetyCheck } from '../../_shared/safety-stops.ts'
import { activeWorkClaims, enqueueReports } from '../../_shared/work-claims.ts'
import { mayQueueOnAppLanes, takesCapturesOnly } from '../../_shared/work-lanes.ts'
import { FIX_TOGETHER_TAKE, planTogether, TOGETHER_MAX_SELECTED, type TogetherAttempt, type TogetherReport } from '../../_shared/fix-together.ts'
import { CONTINUE_PR_TAKE, OLD_WORKER_ANSWER_MAX, parsePersonAnswer, PERSON_ANSWER_TAKE, type PersonAnswer } from '../../_shared/person-answer.ts'
import { parseCursorKeyChoice } from '../../_shared/cursor-payer.ts'
import { resolveChosenCursorKey } from '../../_shared/cursor-payer-db.ts'
import type { GithubRepoRef } from '../../_shared/github.ts'
import { endActiveAsks, type EndedAsk } from '../../_shared/person-changes-db.ts'
import { releaseAskWork } from '../../_shared/work-asks.ts'
import { UPKEEP_NO_CHANGES } from '../../_shared/upkeep-link.ts'
import { noAgentForUpkeep, upkeepReports } from '../../_shared/upkeep-link-db.ts'
import { parsePullRequestUrl } from '../../_shared/pr-substance.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import type { Variables } from '../types.ts'
import { driftConfirmBlocks } from '../../_shared/security-check/drift-confirm.ts'
import { resolveRequestedAgent } from '../../_shared/fix-agent-choice.ts'
import { agentDispatchWait, consoleDispatchTrigger, type AgentGateRefusal } from '../../_shared/agent-dispatch-gate.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('fix-together')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const REPORT_COLUMNS = 'id, project_id, status, summary, lane, category, user_category, user_intent, category_confirmed_at, stage1_classification, stage2_analysis'
const ATTEMPT_COLUMNS = 'id, report_id, status, agent, pr_url, pr_number, pr_state, merged_at, shipped_at, error, created_at, repo_id, combined_into'

export interface FixTogetherDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  logAudit: typeof logAudit
  invokeFixWorker: (dispatchId: string) => Promise<void>
  /** 'dispatch' holds every combined fix; 'fix' ("Pause: Coding agents", read-only) holds Mushi cloud's. */
  safety: (db: Db, projectId: string, gate: 'dispatch' | 'fix') => Promise<{ allowed: boolean; reason?: string; code?: string }>
  now: () => Date
  /** Ask for changes: the app's GitHub token for the fix's repository, then the close and its comment. */
  token: (db: Db, attempt: { project_id: string; repo_id?: string | null; pr_url?: string | null }) => Promise<string | null>
  closePull: (token: string, ref: GithubRepoRef, n: number) => Promise<boolean>
  /** Stop the Cursor agent of an ask the person ended by starting over. Never throws. */
  stopAgent: (db: Db, ask: EndedAsk) => Promise<void>
  comment: (token: string, ref: GithubRepoRef, n: number, body: string) => Promise<boolean>
  /** Start over on Cursor: the account the person chose, checked before the pull request closes. */
  chosenKey: typeof resolveChosenCursorKey
}

export const defaultFixTogetherDeps: FixTogetherDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  callerCanAccessProject,
  logAudit,
  invokeFixWorker,
  safety: (db, projectId, gate) => (gate === 'fix' ? safetyCheck(db as never, projectId, 'fix', { log, readOnly: true }) : safetyCheck(db as never, projectId, 'dispatch', { log })),
  now: () => new Date(),
  // GitHub reads env at load: imported when Ask for changes runs (as ci-job-debug does).
  token: async (db, attempt) => {
    const { installationIdForAttempt, resolveProjectGithubToken } = await import('../../_shared/github.ts')
    return resolveProjectGithubToken(db as never, attempt.project_id, await installationIdForAttempt(db as never, attempt))
  },
  stopAgent: async (db, ask) => {
    if (!ask.cursor_agent_id || !ask.cursor_run_id) return
    try {
      const [{ cancelCursorRun }, { cursorKeyById }, { resolveCursorApiKeyWithSource }, { projectOrgRow }] = await Promise.all([
        import('../../_shared/cursor-cloud.ts'),
        import('../../_shared/cursor-key-by-id.ts'),
        import('../../_shared/cursor-keys.ts'),
        import('../../_shared/project-org.ts'),
      ])
      // Only the account that started the run can stop it.
      let apiKey: string | null = null
      if (ask.key_id) {
        const org = ((await projectOrgRow(db as never, ask.project_id)).data as { organization_id?: string | null } | null)?.organization_id
        const key = org ? await cursorKeyById(db as never, ask.key_id, org, { requireActive: false, skipScopeCheck: true }) : null
        apiKey = key?.ok ? key.apiKey : null
      } else if (ask.key_kind === 'legacy') {
        const key = await resolveCursorApiKeyWithSource(db as never, ask.project_id)
        apiKey = key?.source === 'legacy' ? key.key : null
      }
      if (apiKey) await cancelCursorRun({ apiKey }, ask.cursor_agent_id, ask.cursor_run_id)
      else log.warn('ask agent not stopped: its key is gone', { askId: ask.id })
    } catch (err) {
      log.warn('ask agent not stopped', { askId: ask.id, err: errorForLog(err) })
    }
  },
  closePull: async (token, ref, n) => (await import('../../_shared/fix-close.ts')).closePullRequest(token, ref, n),
  comment: async (token, ref, n, body) => (await import('../../_shared/github-pr.ts')).commentOnPullRequest(token, ref, n, body),
  chosenKey: resolveChosenCursorKey,
}

export function registerFixTogetherRoutes(app: Hono<{ Variables: Variables }>, deps: FixTogetherDeps = defaultFixTogetherDeps): void {
  // /redo starts over. Ask for changes that continues the pull request is fix-ask.ts, served by api-loop.
  app.post('/v1/admin/projects/:id/fixes/together', deps.jwtAuth, (c) => fixTogether(c, deps))
  app.post('/v1/admin/projects/:id/fixes/redo', deps.jwtAuth, (c) => fixRedo(c, deps))
}

interface LaneRow {
  id: string
  name: string
  project_id: string
  host_id: string
  mode: string
  min_severity?: string | null
}

type MyLane = LaneRow & { together: boolean; answers: boolean; longAnswers: boolean; /** The caller's own machine runs it. */ mine: boolean }
type HostTakes = { id: string; takes: string[] | null; owner_user_id?: string | null }

/** Fix lanes (never "Captures only": it fixes no code) on these live machines, with what each machine takes. */
function fixLanesOn(lanes: LaneRow[], hosts: HostTakes[], userId: string): MyLane[] {
  const byId = new Map(hosts.map((h) => [h.id, h]))
  return lanes
    .filter((l) => byId.has(l.host_id) && l.mode === 'fix' && !takesCapturesOnly(l.min_severity))
    .map((l) => {
      const h = byId.get(l.host_id)!
      const takes = Array.isArray(h.takes) ? h.takes : []
      return { ...l, together: takes.includes(FIX_TOGETHER_TAKE), answers: takes.includes(PERSON_ANSWER_TAKE), longAnswers: takes.includes(CONTINUE_PR_TAKE), mine: h.owner_user_id === userId }
    })
}

/** The caller's own fix lanes for the app, with whether their machine takes combined fixes and a person's changes. */
export async function myFixLanes(db: Db, projectId: string, userId: string): Promise<MyLane[]> {
  const { data: hosts, error } = await db.from('work_hosts').select('id, takes, owner_user_id').eq('owner_user_id', userId).is('revoked_at', null)
  if (error || !hosts?.length) return []
  const { data: lanes } = await db.from('work_lanes').select('id, name, project_id, host_id, mode, min_severity').eq('project_id', projectId).in('host_id', (hosts as HostTakes[]).map((h) => h.id))
  return fixLanesOn((lanes ?? []) as LaneRow[], hosts as HostTakes[], userId)
}

/**
 * Every fix lane of the app on a live machine, whoever owns it (lead, on the owner's delegation,
 * 2026-12-10): a team member with no machine of their own sends a combined fix to the app's lanes,
 * as they may already queue single reports there. Only for a caller who passes mayQueueOnAppLanes.
 * A revoked machine never runs its queue, so its lanes are left out. Sorted: name, then id.
 */
async function appFixLanes(db: Db, projectId: string, userId: string): Promise<MyLane[]> {
  const { data: lanes, error } = await db.from('work_lanes').select('id, name, project_id, host_id, mode, min_severity').eq('project_id', projectId).eq('mode', 'fix')
  if (error) {
    log.warn('app lanes not read', { projectId, err: errorForLog(error) })
    return []
  }
  const rows = (lanes ?? []) as LaneRow[]
  if (!rows.length) return []
  const { data: hosts, error: hostErr } = await db.from('work_hosts').select('id, takes, owner_user_id').in('id', [...new Set(rows.map((l) => l.host_id))]).is('revoked_at', null)
  if (hostErr) {
    log.warn('app lane machines not read', { projectId, err: errorForLog(hostErr) })
    return []
  }
  return fixLanesOn(rows, (hosts ?? []) as HostTakes[], userId).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

type Way = { via: 'worker' | 'cloud'; lane: MyLane | null }

/**
 * Who fixes them. Fix selected together: the lane asked for (any fix lane
 * of the app the caller may queue on), else the person's first lane that
 * takes combined fixes, else (only when they have no fix lane of their own
 * for the app) the app's first lane that does, else Mushi's cloud fix.
 * Ask for changes: the lane asked for, else the lane that made the PR, else
 * Mushi cloud, from the person's own lanes only. A lane that cannot take the
 * job is refused with the update to install, never swapped silently.
 */
async function chooseWay(
  c: Context,
  db: Db,
  input: {
    projectId: string
    userId: string
    via: unknown
    laneId: unknown
    preferLaneId?: string | null
    together: boolean
    answers: boolean
    answerLength?: number
    /** Fix selected together only: the caller's access to the app, so the app's lanes count when they may queue there. */
    appLanesFor?: { allowed: boolean; role?: string | null }
  },
): Promise<Way | Response> {
  const wanted = input.via === 'worker' || input.via === 'cloud' ? input.via : 'auto'
  const own = await myFixLanes(db, input.projectId, input.userId)
  const team = !input.answers && input.appLanesFor && mayQueueOnAppLanes(input.appLanesFor) ? await appFixLanes(db, input.projectId, input.userId) : null
  const lanes = team ? [...own, ...team.filter((t) => !own.some((o) => o.id === t.id))] : own
  const askedLane = typeof input.laneId === 'string' ? lanes.find((l) => l.id === input.laneId) : undefined
  if (typeof input.laneId === 'string' && !askedLane) {
    return jsonError(c, 'NOT_FOUND', team ? 'That worker lane is not a fix lane of this app.' : 'That worker lane is not one of yours for this app.', 404)
  }
  let lane: MyLane | null
  let via: 'worker' | 'cloud'
  if (!input.answers) {
    // Fix selected together (ADR 0111): a lane that takes combined fixes, the person's own first;
    // the app's lanes only when they have none of their own. Else Mushi cloud.
    lane = askedLane ?? own.find((l) => l.together) ?? (own.length === 0 ? team?.find((l) => l.together) : undefined) ?? null
    via = wanted === 'cloud' ? 'cloud' : wanted === 'worker' || lane?.together ? 'worker' : 'cloud'
  } else {
    // Ask for changes: back to whoever made the PR. The lane that made it, fit or not (a refusal says
    // what to update); Mushi cloud when no lane of the person's did. Never another agent by surprise.
    const preferred = input.preferLaneId ? lanes.find((l) => l.id === input.preferLaneId) : undefined
    lane = askedLane ?? preferred ?? null
    via = wanted === 'cloud' ? 'cloud' : lane ? 'worker' : wanted === 'worker' ? 'worker' : 'cloud'
  }
  if (via === 'worker') {
    if (!lane) {
      return jsonError(c, 'NO_LANE', team?.length ? 'No worker lane of this app fixes several findings at once. Pick a lane, or use Mushi Mushi cloud.' : 'You have no worker lane for this app. Use Mushi Mushi cloud, or add a lane on your machine.', 409)
    }
    if (input.together && !lane.together) {
      return jsonError(c, 'WORKER_TOO_OLD', `The machine behind lane ${lane.name} runs a Mushi Mushi CLI that fixes one report at a time. Update it (npm i -g @mushi-mushi/cli@latest), or use Mushi Mushi cloud.`, 409)
    }
    if (input.answers && !lane.answers) {
      return jsonError(c, 'WORKER_TOO_OLD', `The machine behind lane ${lane.name} runs a Mushi Mushi CLI that cannot pass your changes to its agent. Update it (npm i -g @mushi-mushi/cli@next), or choose Mushi Mushi cloud. The pull request is still open.`, 409)
    }
    if ((input.answerLength ?? 0) > OLD_WORKER_ANSWER_MAX && !lane.longAnswers) {
      return jsonError(c, 'WORKER_TOO_OLD', `The machine behind lane ${lane.name} runs a Mushi Mushi CLI that would cut a text over 1,500 characters (yours is ${input.answerLength}). Update it (npm i -g @mushi-mushi/cli@next), shorten the text, or choose Mushi Mushi cloud. The pull request is still open.`, 409)
    }
  }
  return { via, lane: via === 'worker' ? lane : null }
}

async function fixTogether(c: Context, deps: FixTogetherDeps): Promise<Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const a = await deps.callerCanAccessProject(c, db, userId, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const viewer = denyViewerWrite(c, (a.role as string | null | undefined) ?? null, 'start fixes')
  if (viewer) return viewer

  const body = (await c.req.json().catch(() => ({}))) as { reportIds?: unknown; via?: unknown; laneId?: unknown; cursorKeyId?: unknown }
  const keyChoice = parseCursorKeyChoice(body.cursorKeyId)
  if (!keyChoice.ok) return jsonError(c, 'INVALID_CURSOR_KEY', keyChoice.message, 400)
  const ids = Array.isArray(body.reportIds) ? [...new Set(body.reportIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : []
  if (ids.length < 2) return jsonError(c, 'VALIDATION_ERROR', 'Pick at least two findings to fix together.', 400)
  if (ids.length > TOGETHER_MAX_SELECTED) return jsonError(c, 'VALIDATION_ERROR', `Pick at most ${TOGETHER_MAX_SELECTED} findings at a time (you picked ${ids.length}).`, 400)

  // Who fixes them: the person's own worker lane when it takes combined fixes, else (no lane of
  // their own) one of the app's lanes they may queue on, as on Workers (work.ts writableLane),
  // else Mushi's cloud fix. The queue row and the audit row name the caller.
  const way = await chooseWay(c, db, { projectId, userId, via: body.via, laneId: body.laneId, together: true, answers: false, appLanesFor: a })
  if (way instanceof Response) return way
  // Who pays (#1417), as on a single fix and on Ask for changes: the Cursor account the person
  // chose, checked before anything starts. A worker lane never bills one (2026-12-15: combined
  // fixes ignored the choice and fell back to the pool's hourly key).
  const cursorKeyId = way.via === 'cloud' ? keyChoice.id : null
  if (cursorKeyId) {
    const [{ data: settings, error: settingsErr }, { data: repos, error: reposErr }] = await Promise.all([
      db.from('project_settings').select('cursor_default_model, github_repo_url, codebase_repo_url').eq('project_id', projectId).maybeSingle(),
      db.from('project_repos').select('repo_url, is_primary').eq('project_id', projectId),
    ])
    if (settingsErr || reposErr) return jsonError(c, 'DB_ERROR', 'Could not read the app settings. Try again.', 500)
    const st = (settings ?? {}) as { cursor_default_model?: string | null; github_repo_url?: string | null; codebase_repo_url?: string | null }
    const linked = (repos ?? []) as Array<{ repo_url: string; is_primary: boolean }>
    const repoUrl = linked.find((x) => x.is_primary)?.repo_url ?? st.github_repo_url ?? st.codebase_repo_url ?? null
    const paid = await deps.chosenKey(db as never, projectId, cursorKeyId, { repoUrl, model: st.cursor_default_model ?? null, viewerId: userId })
    if (!paid.ok) return jsonError(c, 'ACCOUNT_CANNOT_PAY', paid.message, 409)
  }
  return startFixes(c, deps, db, { projectId, userId, ids, way, cursorKeyId })
}

/** The app's own stops on this way of fixing, or null when it may start. */
export async function fixHeld(c: Context, deps: FixTogetherDeps, db: Db, projectId: string, via: 'worker' | 'cloud', autofixEnabled: boolean): Promise<Response | null> {
  if (via === 'cloud' && !autofixEnabled) {
    return jsonError(c, 'AUTOFIX_DISABLED', 'This app is set to "Diagnose only", so Mushi Mushi does not draft fixes. Change it in Settings → General.', 400)
  }
  const safety = await deps.safety(db, projectId, 'dispatch')
  if (!safety.allowed) return jsonError(c, safety.code ?? 'SAFETY_STOP', safety.reason ?? 'A safety stop holds fixes for this app.', safety.code === 'SAFETY_UNAVAILABLE' ? 503 : 423)
  // "Pause: Coding agents" stops the cloud fix itself: the fix worker would skip the job while the
  // console said it started (as Fix it, 2026-12-05). A person's own worker lane has its own stops.
  if (via === 'cloud') {
    const fixGate = await deps.safety(db, projectId, 'fix')
    if (!fixGate.allowed) return jsonError(c, fixGate.code ?? 'SAFETY_STOP', fixGate.reason ?? 'Coding agents are paused for this app.', fixGate.code === 'SAFETY_UNAVAILABLE' ? 503 : 423)
  }
  return null
}

/** Plan the reports into pull requests, queue or dispatch each group, one audit row per report: the result panel's answer. */
async function startFixes(
  c: Context,
  deps: FixTogetherDeps,
  db: Db,
  input: { projectId: string; userId: string; ids: string[]; way: Way; answer?: PersonAnswer; replaced?: { number: number; url: string }; cursorKeyId?: string | null },
): Promise<Response> {
  const { projectId, userId, ids, answer } = input
  const { via, lane } = input.way

  const [settingsRes, reposRes, reportsRes] = await Promise.all([
    db.from('project_settings').select('autofix_enabled, github_repo_url, autofix_agent').eq('project_id', projectId).maybeSingle(),
    db.from('project_repos').select('id, repo_url, is_primary').eq('project_id', projectId),
    // A restricted report is left out, so it reads as not found.
    db.from('reports').select(REPORT_COLUMNS).in('id', ids).is('restricted_at', null),
  ])
  if (settingsRes.error || reportsRes.error) return jsonError(c, 'DB_ERROR', 'Could not read the findings. Try again.', 500)
  const settings = settingsRes.data as { autofix_enabled?: boolean | null; github_repo_url?: string | null; autofix_agent?: string | null } | null
  const held = await fixHeld(c, deps, db, projectId, via, settings?.autofix_enabled === true)
  if (held) return held

  const repos = (reposRes.data ?? []) as Array<{ id: string; repo_url: string; is_primary?: boolean | null }>
  const primary = repos.find((r) => r.is_primary) ?? repos[0] ?? null
  const reports = new Map(((reportsRes.data ?? []) as TogetherReport[]).map((r) => [r.id, r]))

  const [attRes, jobsRes, claimed, confirmFirst, upkeep] = await Promise.all([
    db.from('fix_attempts').select(ATTEMPT_COLUMNS).in('report_id', ids),
    db.from('fix_dispatch_jobs').select('report_id, dispatch_metadata').eq('project_id', projectId).in('status', ['queued', 'running']),
    activeWorkClaims(db as never, ids, deps.now()),
    driftConfirmBlocks(db as never, ids),
    upkeepReports(db as never, ids),
  ])
  if (attRes.error || jobsRes.error || 'error' in claimed) return jsonError(c, 'DB_ERROR', 'Could not read what is already being fixed. Try again.', 500)
  const attempts = new Map<string, TogetherAttempt[]>()
  for (const r of (attRes.data ?? []) as TogetherAttempt[]) attempts.set(r.report_id, [...(attempts.get(r.report_id) ?? []), r])
  const inFlight = new Set<string>()
  for (const j of (jobsRes.data ?? []) as Array<{ report_id: string; dispatch_metadata: Record<string, unknown> | null }>) {
    inFlight.add(j.report_id)
    const t = (j.dispatch_metadata?.together as { report_ids?: unknown } | undefined)?.report_ids
    if (Array.isArray(t)) for (const id of t) if (typeof id === 'string') inFlight.add(id)
  }

  const plan = planTogether(ids, reports, {
    projectId,
    attempts,
    inFlight,
    claimed: claimed.ids,
    hasRepo: !!primary || !!settings?.github_repo_url,
    confirmFirst,
    upkeep,
    repoId: primary?.id ?? null,
    repoName: primary?.repo_url?.replace(/^https?:\/\/github\.com\//i, '') ?? null,
  })

  const groups: Array<{ leadReportId: string; reportIds: string[]; dispatchId?: string }> = []
  const notStarted: Array<{ reportIds: string[]; reason: string }> = []
  let waits: AgentGateRefusal | null = null
  for (const group of plan.groups) {
    const [lead, ...rest] = group
    // An agent account's fix waits as Mushi's own do, on a lane or in the cloud: once per pull request.
    // Start over asked before it closed the old one.
    const wait = input.replaced ? null : await agentDispatchWait(db as never, userId, projectId, group)
    if (wait) {
      waits = wait
      notStarted.push({ reportIds: group, reason: wait.message })
      continue
    }
    if (via === 'worker') {
      const q = await enqueueReports(db as never, { id: lane!.id, projectId, hostId: lane!.host_id }, [lead!], {
        source: 'console',
        addedBy: userId,
        front: true,
        now: deps.now(),
        ...(rest.length ? { combined: rest } : {}),
        ...(answer ? { personAnswer: { ...answer } } : {}),
      })
      if ('error' in q) {
        log.warn('combined fix not queued', { projectId, lead, err: errorForLog(q.error) })
        notStarted.push({ reportIds: group, reason: 'It could not be queued. Try again.' })
        continue
      }
      groups.push({ leadReportId: lead!, reportIds: group })
    } else {
      const { data: job, error } = await db
        .from('fix_dispatch_jobs')
        .insert({
          project_id: projectId,
          report_id: lead,
          requested_by: userId,
          status: 'queued',
          dispatch_metadata: {
            trigger: consoleDispatchTrigger(userId),
            source: answer ? 'fix_redo' : 'fix_together',
            ...(rest.length ? { together: { report_ids: group } } : {}),
            ...(answer ? { person_answer: { ...answer } } : {}),
            // The account the person chose pays (who pays); without it Mushi picks.
            ...(input.cursorKeyId ? { cursor_key_id: input.cursorKeyId } : {}),
          },
        })
        .select('id')
        .single()
      if (error || !job) {
        log.warn('combined fix not dispatched', { projectId, lead, err: error ? errorForLog(error) : 'no row' })
        notStarted.push({ reportIds: group, reason: 'Mushi Mushi could not start the fix. Try again.' })
        continue
      }
      const dispatchId = (job as { id: string }).id
      deps.invokeFixWorker(dispatchId).catch(() => undefined)
      groups.push({ leadReportId: lead!, reportIds: group, dispatchId })
    }
  }

  // Every pull request waits: a refusal, so a script never reads it as started.
  if (waits && groups.length === 0) return jsonError(c, waits.code, waits.message, 409)

  // One audit row per report that went in, naming its pull request's group.
  for (const g of groups) {
    for (const reportId of g.reportIds) {
      // Ask for changes: the audit says a person asked and which PR it replaced, never their text.
      await deps.logAudit(db as never, projectId, userId, answer ? 'fix.changes_requested' : 'fix.together_requested', 'report', reportId, {
        via,
        lane: via === 'worker' ? lane!.name : null,
        // A teammate's machine: the caller queued it there (the queue row says so too, added_by).
        ...(via === 'worker' && !lane!.mine ? { lane_mine: false } : {}),
        lead_report_id: g.leadReportId,
        report_ids: g.reportIds,
        dispatch_id: g.dispatchId ?? null,
        ...(input.replaced ? { replaced_pr_url: input.replaced.url } : {}),
      }).catch((e) => log.error('combined fix started without an audit row', { projectId, reportId, err: errorForLog(e) }))
    }
  }

  return c.json({
    ok: true,
    data: {
      via,
      lane: via === 'worker' ? { id: lane!.id, name: lane!.name, mine: lane!.mine } : null,
      // Who runs a cloud fix: the app's agent, as the fix worker resolves it (no override is sent).
      agent: via === 'cloud' ? resolveRequestedAgent(undefined, settings?.autofix_agent, { cursorPayerChosen: !!input.cursorKeyId }) : null,
      groups,
      skipped: plan.skipped,
      splitReason: plan.splitReason,
      notStarted,
      ...(input.replaced ? { replaced: input.replaced } : {}),
    },
  })
}

const REDO_ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, branch, commit_sha, pr_url, pr_number, pr_state, merged_at, combined_into, repo_id'
type RedoAttempt = {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  merged_at: string | null
  combined_into: string | null
  repo_id: string | null
}

/** The comment on the closed PR. The person's words stay in Mushi: the repository may be public. */
export const REDO_PR_COMMENT =
  'Closed from the Mushi Mushi console: a member of this app asked for changes, and Mushi Mushi is doing this fix again with them. The new pull request carries the same `Mushi report:` lines.'

async function fixRedo(c: Context, deps: FixTogetherDeps): Promise<Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const a = await deps.callerCanAccessProject(c, db, userId, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const viewer = denyViewerWrite(c, (a.role as string | null | undefined) ?? null, 'ask for changes')
  if (viewer) return viewer

  const body = (await c.req.json().catch(() => ({}))) as { fixId?: unknown; answer?: unknown; via?: unknown; laneId?: unknown; cursorKeyId?: unknown }
  const fixId = typeof body.fixId === 'string' && UUID_RE.test(body.fixId) ? body.fixId : null
  if (!fixId) return jsonError(c, 'VALIDATION_ERROR', 'fixId must be a uuid', 400)
  const parsed = parsePersonAnswer(body.answer)
  if (!parsed.ok) return jsonError(c, 'INVALID_ANSWER', parsed.message, 400)
  const keyChoice = parseCursorKeyChoice(body.cursorKeyId)
  if (!keyChoice.ok) return jsonError(c, 'INVALID_CURSOR_KEY', keyChoice.message, 400)
  if (!parsed.text) return jsonError(c, 'INVALID_ANSWER', 'Write what to change.', 400)

  // The fix, or the combined fix it belongs to: the lead attempt owns the pull request.
  const { data: row, error: rowErr } = await db.from('fix_attempts').select(REDO_ATTEMPT_COLUMNS).eq('id', fixId).maybeSingle()
  if (rowErr) return jsonError(c, 'DB_ERROR', 'Could not read the fix. Try again.', 500)
  let lead = row as RedoAttempt | null
  if (lead?.combined_into) {
    const { data: l, error: lErr } = await db.from('fix_attempts').select(REDO_ATTEMPT_COLUMNS).eq('id', lead.combined_into).maybeSingle()
    if (lErr) return jsonError(c, 'DB_ERROR', 'Could not read the fix. Try again.', 500)
    lead = l as RedoAttempt | null
  }
  if (!lead || lead.project_id !== projectId || !lead.report_id) return jsonError(c, 'NOT_FOUND', 'Fix not found', 404)
  if (lead.merged_at) return jsonError(c, 'ALREADY_MERGED', 'This fix is merged. Reopen the report to fix it again.', 409)
  const pr = lead.pr_url ? parsePullRequestUrl(lead.pr_url) : null
  if (!pr || (lead.pr_state !== 'open' && lead.pr_state !== 'draft')) {
    return jsonError(c, 'NO_OPEN_PR', 'This fix has no open pull request to change. Use Retry, or Fix it again from the report.', 409)
  }
  const { data: kids, error: kidsErr } = await db.from('fix_attempts').select('report_id').eq('combined_into', lead.id)
  if (kidsErr) return jsonError(c, 'DB_ERROR', 'Could not read the fix. Try again.', 500)
  const ids = [...new Set([lead.report_id, ...((kids ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id).filter((x): x is string => !!x)])]
  if (await noAgentForUpkeep(db as never, lead, ids)) return jsonError(c, 'UPKEEP_FIX', UPKEEP_NO_CHANGES, 409)

  // The lane that made the PR, from the lead report's latest claim (none: a cloud fix).
  const { data: claims } = await db.from('work_claims').select('lane_id').eq('report_id', lead.report_id).eq('kind', 'fix').order('claimed_at', { ascending: false }).limit(1)
  const madeOnLane = ((claims ?? []) as Array<{ lane_id: string | null }>)[0]?.lane_id ?? null
  const way = await chooseWay(c, db, { projectId, userId, via: body.via, laneId: body.laneId, preferLaneId: madeOnLane, together: ids.length > 1, answers: true, answerLength: parsed.text.length })
  if (way instanceof Response) return way

  // Every stop that would refuse the new fix is checked while the PR is still open.
  const { data: settings, error: settingsErr } = await db.from('project_settings').select('autofix_enabled, cursor_default_model').eq('project_id', projectId).maybeSingle()
  if (settingsErr) return jsonError(c, 'DB_ERROR', 'Could not read the app settings. Try again.', 500)
  const s = settings as { autofix_enabled?: boolean | null; cursor_default_model?: string | null } | null
  const held = await fixHeld(c, deps, db, projectId, way.via, s?.autofix_enabled === true)
  if (held) return held
  // A worker lane never bills a Cursor account here: the choice applies to the cloud only.
  const cursorKeyId = way.via === 'cloud' ? keyChoice.id : null
  if (cursorKeyId) {
    const paid = await deps.chosenKey(db as never, projectId, cursorKeyId, { repoUrl: `https://github.com/${pr.owner}/${pr.repo}`, model: s?.cursor_default_model ?? null, viewerId: userId })
    if (!paid.ok) return jsonError(c, 'ACCOUNT_CANNOT_PAY', `${paid.message} The pull request is still open.`, 409)
  }

  // An agent account's start over is an automatic fix: asked while the PR is still open.
  const wait = await agentDispatchWait(db as never, userId, projectId, ids)
  if (wait) return jsonError(c, wait.code, `${wait.message} The pull request is still open.`, 409)

  // Close the PR first: the reports are free again only once it is closed.
  const token = await deps.token(db, lead)
  if (!token) return jsonError(c, 'NO_GITHUB', 'Connect GitHub for this app first. The pull request is still open.', 409)
  const ref = { owner: pr.owner, repo: pr.repo }
  // An ask for changes on this PR counts as an agent on its reports (MB-007): left active, the PR would
  // close and nothing would start. End it and stop its agent first; if that fails the PR stays open.
  let ended: EndedAsk[]
  try {
    ended = await endActiveAsks(db as never, lead.id, 'You started over.', deps.now())
  } catch (err) {
    log.warn('start over refused: active ask not ended', { fixId: lead.id, err: errorForLog(err) })
    return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not stop the changes being made to this pull request. It is still open; try again.', 500)
  }
  for (const ask of ended) {
    await deps.stopAgent(db, ask)
    if (ask.runner === 'worker') await releaseAskWork(db as never, ask.id, deps.now())
  }
  await deps.comment(token, ref, pr.number, REDO_PR_COMMENT)
  const { closeFixPullRequest } = await import('../../_shared/fix-close.ts')
  const closed = await closeFixPullRequest(
    db as never,
    {
      fix: { id: lead.id, project_id: lead.project_id, report_id: lead.report_id, agent: lead.agent, branch: lead.branch, commit_sha: lead.commit_sha, pr_url: lead.pr_url, pr_number: lead.pr_number },
      prNumber: pr.number,
      reason: 'a member asked for changes; Mushi Mushi is doing the fix again with them.',
      author: 'Mushi Mushi console',
      now: deps.now(),
      source: 'console',
    },
    () => deps.closePull(token, ref, pr.number),
  )
  if (!closed.ok) return jsonError(c, 'GITHUB_CLOSE_FAILED', `GitHub did not close pull request #${pr.number}. Nothing was started; try again.${ended.length ? ' The changes being made were stopped.' : ''}`, 502)

  // A queue row left from before would keep its place and drop the text (the upsert ignores duplicates).
  if (way.via === 'worker' && way.lane) await db.from('work_queue').delete().eq('lane_id', way.lane.id).in('report_id', ids)
  const answer: PersonAnswer = { text: parsed.text, at: deps.now().toISOString(), by: userId, kind: 'changes', replaces: lead.pr_url! }
  return startFixes(c, deps, db, { projectId, userId, ids, way, answer, replaced: { number: pr.number, url: lead.pr_url! }, cursorKeyId })
}
