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
 *          Served by api-more (api, api-ext and api-loop are at their upload budgets); `api` forwards the path.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { buildPromiseHealth } from '../../_shared/promise-health.ts'
import { loadPromiseHealthInputs } from '../../_shared/promise-health-db.ts'
import { readPredicted } from '../../_shared/promise-predicted.ts'
import { parseUuidParam, userCanAccessProject } from '../shared.ts'

type Ctx = Context<{ Variables: Variables }>

export function registerPromiseHealthRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/promise-health', jwtAuth, async (c: Ctx) => {
    const parsed = parseUuidParam(c)
    if (!parsed.ok) return parsed.error
    const projectId = parsed.value
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404)
    const now = new Date()
    const [inputs, predicted] = await Promise.all([
      loadPromiseHealthInputs(db, projectId, now, { ownDisplays: c.req.query('own_displays') === '1' }),
      readPredicted(db, projectId, now.getTime()),
    ])
    const everyone = buildPromiseHealth(inputs, now, 'everyone')
    // Predicted numbers ride beside the promises, never in their metrics: they never count toward a state.
    return c.json({ ok: true, data: { projectId, ...buildPromiseHealth(inputs, now, 'users'), everyone: everyone.promises, predicted } })
  })
}
