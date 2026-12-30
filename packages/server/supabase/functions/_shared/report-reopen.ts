/**
 * FILE: report-reopen.ts
 * PURPOSE: A monitor (Sentry, CloudWatch) saw a closed bug again and reopens its report. Only over
 *          the status the report was read with, so a person or a second alert at the same moment
 *          counts once and is told once (BL-431, BL-435). The caller that gets the report back runs
 *          the steps of a status change (report-transition.ts); the one that gets null does not.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { CLOSING_STATUSES } from './report-close-runs.ts'

export interface ReopenableReport {
  reportId: string
  status: string
  regressionCount: number
}

const MAX_ROUNDS = 5

/**
 * Reopen a closed report with the fields a person's reopening sets. Answers the report as it was
 * before, or null when it is open already: whoever was faster has told everybody.
 */
export async function claimReopening<T extends ReopenableReport>(
  db: SupabaseClient,
  report: T,
  opts: {
    /** Starts the error text ("Sentry ingest"). */
    source: string
    reread: () => Promise<T | null>
    /** False: this closed report stays closed. */
    mayReopen?: (report: T) => boolean
    /** More columns to write, from the row as it was read last. */
    alsoWrite?: (report: T) => Record<string, unknown>
  },
): Promise<T | null> {
  let before: T | null = report
  for (let round = 1; before && CLOSING_STATUSES.has(before.status) && (opts.mayReopen?.(before) ?? true); round++) {
    if (round > MAX_ROUNDS) throw new Error(`${opts.source} reopen failed: the report was changed by others at the same moment`)
    const at = new Date().toISOString()
    const { data, error } = await db
      .from('reports')
      .update({
        ...opts.alsoWrite?.(before),
        status: 'reopened',
        reopened_at: at,
        regressed_at: at,
        regression_count: before.regressionCount + 1,
        fixed_at: null,
        closed_reason: null,
      })
      .eq('id', before.reportId)
      .eq('status', before.status)
      .select('id')
    if (error) throw new Error(`${opts.source} reopen failed: ${error.message}`)
    if (data?.length) return before
    // Still closed, for example confirmed by its reporter meanwhile: the bug is back all the same.
    before = await opts.reread()
  }
  return null
}
