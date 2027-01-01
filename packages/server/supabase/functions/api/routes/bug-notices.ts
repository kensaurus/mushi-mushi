/**
 * FILE: packages/server/supabase/functions/api/routes/bug-notices.ts
 * PURPOSE: POST /v1/internal/notices/tick: pg_cron calls it every five minutes while somebody has a
 *          device for notices (job mushi-phone-notices). The work is in _shared/bug-notices-run.ts.
 *          { "way": "email" } is the hourly round of mails to people without a device or a team channel (job
 *          mushi-needs-you-mails, _shared/needs-you-mail-run.ts). With "dry_run": true it sends and writes
 *          nothing and answers how many people it would mail.
 *          Served by api-repo.
 */
import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { requireServiceRoleAuth } from '../../_shared/auth.ts'
import { runInBackground } from '../../_shared/background.ts'
import { runBugNotices } from '../../_shared/bug-notices-run.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { runNeedsYouMails } from '../../_shared/needs-you-mail-run.ts'

const log = rootLog.child('bug-notices')

export function registerBugNoticeRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/internal/notices/tick', async (c) => {
    const denied = requireServiceRoleAuth(c.req.raw)
    if (denied) return denied
    const body = (await c.req.json().catch(() => null)) as { way?: unknown; dry_run?: unknown } | null
    if (body?.way === 'email') {
      if (body.dry_run === true) return c.json({ ok: true, data: await runNeedsYouMails(getServiceClient(), { dryRun: true }) })
      runInBackground(runNeedsYouMails(getServiceClient()).then((r) => log.info('mail round done', { ...r })), 'needs-you-mails')
      return c.json({ ok: true, data: { started: true } }, 202)
    }
    runInBackground(runBugNotices(getServiceClient()).then((r) => log.info('notices round done', { ...r })), 'bug-notices')
    return c.json({ ok: true, data: { started: true } }, 202)
  })
}
