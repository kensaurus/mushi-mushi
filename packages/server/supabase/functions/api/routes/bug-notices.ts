/**
 * FILE: packages/server/supabase/functions/api/routes/bug-notices.ts
 * PURPOSE: POST /v1/internal/notices/tick: pg_cron calls it every five minutes while somebody has a
 *          device for notices (job mushi-phone-notices). The work is in _shared/bug-notices-run.ts.
 *          Served by api-repo.
 */
import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { requireServiceRoleAuth } from '../../_shared/auth.ts'
import { runInBackground } from '../../_shared/background.ts'
import { runBugNotices } from '../../_shared/bug-notices-run.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log as rootLog } from '../../_shared/logger.ts'

const log = rootLog.child('bug-notices')

export function registerBugNoticeRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/internal/notices/tick', (c) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    runInBackground(runBugNotices(getServiceClient()).then((r) => log.info('notices round done', { ...r })), 'bug-notices')
    return c.json({ ok: true, data: { started: true } }, 202)
  })
}
