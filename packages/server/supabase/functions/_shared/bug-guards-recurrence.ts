/**
 * FILE: packages/server/supabase/functions/_shared/bug-guards-recurrence.ts
 * PURPOSE: ADR 0129 §4, the deterministic recurrence of a fixed bug (Sentry, CloudWatch): its guards
 *          turn lax_suspect and, past the 72 h watch, its shipped fix gets a `recurred_after_watch` row.
 *          Kept apart from bug-guards-db.ts so the ingest paths (and the api function, which loads
 *          sentry-ingest) load only this (api upload budget).
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { BUG_GUARD_FLAGS } from './bug-guards-ship.ts'
import { REGRESSION_WATCH_MS } from './fix-verify.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { releaseFlagOn } from './rollout.ts'

const log = rootLog.child('bug-guards')

function isMissingRelation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === '42703'
}

/**
 * A report closed as fixed came back by a deterministic signal (Sentry, CloudWatch, a matching
 * error fingerprint). Its live guards turn lax_suspect: the bug returned while the test still
 * existed. Past the 72 h watch, its newest shipped fix gets one `recurred_after_watch` row
 * (inside the watch, fix-verifier's report_reopened signal already covers it). Never throws.
 */
export async function recordRecurrence(
  db: SupabaseClient,
  input: { projectId: string; reportId: string; signal: string; now?: Date },
): Promise<{ laxGuards: number; regression: boolean }> {
  const out = { laxGuards: 0, regression: false }
  try {
    if (!(await releaseFlagOn(db, input.projectId, BUG_GUARD_FLAGS.recurrence))) return out
    const now = input.now ?? new Date()
    const iso = now.toISOString()
    const { data: lax, error: laxErr } = await db
      .from('bug_guards')
      .update({ state: 'lax_suspect', lax_at: iso, updated_at: iso })
      .eq('project_id', input.projectId)
      .eq('report_id', input.reportId)
      .eq('state', 'active')
      .select('id')
    if (laxErr && !isMissingRelation(laxErr)) log.warn('Marking guards lax failed', { reportId: input.reportId, err: errorForLog(laxErr) })
    out.laxGuards = (lax ?? []).length

    const { data: gates } = await db
      .from('fix_merge_gates')
      .select('fix_attempt_id, merge_sha, merged_at')
      .eq('report_id', input.reportId)
      .not('merge_sha', 'is', null)
      .order('merged_at', { ascending: false })
      .limit(1)
    const g = ((gates ?? []) as Array<{ fix_attempt_id: string; merge_sha: string; merged_at: string | null }>)[0]
    if (!g || !g.merged_at) return out
    if (now.getTime() - Date.parse(g.merged_at) < REGRESSION_WATCH_MS) return out
    const { error: regErr } = await db.from('fix_regressions').upsert(
      {
        fix_attempt_id: g.fix_attempt_id,
        project_id: input.projectId,
        merge_sha: g.merge_sha,
        signal: 'recurred_after_watch',
        detail: `The bug came back after its fix shipped (${input.signal})${out.laxGuards > 0 ? `, while ${out.laxGuards} ${out.laxGuards === 1 ? 'guard' : 'guards'} still existed: ${out.laxGuards === 1 ? 'it looks' : 'they look'} too lax` : ''}.`,
        evidence: { signal: input.signal, laxGuards: out.laxGuards, reportId: input.reportId },
        revert_state: 'off',
      },
      { onConflict: 'fix_attempt_id,signal', ignoreDuplicates: true },
    )
    if (regErr) {
      if (!isMissingRelation(regErr)) log.warn('Recording a recurrence failed', { reportId: input.reportId, err: errorForLog(regErr) })
      return out
    }
    out.regression = true
  } catch (err) {
    log.warn('Recurrence linking failed', { reportId: input.reportId, err: errorForLog(err) })
  }
  return out
}
