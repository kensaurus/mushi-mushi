/**
 * FILE: packages/server/supabase/functions/promise-snapshot/index.ts
 * PURPOSE: Once a day, keep each app's promise numbers (N1–N7) so the console can say whether each is
 *          getting better or worse (console review 2026-12-18, G1). The same computation as
 *          GET …/promise-health (loadPromiseHealthInputs + buildPromiseHealth, "your users"), written
 *          to metric_series through _shared/promise-series.ts. A second run on the same UTC day
 *          replaces that day's rows, so it changes nothing.
 *
 *          An app whose read fails is skipped and counted; the others still get their day.
 *
 * Invoked by pg_cron (mushi-promise-snapshot, 23:40 UTC) with the internal caller token;
 * requireServiceRoleAuth inside, so config.toml sets verify_jwt = false like every internal function.
 */

import { Hono } from 'npm:hono@4'
import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { buildPromiseHealth } from '../_shared/promise-health.ts'
import { loadPromiseHealthInputs } from '../_shared/promise-health-db.ts'
import { promiseSeriesRows, writePromiseSeries } from '../_shared/promise-series.ts'
import { readRows } from '../_shared/paged-read.ts'

const log = rootLog.child('promise-snapshot')
/** Apps computed at once: each computation is a few dozen reads. */
const CONCURRENCY = 3
const MAX_PROJECTS = 2000

const app = new Hono()
// Supabase serves this at /functions/v1/promise-snapshot; Hono sees the function name in the path.
app.get('/promise-snapshot/health', (c) => c.json({ ok: true }))

app.post('/promise-snapshot', async (c) => {
  const denied = requireServiceRoleAuth(c.req.raw)
  if (denied) return denied
  const db = getServiceClient()
  const cron = await startCronRun(db, 'promise-snapshot', 'cron')
  try {
    const { data: projects, error } = await readRows('projects', (count) => db.from('projects').select('id', { count }), { atMost: MAX_PROJECTS })
    if (error) throw new Error(`projects: ${error.message}`)
    const ids = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id)
    const now = new Date()
    let written = 0
    let failed = 0
    for (let i = 0; i < ids.length; i += CONCURRENCY) {
      const results = await Promise.allSettled(ids.slice(i, i + CONCURRENCY).map(async (projectId) => {
        const inputs = await loadPromiseHealthInputs(db, projectId, now)
        const { promises } = buildPromiseHealth(inputs, now, 'users')
        return writePromiseSeries(db, projectId, promiseSeriesRows(projectId, promises, now), now)
      }))
      for (const r of results) {
        if (r.status === 'fulfilled') written += r.value
        else {
          failed++
          log.warn('promise snapshot failed for an app', { err: String(r.reason).slice(0, 200) })
        }
      }
    }
    await cron.finish({ rowsAffected: written, metadata: { projects: ids.length, failed, rows: written } })
    return c.json({ ok: true, data: { projects: ids.length, failed, rows: written } })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('promise snapshot failed', { err: message.slice(0, 200) })
    await cron.fail(err)
    return c.json({ ok: false, error: { code: 'SNAPSHOT_FAILED', message: message.slice(0, 200) } }, 502)
  }
})

Deno.serve(withSentry('promise-snapshot', app.fetch))
