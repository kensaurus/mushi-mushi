/**
 * FILE: packages/server/supabase/functions/_shared/trace-deletions.ts
 * PURPOSE: The last step of a deletion: the Langfuse traces of model calls about a report or a person
 *          whose rows are already gone. The ids were queued in the same transaction that deleted the
 *          rows (migration 20261218230000), so a refused or slow Langfuse loses nothing: the ids stay
 *          in trace_deletions and retention-sweep tries them again every day. Until then the answer
 *          says how many still wait; an erasure with waiting traces is never called complete.
 */
import type { getServiceClient } from './db.ts'
import { deleteLangfuseTraces, LANGFUSE_DELETE_BATCH, type LangfuseDeleteResult } from './langfuse-delete.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('trace-deletions')

type Db = ReturnType<typeof getServiceClient>
export type DeleteTraces = (traceIds: readonly string[]) => Promise<LangfuseDeleteResult>

export interface TraceOutcome {
  submitted: number
  /** Queued ids Langfuse has not accepted yet. */
  pending: number
  status: LangfuseDeleteResult['status'] | 'pending'
}

/** "1 AI trace is still waiting to be deleted". */
export const tracesWaitingText = (n: number): string => `${n} AI ${n === 1 ? 'trace is' : 'traces are'} still waiting to be deleted`

/** False when the list cannot be reached: then nothing may be deleted, its trace ids would be lost. */
export async function traceQueueReady(db: Db): Promise<boolean> {
  const { error } = await db.rpc('trace_deletions_due', { p_limit: 0 })
  if (error) log.error('trace_queue_unreachable', { err: errorForLog(error) })
  return !error
}

/** Never throws: what was not accepted stays queued and is counted as pending. */
export async function deleteQueuedTraces(db: Db, traceIds: readonly string[], deleteTraces: DeleteTraces = deleteLangfuseTraces): Promise<TraceOutcome> {
  let submitted = 0
  let status: TraceOutcome['status'] = 'nothing_to_delete'
  for (let i = 0; i < traceIds.length; i += LANGFUSE_DELETE_BATCH) {
    const batch = traceIds.slice(i, i + LANGFUSE_DELETE_BATCH)
    try {
      const done = await deleteTraces(batch)
      const { error } = await db.rpc('trace_deletions_result', { p_trace_ids: batch })
      if (error) throw new Error(`list not updated: ${error.message}`)
      submitted += done.submitted
      status = done.status
    } catch (err) {
      const detail = String(err).slice(0, 200)
      const pending = traceIds.length - i
      log.error('trace_delete_failed', { pending, err: detail })
      await Promise.resolve(db.rpc('trace_deletions_result', { p_trace_ids: batch, p_error: detail })).catch(() => {})
      return { submitted, pending, status: 'pending' }
    }
  }
  return { submitted, pending: 0, status }
}

/** retention-sweep: up to 10,000 waiting ids a day, oldest attempt first. */
export async function sweepTraceDeletions(db: Db, deleteTraces?: DeleteTraces): Promise<{ deleted: number; failed: number }> {
  let deleted = 0
  for (let run = 0; run < 10; run++) {
    const { data, error } = await db.rpc('trace_deletions_due', { p_limit: LANGFUSE_DELETE_BATCH })
    if (error) throw new Error(`trace deletions due: ${error.message}`)
    const ids = (data ?? []) as string[]
    if (ids.length === 0) break
    const out = await deleteQueuedTraces(db, ids, deleteTraces)
    if (out.pending > 0) return { deleted, failed: out.pending }
    deleted += ids.length
  }
  return { deleted, failed: 0 }
}

/** Waiting traces by data request id. Throws when they cannot be counted. */
export async function tracesPending(db: Db, requestIds: string[]): Promise<Map<string, number>> {
  if (requestIds.length === 0) return new Map()
  const { data, error } = await db.rpc('trace_deletions_pending', { p_request_ids: requestIds })
  if (error) throw new Error(`trace deletions pending: ${error.message}`)
  return new Map(((data ?? []) as Array<{ request_id: string; pending: number }>).map((r) => [r.request_id, Number(r.pending)]))
}
