/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-lane.ts
 * PURPOSE: Which worker lanes can do upkeep jobs (ADR 0161), and what a person can do when none of them does now.
 *          The claim and the page in the console ask here, so a lane that gets nothing never looks ready.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { hostOnline, hostRunsSandboxed, laneClaimBlock, laneConfigFromRow, takesCapturesOnly, takesQueueOnly } from './work-lanes.ts'

interface Host {
  status: Record<string, unknown> | null
  takes: string[] | null
}

/** The lane's own agent, or the one its machine runs by default. */
const runsCursor = (lane: { agent?: string | null }, host: Host) => (lane.agent || host.status?.['agent']) === 'cursor'
/** The machine says that it takes upkeep: it is new enough, Cursor is signed in, and its agents run in the sandbox. */
const isReady = (host: Host) => (host.takes ?? []).includes('upkeep') && hostRunsSandboxed(host.status)

export const laneDoesUpkeep = (lane: { agent?: string | null }, host: Host): boolean => isReady(host) && runsCursor(lane, host)

const OR_OWN_AGENT = 'Or give the jobs to your own agent in the clean-up settings.'
/** From the farthest away to the nearest: the lane that lacks least decides what is said. */
const WAITS = [
  `No worker lane of this app takes fixes. Add one on a machine that stays on, with mushi work --daemon. ${OR_OWN_AGENT}`,
  `Upkeep jobs need a lane that runs Cursor, and the lanes of this app run something else. ${OR_OWN_AGENT}`,
  `The worker of this app cannot take upkeep jobs now. It needs the newest Mushi Mushi, Cursor signed in, and the sandbox (bubblewrap on Linux). ${OR_OWN_AGENT}`,
  `The worker lane of this app is paused, finishing or past its stop date. Start it again under Workers. ${OR_OWN_AGENT}`,
  `The machine with the worker of this app is off. Start mushi work --daemon there again. ${OR_OWN_AGENT}`,
] as const

/** Why no lane of the app takes a job now. Null: one does, or it could not be read. */
export async function noUpkeepWorker(db: SupabaseClient, projectId: string, now: Date): Promise<string | null> {
  const { data: lanes, error } = await db.from('work_lanes').select('host_id, mode, model, agent, concurrency, paused, stop_at, drain, prune_own, min_severity').eq('project_id', projectId).eq('mode', 'fix')
  if (error) return null
  const mine = ((lanes ?? []) as Array<Parameters<typeof laneConfigFromRow>[0] & { host_id: string; agent: string | null; min_severity: string | null }>).filter((l) => !takesQueueOnly(l.min_severity) && !takesCapturesOnly(l.min_severity))
  if (mine.length === 0) return WAITS[0]
  const { data: hosts, error: hostsError } = await db.from('work_hosts').select('id, status, takes, last_heartbeat_at').in('id', [...new Set(mine.map((l) => l.host_id))]).is('revoked_at', null)
  if (hostsError) return null
  const byId = new Map(((hosts ?? []) as Array<Host & { id: string; last_heartbeat_at: string | null }>).map((h) => [h.id, h]))
  let nearest = 0
  for (const lane of mine) {
    const host = byId.get(lane.host_id)
    if (!host) continue
    const at = !runsCursor(lane, host) ? 1 : !isReady(host) ? 2 : laneClaimBlock(laneConfigFromRow(lane), 0, now) ? 3 : !hostOnline(host.last_heartbeat_at, now) ? 4 : WAITS.length
    nearest = Math.max(nearest, at)
  }
  return WAITS[nearest] ?? null
}
