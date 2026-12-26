/**
 * FILE: packages/server/supabase/functions/_shared/gate-ids.ts
 * PURPOSE: Every gate the live `gate_runs_gate_check` constraint allows.
 *
 * Readers that need the newest run of each gate read it per gate from this
 * list, so an old run is never pushed out of a shared "newest N runs" page by
 * busier gates. gate-ids-parity.test.ts asserts it equals the constraint the
 * migrations build, so a new gate cannot be added without it.
 */
export const GATE_IDS = [
  'dead_handler',
  'mock_leak',
  'api_contract',
  'crawl',
  'status_claim',
  'spec_drift',
  'orphan_endpoint',
  'unknown_call',
  'schema_drift',
  'code_health',
  'design_drift',
  'ci_drift',
  'deploy_drift',
  'env_drift',
  'radar',
  'portfolio_radar',
  'portfolio_radar_ci',
  'portfolio_radar_vulns',
  'store_review',
] as const

/**
 * The lists of upkeep (ADR 0161): work somebody may do, not problems. Not in GATE_IDS on purpose, and a read
 * of every gate leaves it out, so it raises no count, badge, score or notice
 * (upkeep-gate-stays-apart.test.ts).
 */
export const UPKEEP_GATE = 'upkeep'
/** What upkeep finds in the CI by itself (ADR 0162). Kept apart in the same way. */
export const CI_UPKEEP_GATE = 'ci_upkeep'
