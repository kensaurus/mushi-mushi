/**
 * FILE: packages/server/supabase/functions/sdk-release-sync/index.ts
 * PURPOSE: Periodic CI/deploy status sync for active SDK upgrade jobs.
 *
 * Called by pg_cron every 5 minutes. Finds jobs in `pr_opened | ready_to_merge |
 * blocked | merged | deploying` states, polls GitHub for current check-run +
 * deployment status, and upserts results into sdk_upgrade_jobs
 * (_shared/sdk-release-sync.ts). A failed GitHub read writes nothing.
 * A job merged more than 7 days ago is no longer polled (./due.ts).
 * A Cloudflare 502/503/504 or a dropped connection on the write is retried in
 * persist.ts; the gateway page is not logged or returned.
 *
 * Before that, jobs in status `awaiting_lockfile` (ADR 0019) get their PR
 * opened once the host's lockfile workflow pushed, or after 30 minutes.
 *
 * Auth: service-role only (requireServiceRoleAuth). Never callable by end users.
 */

import { Hono } from 'npm:hono@4'
import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { logDbFailure } from '../_shared/error-codes.ts'
import { sdkUpgradeGithubToken } from '../_shared/sdk-upgrade-token.ts'
import { syncSdkReleaseJobRetryingPersist, type PersistRun, type StoredSdkReleaseJob } from './persist.ts'
import { isDueForReleaseSync } from './due.ts'
import { syncAwaitingLockfileJobs } from '../_shared/sdk-upgrade-lockfile.ts'

const log = rootLog.child('sdk-release-sync')

const SYNC_STATUSES = ['pr_opened', 'ready_to_merge', 'blocked', 'merged', 'deploying']

const app = new Hono()

app.get('/sdk-release-sync/health', (c) => c.json({ ok: true }))

app.post('/sdk-release-sync', async (c) => {
  const unauthorized = requireServiceRoleAuth(c.req.raw)
  if (unauthorized) return unauthorized

  const db = getServiceClient()

  const awaiting = await syncAwaitingLockfileJobs(db)

  const { data: jobs, error } = await db
    .from('sdk_upgrade_jobs')
    .select('id, project_id, pr_url, pr_state, release_status, merged_at, commit_sha, check_run_updated_at, finished_at')
    // Jobs that opened a PR before the runner stamped release_status (NULL)
    // are picked up too, so a PR merged on GitHub stops reading as open.
    .or(`release_status.in.(${SYNC_STATUSES.join(',')}),and(release_status.is.null,status.eq.completed)`)
    .not('pr_url', 'is', null)
    .order('created_at', { ascending: false })
    .limit(50)

  if (error) {
    const transient = logDbFailure(log, 'failed to load jobs', error, { err: error.message })
    return c.json({ ok: false, error: error.message }, transient ? 503 : 500)
  }

  type SyncJob = StoredSdkReleaseJob & { project_id: string }

  const results: Array<{ jobId: string; releaseStatus: string; error?: string }> = []

  const nowMs = Date.now()
  const due = ((jobs ?? []) as unknown as SyncJob[]).filter((j) => isDueForReleaseSync(j, nowMs))

  const run: PersistRun = { gatewayDown: false }
  for (const rawJob of due) {
    try {
      const token = await sdkUpgradeGithubToken(db, rawJob.project_id, rawJob.pr_url)
      if (!token) {
        results.push({ jobId: rawJob.id, releaseStatus: rawJob.release_status ?? 'pr_opened', error: 'no_token' })
        continue
      }

      // A failed GitHub read (403 rate limit, 5xx, timeout) stores nothing:
      // the job keeps its last known CI state until the next tick.
      // A gateway 502 on the write is retried inside syncSdkReleaseJobRetryingPersist.
      const result = await syncSdkReleaseJobRetryingPersist(db, token, rawJob, { run })
      if (!result.ok) {
        // Persist failures are logged next to the retry (status title, cf-ray).
        if (result.code !== 'SYNC_PERSIST_FAILED') {
          log.warn('sync skipped', { jobId: rawJob.id, code: result.code, err: result.message })
        }
        results.push({ jobId: rawJob.id, releaseStatus: rawJob.release_status ?? 'pr_opened', error: result.message })
        continue
      }
      const { releaseStatus, prState } = result

      results.push({ jobId: rawJob.id, releaseStatus })
      // Debug: one line per job every 5 minutes was ~3.6k lines a day; 'sync complete' counts them.
      log.debug('synced job', { jobId: rawJob.id, releaseStatus, prState })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error('error syncing job', { jobId: rawJob.id, err: msg })
      results.push({ jobId: rawJob.id, releaseStatus: rawJob.release_status ?? 'pr_opened', error: msg })
    }
  }

  log.info('sync complete', { synced: results.length, skippedStale: (jobs?.length ?? 0) - due.length, awaiting: awaiting.length })
  return c.json({ ok: true, data: { synced: results.length, results, awaiting } })
})

Deno.serve(withSentry('sdk-release-sync', app.fetch))
