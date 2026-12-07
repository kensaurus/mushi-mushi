/**
 * FILE: api/routes/ux-scorecard-budget.ts
 * PURPOSE: Screens' "Score the rest" (g17, 2026-12-05): hold more AI budget for a check whose budget ran out
 *          before every screen was scored. Only a person's press reaches here (a signed-in member who is not a
 *          viewer; never a worker or an API key), because it spends AI budget; the console then scores the
 *          screens through the scorecard routes. With `keys` ("Score it anyway") it holds budget only for those
 *          screens, and only the ones that look like the launch screen. Served by api-more (api and api-loop are at their upload
 *          budgets); api forwards the path.
 */

import type { Hono, MiddlewareHandler } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { isBudgetLeftSurface, UX_CAPTURES_MAX_RUN_PAGES } from '../../_shared/ux-captures.ts'
import { classifyMisses, comparesPictures } from '../../_shared/missed-screen.ts'
import { UX_SCORECARD_RUN_ID_RE } from '../../_shared/ux-scorecard-io.ts'
import { extendRunBudget, scorecardReserveUsd } from '../../_shared/llm-reservations.ts'
import { callerCanAccessProject, dbError, jsonError } from '../shared.ts'

export function registerUxScorecardBudgetRoutes(app: Hono<{ Variables: Variables }>, opts: { auth?: MiddlewareHandler } = {}): void {
  app.post('/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget', opts.auth ?? jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const localRunId = c.req.param('runId')!
    if (!UX_SCORECARD_RUN_ID_RE.test(localRunId)) return jsonError(c, 'VALIDATION_ERROR', 'Bad run id.')
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    if (access.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot run the UX scorecard.', 403)
    const { data: run, error: runErr } = await db.from('ux_runs').select('id, kind, current_progress, start_url, platform').eq('project_id', projectId).eq('local_run_id', localRunId).maybeSingle()
    if (runErr) return dbError(c, runErr)
    if (!run || (run as { kind: string }).kind !== 'scorecard') return jsonError(c, 'NOT_FOUND', 'Sync the scorecard run (PUT) first.', 404)
    const r = run as { id: string; current_progress?: unknown; start_url?: string | null; platform?: string | null }
    if (((r.current_progress ?? null) as { kind?: unknown } | null)?.kind === 'branch_capture') {
      return jsonError(c, 'VALIDATION_ERROR', 'A fix branch capture is scored by its quality gate, not here.')
    }
    const { data: rows, error } = await db.from('ux_surfaces').select('path, label, status, note, score, thumbs, facts').eq('run_id', r.id).limit(UX_CAPTURES_MAX_RUN_PAGES)
    if (error) return dbError(c, error)
    const pages = (rows ?? []) as Array<{ path: string; label: string | null; status: string; note: string | null; score: number | null; thumbs: unknown; facts: unknown }>
    const body = (await c.req.json().catch(() => null)) as { keys?: unknown } | null
    const keys = Array.isArray(body?.keys) ? new Set(body.keys) : null
    // A screen whose picture is home is not left for "Score the rest": it did not reach, or waits for "Score it anyway".
    const missed = comparesPictures(r) ? classifyMisses(pages) : new Map()
    const left = pages.filter((s) => s.score == null && (keys ? keys.has(s.path) && missed.get(s.path)?.confirmed === false : isBudgetLeftSurface(s) && !missed.has(s.path))).length
    if (!left && keys) return jsonError(c, 'NOTHING_LEFT', 'These screens are scored already, or the capture did not reach them.', 409)
    if (!left) return jsonError(c, 'NOTHING_LEFT', 'Every screen of this check that its budget left out is scored already.', 409)
    const held = await extendRunBudget(db, { projectId, uxRunId: r.id, usd: scorecardReserveUsd(left) })
    if (!held.ok) return jsonError(c, held.code, held.message, held.status)
    await logAudit(db, projectId, userId, 'ux_run.budget_extended', 'ux_run', localRunId, { screens: left, usd: held.reservedUsd }).catch(() => null)
    return c.json({ ok: true, data: { screens: left, reservedUsd: held.reservedUsd } })
  })
}
