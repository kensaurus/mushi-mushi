/**
 * FILE: packages/server/supabase/functions/_shared/report-bulk-undo.ts
 * PURPOSE: What "Undo" after a bulk report change cannot take back, in plain
 *          lines. Undo restores the fields it changed (status, severity,
 *          category, close reason). The side effects of a status change
 *          (report-transition.ts, report-close-runs.ts) already left Mushi:
 *          a reporter was told, a linked issue was resolved, a running fix
 *          was stopped. The bulk answer, the stored mutation and the undo
 *          answer all carry these lines, so the console never promises a
 *          full undo it cannot give.
 */

import { silentClosedReason } from './report-close-reasons.ts'
import { sentryCloseAction } from './sentry-resolve-back.ts'

/** Statuses whose change sends the reporter a notice (report-status-notify.ts). */
const REPORTER_TOLD = new Set(['fixing', 'fixed', 'verified', 'reopened', 'dismissed'])

export interface BulkSideEffects {
  /** The stored status the rows moved to; null when the status did not change. */
  newStatus: string | null
  closedReason: string | null
  /** Rows whose status actually changed. */
  changed: number
  /** Of those, rows with a reporter who can be told. */
  withReporter: number
  /** Worker runs and cloud fixes stopped because the reports were closed. */
  stoppedRuns: number
  cloudStopped: number
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** The lines undo cannot reverse for one bulk change; empty when undo puts everything back. */
export function undoCannotReverse(e: BulkSideEffects): string[] {
  const out: string[] = []
  if (!e.newStatus || e.changed === 0) return out
  const quiet = e.newStatus === 'dismissed' && silentClosedReason(e.closedReason)
  if (REPORTER_TOLD.has(e.newStatus) && e.withReporter > 0 && !quiet) {
    out.push(`The reporters of ${n(e.withReporter, 'report were', 'reports were')} told about the new status. Undo does not unsend it.`)
  }
  if (e.newStatus === 'fixed') {
    out.push('Linked GitHub, Linear, Jira and Sentry issues were marked resolved. Reopen them there if needed.')
  }
  if (e.newStatus === 'dismissed' && sentryCloseAction(e.closedReason) === 'archive') {
    out.push('Linked Sentry issues were archived. Unarchive them in Sentry if needed.')
  }
  const stopped = e.stoppedRuns + e.cloudStopped
  if (stopped > 0) out.push(`${n(stopped, 'running fix was', 'running fixes were')} stopped. Undo does not start ${stopped === 1 ? 'it' : 'them'} again.`)
  out.push('Connected plugins and webhooks got a status-changed event.')
  return out
}

/** The stored mutation's lines (payload.not_undone), when present and well formed. */
export function storedNotUndone(payload: unknown): string[] {
  const raw = payload && typeof payload === 'object' ? (payload as { not_undone?: unknown }).not_undone : undefined
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, 10) : []
}
