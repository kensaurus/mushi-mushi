// ============================================================
// recipe-collector — daily cron that keeps each project's design plane
// and connector snapshots current (Plan 019 Phase 1b / Phase 2).
//
// Trigger:
//   - pg_cron daily at 03:35 UTC (`mushi-recipe-collector-daily`) enqueues one
//     row per project + one `finalize` row in `recipe_collection_jobs`.
//   - pg_cron every minute (`mushi-recipe-collector-tick`) posts
//     `{"trigger":"cron","mode":"tick"}` only when `mushi.recipe_collector_has_work()`
//     is true (zero active leases, at least one due job). Each tick processes
//     up to MAX_PROJECTS_PER_TICK projects sequentially inside TICK_START_BUDGET_MS.
//   - POST `{"projectId": "<uuid>"}` refreshes one project immediately.
//   - If the queue table or claim function is missing (function deployed
//     before `supabase db push`), fall back to the pre-queue daily loop
//     (25 projects, 60 s start budget) instead of returning 500.
// Auth: requireServiceRoleAuth (internal only).
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { designScanDue, refreshRecipeSnapshot, runDesignDeviance } from '../_shared/design-plane.ts'
import { collectOrgPortfolio, collectProjectPhase2 } from '../_shared/recipe-phase2.ts'
import { GAP_ALERT_PCT, reconcileLlmCosts, repriceTransientInvocations } from '../_shared/llm-cost-reconcile.ts'
import { emitOpsEvent } from '../_shared/ops-events.ts'
import {
  claimNextJob,
  completeJob,
  DEFAULT_LEASE_SECONDS,
  discoverCollectableProjects,
  emitRecipeJobFailed,
  enqueueDailyJobs,
} from '../_shared/recipe-collector-queue.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
}

type Db = ReturnType<typeof getServiceClient>

const clog = log.child('recipe-collector')
/** Up to 3 projects sequentially per 1-min tick (~90 projects inside the 03:35–04:05 window before radar-scan). */
const MAX_PROJECTS_PER_TICK = 3
/** Stop starting another project in the same tick after 45 s so a single heavy project stays isolated. */
const TICK_START_BUDGET_MS = 45_000
/** Before the queue migration, keep master's daily cap so a deploy-before-migrate run still collects. */
const FALLBACK_MAX_PROJECTS = 25
const FALLBACK_START_BUDGET_MS = 60_000
const ORG_START_BUDGET_MS = 90_000
const SCAN_EVERY_HOURS = 20
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

interface ProjectCollectionRow {
  projectId: string
  refresh: string
  scan: string
  phase2?: string
  durationMs: number
  failed: boolean
  error?: string
}

async function collectOneProject(db: Db, projectId: string): Promise<ProjectCollectionRow> {
  const startedAt = Date.now()
  const row: ProjectCollectionRow = { projectId, refresh: 'skipped', scan: 'skipped', durationMs: 0, failed: false }
  const errors: string[] = []
  try {
    const refresh = await refreshRecipeSnapshot(db, projectId, 'cron')
    row.refresh = refresh.ok ? `ok:${refresh.tokenCount}` : `${refresh.state}:${refresh.reason.slice(0, 80)}`
    if (refresh.ok && refresh.tokenCount > 0) {
      // Only a phase `scan` run counts, so PR and other CI pushes never hold the daily scan back.
      const due = await designScanDue(db, projectId, new Date(), SCAN_EVERY_HOURS * 3600_000)
      if (!due.ok) {
        clog.error('design scan cadence read failed', { projectId, err: due.error })
        row.scan = `error:${due.error.slice(0, 80)}`
      } else if (due.due) {
        const run = await runDesignDeviance(db, projectId, 'cron')
        row.scan = run.ok ? `${run.run.status}:${run.run.score ?? 'n/a'}` : `error:${run.error.slice(0, 80)}`
      }
    }
  } catch (err) {
    clog.error('recipe collection failed', { projectId, err: String(err) })
    row.refresh = `threw:${String(err).slice(0, 80)}`
    errors.push(`recipe: ${String(err).slice(0, 180)}`)
  }
  // Phase 2 (ADR 0017): connectors, CI / env / schema / deploy drift, resources.
  try {
    const p2 = await collectProjectPhase2(db, projectId)
    row.phase2 = p2.gates.map((g) => `${g.gate}:${g.status}`).join(',') || 'no connected source'
  } catch (err) {
    clog.error('phase 2 collection failed', { projectId, err: String(err) })
    row.phase2 = `threw:${String(err).slice(0, 80)}`
    errors.push(`phase2: ${String(err).slice(0, 180)}`)
  }
  row.durationMs = Date.now() - startedAt
  if (errors.length) {
    row.failed = true
    row.error = errors.join('; ')
  }
  return row
}

async function runFinalize(db: Db, runDate: string, projectIds: string[], opts: { alertFailedJobs?: boolean } = {}) {
  const t0 = Date.now()
  const lookupIds = projectIds.length ? projectIds : ['00000000-0000-0000-0000-000000000000']
  const { data: orgRows } = await db.from('projects').select('organization_id').in('id', lookupIds)
  const orgIds = [...new Set(((orgRows ?? []) as Array<{ organization_id: string | null }>).map((r) => r.organization_id).filter((x): x is string => Boolean(x)))]
  for (const orgId of orgIds) {
    if (Date.now() - t0 > ORG_START_BUDGET_MS) {
      clog.info('portfolio rollup budget reached; the rest run next time', { orgId })
      break
    }
    try {
      await collectOrgPortfolio(db, orgId)
    } catch (err) {
      clog.error('portfolio rules failed', { orgId, err: String(err) })
    }
  }
  await db.rpc('recipe_observations_prune', { p_days: 90 }).then(() => {}, () => {})
  const repriced = await repriceTransientInvocations(db)
  let reconcile: Array<{ instanceId: string; status: string; reason?: string }> = []
  try {
    if (Date.now() - t0 > ORG_START_BUDGET_MS) {
      clog.info('llm cost reconciliation skipped; finalize budget reached', { runDate })
    } else {
    reconcile = await reconcileLlmCosts(db, {
      alert: (projectId, { provider, day, result }) =>
        emitOpsEvent(db, {
          projectId,
          input: {
            category: 'alerts',
            severity: 'warn',
            kind: 'llm_cost.gap',
            title: `AI cost check: the ledger and ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} differ by more than ${GAP_ALERT_PCT}% on ${day}`,
            facts: [
              { label: 'Billed by provider', value: `$${(result.vendorUsd ?? 0).toFixed(4)}` },
              { label: 'Mushi Mushi ledger', value: `$${(result.ledgerUsd ?? 0).toFixed(4)}` },
              { label: 'Gap', value: result.gapPct == null ? `$${(result.gapUsd ?? 0).toFixed(4)}` : `${result.gapPct.toFixed(2)}%` },
              { label: 'Unpriced calls', value: String(result.ledgerUnpricedCalls) },
            ],
            dedupeKey: `llm-cost-gap:${provider}:${day}`,
            source: 'mushi',
          },
        }),
    })
    }
  } catch (err) {
    clog.error('llm cost reconciliation failed', { err: String(err) })
  }

  // Alert on any project job that exhausted retries (including worker crashes/546s reclaimed as failed).
  // The pre-migration fallback has no queue table, so it skips this read.
  let failedAlerts = 0
  if (opts.alertFailedJobs !== false) {
    const { data: failedJobs } = await db
      .from('recipe_collection_jobs')
      .select('project_id, last_error')
      .eq('run_date', runDate)
      .eq('kind', 'project')
      .eq('status', 'failed')
    for (const fj of (failedJobs ?? []) as Array<{ project_id: string | null; last_error: string | null }>) {
      if (!fj.project_id) continue
      await emitRecipeJobFailed((pid, input) => emitOpsEvent(db, { projectId: pid, input }), fj.project_id, runDate, fj.last_error).catch(() => {})
      failedAlerts++
    }
  }

  // Stale connector snapshot alerting lives solely in ops-sweep.ts (hourly) so there is one emitter.
  return { orgs: orgIds.length, reconcile, repriced, failedAlerts }
}

export async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp
  const db = getServiceClient()

  let only: string | null = null
  let mode: string | null = null
  let trigger: 'cron' | 'http' = 'http'
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({})) as { projectId?: unknown; mode?: unknown; trigger?: unknown }
    if (typeof body.projectId === 'string') {
      if (!UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
      only = body.projectId
    }
    if (typeof body.mode === 'string') mode = body.mode
    if (body.trigger === 'cron') trigger = 'cron'
  }

  // Single-project manual refresh (bypasses the daily queue).
  if (only) {
    const row = await collectOneProject(db, only)
    const { data: pRow } = await db.from('projects').select('organization_id').eq('id', only).maybeSingle()
    const orgId = (pRow as { organization_id?: string | null } | null)?.organization_id
    if (orgId) {
      await collectOrgPortfolio(db, orgId).catch((err) => clog.error('portfolio rules failed', { orgId, err: String(err) }))
    }
    return json({ ok: true, data: { total: 1, collected: 1, results: [row] } })
  }

  // Record a cron_runs row immediately so edge_call_watchdog never starts an overlapping retry.
  const cronRun = await startCronRun(db, 'recipe-collector', trigger)
  const tickStart = Date.now()
  const now = new Date(tickStart)

  try {
    // Legacy `{"trigger":"cron"}` (no mode=tick): idempotently enqueue today's chunked queue first.
    if (mode !== 'tick') {
      const enq = await enqueueDailyJobs(db, now)
      if (!enq.ok && !enq.missingTable) {
        await cronRun.fail(enq.error)
        return json({ ok: false, error: enq.error }, 500)
      }
    }

    const projectResults: ProjectCollectionRow[] = []
    let finalizeSummary: Awaited<ReturnType<typeof runFinalize>> | null = null

    for (let i = 0; i < MAX_PROJECTS_PER_TICK; i++) {
      if (i > 0 && Date.now() - tickStart >= TICK_START_BUDGET_MS) break

      const claimed = await claimNextJob(db as never, new Date(), DEFAULT_LEASE_SECONDS)
      if (!claimed.ok) {
        if (claimed.missingTable && i === 0) {
          const discovered = await discoverCollectableProjects(db)
          if (!discovered.ok) {
            await cronRun.fail(discovered.error)
            return json({ ok: false, error: discovered.error }, 500)
          }
          const results: ProjectCollectionRow[] = []
          const batch = discovered.projectIds.slice(0, FALLBACK_MAX_PROJECTS)
          for (const target of batch) {
            if (results.length > 0 && Date.now() - tickStart >= FALLBACK_START_BUDGET_MS) break
            const row = await collectOneProject(db, target)
            results.push(row)
            clog.info('recipe collection fallback project complete', { projectId: target, durationMs: row.durationMs, failed: row.failed })
          }
          const runDate = now.toISOString().slice(0, 10)
          const finalize = await runFinalize(db, runDate, results.map((r) => r.projectId), { alertFailedJobs: false })
          await cronRun.finish({ rowsAffected: results.length, metadata: { mode: 'fallback_batch', total: discovered.projectIds.length } })
          return json({ ok: true, data: { total: discovered.projectIds.length, collected: results.length, results, finalize } })
        }
        await cronRun.fail(claimed.error)
        return json({ ok: false, error: claimed.error }, 500)
      }

      const job = claimed.job
      if (!job) break

      if (job.kind === 'project' && job.project_id) {
        const row = await collectOneProject(db, job.project_id)
        const outcome = row.failed
          ? await completeJob(db, job, { ok: false, error: row.error ?? 'project collection failed', result: row }, new Date())
          : await completeJob(db, job, { ok: true, result: row }, new Date())
        if (outcome.status === 'failed') {
          await emitRecipeJobFailed((pid, input) => emitOpsEvent(db, { projectId: pid, input }), job.project_id, job.run_date, row.error).catch(() => {})
        }
        projectResults.push(row)
        clog.info('recipe collection chunk complete', { projectId: job.project_id, status: outcome.status, durationMs: row.durationMs })
        continue
      }

      // Finalize chunk: org rollups, pruning, LLM reconciliation, failed-job alerting.
      const { data: dayJobs } = await db
        .from('recipe_collection_jobs')
        .select('project_id')
        .eq('run_date', job.run_date)
        .eq('kind', 'project')
      const projectIds = ((dayJobs ?? []) as Array<{ project_id: string | null }>).map((r) => r.project_id).filter((id): id is string => Boolean(id))
      try {
        finalizeSummary = await runFinalize(db, job.run_date, projectIds)
        await completeJob(db, job, { ok: true, result: finalizeSummary }, new Date())
        clog.info('recipe collection finalize complete', { runDate: job.run_date, orgs: finalizeSummary.orgs, failedAlerts: finalizeSummary.failedAlerts })
      } catch (err) {
        const message = String((err as Error)?.message ?? err).slice(0, 500)
        const outcome = await completeJob(db, job, { ok: false, error: message }, new Date())
        clog.error('recipe collection finalize failed', { runDate: job.run_date, err: message, status: outcome.status })
        if (outcome.status === 'failed') {
          for (const projectId of projectIds) {
            await emitRecipeJobFailed((pid, input) => emitOpsEvent(db, { projectId: pid, input }), projectId, job.run_date, message).catch(() => {})
          }
        }
        finalizeSummary = null
      }
      break
    }

    if (projectResults.length === 0 && !finalizeSummary) {
      await cronRun.finish({ rowsAffected: 0, metadata: { idle: true } })
      return json({ ok: true, data: { idle: true, collected: 0 } })
    }

    const rowsAffected = projectResults.length + (finalizeSummary?.orgs ?? 0)
    await cronRun.finish({ rowsAffected, metadata: { collected: projectResults.length, finalized: Boolean(finalizeSummary) } })
    return json({ ok: true, data: { collected: projectResults.length, results: projectResults, finalize: finalizeSummary } })
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).slice(0, 500)
    clog.error('recipe-collector threw', { err: msg })
    await cronRun.fail(msg)
    return json({ ok: false, error: msg }, 500)
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('recipe-collector', handler))
}
