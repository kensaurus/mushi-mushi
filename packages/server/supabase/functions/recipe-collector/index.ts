// ============================================================
// recipe-collector — daily cron that keeps each project's design plane
// current (Plan 019 Phase 1b; manifest and tokens only, Phase 2 widens it).
//
// Trigger: pg_cron daily at 03:35 UTC (migration 20261002130110), and
//          POST {"projectId": "<uuid>"} from an internal caller.
// Auth:    requireServiceRoleAuth (internal only).
//
// First both app stores of every connected app (store-snapshots.ts): the project
// loop below reaches only some apps a day, and a review state must not be days old.
//
// For each project with a primary GitHub repo (at most MAX_PROJECTS a run,
// least-recently refreshed first, and no new project after START_BUDGET_MS):
//   1. refreshRecipeSnapshot: read mushi.recipe.json + DTCG token files at the
//      default-branch head into app_recipe_snapshots.
//   2. When the snapshot has tokens and the last design_drift scan (phase
//      `scan` only: CI pushes never count, see designScanDue) is older
//      than SCAN_EVERY_HOURS, runDesignDeviance writes a gate run, findings
//      and the design.deviance_score metric.
// A project whose step fails gets an errored design_drift run (never skipped
// silently); one failing project never stops the others.
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { designScanDue, refreshRecipeSnapshot, runDesignDeviance } from '../_shared/design-plane.ts'
import { collectOrgPortfolio, collectProjectPhase2 } from '../_shared/recipe-phase2.ts'
import { GAP_ALERT_PCT, reconcileLlmCosts, repriceTransientInvocations } from '../_shared/llm-cost-reconcile.ts'
import { emitOpsEvent } from '../_shared/ops-events.ts'
import { readStores } from '../_shared/store-snapshots.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
}

const clog = log.child('recipe-collector')
const MAX_PROJECTS = 25
/** Stop starting new projects after this, so one run stays inside the function's wall clock. */
const START_BUDGET_MS = 60_000
/** Stop starting new organization rollups after this (from the same start), for the same reason. */
const ORG_START_BUDGET_MS = 90_000
const SCAN_EVERY_HOURS = 20
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp
  const db = getServiceClient()

  let only: string | null = null
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({})) as { projectId?: unknown }
    if (typeof body.projectId === 'string') {
      if (!UUID_RE.test(body.projectId)) return json({ ok: false, error: 'projectId must be a uuid' }, 400)
      only = body.projectId
    }
  }

  let query = db.from('project_repos').select('project_id').eq('is_primary', true)
  if (only) query = query.eq('project_id', only)
  const { data: repos, error } = await query
  if (error) {
    clog.error('failed to list projects with a repo', { err: errorForLog(error) })
    return json({ ok: false, error: error.message }, 500)
  }
  // Projects with a repo, plus projects only reachable through a bound connector
  // (App Store Connect, Play, AI spend, RevenueCat) — those need Phase 2 too.
  const extra: string[] = []
  if (!only) {
    const [{ data: binds }, { data: owned }] = await Promise.all([
      db.from('connector_bindings').select('project_id').limit(1000),
      db.from('connector_instances').select('project_id').not('project_id', 'is', null).limit(1000),
    ])
    for (const r of [...(binds ?? []), ...(owned ?? [])] as Array<{ project_id: string | null }>) if (r.project_id) extra.push(r.project_id)
  }
  const ids = [...new Set([...(repos ?? []).map((r: { project_id: string }) => r.project_id), ...extra])]

  // Least-recently refreshed first, so a large fleet rotates through the cap.
  const { data: snaps } = await db
    .from('app_recipe_snapshots')
    .select('project_id, captured_at')
    .eq('is_current', true)
    .in('project_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
  const last = new Map((snaps ?? []).map((s: { project_id: string; captured_at: string }) => [s.project_id, Date.parse(s.captured_at)]))
  const batch = ids.sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0)).slice(0, MAX_PROJECTS)

  // The store pass counts in the budgets below: the platform answers 504 after 150 s.
  const t0 = Date.now()
  const stores = only ? null : await readStores(db)
  const results: Array<{ projectId: string; refresh: string; scan: string; phase2?: string }> = []
  for (const projectId of batch) {
    if (Date.now() - t0 > START_BUDGET_MS) {
      clog.info('recipe collection budget reached; the rest rotate to the next run', { done: results.length, left: batch.length - results.length })
      break
    }
    const row = { projectId, refresh: 'skipped', scan: 'skipped' }
    try {
      const refresh = await refreshRecipeSnapshot(db, projectId, 'cron')
      row.refresh = refresh.ok ? `ok:${refresh.tokenCount}` : `${refresh.state}:${refresh.reason.slice(0, 80)}`
      if (refresh.ok && refresh.tokenCount > 0) {
        // Only a phase `scan` run counts, so PR and other CI pushes never hold the daily scan back.
        const due = await designScanDue(db, projectId, new Date(), SCAN_EVERY_HOURS * 3600_000)
        if (!due.ok) {
          clog.error('design scan cadence read failed', { projectId, err: errorForLog(due.error) })
          row.scan = `error:${due.error.slice(0, 80)}`
        } else if (due.due) {
          const run = await runDesignDeviance(db, projectId, 'cron')
          row.scan = run.ok ? `${run.run.status}:${run.run.score ?? 'n/a'}` : `error:${run.error.slice(0, 80)}`
        }
      }
    } catch (err) {
      clog.error('recipe collection failed', { projectId, err: errorForLog(err) })
      row.refresh = `threw:${String(err).slice(0, 80)}`
    }
    // Phase 2 (ADR 0017): connectors, CI / env / schema / deploy drift, resources.
    try {
      const p2 = await collectProjectPhase2(db, projectId)
      ;(row as { phase2?: string }).phase2 = p2.gates.map((g) => `${g.gate}:${g.status}`).join(',') || 'no connected source'
    } catch (err) {
      clog.error('phase 2 collection failed', { projectId, err: errorForLog(err) })
      ;(row as { phase2?: string }).phase2 = `threw:${String(err).slice(0, 80)}`
    }
    results.push(row)
  }
  // Cross-project rules once per organization touched by this run (Plan 019 P2).
  const { data: orgRows } = await db.from('projects').select('organization_id').in('id', batch.length ? batch : ['00000000-0000-0000-0000-000000000000'])
  for (const orgId of [...new Set(((orgRows ?? []) as Array<{ organization_id: string | null }>).map((r) => r.organization_id).filter((x): x is string => Boolean(x)))]) {
    if (Date.now() - t0 > ORG_START_BUDGET_MS) {
      clog.info('portfolio rollup budget reached; the rest run next time', { orgId })
      break
    }
    try {
      await collectOrgPortfolio(db, orgId)
    } catch (err) {
      clog.error('portfolio rules failed', { orgId, err: errorForLog(err) })
    }
  }
  await db.rpc('recipe_observations_prune', { p_days: 90 }).then(() => {}, () => {})
  // Last step, once the llm_usage snapshots above are fresh: reconcile
  // yesterday's priced ledger against what OpenAI / Anthropic billed
  // (_shared/llm-cost-reconcile.ts). Skipped on a single-project POST.
  let reconcile: Array<{ instanceId: string; status: string; reason?: string }> = []
  let repriced: { checked: number; priced: number } | null = null
  if (!only) {
    // Calls priced while the price book was unreachable get their price now.
    repriced = await repriceTransientInvocations(db)
    try {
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
    } catch (err) {
      clog.error('llm cost reconciliation failed', { err: errorForLog(err) })
    }
  }
  clog.info('recipe collection complete', { total: ids.length, collected: batch.length, stores })
  return json({ ok: true, data: { total: ids.length, collected: batch.length, stores, results, reconcile, repriced } })
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('recipe-collector', handler))
}
