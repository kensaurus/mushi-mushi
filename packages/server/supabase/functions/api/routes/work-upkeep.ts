/**
 * FILE: packages/server/supabase/functions/api/routes/work-upkeep.ts
 * PURPOSE: Upkeep jobs (ADR 0161) for a worker lane: the claim that holds one, and what becomes of the job when the
 *          claim ends. The machine sends the commit and its proof through the upkeep routes (upkeep.ts), like
 *          anybody else; its running claim is what shows there that the job is its own.
 *
 *   A lane gets a job when the app gives its upkeep to a worker, the daemon says it takes upkeep, its agents run in
 *   the sandbox and the lane's agent is Cursor. Reports go first: the caller asks here only with nothing else to do.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from '../../_shared/logger.ts'
import { laneDoesUpkeep } from '../../_shared/upkeep-lane.ts'
import { givenJob, nextUpkeepJob } from '../../_shared/upkeep-next.ts'
import { claimsOfJob, endJob, jobOfClaim, letJobGo, upkeepJob, upkeepSettings, type HeldRow } from '../../_shared/upkeep-store.ts'
import type { HostRow, LaneRow } from './work-heartbeat.ts'

const wlog = log.child('work-upkeep')
type Db = SupabaseClient

/** A proof that stops its machine every time is not tried all day: after these it waits for a person's machine. */
const CLAIMS_PER_JOB = 3

export interface UpkeepClaim {
  claimId: string
  /** With `commit` the change is made and sent already, and only its proof is owed. */
  upkeep: ReturnType<typeof givenJob> & { commit?: string }
}

/** Null: there is no job for this lane now. It never throws, so a fault here takes no other work from the lane. */
export async function claimUpkeep(db: Db, lane: LaneRow, host: HostRow, o: { now: Date; leaseUntil: string; userId: string; madeBy: { model: string | null; agent: string | null } }): Promise<UpkeepClaim | null> {
  if (!laneDoesUpkeep(lane, host)) return null
  try {
    const settings = await upkeepSettings(db, lane.project_id)
    if (!settings.enabled || settings.runOn !== 'lane') return null
    const got = await nextUpkeepJob(db, lane.project_id, settings, { runOn: 'lane', key: null, userId: o.userId })
    const claim = (jobId: string) =>
      db
        .from('work_claims')
        .insert({ kind: 'upkeep', skill_run_round_id: jobId, report_id: null, lane_id: lane.id, host_id: host.id, project_id: lane.project_id, status: 'active', lease_until: o.leaseUntil, claimed_at: o.now.toISOString(), ...o.madeBy })
        .select('id')
        .single()
    if (!got.job) {
      if (!got.owed) return null
      // Its worker went away after sending the commit: the change is there, so only the proof is made again.
      const before = await claimsOfJob(db, got.owed)
      if (before.some((c) => c.status === 'active') || before.length >= CLAIMS_PER_JOB) return null
      const job = await upkeepJob(db, lane.project_id, got.owed)
      if (job?.state !== 'awaiting_proof' || !job.hold_id || !job.commit_sha) return null
      const { data } = await claim(job.id)
      return data ? { claimId: (data as { id: string }).id, upkeep: { ...givenJob({ ...job, hold_id: job.hold_id }), commit: job.commit_sha } } : null
    }
    const { data, error } = await claim(got.job.id)
    if (data) return { claimId: (data as { id: string }).id, upkeep: givenJob(got.job) }
    wlog.warn('upkeep claim not stored', { laneId: lane.id, code: error?.code })
    await endJob(db, { ...got.job, project_id: lane.project_id, held_by: 'worker', held_by_key: null }, 'given_back', { reason: 'worker_failed' }, o.now)
  } catch (err) {
    wlog.warn('no upkeep job was given out', { laneId: lane.id, err: err instanceof Error ? err.message : String(err) })
  }
  return null
}

type EndedClaim = { id: string; kind: string; project_id: string }
/** What to do with the claim's job, once the claim has ended. */
export type UpkeepEnding = (how: 'gone' | 'stopped' | { outcome: string; failureKind: string | null; detail: string | null }, now: Date) => Promise<void>

/**
 * Called before a claim ends, because the job's hold has to be read while the claim is still its holder.
 * A worker gives its job back itself, with the exact reason; this is for one that could not.
 */
export async function upkeepEnding(db: Db, claim: EndedClaim): Promise<UpkeepEnding> {
  if (claim.kind !== 'upkeep') return async () => {}
  const quietly = async <T>(step: () => Promise<T>): Promise<T | null> => {
    try {
      return await step()
    } catch (err) {
      // The job's own time runs out, so nothing stays stuck.
      wlog.warn('the job of an upkeep claim was not given back', { claimId: claim.id, err: err instanceof Error ? err.message : String(err) })
      return null
    }
  }
  const job: HeldRow | null = await quietly(() => jobOfClaim(db, claim.id, claim.project_id))
  return async (how, now) => {
    if (!job) return
    if (how === 'gone') await quietly(() => letJobGo(db, job, now))
    else if (how === 'stopped') await quietly(() => endJob(db, job, 'given_back', { reason: 'stopped_by_person' }, now))
    // A sent commit waits for its proof: the next claim makes it, or any machine with `mushi upkeep prove`.
    else if (job.state === 'held') await quietly(() => endJob(db, job, 'given_back', { reason: reasonOf(how), detail: how.detail }, now))
  }
}

/** `skipped`: the machine could not use the claim, so nobody has worked on the job. */
const reasonOf = (how: { outcome: string; failureKind: string | null }) =>
  how.outcome === 'skipped' ? 'worker_failed' : how.failureKind === 'infra' || how.outcome === 'stopped' ? 'worker_stopped' : how.outcome === 'timeout' ? 'agent_timed_out' : 'worker_gave_up'
