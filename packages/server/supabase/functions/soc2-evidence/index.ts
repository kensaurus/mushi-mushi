import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { startCronRun } from '../_shared/telemetry.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { SOC2_CONTROL, SOC2_CONTROL_NAME } from '../_shared/soc2-controls.ts'
import { readRows } from '../_shared/paged-read.ts'

declare const Deno: { serve(handler: (req: Request) => Response | Promise<Response>): void }

/**
 * SOC 2 Type 1 evidence collector.
 *
 * Runs nightly via pg_cron (or on-demand from the admin Compliance page) and
 * snapshots the current state of every monitored control into the
 * `soc2_evidence` table. The admin Compliance page reads from this table to
 * produce the auditor-ready evidence pack.
 *
 * Controls written (ids in _shared/soc2-controls.ts):
 *
 *   CC6.1        Logical access     — every public table has RLS on (fail if
 *                                     not). RLS on with no policy passes when
 *                                     anon/authenticated hold no table
 *                                     privilege on it (server-only; TRUNCATE,
 *                                     REFERENCES, TRIGGER and MAINTAIN count)
 *                                     and warns
 *                                     when a client role still holds one.
 *   C1.2         Disposal           — the project has an explicit retention policy
 *   CC7.2        Monitoring         — recent audit_log volume
 *   P5.1         Data subject requests — pending requests older than 30 days
 *                                     (access P5.1, erasure P4.3)
 *   INTEGRATIONS Your integrations  — 7-day success ratio of the health probes
 *                                     Mushi runs against the customer's own
 *                                     integrations. Not a Mushi availability
 *                                     control, so it carries no A1 id.
 *
 * Until 2026-12-02 these were labelled CC6.7, CC8.1 and A1.2 (wrong criteria).
 * Writes one row per (project, control). The result is intentionally
 * idempotent within a run — the unique key is (project_id, control, generated_at).
 */
const soc2Log = log.child('soc2-evidence')

interface ControlResult {
  control: string
  control_label: string
  status: 'pass' | 'warn' | 'fail'
  payload: Record<string, unknown>
}

const handler = withSentry('soc2-evidence', async (req: Request) => {
  // SEC-1 (Wave S1 / D-14): unified internal auth.
  const unauthorized = requireServiceRoleAuth(req)
  if (unauthorized) return unauthorized

  const db = getServiceClient()
  const body = await req.json().catch(() => ({}))
  const trigger = (body.trigger ?? 'cron') as 'cron' | 'manual' | 'http'
  const cronRun = await startCronRun(db, 'soc2-evidence', trigger)

  try {
    const { data: projects, error } = await db.from('projects').select('id, name')
    if (error) throw error

    const inserted: Array<{ project_id: string; control: string; status: string }> = []

    for (const project of projects ?? []) {
      const controls = await collectControlsForProject(db, project.id)
      for (const result of controls) {
        const { error: insertError } = await db.from('soc2_evidence').insert({
          project_id: project.id,
          control: result.control,
          control_label: result.control_label,
          status: result.status,
          payload: result.payload,
          generated_by: trigger === 'manual' ? 'soc2-evidence-manual' : 'soc2-evidence-cron',
        })
        if (insertError) {
          soc2Log.warn('Failed to insert evidence row', {
            project_id: project.id,
            control: result.control,
            error: errorForLog(insertError),
          })
          continue
        }
        inserted.push({
          project_id: project.id,
          control: result.control,
          status: result.status,
        })
      }
    }

    await cronRun.finish({
      rowsAffected: inserted.length,
      metadata: { project_count: projects?.length ?? 0 },
    })

    return new Response(JSON.stringify({ ok: true, inserted: inserted.length }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    soc2Log.error('SOC 2 evidence run failed', { error: errorForLog(err) })
    await cronRun.fail((err as Error).message)
    return new Response(JSON.stringify({ ok: false, error: (err as Error).message }), {
      status: 500,
    })
  }
})

// Guarded so vitest can import the collector without a Deno runtime.
if (typeof Deno !== 'undefined') Deno.serve(handler)

interface RlsCoverageRow {
  table_name: string
  rls_enabled: boolean
  /** Absent when only the older snapshot function is deployed. */
  policy_count?: number
  /** 'role:PRIVILEGE' entries anon/authenticated hold; absent on the older snapshot. */
  client_privileges?: string[]
}

const SERVER_ONLY_REASON = 'server-only: no client access'

/**
 * RLS coverage with policy counts. Falls back to the older snapshot (RLS flag
 * only) while the migration that adds the policy-aware function is not yet
 * applied, and says so in the payload instead of reading as a pass.
 */
async function rlsCoverage(db: ReturnType<typeof getServiceClient>): Promise<{ rows: RlsCoverageRow[]; policiesMeasured: boolean }> {
  const withPolicies = await db.rpc('mushi_rls_policy_coverage_snapshot')
  if (!withPolicies.error) return { rows: (withPolicies.data ?? []) as RlsCoverageRow[], policiesMeasured: true }
  const flagOnly = await db.rpc('mushi_rls_coverage_snapshot')
  return { rows: (flagOnly.data ?? []) as RlsCoverageRow[], policiesMeasured: false }
}

export async function collectControlsForProject(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<ControlResult[]> {
  const results: ControlResult[] = []

  // CC6.1 — RLS coverage, decided from the catalogue, not a hand-kept list.
  // A public table without RLS is a hard fail. RLS on with no policy is
  // server-only by design when anon/authenticated hold no privilege on it
  // (pass). If a client role still holds a privilege there, the grant was
  // meant to be opened by a policy or revoked, so it is a warn.
  const { rows: rlsRows, policiesMeasured } = await rlsCoverage(db)
  const tablesWithoutRls = rlsRows.filter((r) => r.rls_enabled === false).map((r) => r.table_name)
  const noPolicy = policiesMeasured
    ? rlsRows.filter((r) => r.rls_enabled === true && (r.policy_count ?? 0) === 0)
    : []
  // A row without client_privileges means client access was not measured;
  // that never reads as server-only.
  const serverOnly = noPolicy.filter((r) => Array.isArray(r.client_privileges) && r.client_privileges.length === 0)
  const clientGrantNoPolicy = noPolicy.filter((r) => !(Array.isArray(r.client_privileges) && r.client_privileges.length === 0))
  results.push({
    control: SOC2_CONTROL.access,
    control_label: SOC2_CONTROL_NAME.access,
    status: tablesWithoutRls.length > 0 ? 'fail' : clientGrantNoPolicy.length > 0 || !policiesMeasured ? 'warn' : 'pass',
    payload: {
      tables_checked: rlsRows.length,
      tables_without_rls: tablesWithoutRls,
      tables_server_only: serverOnly.map((r) => ({ table: r.table_name, reason: SERVER_ONLY_REASON })),
      tables_client_grant_without_policy: clientGrantNoPolicy.map((r) => ({
        table: r.table_name,
        client_privileges: r.client_privileges ?? null,
      })),
      policies_measured: policiesMeasured,
      ...(clientGrantNoPolicy.length > 0
        ? { note: 'RLS is on and no policy exists, but a client role still holds a table privilege. Add a policy or revoke the grant.' }
        : {}),
    },
  })

  // C1.2 — disposal of confidential information: the project has an explicit
  // retention policy row (the daily retention sweep applies it).
  const { data: retentionRow } = await db
    .from('project_retention_policies')
    .select('reports_retention_days, audit_retention_days, legal_hold')
    .eq('project_id', projectId)
    .maybeSingle()
  results.push({
    control: SOC2_CONTROL.disposal,
    control_label: SOC2_CONTROL_NAME.disposal,
    status: retentionRow ? 'pass' : 'warn',
    payload: retentionRow
      ? { ...retentionRow, default_used: false }
      : { default_used: true, reports_retention_days: 365, audit_retention_days: 730 },
  })

  // CC7.2 — operational visibility. Healthy projects should produce at least
  // one audit log row per day; absence of any in 7 days is a warn signal.
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const { count: auditCount } = await db
    .from('audit_logs')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .gte('created_at', since)
  results.push({
    control: SOC2_CONTROL.monitoring,
    control_label: SOC2_CONTROL_NAME.monitoring,
    status: (auditCount ?? 0) > 0 ? 'pass' : 'warn',
    payload: { audit_log_rows_7d: auditCount ?? 0 },
  })

  // P5.1 / P4.3 — data subject requests (access, erasure). Pending requests
  // older than 30 days are a hard fail (GDPR Article 12).
  const dsarSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const { data: stalDsars } = await db
    .from('data_subject_requests')
    .select('id, created_at, status, request_type')
    .eq('project_id', projectId)
    .eq('status', 'pending')
    .lt('created_at', dsarSince)
  results.push({
    control: SOC2_CONTROL.dataSubjectRequests,
    control_label: SOC2_CONTROL_NAME.dataSubjectRequests,
    status: (stalDsars ?? []).length === 0 ? 'pass' : 'fail',
    payload: { overdue_dsars: (stalDsars ?? []).length, ids: (stalDsars ?? []).map((d) => d.id) },
  })

  // INTEGRATIONS — the 7-day success ratio of the probes Mushi runs against
  // this project's own integrations (integration_health_history). It is
  // evidence about the customer's integrations, not Mushi's availability, so
  // it carries no A1 id (it was mislabelled A1.2 until 2026-12-02). >=99% is
  // a pass, <90% a fail; no probe data is a warn so silence never reads green.
  const probeSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  // Uptime ratio uses count-only queries (head: true) so it stays accurate
  // regardless of how many probe ticks the project has accumulated. With a
  // 5-minute probe interval × N integration kinds, a single 2000-row
  // SELECT was silently capping at <7 days for moderately wired projects,
  // which inflated apparent uptime — the audit-evidence tier of all
  // surfaces is the worst place to be undercounting failures.
  const [{ count: totalRaw }, { count: okRaw }] = await Promise.all([
    db
      .from('integration_health_history')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .gte('checked_at', probeSince),
    db
      .from('integration_health_history')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .gte('checked_at', probeSince)
      .eq('status', 'ok'),
  ])
  const total = totalRaw ?? 0
  const okCount = okRaw ?? 0
  const uptime = total > 0 ? okCount / total : null

  // Latency p95 + per-kind breakdown only needs a representative sample,
  // not the full 7d population — 5000 samples is plenty for a stable p95
  // estimate even at 5-min ticking × 5 kinds (~10k events/wk). We pull
  // them sorted-by-most-recent so the percentile reflects current
  // performance rather than week-old regressions hidden behind newer
  // recoveries.
  const SAMPLE_CAP = 5000
  const { data: probeSample } = await readRows('integration_health_history', (count) => db
    .from('integration_health_history')
    .select('latency_ms, kind', { count })
    .eq('project_id', projectId)
    .gte('checked_at', probeSince)
    .order('checked_at', { ascending: false }), { atMost: SAMPLE_CAP })
  const latencies = (probeSample ?? [])
    .map((r: { latency_ms: number | null }) => r.latency_ms)
    .filter((v: number | null): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a: number, b: number) => a - b)
  // Nearest-rank p95: index = ceil(0.95 * n) - 1, clamped to [0, n-1].
  // The previous `Math.floor(n * 0.95)` selected the max element when
  // `n * 0.95` was an integer (e.g. n=20 → idx 19 = p100), so reported
  // p95 was effectively p100 for many small samples.
  const p95 = latencies.length > 0
    ? latencies[Math.min(Math.max(0, Math.ceil(0.95 * latencies.length) - 1), latencies.length - 1)] ?? null
    : null
  // Group probe counts by integration kind so the auditor sees coverage
  // breadth, not just a single number. e.g. `{sentry: 168, supabase: 168}`.
  // This is sample-bounded (mirrors the latency sample); for total
  // coverage the auditor consults `probe_count_7d`.
  const byKind: Record<string, number> = {}
  for (const r of probeSample ?? []) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1
  let availabilityStatus: 'pass' | 'warn' | 'fail'
  if (total === 0) availabilityStatus = 'warn'
  else if (uptime !== null && uptime >= 0.99) availabilityStatus = 'pass'
  else if (uptime !== null && uptime < 0.9) availabilityStatus = 'fail'
  else availabilityStatus = 'warn'
  results.push({
    control: SOC2_CONTROL.integrationProbes,
    control_label: SOC2_CONTROL_NAME.integrationProbes,
    status: availabilityStatus,
    payload: {
      uptime_ratio: uptime,
      uptime_pct: uptime !== null ? Math.round(uptime * 10000) / 100 : null,
      probe_count_7d: total,
      ok_count_7d: okCount,
      p95_latency_ms: p95,
      probes_by_kind: byKind,
      window_days: 7,
      threshold_pass: 0.99,
      threshold_fail: 0.9,
      ...(total === 0
        ? { note: 'No probe ticks in the last 7 days — connect an integration to start collecting evidence.' }
        : {}),
    },
  })

  return results
}
