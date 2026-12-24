/**
 * FILE: packages/server/supabase/functions/ci-sync/index.ts
 * PURPOSE: Backfill `fix_attempts.check_run_conclusion` for PRs the webhook
 *          path never delivered. Two invocation modes:
 *
 *          1. `{ fix_attempt_id }` — refresh exactly one attempt. Driven by
 *             the admin UI (`/v1/admin/fixes/:id/refresh-ci`) so a user can
 *             pull the latest CI state without waiting for the next cron.
 *
 *          2. `{}` — the pass, driven by the `mushi-ci-sync-10m` pg_cron. It
 *             hands its work out in steps, each in a worker of its own
 *             (`ci-step`, _shared/ci-steps.ts, ADR 0157): `completed`
 *             attempts with an unmerged, not-closed PR (oldest visit first,
 *             again after 15 min), reports stuck in 'fixing', closed fixes
 *             that shipped in a release, revert PRs, Mushi checks,
 *             side-by-side looks and missing contracts.
 *             `{ only: 'checks' }` runs the checks step alone: a large pull
 *             request just handed over does not wait for the next pass.
 *
 *          3. `{ release_ships: { days?, limit?, apply? } }` — the 60-day
 *             backfill of fixes closed without merging whose change shipped
 *             in a release PR (_shared/fix-release-ship.ts). A dry run unless
 *             `apply: true`.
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
import { BACKFILL_WINDOW_DAYS, linkShippedIn, reconcileReleaseShips, SHIP_ATTEMPT_COLUMNS, type ShipAttemptRow } from '../_shared/fix-release-ship.ts'
import { ShipGithub } from '../_shared/release-ship-github.ts'
import { leadAttemptId } from '../_shared/fix-together-fanout.ts'
import { ATTEMPT_COLUMNS, shipToken, syncOne, type FixAttemptRow } from '../_shared/ci-attempt-sync.ts'
import { callCiStep, runCiPass } from '../_shared/ci-pass.ts'

const app = new Hono()

app.get('/ci-sync/health', (c) => c.json({ ok: true }))

app.post('/ci-sync', async (c) => {
  const unauthorized = requireServiceRoleAuth(c.req.raw)
  if (unauthorized) return unauthorized

  const db = getServiceClient()
  let body: { fix_attempt_id?: string; shipped_in?: number; allow_fork?: boolean; release_ships?: { days?: number; limit?: number; apply?: boolean }; only?: string } = {}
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

  const pass = await runCiPass(db, callCiStep, { only: body.only === 'checks' ? 'checks' : undefined, batch: Number(Deno.env.get('MUSHI_CI_SYNC_BATCH') ?? '20') | 0 })
  // Not one step could start (the function is missing or refuses): a failed run, not a quiet one.
  return pass.ran === 0 && pass.failed.length > 0
    ? c.json({ ok: false, error: { code: 'STEPS_FAILED', message: pass.failed.map((f) => `${f.step}: ${f.why}`).join('; ') } }, 502)
    : c.json({ ok: true, data: pass })
})

Deno.serve(withSentry('ci-sync', app.fetch))
