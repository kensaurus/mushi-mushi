/**
 * FILE: packages/server/supabase/functions/api/routes/work-capture.ts
 * PURPOSE: The database side of a local worker taking a Screens capture of a
 *          phone app (ADR 0079), called from api/routes/work.ts (served by
 *          `api-ext`):
 *
 *            - the claim: the oldest queued capture of the lane's app whose
 *              build is ready, one compare-and-set on its ux_runs row, then a
 *              fresh download address of its APK from GitHub (it lasts about a
 *              minute, so it is made at the claim, never stored);
 *            - a new address for a claim the worker holds (a download that
 *              timed out asks again).
 *
 *          The run row's end (done, or the lease ran out) is endCaptureRun in
 *          _shared/screens-capture-io.ts. The rules are in
 *          _shared/screens-capture-queue.ts.
 */

import type { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { captureArtifactUrl, captureRepoAccess } from '../../_shared/screens-capture-github.ts'
import { CAPTURE_RUN_COLUMNS, endCaptureRun, expireQueuedCaptures, type CaptureRunRow } from '../../_shared/screens-capture-io.ts'
import { CAPTURE_CLAIM_KIND, captureBuildReady, captureClaimTarget, readWorkerCaptureProgress, type CaptureClaimTarget, type WorkerCaptureProgress } from '../../_shared/screens-capture-queue.ts'

type Db = ReturnType<typeof getServiceClient>

const clog = log.child('work-capture')
/** Queued captures one claim looks at. */
const QUEUED_HEAD = 5

export interface CaptureClaimDeps {
  /** The APK's short-lived download address; injectable for tests. */
  apkUrl: (db: Db, projectId: string, p: WorkerCaptureProgress) => Promise<string | null>
}

export const defaultCaptureClaimDeps: CaptureClaimDeps = {
  apkUrl: async (db, projectId, p) => {
    const r = await captureRepoAccess(db, projectId)
    if (!r?.token || `${r.owner}/${r.repo}`.toLowerCase() !== p.repo.toLowerCase() || !p.artifactId) return null
    return captureArtifactUrl({ owner: r.owner, repo: r.repo, token: r.token }, p.artifactId)
  },
}

/**
 * Claim the oldest ready capture of the lane's app, or null when none waits.
 * The claim row comes first (its unique index settles two lanes racing), then
 * the run moves queued → running only if still queued.
 */
export async function claimCapture(
  db: Db,
  lane: { id: string; project_id: string },
  host: { id: string; hostname: string },
  now: Date,
  leaseUntil: string,
  deps: CaptureClaimDeps = defaultCaptureClaimDeps,
): Promise<{ claimId: string; target: CaptureClaimTarget } | null> {
  await expireQueuedCaptures(db, lane.project_id, now)
  const { data, error } = await db
    .from('ux_runs')
    .select(CAPTURE_RUN_COLUMNS)
    .eq('project_id', lane.project_id)
    .eq('kind', 'scorecard')
    .eq('status', 'queued')
    .order('started_at', { ascending: true })
    .limit(QUEUED_HEAD)
  if (error) throw new Error(`queued captures read failed: ${error.message}`)
  for (const row of (data ?? []) as CaptureRunRow[]) {
    const p = readWorkerCaptureProgress(row.current_progress)
    if (!p || !captureBuildReady(p)) continue
    const { data: claim, error: claimErr } = await db
      .from('work_claims')
      .insert({ kind: CAPTURE_CLAIM_KIND, ux_run_id: row.id, report_id: null, lane_id: lane.id, host_id: host.id, project_id: lane.project_id, status: 'active', lease_until: leaseUntil, claimed_at: now.toISOString() })
      .select('id')
      .single()
    if (claimErr?.code === '23505') continue
    if (claimErr || !claim) throw new Error(`capture claim insert failed: ${claimErr?.message ?? 'no row'}`)
    const claimId = (claim as { id: string }).id
    const endClaim = (outcome: string, detail: string) =>
      db.from('work_claims').update({ status: 'done', outcome, finished_at: now.toISOString(), updated_at: now.toISOString(), detail }).eq('id', claimId)
    const { data: moved } = await db
      .from('ux_runs')
      .update({ status: 'running', claim_id: claimId, detail: `Phone app capture on ${host.hostname}`.slice(0, 300), updated_at: now.toISOString() })
      .eq('id', row.id)
      .eq('status', 'queued')
      .select('id')
    if (!moved || (moved as unknown[]).length === 0) {
      await endClaim('skipped', 'The capture was taken or ended before this worker started it.')
      continue
    }
    const url = await deps.apkUrl(db, lane.project_id, p).catch(() => null)
    if (!url) {
      const why = "GitHub did not hand over the app's build (the build expired, or Mushi lost its GitHub access). Press Capture now again."
      await endClaim('failed', why)
      await endCaptureRun(db, row.id, 'failed', why, now)
      clog.warn('capture build not downloadable', { runId: row.local_run_id })
      continue
    }
    return { claimId, target: captureClaimTarget(row, p, url) }
  }
  return null
}

/** A fresh download address of the APK for a capture claim the worker holds, or null. */
export async function captureApkUrl(db: Db, claim: { kind: string; status: string; ux_run_id: string | null; project_id: string }, deps: CaptureClaimDeps = defaultCaptureClaimDeps): Promise<string | null> {
  if (claim.kind !== CAPTURE_CLAIM_KIND || claim.status !== 'active' || !claim.ux_run_id) return null
  const { data } = await db.from('ux_runs').select('current_progress, status').eq('id', claim.ux_run_id).maybeSingle()
  const p = readWorkerCaptureProgress((data as { current_progress?: unknown } | null)?.current_progress)
  if (!p || (data as { status?: string } | null)?.status !== 'running') return null
  return deps.apkUrl(db, claim.project_id, p).catch(() => null)
}
