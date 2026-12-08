/**
 * FILE: packages/server/supabase/functions/_shared/report-insert.ts
 * PURPOSE: Insert a report row without losing the report to a column that is
 *          not on the database yet.
 *
 * Functions deploy on merge; migrations are applied by hand (AGENTS.md,
 * docs/DEPLOYMENT.md). `reports.reporter_feeling` (ADR 0131, migration
 * 20261213300000) is optional evidence, so if the column is missing the row
 * is inserted again without it instead of the report being refused.
 */

/** PostgREST (schema cache) and Postgres codes for "no such column". */
const MISSING_COLUMN = new Set(['PGRST204', '42703'])

type InsertResult = { error: { code?: string; message?: string } | null }
type ReportsInsertClient = { from(table: string): { insert(row: Record<string, unknown>): PromiseLike<InsertResult> } }

export async function insertReportRow(
  db: ReportsInsertClient,
  row: Record<string, unknown>,
): Promise<InsertResult & { droppedFeeling: boolean }> {
  const first = await db.from('reports').insert(row)
  const code = first.error?.code
  if (!first.error || !code || !MISSING_COLUMN.has(code) || !('reporter_feeling' in row)) {
    return { error: first.error, droppedFeeling: false }
  }
  const { reporter_feeling: _dropped, ...rest } = row
  const second = await db.from('reports').insert(rest)
  return { error: second.error, droppedFeeling: true }
}
