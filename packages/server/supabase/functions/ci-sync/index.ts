/**
 * FILE: packages/server/supabase/functions/ci-sync/index.ts
 * PURPOSE: Backfill `fix_attempts.check_run_conclusion` for PRs the webhook
 *          path never delivered. Two invocation modes:
 *
 *          1. `{ fix_attempt_id }` — refresh exactly one attempt. Driven by
 *             the admin UI (`/v1/admin/fixes/:id/refresh-ci`) so a user can
 *             pull the latest CI state without waiting for the next cron.
 *
 *          2. `{}` — sweep `completed` attempts with an unmerged, not-closed
 *             PR, oldest-visited first (round-robin on updated_at, revisit
 *             after 15 min), then reconcile reports stuck in 'fixing'.
 *             Driven by the `mushi-ci-sync-10m` pg_cron. Small bounded batch
 *             (20 rows per tick) to keep the function well under the 150 s
 *             runtime limit and avoid GitHub rate-limit spikes.
 *
 *          3. `{ release_ships: { days?, limit?, apply? } }` — the 60-day
 *             backfill of fixes closed without merging whose change shipped
 *             in a release PR (_shared/fix-release-ship.ts). A dry run unless
 *             `apply: true`. The sweep runs the same check on 10 closed
 *             fixes of the last 30 days each tick (every 6 h per fix).
 *
 *          4. Each sweep also reads up to 15 revert PRs Mushi opened
 *             (_shared/revert-prs.ts) and records merged / closed ones.
 *
 *          5. Each sweep fills the expectation contract (ADR 0124) of up to 50
 *             fixes from the last 30 days whose PR Mushi's check never read,
 *             from the file list each recorded (_shared/expectation-fill.ts;
 *             review r3, N6). MUSHI_EXPECTATION_FILL=off holds it.
 *
 *          Both paths also read the PR itself: merged → finalizeFixMerge,
 *          closed unmerged → finalizeFixClosedUnmerged (attempt pr_state
 *          'closed', report back out of 'fixing', timeline event). Attempts
 *          whose PR already ended drop out of the sweep.
 *
 *          Both paths go through `fetchLatestCheckRun` which collapses the
 *          matrix of check-runs into a single worst-wins conclusion, so the
 *          PDCA receipt's "Check" stage is honest (a check re-run green
 *          replaces its red run, and an older run of the same workflow is
 *          not scored, as on GitHub; report 9e2ec6f0).
 *
 *          A head that is red, or still queued / running 10 min after the
 *          PR opened, also gets its jobs read (Plan 022): they go to ci_jobs
 *          and the verdict to `fix_attempts.ci_infra`, so a runner that died
 *          reads "the test machine stopped", not "CI failed". Green clears it.
 *
 * SEC-1: Internal-only — `requireServiceRoleAuth` blocks public callers.
 *        The api function (/refresh-ci) proxies JWT-authorised user calls
 *        through this function using the internal caller secret.
 */

import { Hono } from 'npm:hono@4'
import { getServiceClient } from '../_shared/db.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { withSentry } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import {
  fetchLatestCheckRun,
  fetchPullRequest,
  installationIdForAttempt,
  parseGithubRepoUrl,
  resolveProjectGithubToken,
  type CheckRunSnapshot,
  type GithubRepoRef,
} from '../_shared/github.ts'
import { finalizeFixClosedUnmerged, finalizeFixMerge, reconcileStuckFixingReports } from '../_shared/fix-merge.ts'
import { BACKFILL_WINDOW_DAYS, findFoldingPr, linkShippedIn, reconcileReleaseShips, SHIP_ATTEMPT_COLUMNS, shipCheckClosedFix, type ShipAttemptRow } from '../_shared/fix-release-ship.ts'
import { ShipGithub } from '../_shared/release-ship-github.ts'
import { syncRevertPrs } from '../_shared/revert-prs.ts'
import { liveRevertGithub } from '../_shared/revert-prs-github.ts'
import { prConflictColumns, prLifecycleFrom, type PrLifecycle } from '../_shared/fix-loop-status.ts'
import { ciGithub, refreshFixCiInfra } from '../_shared/ci-jobs.ts'
import type { FixCiInfra } from '../_shared/ci-infra.ts'
import { leadAttemptId } from '../_shared/fix-together-fanout.ts'
import { sweepPrChecks } from '../_shared/pr-check-db.ts'
import { liveDetailsUrl, liveGithub } from '../_shared/pr-check-github.ts'
import { liveJudge, pairwiseSweep } from '../_shared/screen-pairwise-db.ts'
import { fillMissingExpectations } from '../_shared/expectation-fill.ts'

const log = rootLog.child('ci-sync')
/** The mergeable-state write failed once in this instance (migration 20261215130100 not applied yet). */
let mergeStateWarned = false
const app = new Hono()

/**
 * How soon the sweep re-reads an open PR. GitHub pull_request webhooks do not
 * reach Mushi today (2026-10-02: no deliveries in the function logs), so this
 * poll is the only way a merge or close is noticed. It was 1 h; report
 * 469f6962 stayed 'fixing' 47 minutes after the close-handling deploy because
 * of it.
 */
const SWEEP_REVISIT_MS = 15 * 60_000
/**
 * An attempt older than OLD_ATTEMPT_AGE_MS is re-read hourly instead (BL-256):
 * 37 of 49 open attempts were 7-30 days old on 2026-11-28 and were swept as
 * often as fresh ones. A PR still open after a week rarely changes; when it
 * merges, the next hourly visit (or a console refresh) records it.
 */
const OLD_ATTEMPT_AGE_MS = 7 * 24 * 3600_000
const OLD_ATTEMPT_REVISIT_MS = 60 * 60_000

/**
 * One PostgREST `or` group: still open (or never read) AND either young or
 * not visited for an hour. Two `.or()` calls would send two `or` params; the
 * single group keeps both conditions in one tree.
 */
export function sweepDueFilter(nowMs: number): string {
  const youngSince = new Date(nowMs - OLD_ATTEMPT_AGE_MS).toISOString()
  const oldCutoff = new Date(nowMs - OLD_ATTEMPT_REVISIT_MS).toISOString()
  return `and(or(pr_state.is.null,pr_state.in.(open,draft)),or(created_at.gte."${youngSince}",updated_at.lt."${oldCutoff}"))`
}

interface FixAttemptRow {
  id: string
  project_id: string
  report_id: string
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_number: number | null
  pr_url: string | null
  pr_state: PrLifecycle | null
  merged_at: string | null
  repo_id: string | null
  created_at: string | null
  completed_at: string | null
}

const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, branch, commit_sha, pr_number, pr_url, pr_state, merged_at, repo_id, created_at, completed_at'

/**
 * The webhook is the fast path for PR lifecycle, but it drops (App not
 * subscribed, URL unregistered). Without this poll a PR closed unmerged left
 * the attempt "awaiting merge" and the report in 'fixing' forever.
 */
async function syncPrLifecycle(
  db: ReturnType<typeof getServiceClient>,
  token: string,
  ref: GithubRepoRef,
  attempt: FixAttemptRow,
): Promise<{ state: PrLifecycle; headSha: string | null } | null> {
  const prNumber = attempt.pr_number ?? Number(attempt.pr_url?.match(/\/pull\/(\d+)/)?.[1] ?? NaN)
  if (!Number.isFinite(prNumber)) return null
  const pr = await fetchPullRequest(token, ref, prNumber)
  if (!pr) return null
  const state = prLifecycleFrom(pr)
  // Cloud agents (Cursor, GitHub) report only a PR URL. Without pr_number the
  // console cannot merge, and without a commit the CI read never ran.
  if (attempt.pr_number == null || (!attempt.commit_sha && pr.headSha)) {
    await db.from('fix_attempts').update({
      pr_number: attempt.pr_number ?? prNumber,
      ...(!attempt.commit_sha && pr.headSha ? { commit_sha: pr.headSha } : {}),
    }).eq('id', attempt.id)
  }
  if (state === 'merged') {
    if (!attempt.merged_at) {
      await finalizeFixMerge(db, attempt, {
        prUrl: attempt.pr_url!,
        prNumber,
        repository: `${ref.owner}/${ref.repo}`,
        mergedAt: pr.mergedAt ?? null,
        source: 'ci_sync',
      })
    }
  } else if (state === 'closed') {
    await finalizeFixClosedUnmerged(db, attempt, {
      prNumber,
      closedAt: pr.closedAt ?? null,
      source: 'ci_sync',
      // Folded into a batch PR that lists the report? Then it stays in Fixing (F8).
      findFold: () => findFoldingPr(new ShipGithub((u, i) => fetch(u, i), token, 6), { ...attempt, pr_number: prNumber }, new Date()),
    })
    // Closed because its change shipped inside a release PR? Then it is merged
    // (owner's release flow; #1214 shipped in #1217, live walk 2026-12-01).
    await shipCheckClosedFix(db, new ShipGithub((u, i) => fetch(u, i), token, 30), attempt, { now: new Date() })
  } else if (attempt.pr_state !== state) {
    await db.from('fix_attempts').update({ pr_state: state }).eq('id', attempt.id)
  }
  const conflict = prConflictColumns(state, pr)
  if (conflict) {
    // Its own write: before migration 20261215130100 the columns are missing, and the error must
    // not touch the lifecycle or CI writes. Owner's live walk 2026-12-09 (F4).
    const { error } = await db.from('fix_attempts').update(conflict).eq('id', attempt.id)
    // Once per instance: before the migration every open attempt would warn on every sweep.
    if (error && !mergeStateWarned) {
      mergeStateWarned = true
      log.warn('pr mergeable state not saved', { attemptId: attempt.id, error: error.message })
    }
  }
  return { state, headSha: pr.headSha ?? null }
}

/** A head still queued / running this long gets its jobs read (is a runner missing?). */
const PENDING_INFRA_CHECK_MS = 10 * 60_000
/** GitHub calls one head may spend: 1 run list + ≤5 job lists + ≤3 annotations. */
const CI_INFRA_CALLS_PER_HEAD = 9
const GREEN = new Set(['success', 'neutral', 'skipped'])
const RED = new Set(['failure', 'cancelled', 'timed_out', 'stale'])

/**
 * Is the fix broken, or is the test machine? (Plan 022, ADR 0033.) For a
 * head that is not green, read its jobs and the check-run annotations,
 * store them in ci_jobs and return the verdict for `fix_attempts.ci_infra`.
 * A green head returns null (clears the column). undefined = leave the
 * stored verdict alone: still running and young, or GitHub could not be
 * read (no Actions: read on the token).
 */
async function readCiInfra(
  db: ReturnType<typeof getServiceClient>,
  token: string,
  repo: string,
  attempt: FixAttemptRow,
  headSha: string,
  snapshot: CheckRunSnapshot,
): Promise<FixCiInfra | null | undefined> {
  const conclusion = (snapshot.conclusion ?? '').toLowerCase()
  if (GREEN.has(conclusion)) return null
  const pending = !conclusion && (snapshot.status === 'in_progress' || snapshot.status === 'queued')
  if (!RED.has(conclusion) && !pending) return undefined
  if (pending) {
    const since = Date.parse(attempt.completed_at ?? attempt.created_at ?? '')
    if (!Number.isFinite(since) || Date.now() - since < PENDING_INFRA_CHECK_MS) return undefined
  }
  try {
    const gh = ciGithub(token, CI_INFRA_CALLS_PER_HEAD)
    const out = await refreshFixCiInfra(db, gh, { projectId: attempt.project_id, repo, headSha, now: new Date() })
    return out.read ? out.verdict : undefined
  } catch (err) {
    log.warn('CI job read failed', { attemptId: attempt.id, error: err instanceof Error ? err.message : String(err) })
    return undefined
  }
}

async function syncOne(
  db: ReturnType<typeof getServiceClient>,
  attempt: FixAttemptRow,
): Promise<{ ok: boolean; reason?: string; snapshot?: CheckRunSnapshot; prState?: PrLifecycle | null; stamped?: boolean }> {
  if (!attempt.pr_url) return { ok: false, reason: 'no_pr_url' }

  const ref = parseGithubRepoUrl(attempt.pr_url.split('/pull/')[0])
  if (!ref) return { ok: false, reason: 'unparseable_pr_url' }

  const installationId = await installationIdForAttempt(db, attempt)
  const token = await resolveProjectGithubToken(db, attempt.project_id, installationId)
  if (!token) return { ok: false, reason: 'no_github_token' }

  // Separate try: a failed PR read (403 / 5xx) must not also skip the
  // check-run backfill below, which predates the lifecycle sync.
  let prState: PrLifecycle | null = null
  let headSha: string | null = null
  try {
    const pr = await syncPrLifecycle(db, token, ref, attempt)
    prState = pr?.state ?? null
    headSha = pr?.headSha ?? null
  } catch (err) {
    log.warn('pull request fetch failed', {
      attemptId: attempt.id,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  try {
    // The PR head, not the first fix commit: a branch update or a pushed
    // follow-up (lockfile refresh) reruns CI on a new head.
    const sha = headSha ?? attempt.commit_sha
    if (!sha) return { ok: prState != null, reason: 'no_commit_sha', prState }
    const snapshot = await fetchLatestCheckRun(token, ref, sha)
    if (!snapshot) return { ok: prState != null, reason: 'check_runs_404', prState }
    const ciInfra = await readCiInfra(db, token, `${ref.owner}/${ref.repo}`, attempt, sha, snapshot)
    const { error: writeErr } = await db.from('fix_attempts').update({
      check_run_status: snapshot.status,
      check_run_conclusion: snapshot.conclusion,
      check_run_updated_at: new Date().toISOString(),
      ...(ciInfra !== undefined ? { ci_infra: ciInfra } : {}),
    }).eq('id', attempt.id)
    // trg_fix_attempts_updated_at stamps updated_at on this write, which is
    // what moves the row to the back of the sweep queue.
    return { ok: true, snapshot, prState, stamped: !writeErr }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.warn('check-runs fetch failed', { attemptId: attempt.id, error: msg })
    return { ok: false, reason: msg, prState }
  }
}

app.get('/ci-sync/health', (c) => c.json({ ok: true }))

app.post('/ci-sync', async (c) => {
  const unauthorized = requireServiceRoleAuth(c.req.raw)
  if (unauthorized) return unauthorized

  const db = getServiceClient()
  let body: { fix_attempt_id?: string; shipped_in?: number; allow_fork?: boolean; release_ships?: { days?: number; limit?: number; apply?: boolean } } = {}
  try {
    body = await c.req.json()
  } catch {
    // Empty body is valid — sweep mode.
  }

  // Backfill: closed fixes of the last 60 days that shipped in a release PR.
  // A dry run (the default) lists the matches with their evidence and writes
  // nothing; `apply: true` records them. Idempotent: a promoted fix is merged
  // and leaves the scan.
  if (body.release_ships) {
    const days = Math.min(BACKFILL_WINDOW_DAYS, Math.max(1, Number(body.release_ships.days) || BACKFILL_WINDOW_DAYS))
    const limit = Math.min(200, Math.max(1, Number(body.release_ships.limit) || 50))
    const ships = await reconcileReleaseShips(db, {
      now: new Date(),
      token: shipToken(db),
      days,
      limit,
      dryRun: body.release_ships.apply !== true,
      revisitMs: 0,
      budget: 200,
    })
    return c.json({ ok: true, data: ships })
  }

  if (body.fix_attempt_id) {
    // A combined fix's other reports (ADR 0111) sync through the lead, which owns the PR.
    const attemptId = await leadAttemptId(db, body.fix_attempt_id)
    const { data: attempt, error } = await db
      .from('fix_attempts')
      .select(ATTEMPT_COLUMNS)
      .eq('id', attemptId)
      .maybeSingle()
    if (error) {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 500)
    }
    if (!attempt) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404)
    const result = await syncOne(db, attempt as FixAttemptRow)
    // A person linked the closed fix to the merged PR it shipped in (console, F1).
    const shippedIn = Number(body.shipped_in)
    if (Number.isSafeInteger(shippedIn) && shippedIn > 0) {
      const { data: fresh } = await db.from('fix_attempts').select(SHIP_ATTEMPT_COLUMNS).eq('id', attemptId).maybeSingle()
      const row = (fresh ?? attempt) as ShipAttemptRow
      const token = await shipToken(db)(row)
      // allow_fork: the console route sets it only for an owner or admin, who vouches for a contributor's fork PR (R11).
      const shipped = token ? await linkShippedIn(db, new ShipGithub((u, i) => fetch(u, i), token, 12), row, shippedIn, { allowFork: body.allow_fork === true }) : { linked: false as const, reason: 'unreadable' as const }
      return c.json({ ok: result.ok, data: { ...result, shipped } })
    }
    return c.json({ ok: result.ok, data: result })
  }

  const nowMs = Date.now()
  const cutoff = new Date(nowMs - SWEEP_REVISIT_MS).toISOString()
  const batchLimit = Number(Deno.env.get('MUSHI_CI_SYNC_BATCH') ?? '20') | 0

  // One round-robin queue on updated_at: every visit stamps the row, so an
  // attempt whose PR can never be read (no token, repo gone) moves to the
  // back instead of refilling every batch. The old "never synced first" query
  // re-selected those rows each tick and starved every other open PR.
  // pr_url, not pr_number: syncPrLifecycle parses the number from the URL.
  const { data: due } = await db
    .from('fix_attempts')
    .select(ATTEMPT_COLUMNS)
    .eq('status', 'completed')
    .not('pr_url', 'is', null)
    // A combined fix's children follow its lead (ADR 0111): one GitHub read per PR.
    .is('combined_into', null)
    .is('merged_at', null)
    .or(sweepDueFilter(nowMs))
    .lt('updated_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(batchLimit)
  const rows: FixAttemptRow[] = (due ?? []) as FixAttemptRow[]

  const results: Array<{ id: string; ok: boolean; reason?: string; conclusion?: string | null; prState?: PrLifecycle | null }> = []
  for (const attempt of rows) {
    const r = await syncOne(db, attempt)
    // A row the sync did not write is stamped here, so it still moves back.
    // A row it wrote was stamped by the trigger; a second PATCH per attempt
    // was about 1.4k no-op writes a day (2026-11-28).
    if (!r.stamped) await db.from('fix_attempts').update({ updated_at: new Date().toISOString() }).eq('id', attempt.id)
    results.push({
      id: attempt.id,
      ok: r.ok,
      reason: r.reason,
      conclusion: r.snapshot?.conclusion ?? null,
      prState: r.prState ?? null,
    })
  }

  // Phase 2: no report stays in 'fixing' once nothing behind it is alive.
  const fixing = await reconcileStuckFixingReports(db)
  // Phase 3: a fix PR closed before its release PR merged is merged once the
  // release lands. Webhooks do not reach Mushi, so only this revisit sees it.
  let releaseShips: Awaited<ReturnType<typeof reconcileReleaseShips>> | null = null
  try {
    // MUSHI_RELEASE_SHIP_SWEEP=off holds this phase: after a deploy that changes how ships are found, an
    // operator runs the release_ships dry run before any tick promotes (R11, lead 2026-12-07). The
    // dry run, the webhook and the close check are not held.
    if (Deno.env.get('MUSHI_RELEASE_SHIP_SWEEP') === 'off') log.info('release-ship phase held (MUSHI_RELEASE_SHIP_SWEEP=off)')
    else releaseShips = await reconcileReleaseShips(db, { now: new Date(), token: shipToken(db), limit: 10 })
  } catch (err) {
    log.warn('release-ship phase failed', { error: err instanceof Error ? err.message : String(err) })
  }
  // Phase 4: revert PRs Mushi opened read "opened" forever (152 rows, 2026-12-01). Up to 15 PRs a
  // tick, each read once, every 6 h: merged or closed on GitHub is recorded here.
  let reverts: Awaited<ReturnType<typeof syncRevertPrs>> | null = null
  try {
    reverts = await syncRevertPrs(db, liveRevertGithub(db), { now: new Date() })
  } catch (err) {
    log.warn('revert-pr phase failed', { error: err instanceof Error ? err.message : String(err) })
  }
  // Phase 5 (ADR 0116): Mushi checks whose screens came back are finished and posted; one no worker took
  // in 3 hours says Not checked and why, so a required check never hangs a merge.
  let prChecks: Awaited<ReturnType<typeof sweepPrChecks>> | null = null
  try {
    prChecks = await sweepPrChecks(db as never, { gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() })
  } catch (err) {
    log.warn('pr-check phase failed', { error: err instanceof Error ? err.message : String(err) })
  }
  // Phase 6 (ADR 0122, flag pairwise_screen_hold): side-by-side looks at pages whose confirmed score fell
  // past the hold line, for apps in ring 0. At most 2 pages a tick (3 judge calls each).
  let pairwise: Awaited<ReturnType<typeof pairwiseSweep>> | null = null
  try {
    pairwise = await pairwiseSweep(db as never, liveJudge(db as never), new Date())
  } catch (err) {
    log.warn('pairwise phase failed', { error: err instanceof Error ? err.message : String(err) })
  }
  // Phase 7 (review r3, N6): a fix whose own PR the check never read gets its contract from its file
  // list, so "High-risk fixes merged with nobody reading the diff" can see its risk.
  let expectations: Awaited<ReturnType<typeof fillMissingExpectations>> | null = null
  if (Deno.env.get('MUSHI_EXPECTATION_FILL') === 'off') log.info('expectation fill held (MUSHI_EXPECTATION_FILL=off)')
  else expectations = await fillMissingExpectations(db as never, { now: new Date() })
  log.info('ci-sync sweep complete', {
    processed: results.length,
    succeeded: results.filter((r) => r.ok).length,
    fixing,
    releaseShips: releaseShips ? { scanned: releaseShips.scanned, shipped: releaseShips.shipped.length } : null,
    reverts,
    prChecks,
    pairwise,
    expectations,
  })
  return c.json({ ok: true, data: { processed: results.length, results, fixing, releaseShips, reverts, prChecks, pairwise, expectations } })
})

/** The token a release check reads GitHub with: the App installation of the PR's repo, else the stored token. */
function shipToken(db: ReturnType<typeof getServiceClient>) {
  return async (attempt: ShipAttemptRow): Promise<string | null> => {
    const installationId = await installationIdForAttempt(db, attempt)
    return await resolveProjectGithubToken(db, attempt.project_id, installationId)
  }
}

Deno.serve(withSentry('ci-sync', app.fetch))
