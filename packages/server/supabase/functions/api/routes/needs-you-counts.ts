/**
 * FILE: packages/server/supabase/functions/api/routes/needs-you-counts.ts
 * PURPOSE: GET /v1/admin/needs-you/counts — each app's Needs-you count, for the app switcher
 *          (lead, r9): it showed "N need you" only on the open app. The same apps as
 *          GET /v1/admin/projects (enumerateAccessibleProjectIds) and the same rule as the sidebar
 *          and Home (loadFixQueues, one batch for all apps, never one read per row). Served by
 *          api-ext; `api` forwards the path. `read_only` names the apps this person cannot decide in, so
 *          Home, the icon and the list below leave them out of what needs them (notices do too, bug-notices-run.ts).
 *          GET /v1/admin/needs-you — the bugs themselves, of all these apps in one list, for the phone's
 *          "All apps" (docs/execplans/console-on-the-phone.md item 4).
 */
import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { compareNeedsYou, compareNewest, type FixQueueRow } from '../../_shared/fix-queue.ts'
import { loadFixQueues } from '../../_shared/fix-queue-load.ts'
import { writableApps } from '../../_shared/project-access.ts'
import { watchReads } from '../../_shared/read-watch.ts'
import { dbError, enumerateAccessibleProjectIds } from '../shared.ts'

/** Apps counted per request; the switcher lists at most this many at once. */
export const NEEDS_YOU_COUNTS_MAX_APPS = 50
/** Rows per part of the list; `counts` keeps the true number. */
export const NEEDS_YOU_MAX_ROWS = 100
/** Fixed bugs per answer: the newest, to look back on. */
export const NEEDS_YOU_MAX_DONE = 20

/** What one row of the list shows: never the diff, the plan or a run's raw output. */
function listRow(projectId: string, name: string | null, r: FixQueueRow) {
  return {
    project_id: projectId,
    project_name: name,
    report_id: r.report_id,
    title: r.title,
    title_by_ai: r.title_by_ai === true,
    severity: r.severity ?? null,
    bug_state: r.bug_state,
    at: r.at,
    ...(r.repeats ? { repeats: r.repeats } : {}),
    ...(r.combined ? { combined: r.combined } : {}),
  }
}

export function registerNeedsYouCountsRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/needs-you', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const reads = watchReads(getServiceClient())
    const all = await enumerateAccessibleProjectIds(c, reads.db, userId)
    const ids = all.slice(0, NEEDS_YOU_COUNTS_MAX_APPS)
    if (ids.length === 0) return c.json({ ok: true, data: { needs_you: [], look_only: [], working: [], done: [], counts: { needs_you: 0, look_only: 0, working: 0, done: 0 }, incomplete: reads.incomplete() } })
    try {
      const [queues, mine, named] = await Promise.all([
        loadFixQueues(reads.db as never, ids, { limit: NEEDS_YOU_MAX_ROWS }),
        writableApps(reads.db, userId, ids),
        reads.db.from('projects').select('id, name').in('id', ids),
      ])
      const names = new Map(((named.data ?? []) as Array<{ id: string; name: string | null }>).map((p) => [p.id, p.name]))
      const theirs = ids.filter((id) => !mine.includes(id))
      const part = (key: 'needs_you' | 'working' | 'done', order: typeof compareNeedsYou, most = NEEDS_YOU_MAX_ROWS, from = ids) =>
        from
          .flatMap((id) => (queues.get(id)?.[key] ?? []).map((r) => ({ id, row: key === 'done' ? { ...r, at: r.attempt?.shipped_at ?? r.attempt?.merged_at ?? r.at } : r })))
          .sort((a, b) => order(a.row, b.row))
          .slice(0, most)
          .map(({ id, row }) => listRow(id, names.get(id) ?? null, row))
      const count = (key: 'needs_you' | 'working' | 'done', from = ids) => from.reduce((sum, id) => sum + (queues.get(id)?.counts[key] ?? 0), 0)
      return c.json({
        ok: true,
        data: {
          needs_you: part('needs_you', compareNeedsYou, NEEDS_YOU_MAX_ROWS, mine),
          // The same bugs of the apps where this person may only look: nobody waits for them there.
          look_only: part('needs_you', compareNeedsYou, NEEDS_YOU_MAX_ROWS, theirs),
          working: part('working', compareNewest),
          // `at` is when its fix shipped or merged, as in one app (fix-queue.ts).
          done: part('done', compareNewest, NEEDS_YOU_MAX_DONE),
          counts: { needs_you: count('needs_you', mine), look_only: count('needs_you', theirs), working: count('working'), done: count('done') },
          // A read failed or was cut, or there are more apps than this list reads: bugs can be missing.
          incomplete: reads.incomplete() || all.length > ids.length,
        },
      })
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get('/v1/admin/needs-you/counts', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const ids = (await enumerateAccessibleProjectIds(c, db, userId)).slice(0, NEEDS_YOU_COUNTS_MAX_APPS)
    if (ids.length === 0) return c.json({ ok: true, data: { counts: {}, read_only: [] } })
    try {
      const [queues, mine] = await Promise.all([loadFixQueues(db as never, ids, { countsOnly: true, limit: 1 }), writableApps(db, userId, ids)])
      const counts: Record<string, number> = {}
      for (const id of ids) counts[id] = queues.get(id)?.counts.needs_you ?? 0
      return c.json({ ok: true, data: { counts, read_only: ids.filter((id) => !mine.includes(id)) } })
    } catch (err) {
      return dbError(c, { message: err instanceof Error ? err.message : String(err) })
    }
  })
}
