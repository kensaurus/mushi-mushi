/**
 * FILE: packages/server/supabase/functions/api/routes/needs-you-counts.ts
 * PURPOSE: GET /v1/admin/needs-you/counts — each app's Needs-you count, for the app switcher
 *          (lead, r9): it showed "N need you" only on the open app. The same apps as
 *          GET /v1/admin/projects (enumerateAccessibleProjectIds) and the same rule as the sidebar
 *          and Home (loadFixQueues, one batch for all apps, never one read per row). Served by
 *          api-more; `api` forwards the path.
 */
import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { loadFixQueues } from '../../_shared/fix-queue-load.ts'
import { enumerateAccessibleProjectIds } from '../shared.ts'

/** Apps counted per request; the switcher lists at most this many at once. */
export const NEEDS_YOU_COUNTS_MAX_APPS = 50

export function registerNeedsYouCountsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/needs-you/counts', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const ids = (await enumerateAccessibleProjectIds(c, db, userId)).slice(0, NEEDS_YOU_COUNTS_MAX_APPS)
    if (ids.length === 0) return c.json({ ok: true, data: { counts: {} } })
    try {
      const queues = await loadFixQueues(db as never, ids, { countsOnly: true, limit: 1 })
      const counts: Record<string, number> = {}
      for (const id of ids) counts[id] = queues.get(id)?.counts.needs_you ?? 0
      return c.json({ ok: true, data: { counts } })
    } catch (err) {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: err instanceof Error ? err.message : String(err) } }, 500)
    }
  })
}
