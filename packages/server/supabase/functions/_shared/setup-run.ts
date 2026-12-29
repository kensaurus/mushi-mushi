/**
 * FILE: packages/server/supabase/functions/_shared/setup-run.ts
 * PURPOSE: Press and undo for a one prompt setup (ADR 0170). The request itself
 *          is an approval (approvals.ts); the caller has already checked that a
 *          signed-in owner or admin pressed and has claimed it.
 *
 * Every setting lives in the app's one project_settings row, so each of the two
 * is one write: all of it is saved, or nothing is.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { SETUP_COLUMNS, setupUpdate, setupValues } from './setup-settings.ts'
import { pressPlan, undoPlan, type SetupRow, type SetupValue } from './setup-core.ts'

type Row = Record<string, unknown>

export async function readSetupRow(db: SupabaseClient, projectId: string): Promise<Row | null> {
  const { data, error } = await db.from('project_settings').select(SETUP_COLUMNS).eq('project_id', projectId).maybeSingle()
  if (error) throw new Error(error.message)
  return (data as Row | null) ?? null
}

async function write(
  db: SupabaseClient,
  projectId: string,
  rows: readonly SetupRow[],
  decide: (rows: readonly SetupRow[], now: Record<string, SetupValue>) => { rows: SetupRow[]; write: Record<string, SetupValue> },
): Promise<SetupRow[]> {
  const row = await readSetupRow(db, projectId)
  const plan = decide(rows, setupValues(row))
  if (Object.keys(plan.write).length > 0) {
    const { error } = await db.from('project_settings').upsert({ project_id: projectId, ...setupUpdate(plan.write, row) }, { onConflict: 'project_id' })
    if (error) throw new Error(error.message)
  }
  return plan.rows
}

export function pressSetup(db: SupabaseClient, projectId: string, rows: readonly SetupRow[], only?: readonly string[]): Promise<SetupRow[]> {
  return write(db, projectId, rows, (r, now) => pressPlan(r, now, only))
}

export function undoSetup(db: SupabaseClient, projectId: string, rows: readonly SetupRow[]): Promise<SetupRow[]> {
  return write(db, projectId, rows, undoPlan)
}
