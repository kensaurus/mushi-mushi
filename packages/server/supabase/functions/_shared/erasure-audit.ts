/**
 * FILE: packages/server/supabase/functions/_shared/erasure-audit.ts
 * PURPOSE: The audit row of a data request that completed by itself, when its last waiting trace was
 *          deleted (trace_deletions_result, migration 20261218230000). Read from what is completed, not
 *          from this run, so a row that could not be written is written by the next sweep.
 */
import { logAuditRequired } from './audit-required.ts'
import type { getServiceClient } from './db.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('erasure-audit')
const ACTION = 'compliance.dsar.completed' as const
const PAGE = 100
const LOOK_BACK_DAYS = 30

type Db = ReturnType<typeof getServiceClient>
type Row = { id: string; project_id: string; erased_at: string; fulfilled_at: string }

export async function auditFinishedErasures(db: Db, now: Date): Promise<{ written: number; failed: number }> {
  const out = { written: 0, failed: 0 }
  const since = new Date(now.getTime() - LOOK_BACK_DAYS * 86_400_000).toISOString()
  for (let from = 0; ; from += PAGE) {
    // erased_at is set only on a request that had to wait for a trace.
    const { data, error } = await db.from('data_subject_requests').select('id, project_id, erased_at, fulfilled_at')
      .eq('status', 'completed').not('erased_at', 'is', null).gte('fulfilled_at', since)
      .order('fulfilled_at', { ascending: true }).order('id', { ascending: true }).range(from, from + PAGE - 1)
    if (error) throw new Error(`completed requests: ${error.message}`)
    const rows = (data ?? []) as Row[]
    if (rows.length === 0) return out
    const { data: seen, error: seenErr } = await db.from('audit_logs').select('resource_id').eq('action', ACTION).in('resource_id', rows.map((r) => r.id))
    if (seenErr) throw new Error(`audit rows: ${seenErr.message}`)
    const done = new Set(((seen ?? []) as Array<{ resource_id: string }>).map((s) => s.resource_id))
    for (const r of rows.filter((x) => !done.has(x.id))) {
      try {
        await logAuditRequired(db as never, {
          projectId: r.project_id, actorId: '00000000-0000-0000-0000-000000000000', actorType: 'system', email: 'retention-sweep@mushi-mushi',
          action: ACTION, resourceType: 'data_subject_requests', resourceId: r.id,
          metadata: { erased_at: r.erased_at, completed_at: r.fulfilled_at, traces_waiting: 0 },
        })
        out.written++
      } catch (err) {
        out.failed++
        log.error('erasure_completed_audit_failed', { requestId: r.id, err: errorForLog(err) })
      }
    }
    if (rows.length < PAGE) return out
  }
}
