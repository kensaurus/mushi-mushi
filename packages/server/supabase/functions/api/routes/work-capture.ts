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
import {
  CAPTURE_CLAIM_KIND,
  captureBuildReady,
  captureClaimTarget,
  captureTakeFor,
  readWorkerCaptureProgress,
  webCaptureClaimTarget,
  type CaptureClaimTarget,
  type WebCaptureClaimTarget,
  type WorkerCaptureProgress,
} from '../../_shared/screens-capture-queue.ts'
import type { ClaimAccount } from '../../_shared/fresh-eyes-queue.ts'
import { RECHECK_DETAIL_PREFIX } from '../../_shared/screens-recheck.ts'

type Db = ReturnType<typeof getServiceClient>

const clog = log.child('work-capture')
/** Queued captures one claim looks at. */
const QUEUED_HEAD = 5

export interface CaptureClaimDeps {
  /** The APK's short-lived download address; injectable for tests. */
  apkUrl: (db: Db, projectId: string, p: WorkerCaptureProgress) => Promise<string | null>
  /**
   * A signed-in check's test account (ADR 0110), made at the claim under the
   * first-time user test's grant rules; null = sign in with none. Absent: the
   * pages are taken signed out.
   */
  account?: (
    db: Db,
    row: { project_id: string; local_run_id: string; account_granted_by: string | null; account_grant_until: string | null },
    host: { owner_user_id: string },
    now: Date,
  ) => Promise<{ account: ClaimAccount | null; refs: string[]; note: string | null }>
}

export const defaultCaptureClaimDeps: CaptureClaimDeps = {
  apkUrl: async (db, projectId, p) => {
    const r = await captureRepoAccess(db, projectId)
    if (!r?.token || !p.repo || `${r.owner}/${r.repo}`.toLowerCase() !== p.repo.toLowerCase() || !p.artifactId) return null
    return captureArtifactUrl({ owner: r.owner, repo: r.repo, token: r.token }, p.artifactId)
  },
}

/**
 * Claim the oldest ready capture of the lane's app that this computer can
 * take (its daemon's `takes`: a phone app needs 'screens_capture', a website's
 * signed-in pages 'screens_web'), or null when none waits. The claim row comes
 * first (its unique index settles two lanes racing), then the run moves
 * queued → running only if still queued.
 */
export async function claimCapture(
  db: Db,
  lane: { id: string; project_id: string },
  host: { id: string; hostname: string; owner_user_id?: string; takes?: readonly string[] | null },
  now: Date,
  leaseUntil: string,
  deps: CaptureClaimDeps = defaultCaptureClaimDeps,
): Promise<{ claimId: string; target: CaptureClaimTarget | WebCaptureClaimTarget } | null> {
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
    // A host that predates the list sends no takes: it is offered phone captures only, as before.
    if (host.takes && !host.takes.includes(captureTakeFor(p))) continue
    if (!host.takes && p.platform !== 'android') continue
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
    // A web check's grant is read before the move and spent by it (one compare-and-set, as a first-time user test's).
    const read = p.platform === 'web' ? await db.from('ux_runs').select('account_granted_by, account_grant_until, detail').eq('id', row.id).maybeSingle() : null
    // Copied now: the move below clears the grant on the row.
    const grantRow = (read?.data ?? null) as { account_granted_by?: string | null; account_grant_until?: string | null; detail?: string | null } | null
    const g = grantRow ? { account_granted_by: grantRow.account_granted_by ?? null, account_grant_until: grantRow.account_grant_until ?? null } : null
    // An automatic check keeps the words that say which deploy it followed (screens-recheck.ts).
    const queuedDetail = grantRow?.detail ?? ''
    const keepDetail = queuedDetail.startsWith(RECHECK_DETAIL_PREFIX)
    const { data: moved } = await db
      .from('ux_runs')
      .update({
        status: 'running',
        claim_id: claimId,
        detail: (p.platform === 'web' ? (keepDetail ? queuedDetail : `Signed-in pages on ${host.hostname}`) : `Phone app capture on ${host.hostname}`).slice(0, 300),
        ...(p.platform === 'web' ? { account_granted_by: null, account_grant_until: null } : {}),
        updated_at: now.toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'queued')
      .select('id')
    if (!moved || (moved as unknown[]).length === 0) {
      await endClaim('skipped', 'The capture was taken or ended before this worker started it.')
      continue
    }
    if (p.platform === 'web') {
      const made =
        deps.account && host.owner_user_id && g?.account_granted_by
          ? await deps.account(db, { project_id: lane.project_id, local_run_id: row.local_run_id, account_granted_by: g.account_granted_by, account_grant_until: g.account_grant_until }, { owner_user_id: host.owner_user_id }, now).catch((e) => {
              clog.warn('test account not made; the pages are taken signed out', { runId: row.local_run_id, err: e instanceof Error ? e.message : String(e) })
              return { account: null, refs: [] as string[], note: 'No test account could be made, so the pages were taken signed out.' }
            })
          : { account: null, refs: [] as string[], note: null }
      if (made.note || made.refs.length || made.account) {
        await db
          .from('ux_runs')
          .update({ ...(made.note ? { detail: (keepDetail ? `${queuedDetail} · ${made.note}` : made.note).slice(0, 300) } : {}), has_account: !!made.account, ...(made.refs.length ? { account_refs: made.refs } : {}) })
          .eq('id', row.id)
      }
      return { claimId, target: webCaptureClaimTarget(row, p, made.account) }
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
