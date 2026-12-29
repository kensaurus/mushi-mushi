/**
 * FILE: report-bulk-write.ts
 * PURPOSE: The bulk status change writes only over the status it read, as the report's own page does
 *          (BL-304, BL-432). Of two closes at the same moment one finds the status changed, and gets
 *          no messages, no points and no undo for that report.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { decidedByAnother } from './report-transition.ts'

/** How often a row that somebody else only moved on (it was sorted meanwhile) is tried again. */
const MAX_ROUNDS = 5

interface BulkStatusWrite<R> {
  /** The rows this call changed, each as it was right before. */
  written: Map<string, R>
  /** Somebody else closed it, or set the same status, first: the status it has now. */
  faster: Map<string, string>
  /** Not changed, with the reason. */
  failed: Array<{ id: string; reason: string }>
  /** The database refused before anything was written. */
  error: { message: string; code?: string } | null
}

/** Set `updates` (its `status` included) on `rows` of one app. `columns` is what the rows were read with. */
export async function writeOverStatusRead<R extends { id: string; status: string }>(
  db: SupabaseClient,
  input: { projectId: string; updates: Record<string, unknown> & { status: string }; rows: R[]; columns: string },
): Promise<BulkStatusWrite<R>> {
  const { projectId, updates, columns } = input
  const out: BulkStatusWrite<R> = { written: new Map(), faster: new Map(), failed: [], error: null }
  const refuse = (rows: Array<{ id: string }>, reason: string) => out.failed.push(...rows.map(({ id }) => ({ id, reason })))

  let open = input.rows
  for (let round = 1; open.length > 0; round++) {
    const lost: string[] = []
    for (const status of new Set(open.map((r) => r.status))) {
      const group = open.filter((r) => r.status === status)
      const { data, error } = await db
        .from('reports')
        .update(updates)
        .in('id', group.map((r) => r.id))
        .eq('project_id', projectId)
        .eq('status', status)
        .select('id')
      if (error) {
        // What is written already keeps its messages and its undo, so the answer is not an error then.
        out.error ??= error
        refuse(group, 'Not changed: the database gave an error. Try again.')
        continue
      }
      const done = new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id))
      for (const row of group) {
        if (done.has(row.id)) out.written.set(row.id, row)
        else lost.push(row.id)
      }
    }
    if (lost.length === 0) break

    const { data, error } = await db.from('reports').select(columns).in('id', lost).eq('project_id', projectId)
    if (error) {
      out.error ??= error
      refuse(lost.map((id) => ({ id })), 'Not changed: the database gave an error. Try again.')
      break
    }
    const now = new Map<string, R>(((data ?? []) as unknown as R[]).map((r) => [r.id, { ...r }]))
    refuse(lost.filter((id) => !now.has(id)).map((id) => ({ id })), 'Not found, or not in your apps.')
    open = []
    for (const row of now.values()) {
      if (decidedByAnother(row.status, updates.status)) out.faster.set(row.id, row.status)
      else open.push(row)
    }
    if (round === MAX_ROUNDS) {
      refuse(open, 'Not changed: others changed it at the same moment. Try again.')
      break
    }
  }
  if (out.written.size > 0) out.error = null
  return out
}
