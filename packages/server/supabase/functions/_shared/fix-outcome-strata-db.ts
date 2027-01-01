/**
 * FILE: packages/server/supabase/functions/_shared/fix-outcome-strata-db.ts
 * PURPOSE: Read and refresh `fix_outcome_strata` (ADR 0134, fix-outcome-strata.ts).
 *            - loadFixOutcomeStrata(db): the kinds the gates read, cached for 10 minutes per client
 *              once the table has rows. A failed read returns an empty map: the Fix offer then
 *              leads with Fix and every no-person action waits for a person (certifiedFor fails
 *              closed);
 *            - refreshFixOutcomeStrata(db): the nightly fit, run at the end of judge-batch. It
 *              reads fix_outcome_strata_counts(60, 28), certifies each kind with yesterday's flags
 *              for the hysteresis, and upserts one row per kind. Its cron_runs row also stores
 *              the evidence for Stage 2's ambiguous veto (`metadata.ambiguousRefusal`, ADR 0134
 *              "Evidence for the ambiguous refusal"), from the same counts, so the monthly
 *              re-measure reads a stored number instead of an ad hoc query;
 *            - wantsStrataOnly(body): judge-batch's `{ "mode": "strata_only" }` runs only the fit,
 *              with no LLM judging (right after a deploy, so the kinds need not wait for 03:14 UTC).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { ambiguousRefusalEvidence, certifyStrata, spendWideOn, strataMap, type FixOutcomeStrata, type StrataCountRow, type StratumVerdict } from './fix-outcome-strata.ts'
import { startCronRun } from './telemetry.ts'
import { isOperatorProject } from './operator-gate.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('fix-outcome-strata')

/** The window the kinds are counted over, and the recent part the likelihood-word check reads. */
const WINDOW_DAYS = 60
const RECENT_DAYS = 28
const CACHE_MS = 10 * 60 * 1000

const VERDICT_COLUMNS = 'method, source_kind, n, shipped_ok, look_first, auto_certified, spend_certified, projects'

/** Per client: the service client is one per isolate (db.ts), and a test's fake client never shares it. */
const cache = new WeakMap<object, { at: number; strata: FixOutcomeStrata }>()

async function readStrata(db: SupabaseClient): Promise<FixOutcomeStrata | null> {
  const { data, error } = await db.from('fix_outcome_strata').select(VERDICT_COLUMNS)
  if (error) {
    log.warn('fix_outcome_strata read failed', { error: errorForLog(error) })
    return null
  }
  return strataMap((data ?? []) as StratumVerdict[])
}

/** The kinds the gates read. Never throws. */
export async function loadFixOutcomeStrata(db: SupabaseClient): Promise<FixOutcomeStrata> {
  const now = Date.now()
  const hit = cache.get(db)
  if (hit && now - hit.at < CACHE_MS) return hit.strata
  const strata = await readStrata(db)
  if (!strata) return new Map()
  // An empty table (not fitted yet) is not cached, so the first nightly fit applies at once.
  if (strata.size > 0) cache.set(db, { at: now, strata })
  return strata
}

/**
 * The bound a spend-down dispatch for this app is certified at. The wider rule (spendWideKind) only
 * while MUSHI_SPEND_DOWN_WIDE_UNTIL holds and only on an app an operator owns; a tenant's app, an
 * unset or lapsed value, or a failed read keep the plain spend-down bound. The spend-down worker
 * (picking) and fix-worker (the gate) both ask here, so the two never disagree.
 */
export async function spendDownPurposeFor(db: SupabaseClient, projectId: string, now = new Date()): Promise<'spend_down' | 'spend_down_wide'> {
  let until: string | undefined
  try {
    until = Deno.env.get('MUSHI_SPEND_DOWN_WIDE_UNTIL')
  } catch {
    until = undefined
  }
  if (!spendWideOn(now, until)) return 'spend_down'
  return (await isOperatorProject(db, projectId)) ? 'spend_down_wide' : 'spend_down'
}

/** judge-batch's body asks for the fit alone, without judging (`{ "mode": "strata_only" }`). */
export function wantsStrataOnly(body: unknown): boolean {
  return typeof body === 'object' && body !== null && (body as { mode?: unknown }).mode === 'strata_only'
}

/** What a refresh did, for the strata-only call's answer. Never a reason text from the database. */
export interface StrataRefreshResult {
  ok: boolean
  kinds: number
  autoCertified: string[]
  spendCertified: string[]
  lookFirst: string[]
}

/**
 * The nightly fit. Never throws: judge-batch calls it last, and a failure here must not mark the
 * judging run failed. Its own cron_runs row says what happened.
 */
export async function refreshFixOutcomeStrata(db: SupabaseClient, trigger: 'cron' | 'manual' | 'http' = 'cron'): Promise<StrataRefreshResult> {
  const run = await startCronRun(db, 'fix-outcome-strata', trigger)
  try {
    const { data, error } = await db.rpc('fix_outcome_strata_counts', { p_window_days: WINDOW_DAYS, p_recent_days: RECENT_DAYS })
    if (error) throw new Error(`fix_outcome_strata_counts failed: ${error.message}`)
    const counts = (Array.isArray(data) ? data : []) as StrataCountRow[]
    const prev = await readStrata(db)
    const rows = certifyStrata(counts, prev, WINDOW_DAYS).map((r) => ({ ...r, fitted_at: new Date().toISOString() }))
    if (rows.length > 0) {
      const { error: upErr } = await db.from('fix_outcome_strata').upsert(rows, { onConflict: 'method,source_kind' })
      if (upErr) throw new Error(`fix_outcome_strata upsert failed: ${upErr.message}`)
    }
    cache.delete(db)
    const result: StrataRefreshResult = {
      ok: true,
      kinds: rows.length,
      autoCertified: rows.filter((r) => r.auto_certified).map((r) => `${r.method}:${r.source_kind}`),
      spendCertified: rows.filter((r) => r.spend_certified).map((r) => `${r.method}:${r.source_kind}`),
      lookFirst: rows.filter((r) => r.look_first).map((r) => `${r.method}:${r.source_kind}`),
    }
    await run.finish({ rowsAffected: rows.length, metadata: { ...result, ambiguousRefusal: ambiguousRefusalEvidence(counts, WINDOW_DAYS) } })
    return result
  } catch (err) {
    log.error('fix_outcome_strata refresh failed', { err: errorForLog(err) })
    try {
      await run.fail(err)
    } catch { /* best-effort */ }
    return { ok: false, kinds: 0, autoCertified: [], spendCertified: [], lookFirst: [] }
  }
}
