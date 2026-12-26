// ============================================================
// ci-jobs-collector — keep GitHub Actions jobs and runners current for the
// CI view and the fix loop (Plan 022 Phase 2, ADR 0033).
//
// Trigger: pg_cron every 10 minutes at :02 … :52 (migration
//          20261021111344_ci_runner_visibility), and POST
//          {"projectId": "<uuid>"} from an internal caller.
// Auth:    requireServiceRoleAuth (internal only).
//
// Each tick reads runs on every branch updated in the last 2 h for every
// repo in project_repos, the jobs of runs not stored as finished, and the
// runner list (a refused list is retried once a day). At most 40 GitHub
// calls per tick, shared across projects. Closed pull requests are listed
// once a day per repo, and with calls left over each GitHub owner's Actions
// bill is read once a day (the project's own token only). Then ci_jobs,
// ci_runner_job_samples and ci_pull_requests older than 30 days are deleted.
// Last, upkeep looks at the CI of one app where a person switched that on
// (ADR 0162, _shared/ci-upkeep-look.ts).
// See _shared/ci-collector.ts.
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { mintInstallationToken, resolveProjectGithubToken } from '../_shared/github.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { runCiCollector, type CollectorDeps } from '../_shared/ci-collector.ts'
import { mintWasBusy, readRequiredChecks } from '../_shared/github-required-checks.ts'
import { runCiLook } from '../_shared/ci-upkeep-look.ts'
import { defaultTimeboxDeps, runTimedReverts } from '../_shared/ci-placement-timebox.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
}

const clog = log.child('ci-jobs-collector')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const liveDeps: CollectorDeps = {
  resolveToken: (db, projectId, installationId) => resolveProjectGithubToken(db as never, projectId, installationId),
  // The bill: the project's own stored token only (no App installation, no platform GITHUB_TOKEN).
  resolveBillingToken: (db, projectId) => resolveProjectGithubToken(db as never, projectId, null, { allowEnvFallback: false }),
  now: () => new Date(),
  // Where a person switched it on: what upkeep finds in the CI of one app (ADR 0162).
  look: (db, now) => runCiLook(db, {
    resolveToken: async (d, projectId, installationId) => {
      if (installationId) {
        try {
          return await mintInstallationToken(installationId)
        } catch (err) {
          // A stored token may read less, so a look with it would find less: wait for GitHub instead.
          if (mintWasBusy(err)) throw err
        }
      }
      return await resolveProjectGithubToken(d as never, projectId)
    },
    requiredChecks: (token, repo, branch) => {
      const [owner, name] = repo.split('/') as [string, string]
      return readRequiredChecks(token, { owner, repo: name }, branch)
    },
  }, now),
  // Time-boxed moves to GitHub-hosted runners switch back when due (ADR 0037).
  timedReverts: (db, now) => runTimedReverts(db, now, defaultTimeboxDeps({ fetch: (url, init) => fetch(url, init), now: () => new Date() })),
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

export async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp
  const db = getServiceClient()

  let only: string[] | undefined
  let trigger: 'cron' | 'manual' | 'http' = 'http'
  if (req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { projectId?: unknown; trigger?: unknown }
    if (body.trigger === 'cron') trigger = 'cron'
    if (typeof body.projectId === 'string') {
      if (!UUID_RE.test(body.projectId)) return json({ ok: false, error: { code: 'BAD_PROJECT_ID', message: 'projectId must be a uuid' } }, 400)
      only = [body.projectId]
      trigger = 'manual'
    }
  }

  const run = await startCronRun(db, 'ci-jobs-collector', trigger)
  try {
    const summary = await runCiCollector(db as never, liveDeps, { projectIds: only })
    clog.info('ci-jobs-collector tick', { ...summary })
    await run.finish({ rowsAffected: summary.stored, metadata: { ...summary } })
    return json({ ok: true, data: summary })
  } catch (err) {
    const message = String((err as Error)?.message ?? err).slice(0, 300)
    clog.error('ci-jobs-collector failed', { err: message })
    await run.fail(err)
    return json({ ok: false, error: { code: 'COLLECTOR_FAILED', message: 'The CI collector could not finish this tick.' } }, 500)
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('ci-jobs-collector', handler))
}
