/**
 * FILE: packages/server/supabase/functions/api/routes/bug-trail.ts
 * PURPOSE: Where bugs and signals went (owner's re-check, night of 1 Dec
 *          2026). Served by `api-loop` (`api` forwards the paths; api is near
 *          its upload budget).
 *
 *   GET /v1/admin/bug-trail/dismissals?projectId=
 *       Progress's dismissed measure as three figures (R7): dismissed by a
 *       person one at a time, cleared in bulk, set aside after 30 days, over
 *       the Bugs page's All and Dismissed rows. `estimated` counts the closes
 *       made before closes were recorded (migration 20261202110000), split by
 *       time instead. The goal ("bugs dismissed under 10%") counts only the
 *       first figure.
 *   GET /v1/admin/bug-trail/signals?projectId=
 *       The Signals tab's trail (R8): per hour of the last 14 days, how many
 *       guesses left it and how (promoted, dismissed, cleared by Mushi's own
 *       clean-up, past their 14 days). The console groups the hours by the
 *       viewer's own day: "8 left on 1 Dec: 1 promoted, 7 dismissed".
 *       Since review r7 (S3) the same read also says what is collected
 *       (`collection`) and which guesses keep coming back over 30 days, rows
 *       that already left included (`persistence`); _shared/signal-history.ts.
 *       Each part is read on its own: one that fails comes back as `error`
 *       (or null, or `trailError`), so a failure never reads as "none".
 *
 * No projectId: the app the console pins (X-Mushi-Project-Id), else every app
 * the caller can open. Console session only (jwtAuth).
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { callerProjectIds, userCanAccessProject } from '../shared.ts'
import { SIGNAL_TTL_DAYS } from '../../_shared/report-signal.ts'
import { readSignalHistory } from '../../_shared/signal-history.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Db = ReturnType<typeof getServiceClient>
// deno-lint-ignore no-explicit-any
type Ctx = any

async function trailProjectIds(c: Ctx, db: Db): Promise<{ ids: string[] } | { denied: Response }> {
  const userId = c.get('userId') as string
  const requested = c.req.query('projectId')?.trim()
  if (requested) {
    if (!UUID_RE.test(requested)) return { denied: c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'projectId is not a uuid.' } }, 400) }
    const access = await userCanAccessProject(db, userId, requested)
    if (!access.allowed) return { denied: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404) }
    return { ids: [requested] }
  }
  // The console's pinned app (X-Mushi-Project-Id), else every app the caller can open.
  return { ids: await callerProjectIds(c, db, userId) }
}

/** One row of report_dismissal_breakdown, numbers as numbers. */
function dismissalBreakdownOf(row: Record<string, unknown> | null | undefined) {
  const n = (k: string) => Number(row?.[k] ?? 0) || 0
  return {
    bugs: n('bugs'),
    dismissed: n('dismissed'),
    byPerson: n('by_person'),
    inBulk: n('in_bulk'),
    setAside: n('set_aside'),
    estimated: n('estimated'),
  }
}

export function registerBugTrailRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/bug-trail/dismissals', jwtAuth, async (c) => {
    const db = getServiceClient()
    const scope = await trailProjectIds(c, db)
    if ('denied' in scope) return scope.denied
    if (scope.ids.length === 0) return c.json({ ok: true, data: dismissalBreakdownOf(null) })
    const { data, error } = await db.rpc('report_dismissal_breakdown', { p_project_ids: scope.ids })
    if (error) return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 500)
    const row = Array.isArray(data) ? data[0] : data
    return c.json({ ok: true, data: dismissalBreakdownOf(row as Record<string, unknown> | null) })
  })

  app.get('/v1/admin/bug-trail/signals', jwtAuth, async (c) => {
    const db = getServiceClient()
    const scope = await trailProjectIds(c, db)
    if ('denied' in scope) return scope.denied
    const since = new Date(Date.now() - SIGNAL_TTL_DAYS * 86_400_000).toISOString()
    const [trail, history] = await Promise.all([
      scope.ids.length === 0 ? Promise.resolve({ data: [], error: null }) : db.rpc('signal_trail', { p_project_ids: scope.ids, p_since: since }),
      readSignalHistory(db as never, scope.ids),
    ])
    const hours = ((trail.error ? [] : trail.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      hour: String(r.hour),
      promoted: Number(r.promoted) || 0,
      dismissed: Number(r.dismissed) || 0,
      cleared: Number(r.cleared) || 0,
      expired: Number(r.expired) || 0,
    }))
    return c.json({ ok: true, data: { since, windowDays: SIGNAL_TTL_DAYS, hours, trailError: Boolean(trail.error), ...history } })
  })
}
