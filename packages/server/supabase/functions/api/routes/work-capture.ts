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
import { errorForLog } from '../../_shared/log-error.ts'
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
import {
  BRANCH_CAPTURE_QUEUED_MS,
  BRANCH_CAPTURE_TAKE,
  branchCaptureClaimTarget,
  readBranchCaptureProgress,
  type BranchCaptureClaimTarget,
} from '../../_shared/branch-capture.ts'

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
    /** An explore run's persona (ADR 0137): the app's hook gets its traits and decides whether to honour them. */
    opts?: { personaId: string | null },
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
 * signed-in pages 'screens_web', an explore run 'screens_explore', ADR 0137),
 * or null when none waits. The claim row comes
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
): Promise<{ claimId: string; target: CaptureClaimTarget | WebCaptureClaimTarget | BranchCaptureClaimTarget } | null> {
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
    // A fix's branch capture (ADR 0112): only a daemon that serves branches in its sandbox takes one.
    const b = readBranchCaptureProgress(row.current_progress)
    if (b) {
      const claimed = await claimBranchCapture(db, row, b, lane, host, now, leaseUntil, deps)
      if (claimed === 'expired' || claimed === null) continue
      return claimed
    }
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
        detail: (p.platform === 'web'
          ? keepDetail
            ? queuedDetail
            : p.explore
              ? `Exploring your app${p.explore.persona ? ` as ${p.explore.persona.label}` : ''} on ${host.hostname}`
              : `Signed-in pages on ${host.hostname}`
          : `Phone app capture on ${host.hostname}`
        ).slice(0, 300),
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
          ? await deps.account(db, { project_id: lane.project_id, local_run_id: row.local_run_id, account_granted_by: g.account_granted_by, account_grant_until: g.account_grant_until }, { owner_user_id: host.owner_user_id }, now, { personaId: p.explore?.persona?.id ?? null }).catch((e) => {
              clog.warn('test account not made; the pages are taken signed out', { runId: row.local_run_id, err: errorForLog(e) })
              return { account: null, refs: [] as string[], note: 'No test account could be made, so the pages were taken signed out.' }
            })
          : { account: null, refs: [] as string[], note: null }
      // has_account is written on every web claim, false when none was made: a run left null could
      // not say whether its pages were signed in (review r8: coverage read null as signed out).
      await db
        .from('ux_runs')
        .update({ ...(made.note ? { detail: (keepDetail ? `${queuedDetail} · ${made.note}` : made.note).slice(0, 300) } : {}), has_account: !!made.account, ...(made.refs.length ? { account_refs: made.refs } : {}) })
        .eq('id', row.id)
      return { claimId, target: webCaptureClaimTarget(row, p, made.account) }
    }
    const url = await deps.apkUrl(db, lane.project_id, p).catch(() => null)
    if (!url) {
      const why = "GitHub did not hand over the app's build (the build expired, or Mushi Mushi lost its GitHub access). Press Capture now again."
      await endClaim('failed', why)
      await endCaptureRun(db, row.id, 'failed', why, now)
      clog.warn('capture build not downloadable', { runId: row.local_run_id })
      continue
    }
    return { claimId, target: captureClaimTarget(row, p, url) }
  }
  return null
}

/**
 * Claim one queued branch capture for this lane's computer, or null to look
 * at the next run ('expired' when it waited past BRANCH_CAPTURE_QUEUED_MS and
 * was ended). It may sign in with a test account only under a grant: a person
 * pressed Score (ADR 0110: their own computer, within 2 hours), or the app's
 * standing grant (an owner's computer, until the grant ends). Otherwise the
 * pages are taken signed out, and a page behind a sign-in is Not checked.
 */
async function claimBranchCapture(
  db: Db,
  row: CaptureRunRow,
  b: NonNullable<ReturnType<typeof readBranchCaptureProgress>>,
  lane: { id: string; project_id: string },
  host: { id: string; hostname: string; owner_user_id?: string; takes?: readonly string[] | null },
  now: Date,
  leaseUntil: string,
  deps: CaptureClaimDeps,
): Promise<{ claimId: string; target: BranchCaptureClaimTarget } | 'expired' | null> {
  if (now.getTime() - Date.parse(row.started_at) > BRANCH_CAPTURE_QUEUED_MS) {
    await endCaptureRun(db, row.id, 'failed', b.pr_check_id
      ? 'No worker of this app took the capture within 3 hours. Press Check again on the pull request to try again.'
      : 'No worker of this app took the capture within 3 hours. Press Score this fix\'s screens to try again.', now)
    return 'expired'
  }
  if (!host.takes || !host.takes.includes(BRANCH_CAPTURE_TAKE)) return null
  const { data: claim, error: claimErr } = await db
    .from('work_claims')
    .insert({ kind: CAPTURE_CLAIM_KIND, ux_run_id: row.id, report_id: null, lane_id: lane.id, host_id: host.id, project_id: lane.project_id, status: 'active', lease_until: leaseUntil, claimed_at: now.toISOString() })
    .select('id')
    .single()
  if (claimErr?.code === '23505') return null
  if (claimErr || !claim) throw new Error(`branch capture claim insert failed: ${claimErr?.message ?? 'no row'}`)
  const claimId = (claim as { id: string }).id
  const { data: read } = await db.from('ux_runs').select('account_granted_by, account_grant_until').eq('id', row.id).maybeSingle()
  const pressed = (read ?? null) as { account_granted_by?: string | null; account_grant_until?: string | null } | null
  const { data: moved } = await db
    .from('ux_runs')
    .update({ status: 'running', claim_id: claimId, detail: `Base and head of this ${b.pr_check_id ? 'pull request' : 'fix'} on ${host.hostname}`.slice(0, 300), account_granted_by: null, account_grant_until: null, updated_at: now.toISOString() })
    .eq('id', row.id)
    .eq('status', 'queued')
    .select('id')
  if (!moved || (moved as unknown[]).length === 0) {
    await db.from('work_claims').update({ status: 'done', outcome: 'skipped', finished_at: now.toISOString(), updated_at: now.toISOString(), detail: 'The capture was taken or ended before this worker started it.' }).eq('id', claimId)
    return null
  }
  let grant: { account_granted_by: string | null; account_grant_until: string | null } | null = null
  if (b.sign_in === 'pressed' && pressed?.account_granted_by) {
    grant = { account_granted_by: pressed.account_granted_by, account_grant_until: pressed.account_grant_until ?? null }
  } else if (b.sign_in === 'standing') {
    const { data: s } = await db.from('project_settings').select('screens_signin_grant_by, screens_signin_grant_until').eq('project_id', lane.project_id).maybeSingle()
    const st = (s ?? null) as { screens_signin_grant_by?: string | null; screens_signin_grant_until?: string | null } | null
    // Revoked or ended since it was queued: signed out.
    if (st?.screens_signin_grant_by && st.screens_signin_grant_until && Date.parse(st.screens_signin_grant_until) > now.getTime()) {
      grant = { account_granted_by: st.screens_signin_grant_by, account_grant_until: st.screens_signin_grant_until }
    }
  }
  let account: BranchCaptureClaimTarget['account'] = null
  let note: string | null = b.sign_in ? null : 'Taken signed out: pages behind a sign-in are Not checked.'
  if (grant && deps.account && host.owner_user_id) {
    const made = await deps.account(db, { project_id: lane.project_id, local_run_id: row.local_run_id, ...grant }, { owner_user_id: host.owner_user_id }, now).catch(() => ({ account: null, refs: [] as string[], note: 'No test account could be made, so the pages were taken signed out.' }))
    account = made.account ? { email: made.account.email, password: made.account.password, name: made.account.name } : null
    note = made.note
    if (made.refs.length || made.account) await db.from('ux_runs').update({ has_account: !!made.account, ...(made.refs.length ? { account_refs: made.refs } : {}) }).eq('id', row.id)
  } else if (grant) {
    note = 'Taken signed out: only an owner\'s own computer may sign in with a test account.'
  }
  if (note) await db.from('ux_runs').update({ detail: `Base and head of this fix on ${host.hostname} · ${note}`.slice(0, 300) }).eq('id', row.id)
  return { claimId, target: branchCaptureClaimTarget(row, b, account) }
}

/** A fresh download address of the APK for a capture claim the worker holds, or null. */
export async function captureApkUrl(db: Db, claim: { kind: string; status: string; ux_run_id: string | null; project_id: string }, deps: CaptureClaimDeps = defaultCaptureClaimDeps): Promise<string | null> {
  if (claim.kind !== CAPTURE_CLAIM_KIND || claim.status !== 'active' || !claim.ux_run_id) return null
  const { data } = await db.from('ux_runs').select('current_progress, status').eq('id', claim.ux_run_id).maybeSingle()
  const p = readWorkerCaptureProgress((data as { current_progress?: unknown } | null)?.current_progress)
  if (!p || (data as { status?: string } | null)?.status !== 'running') return null
  return deps.apkUrl(db, claim.project_id, p).catch(() => null)
}
