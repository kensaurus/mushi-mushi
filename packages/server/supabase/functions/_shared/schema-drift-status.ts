/**
 * FILE: packages/server/supabase/functions/_shared/schema-drift-status.ts
 * PURPOSE: The status of a daily schema-drift run, by the rule every other gate uses
 *          (inventory-gates, the full-stack audit): `fail` only when a finding is an error
 *          (a removed table), `warn` for warnings and notes, `error` when findings could not
 *          be saved. The scanner wrote `fail` for any finding, so 7 changed tables and 4 new
 *          ones (warnings and notes) read "Full-stack audit ✕ failed" on Checks while the
 *          audit page said "7 warnings · 4 notes" (walk r9 NEW 1, 2026-12-11).
 */

export type SchemaDriftRunStatus = 'fail' | 'warn' | 'error'

export function schemaDriftRunStatus(run: { insertErrors: number; errorFindings: number }): SchemaDriftRunStatus {
  if (run.insertErrors > 0) return 'error'
  return run.errorFindings > 0 ? 'fail' : 'warn'
}
