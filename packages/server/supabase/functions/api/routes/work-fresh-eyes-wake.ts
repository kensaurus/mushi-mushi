/**
 * FILE: packages/server/supabase/functions/api/routes/work-fresh-eyes-wake.ts
 * PURPOSE: Which of a heartbeat's lanes should ask for work now because their
 *          app has a first-time user test waiting (ADR 0053 amendment
 *          2026-10-28), or a Screens capture whose build is ready (ADR 0079).
 *          Split from work-fresh-eyes.ts so the heartbeat route, which `api`
 *          serves, imports only this read and not the claim's account,
 *          persona and budget code (api's upload budget,
 *          scripts/deploy-edge-function.test.mjs).
 */

import type { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'

type Db = ReturnType<typeof getServiceClient>

const flog = log.child('work-fresh-eyes')

/** A queued run nobody took in this long stops (fresh-eyes-queue.ts FRESH_EYES_QUEUED_TTL_MS). */
const QUEUED_TTL_MS = 24 * 3_600_000

/**
 * A queued capture this daemon can take now (screens-capture-queue.ts
 * captureBuildReady): a phone app's once its build's artifact is recorded
 * (`screens_capture`), a website's signed-in pages at once (`screens_web`, ADR 0110).
 */
const captureReady = (p: unknown, takes: readonly string[]) => {
  const x = p as { kind?: unknown; artifactId?: unknown; platform?: unknown } | null
  if (!x || x.kind !== 'worker_capture') return false
  return x.platform === 'web' ? takes.includes('screens_web') : takes.includes('screens_capture') && typeof x.artifactId === 'number'
}

/**
 * Lane ids among `lanes` whose app has work waiting that this daemon runs:
 * a first-time user test (`fresh_eyes`) or a ready capture (`screens_capture`, `screens_web`).
 */
export async function lanesToWake(db: Db, lanes: ReadonlyArray<{ id: string; projectId: string }>, takes: readonly string[], now: Date): Promise<string[]> {
  const kinds = [...(takes.includes('fresh_eyes') ? ['fresh_eyes'] : []), ...(takes.includes('screens_capture') || takes.includes('screens_web') ? ['scorecard'] : [])]
  if (kinds.length === 0 || lanes.length === 0) return []
  const projectIds = [...new Set(lanes.map((l) => l.projectId))]
  const { data, error } = await db
    .from('ux_runs')
    .select('project_id, kind, current_progress')
    .in('project_id', projectIds)
    .in('kind', kinds)
    .eq('status', 'queued')
    .gt('started_at', new Date(now.getTime() - QUEUED_TTL_MS).toISOString())
    .limit(50)
  if (error) {
    flog.warn('queued tests unreadable; no lane woken', { err: error.message })
    return []
  }
  const waiting = new Set(
    ((data ?? []) as Array<{ project_id: string; kind: string; current_progress?: unknown }>)
      .filter((r) => r.kind === 'fresh_eyes' || captureReady(r.current_progress, takes))
      .map((r) => r.project_id),
  )
  return lanes.filter((l) => waiting.has(l.projectId)).map((l) => l.id)
}
