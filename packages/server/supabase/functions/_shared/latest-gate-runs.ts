/**
 * FILE: packages/server/supabase/functions/_shared/latest-gate-runs.ts
 * PURPOSE: The newest finished run of each gate, apart from the recipe composer
 *          (api/routes/recipe-compose.ts), which passes these names on. Inventory and the full-stack
 *          audit need only this; importing it from the composer uploaded the composer and the design
 *          plane with every function that serves them. Keep the imports here small
 *          (edge-accidental-imports.test.ts).
 */
import { mapWithConcurrency } from './concurrency.ts'
import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

export const DESIGN_GATE = 'design_drift'

/**
 * The phase of a design_drift run that is the app's design state (a server
 * scan or a default-branch CI push from a trusted key): the shown score, the
 * metric and the auto-fix baseline come only from these. Every reader filters
 * on it in SQL (DESIGN_PHASE_PATH), so refresh errors and PR pushes can never
 * push the latest scan out of a fixed read window.
 */
export const DESIGN_SCAN_PHASE = 'scan'
/** PostgREST path of a design_drift run's phase, for `.eq(DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE)`. */
export const DESIGN_PHASE_PATH = 'summary->>phase'

export interface GateRunRow {
  id: string
  gate: string
  status: string
  started_at: string
  completed_at: string | null
  summary: Record<string, unknown> | null
  findings_count: number | null
  commit_sha: string | null
}

/** The columns of a GateRunRow, one definition for every reader. */
export const GATE_RUN_COLUMNS = 'id, gate, status, started_at, completed_at, summary, findings_count, commit_sha'

/**
 * In-flight `gate_runs` lookups. Each gate is its own query (a shared page
 * hid older gates), and callers pass every live gate. An unbounded
 * Promise.all checked out one pool connection per gate — inventory stats
 * did that inside another Promise.all — and Supavisor answered
 * "Timed out acquiring connection from connection pool". Sentry grouped
 * the failure on the gate that lost the race, `store_review`.
 */
export const GATE_RUN_READ_CONCURRENCY = 4

/**
 * The newest finished run of each of `gates`, one query per gate.
 * A shared "newest N runs" page would let busy gates (daily radar runs,
 * per-push CI runs) push an older failing gate out, and that gate would read
 * as never run. The filters are in the query:
 * running / queued runs are skipped, and only a deviance scan counts for
 * design_drift (the same read as loadLatestDesignScans). A failed read
 * throws (P-1). At most GATE_RUN_READ_CONCURRENCY queries are in flight.
 */
export async function loadLatestGateRuns(db: Db, projectId: string, gates: readonly string[]): Promise<GateRunRow[]> {
  const reads = await mapWithConcurrency(gates, GATE_RUN_READ_CONCURRENCY, async (gate) => {
    let q = db
      .from('gate_runs')
      .select(GATE_RUN_COLUMNS)
      .eq('project_id', projectId)
      .eq('gate', gate)
      .not('status', 'in', '(running,queued)')
    if (gate === DESIGN_GATE) q = q.eq(DESIGN_PHASE_PATH, DESIGN_SCAN_PHASE)
    const { data, error } = await q.order('started_at', { ascending: false }).limit(1).maybeSingle()
    if (error) throw new Error(`gate_runs (${gate}): ${error.message}`)
    return (data as GateRunRow | null) ?? null
  })
  return reads.filter((r): r is GateRunRow => r !== null)
}
