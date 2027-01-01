/**
 * FILE: packages/server/supabase/functions/api/routes/fix-ask.ts
 * PURPOSE: "Ask for changes" that continues a fix's open pull request
 *          (MB-007, ADR 0111 section 12). The owner's own apps first:
 *          operators' feature ask_continues_pr. Starting over stays POST .../fixes/redo.
 *
 *   GET  /v1/admin/projects/:id/fixes/:fixId/ask-options
 *   → { continues, runner, builtin, lanes: [{ id, name, ready }], laneId, startWith, repoId }
 *     What the dialog offers. `refused`: no agent works on this one at all, and why.
 *     `continues` false: an ask would be refused, so
 *     the dialog says so and offers only Start over (POST .../fixes/redo).
 *     `startWith`: the Cursor account that paid for the fix ('integrations' =
 *     the app's own Cursor connection).
 *
 *   POST /v1/admin/projects/:id/fixes/ask
 *     { fixId, answer, runner: 'cursor_cloud' | 'worker' | 'builtin', laneId?, cursorKeyId? }
 *   → { askId, runner, lane, pr: { number, url } }
 *
 * Served by api-loop with fix-together.ts (api forwards the paths), for api-more's upload budget.
 *
 * Nothing here closes the pull request. A branch that is gone, in a fork or
 * in conflict with its base is refused with `startOver: true`, so the dialog
 * can offer that instead. Console session only.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { parsePersonAnswer } from '../../_shared/person-answer.ts'
import { ASKS_NOT_SET_UP, endActiveAsks } from '../../_shared/person-changes-db.ts'
import { parsePullRequestUrl } from '../../_shared/pr-substance.ts'
import { parseCursorKeyChoice } from '../../_shared/cursor-payer.ts'
import { resolveChosenCursorKey } from '../../_shared/cursor-payer-db.ts'
import { enqueueReports } from '../../_shared/work-claims.ts'
import { readPullLive, type ReadPull } from '../../_shared/work-asks.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { OUTSIDE_FIX_AGENT } from '../../_shared/auto-decide.ts'
import { UPKEEP_NO_CHANGES } from '../../_shared/upkeep-link.ts'
import { noAgentForUpkeep } from '../../_shared/upkeep-link-db.ts'
import { jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { defaultFixTogetherDeps, fixHeld, myFixLanes, type FixTogetherDeps } from './fix-together.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('fix-ask')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The app's own Integrations key as a "Who pays" choice: "This app's Cursor connection". */
export const INTEGRATIONS_KEY = 'integrations'
const RUNNERS = ['cursor_cloud', 'worker', 'builtin'] as const
type Runner = (typeof RUNNERS)[number]
const CLOUD = ['cursor_cloud', 'github_cloud_agent']

export interface FixAskDeps {
  flagOn: (db: Db, projectId: string) => Promise<boolean>
  readPull: ReadPull
  /** Whether the app's Integrations key is the one its Cursor fixes use now. */
  integrationsKey: (db: Db, projectId: string) => Promise<boolean>
  chosenKey: typeof resolveChosenCursorKey
  /** Start the ask now instead of at the next 10-minute tick. Never throws. */
  kick: () => Promise<void>
}

export const defaultFixAskDeps: FixAskDeps = {
  flagOn: (db, projectId) => releaseFlagOn(db as never, projectId, 'ask_continues_pr').catch(() => false),
  readPull: readPullLive,
  integrationsKey: async (db, projectId) => {
    const { resolveCursorApiKeyWithSource } = await import('../../_shared/cursor-keys.ts')
    return (await resolveCursorApiKeyWithSource(db as never, projectId).catch(() => null))?.source === 'legacy'
  },
  chosenKey: resolveChosenCursorKey,
  kick: async () => {
    const url = Deno.env.get('SUPABASE_URL')
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!url || !key) return
    await fetch(`${url}/functions/v1/review-followup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ asksOnly: true }),
      signal: AbortSignal.timeout(2_000),
    }).catch(() => {
      /* The next tick starts it. */
    })
  },
}

interface Fix {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  merged_at: string | null
  combined_into: string | null
  repo_id: string | null
  external_agent_ref: unknown
}
const FIX_COLUMNS = 'id, project_id, report_id, agent, pr_url, pr_number, pr_state, merged_at, combined_into, repo_id, external_agent_ref'

/** The fix that owns the pull request (a combined fix's lead) and every report it fixes. */
async function loadFix(c: Context, db: Db, projectId: string, fixId: unknown): Promise<{ fix: Fix; reportIds: string[]; madeOnLane: string | null } | Response> {
  if (typeof fixId !== 'string' || !UUID_RE.test(fixId)) return jsonError(c, 'VALIDATION_ERROR', 'fixId must be a uuid', 400)
  const read = async (id: string) => await db.from('fix_attempts').select(FIX_COLUMNS).eq('id', id).maybeSingle()
  let { data, error } = await read(fixId)
  const child = (data as Fix | null)?.combined_into
  if (!error && child) ({ data, error } = await read(child))
  if (error) return jsonError(c, 'DB_ERROR', 'Could not read the fix. Try again.', 500)
  const fix = data as Fix | null
  if (!fix || fix.project_id !== projectId || !fix.report_id) return jsonError(c, 'NOT_FOUND', 'Fix not found', 404)
  const [kids, claims] = await Promise.all([
    db.from('fix_attempts').select('report_id').eq('combined_into', fix.id),
    db.from('work_claims').select('lane_id').eq('report_id', fix.report_id).eq('kind', 'fix').order('claimed_at', { ascending: false }).limit(1),
  ])
  if (kids.error) return jsonError(c, 'DB_ERROR', 'Could not read the fix. Try again.', 500)
  const others = ((kids.data ?? []) as Array<{ report_id: string | null }>).map((k) => k.report_id).filter((x): x is string => !!x)
  return { fix, reportIds: [...new Set([fix.report_id, ...others])], madeOnLane: ((claims.data ?? []) as Array<{ lane_id: string | null }>)[0]?.lane_id ?? null }
}

/** The account that paid for the fix's own run, as the picker's starting choice. */
export function startWithOf(ref: unknown): string | null {
  const r = ref as { key_id?: unknown; key_source?: unknown } | null
  if (typeof r?.key_id === 'string') return r.key_id
  return r?.key_source === 'legacy' ? INTEGRATIONS_KEY : null
}

async function open(c: Context, deps: FixTogetherDeps, write: boolean): Promise<{ db: Db; projectId: string; userId: string } | Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'project id must be a uuid', 400)
  const db = deps.getServiceClient()
  const userId = c.get('userId') as string
  const a = await deps.callerCanAccessProject(c, db, userId, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  const viewer = write ? denyViewerWrite(c, (a.role as string | null | undefined) ?? null, 'ask for changes') : null
  return viewer ?? { db, projectId, userId }
}

export async function askOptions(c: Context, deps: FixTogetherDeps, ask: FixAskDeps): Promise<Response> {
  const o = await open(c, deps, false)
  if (o instanceof Response) return o
  const f = await loadFix(c, o.db, o.projectId, c.req.param('fixId'))
  if (f instanceof Response) return f
  // Nor may it be started over, so this comes before the flag.
  if (await noAgentForUpkeep(o.db as never, f.fix, f.reportIds)) return c.json({ ok: true, data: { continues: false, refused: UPKEEP_NO_CHANGES } })
  if (!(await ask.flagOn(o.db, o.projectId))) return c.json({ ok: true, data: { continues: false } })
  const lanes = (await myFixLanes(o.db, o.projectId, o.userId)).map((l) => ({ id: l.id, name: l.name, ready: l.longAnswers }))
  const made = lanes.find((l) => l.id === f.madeOnLane) ?? null
  const builtin = f.reportIds.length === 1 && f.fix.agent !== OUTSIDE_FIX_AGENT
  const runner: Runner = made ? 'worker' : CLOUD.includes(f.fix.agent ?? '') || !builtin ? 'cursor_cloud' : 'builtin'
  return c.json({ ok: true, data: { continues: true, runner, builtin, lanes, laneId: made?.id ?? null, startWith: startWithOf(f.fix.external_agent_ref), repoId: f.fix.repo_id } })
}

export async function askForChanges(c: Context, deps: FixTogetherDeps, ask: FixAskDeps): Promise<Response> {
  const o = await open(c, deps, true)
  if (o instanceof Response) return o
  const { db, projectId, userId } = o
  const body = (await c.req.json().catch(() => ({}))) as { fixId?: unknown; answer?: unknown; runner?: unknown; laneId?: unknown; cursorKeyId?: unknown }
  const f = await loadFix(c, db, projectId, body.fixId)
  if (f instanceof Response) return f
  const { fix, reportIds } = f
  // Before the switch below, which offers "Start over": upkeep refuses that as well.
  if (await noAgentForUpkeep(db as never, fix, reportIds)) return jsonError(c, 'UPKEEP_FIX', UPKEEP_NO_CHANGES, 409)
  if (!(await ask.flagOn(db, projectId))) return jsonError(c, 'NOT_AVAILABLE', 'This app does not continue pull requests yet. Use Start over.', 409)
  const parsed = parsePersonAnswer(body.answer)
  if (!parsed.ok) return jsonError(c, 'INVALID_ANSWER', parsed.message, 400)
  if (!parsed.text) return jsonError(c, 'INVALID_ANSWER', 'Write what to change.', 400)
  const runner = RUNNERS.find((r) => r === body.runner)
  if (!runner) return jsonError(c, 'VALIDATION_ERROR', `runner must be one of ${RUNNERS.join(', ')}.`, 400)
  if (fix.merged_at) return jsonError(c, 'ALREADY_MERGED', 'This fix is merged. Reopen the report to fix it again.', 409)
  const pr = fix.pr_url ? parsePullRequestUrl(fix.pr_url) : null
  if (!pr || (fix.pr_state !== 'open' && fix.pr_state !== 'draft')) return jsonError(c, 'NO_OPEN_PR', 'This fix has no open pull request to change. Use Retry, or Fix it again from the report.', 409)

  if (runner === 'builtin' && fix.agent === OUTSIDE_FIX_AGENT) {
    return jsonError(c, 'RUNNER_CANNOT', "Mushi Mushi's fixer does not push to a pull request a person opened. Choose Cursor or your worker.", 409)
  }
  if (runner === 'builtin' && reportIds.length > 1) {
    return jsonError(c, 'RUNNER_CANNOT', "Mushi Mushi's fixer cannot continue a pull request that fixes several reports. Choose Cursor or your worker, or start over.", 409)
  }
  const lane = runner === 'worker' ? (await myFixLanes(db, projectId, userId)).find((l) => l.id === (body.laneId ?? f.madeOnLane)) ?? null : null
  if (runner === 'worker' && !lane) return jsonError(c, 'NO_LANE', 'That worker lane is not one of yours for this app. Choose another, or Cursor.', 409)
  if (lane && !lane.longAnswers) {
    return jsonError(c, 'WORKER_TOO_OLD', `The machine behind lane ${lane.name} runs a Mushi Mushi CLI that cannot continue a pull request. Update it (npm i -g @mushi-mushi/cli@next), or choose Cursor. The pull request is still open.`, 409)
  }
  const { data: settings, error: settingsErr } = await db.from('project_settings').select('autofix_enabled, cursor_default_model').eq('project_id', projectId).maybeSingle()
  if (settingsErr) return jsonError(c, 'DB_ERROR', 'Could not read the app settings. Try again.', 500)
  const s = settings as { autofix_enabled?: boolean | null; cursor_default_model?: string | null } | null
  const held = await fixHeld(c, deps, db, projectId, runner === 'worker' ? 'worker' : 'cloud', s?.autofix_enabled === true)
  if (held) return held

  const live = await ask.readPull(db as never, fix)
  if (!live?.headSha) return jsonError(c, 'GITHUB_READ_FAILED', 'Mushi Mushi could not read the pull request on GitHub. Try again in a minute.', 503)
  if (!live.open) return jsonError(c, 'NO_OPEN_PR', 'The pull request is already closed or merged on GitHub.', 409)
  const cannot = (code: string, message: string) => c.json({ ok: false, error: { code, message, startOver: true } }, 409)
  if (!live.headRepoId || live.headRepoId !== live.baseRepoId) return cannot('BRANCH_GONE', "The pull request's branch is gone or in a fork, so nobody can add to it.")
  if (live.mergeable === false) return cannot('CONFLICTS', `Pull request #${pr.number} conflicts with its base branch. Resolve that on GitHub first.`)

  // The account a person chose pays, and only that one; checked before anything is stored.
  let key: { id: string | null; kind: 'pool' | 'legacy' | null } = { id: null, kind: null }
  if (runner === 'cursor_cloud' && body.cursorKeyId === INTEGRATIONS_KEY) {
    if (!(await ask.integrationsKey(db, projectId))) return jsonError(c, 'ACCOUNT_CANNOT_PAY', "This app's Cursor connection can't be used now. Choose who pays.", 409)
    key = { id: null, kind: 'legacy' }
  } else if (runner === 'cursor_cloud') {
    const choice = parseCursorKeyChoice(body.cursorKeyId)
    if (!choice.ok) return jsonError(c, 'INVALID_CURSOR_KEY', choice.message, 400)
    if (choice.id) {
      const paid = await ask.chosenKey(db as never, projectId, choice.id, { repoUrl: `https://github.com/${pr.owner}/${pr.repo}`, model: s?.cursor_default_model ?? null, viewerId: userId })
      if (!paid.ok) return jsonError(c, 'ACCOUNT_CANNOT_PAY', paid.message, 409)
      key = { id: choice.id, kind: 'pool' }
    }
  }

  const { data: askId, error } = await db.rpc('create_fix_change_request', {
    p_project_id: projectId,
    p_fix_id: fix.id,
    p_report_ids: reportIds,
    p_pr_url: fix.pr_url!,
    p_body: parsed.text,
    p_asked_by: userId,
    p_runner: runner,
    p_head_sha: live.headSha,
    p_lane_id: lane?.id ?? null,
    p_key_id: key.id,
    p_key_kind: key.kind,
  })
  if (error?.code === '23505') return jsonError(c, 'ALREADY_CHANGING', 'Changes are already being made to this pull request. Wait for them, or start over.', 409)
  if (error && ['42883', 'PGRST202', '42P01', 'PGRST205'].includes(error.code ?? '')) return jsonError(c, 'NOT_SET_UP', ASKS_NOT_SET_UP, 503)
  if (error || typeof askId !== 'string') {
    log.warn('ask not stored', { fixId: fix.id, err: error ? errorForLog(error) : undefined })
    return jsonError(c, 'DB_ERROR', 'Your changes could not be saved. The pull request is still open; try again.', 500)
  }

  if (lane) {
    // The queue row names the ask, never its words. One left from before would keep its place and win.
    await db.from('work_queue').delete().eq('lane_id', lane.id).eq('report_id', fix.report_id!)
    const q = await enqueueReports(db as never, { id: lane.id, projectId, hostId: lane.host_id }, [fix.report_id!], { source: 'console', addedBy: userId, front: true, now: deps.now(), personAnswer: { kind: 'changes', ask: askId } })
    if ('error' in q || q.queued === 0) {
      await endActiveAsks(db as never, fix.id, 'It could not be queued on your worker.', deps.now()).catch(() => [])
      return jsonError(c, 'NOT_QUEUED', 'Your changes could not be queued on that worker. The pull request is still open; try again.', 500)
    }
  } else await ask.kick()

  for (const reportId of reportIds) {
    await deps.logAudit(db, projectId, userId, 'fix.changes_requested', 'report', reportId, { via: runner, continues: fix.pr_url, askId })
  }
  return c.json({ ok: true, data: { askId, runner, lane: lane ? { id: lane.id, name: lane.name } : null, pr: { number: pr.number, url: fix.pr_url } } })
}

export function registerFixAskRoutes(app: Hono<{ Variables: Variables }>, deps: FixTogetherDeps = defaultFixTogetherDeps, ask: FixAskDeps = defaultFixAskDeps): void {
  app.get('/v1/admin/projects/:id/fixes/:fixId/ask-options', deps.jwtAuth, (c) => askOptions(c, deps, ask))
  app.post('/v1/admin/projects/:id/fixes/ask', deps.jwtAuth, (c) => askForChanges(c, deps, ask))
}
