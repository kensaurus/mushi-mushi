/**
 * FILE: packages/server/supabase/functions/sdk-release-sync/persist.ts
 * PURPOSE: Retry a transient gateway failure while saving an SDK release sync.
 *
 * OVERVIEW:
 * The cron's persist step is one update of sdk_upgrade_jobs. PostgREST sits
 * behind Cloudflare, so a single 502/503/504 used to become SYNC_PERSIST_FAILED
 * and a Sentry error, and the row stayed stale until the next tick
 * (Mushi report 547db71b).
 *
 * DEPENDENCIES:
 * - _shared/sdk-release-sync.ts — the GitHub read and the one update
 * - _shared/error-codes.ts — gateway HTML / 502 classification
 * - _shared/logger.ts — a missed run warns; the third in a row is an error
 *
 * USAGE:
 * Called only from sdk-release-sync/index.ts. Not imported by `api`
 * (that bundle is at its upload-size budget).
 *
 * NOTES:
 * GitHub is read once. A retry writes the same job row again, so a write
 * that landed and then returned 502 is safe to repeat. Only that write is
 * classified as SYNC_PERSIST_FAILED. The gateway page is never logged:
 * the status title and cf-ray are.
 */

import type { getServiceClient } from '../_shared/db.ts'
import { dbDiagnosticMessage, isTransientDbConnectionError } from '../_shared/error-codes.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { syncSdkReleaseJob, type SdkReleaseJob } from '../_shared/sdk-release-sync.ts'

const log = rootLog.child('sdk-release-sync')

/**
 * One try plus two retries, 1 s and 3 s later. 100 and 200 ms all fell into the
 * same short fault.
 */
const RETRY_AFTER_MS = [1_000, 3_000]
const PERSIST_ATTEMPTS = RETRY_AFTER_MS.length + 1

/**
 * The cron runs every 5 minutes and stores every job it reads, so a job whose
 * last save is this old has now missed its third run in a row. Until then the
 * next run repairs it, and a missed save is a warning. A run whose GitHub read
 * failed saves nothing either, so after one of those the error can come sooner,
 * never later.
 */
const LASTING_AFTER_MS = 14 * 60_000

/** A job with the time of its last save, or of its pull request when none was stored yet. */
export type StoredSdkReleaseJob = SdkReleaseJob & { check_run_updated_at?: string | null; finished_at?: string | null }

/** One per cron run. Once a job used up its retries, the others get one try: 50 jobs must fit the function's time. */
export interface PersistRun {
  gatewayDown: boolean
}

function missedSeveralRuns(job: StoredSdkReleaseJob, nowMs: number): boolean {
  const last = Date.parse(job.check_run_updated_at ?? job.finished_at ?? '')
  // An unknown time is reported: silence would hide a lasting outage.
  return !Number.isFinite(last) || nowMs - last >= LASTING_AFTER_MS
}

function cloudflareRayId(text: string): string | null {
  const ray = text.match(/cloudflare ray id:\s*(?:<[^>]*>\s*)*([0-9a-f]{8,32}(?:-[A-Za-z0-9]+)?)/i)
    ?? text.match(/\bcf-ray\b[^A-Za-z0-9]*([0-9a-f]{8,32}(?:-[A-Za-z0-9]+)?)/i)
  return ray?.[1] ?? null
}

function gatewayStatus(text: string): string | null {
  return text.match(/\b(502|503|504|52[0-4])\b/)?.[1] ?? null
}

function plainPersistMessage(message: string, transient: boolean): string {
  if (!transient) return dbDiagnosticMessage(message).slice(0, 300)
  const http = gatewayStatus(message)
  return `Could not save the CI status${http ? ` (HTTP ${http})` : ''}. Retry in a moment.`
}

/** Gateway HTML, a 502/503/504 title, or a dropped socket. A coded SQL error is not this. */
function isRetryablePersistMessage(message: string): boolean {
  if (isTransientDbConnectionError({ message })) return true
  // Deno's own words for a dropped socket, with no "by peer": "error sending request …
  // connection error: connection reset" (2026-12-22, got one try and no retry).
  return /fetch failed|econnreset|socket hang up|^timed out$|error sending request|connection (?:reset|refused|closed)/i.test(message)
}

/** A thrown write. A coded query error is returned by the client, not thrown. */
function thrownPersistMessage(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err)
  if (err instanceof Error && err.name === 'TimeoutError') return 'timed out'
  return isRetryablePersistMessage(message) ? message : null
}

/** The one row write. A thrown gateway/socket error becomes its message; anything else is rethrown. */
async function writeSdkReleaseRow(
  db: ReturnType<typeof getServiceClient>,
  jobId: string,
  update: Record<string, unknown>,
): Promise<string | null> {
  try {
    const { error } = await db.from('sdk_upgrade_jobs').update(update).eq('id', jobId)
    return error ? error.message ?? '' : null
  } catch (err) {
    const message = thrownPersistMessage(err)
    if (message === null) throw err
    return message
  }
}

/**
 * Read GitHub once and store the result. A transient failure of the row write
 * (Cloudflare 502/503/504, or a dropped connection whose text we already
 * classify) is tried up to three times. A coded database error is not retried,
 * and is an error at once.
 * A throw from the GitHub read is not this failure.
 */
export async function syncSdkReleaseJobRetryingPersist(
  db: ReturnType<typeof getServiceClient>,
  token: string,
  job: StoredSdkReleaseJob,
  opts: { sleep?: (ms: number) => Promise<void>; run?: PersistRun; now?: () => number } = {},
): Promise<Awaited<ReturnType<typeof syncSdkReleaseJob>>> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  return syncSdkReleaseJob(db, token, job, {
    persist: async (update) => {
      const row = update as Record<string, unknown>
      let failed = await writeSdkReleaseRow(db, job.id, row)
      const retries = opts.run?.gatewayDown ? [] : RETRY_AFTER_MS
      for (const [attempt, waitMs] of retries.entries()) {
        if (failed == null || !isRetryablePersistMessage(failed)) break
        const cfRay = cloudflareRayId(failed)
        log.warn('retrying sdk release persist', {
          jobId: job.id,
          attempt: attempt + 1,
          attempts: PERSIST_ATTEMPTS,
          ...(cfRay ? { cfRay } : {}),
          detail: dbDiagnosticMessage(failed).slice(0, 300),
          transient: true,
        })
        await sleep(waitMs)
        failed = await writeSdkReleaseRow(db, job.id, row)
      }
      if (failed == null) return null
      const transient = isRetryablePersistMessage(failed)
      const detail = dbDiagnosticMessage(failed).slice(0, 300)
      const cfRay = cloudflareRayId(failed)
      if (transient) {
        if (opts.run) opts.run.gatewayDown = true
        // The next run repairs one missed save. Several in a row are an error,
        // so a lasting outage still reaches Sentry.
        const lasting = missedSeveralRuns(job, (opts.now ?? Date.now)())
        log[lasting ? 'error' : 'warn'](lasting ? 'failed to persist sync' : 'sdk release sync not stored in this run', {
          jobId: job.id,
          detail,
          ...(cfRay ? { cfRay } : {}),
          transient: true,
        })
      } else {
        log.error('failed to persist sync', { jobId: job.id, err: detail })
      }
      return plainPersistMessage(failed, transient)
    },
  })
}
