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
import { errorForLog } from '../../_shared/log-error.ts'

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
  const x = p as { kind?: unknown; artifactId?: unknown; platform?: unknown; explore?: unknown } | null
  if (!x || x.kind !== 'worker_capture') return false
  // An explore run (ADR 0137) wakes only a daemon that explores.
  if (x.platform === 'web') return takes.includes(x.explore ? 'screens_explore' : 'screens_web')
  return takes.includes('screens_capture') && typeof x.artifactId === 'number'
}

/**
 * A report queued to a lane this recently wakes it (2026-12-05: "Ask for changes" waited 15 min for
 * the lane's idle wait). Older rows wait for the lane's own check, so a row the lane cannot take
 * (behind an open PR, no free agent) is not asked for every minute.
 */
export const QUEUED_FIX_WAKE_MS = 20 * 60_000

type WakeLane = {
  id: string
  projectId: string
  /** Absent: an older caller; such a lane is not woken for queued fixes. */
  config?: { paused: boolean; drain: boolean; stop_at: string | null }
  /** A machine without its sandbox runs captures only: no queued fix. */
  capturesOnly?: boolean
}

/** Lanes that would take a queued fix now: running, not draining, before their stop date, allowed code work. */
function takesQueuedFixes(l: WakeLane, now: Date): boolean {
  if (!l.config || l.capturesOnly) return false
  if (l.config.paused || l.config.drain) return false
  return !l.config.stop_at || Date.parse(l.config.stop_at) > now.getTime()
}

/** Lane ids among `lanes` with a report queued to them in the last QUEUED_FIX_WAKE_MS. */
async function lanesWithNewQueue(db: Db, lanes: readonly WakeLane[], now: Date): Promise<string[]> {
  const ids = lanes.filter((l) => takesQueuedFixes(l, now)).map((l) => l.id)
  if (ids.length === 0) return []
  const { data, error } = await db
    .from('work_queue')
    .select('lane_id')
    .in('lane_id', ids)
    .gt('created_at', new Date(now.getTime() - QUEUED_FIX_WAKE_MS).toISOString())
    .limit(50)
  if (error) {
    flog.warn('queued fixes unreadable; no lane woken for them', { err: errorForLog(error) })
    return []
  }
  return [...new Set(((data ?? []) as Array<{ lane_id: string }>).map((r) => r.lane_id))]
}

/**
 * Lane ids among `lanes` that should ask for work now instead of after their idle wait: a report
 * queued to them a moment ago ("Fix it", "Ask for changes"), or their app has work this daemon runs
 * waiting: a first-time user test (`fresh_eyes`) or a ready capture (`screens_capture`, `screens_web`).
 */
export async function lanesToWake(db: Db, lanes: ReadonlyArray<WakeLane>, takes: readonly string[], now: Date): Promise<string[]> {
  if (lanes.length === 0) return []
  const queued = await lanesWithNewQueue(db, lanes, now)
  const tests = await lanesWithTests(db, lanes, takes, now)
  return lanes.filter((l) => queued.includes(l.id) || tests.includes(l.id)).map((l) => l.id)
}

async function lanesWithTests(db: Db, lanes: ReadonlyArray<WakeLane>, takes: readonly string[], now: Date): Promise<string[]> {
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
    flog.warn('queued tests unreadable; no lane woken', { err: errorForLog(error) })
    return []
  }
  const waiting = new Set(
    ((data ?? []) as Array<{ project_id: string; kind: string; current_progress?: unknown }>)
      .filter((r) => r.kind === 'fresh_eyes' || captureReady(r.current_progress, takes))
      .map((r) => r.project_id),
  )
  return lanes.filter((l) => waiting.has(l.projectId)).map((l) => l.id)
}
