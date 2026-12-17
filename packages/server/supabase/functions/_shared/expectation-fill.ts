/**
 * FILE: packages/server/supabase/functions/_shared/expectation-fill.ts
 * PURPOSE: Every fix with a pull request carries its expectation contract (ADR 0124; review r3, N6).
 *
 * The contract was written only by Mushi's check (pr-check-db.ts recordExpectation), and the check
 * runs only on a non-draft fix PR of an app with the check on (since 2026-12-05). Fix PRs folded into
 * a batch stay drafts, so on 2026-12-10 2 of 4,648 fix attempts had a contract and none of the 491
 * fixes shipped in 30 days did. Promise health's "High-risk fixes merged with nobody reading the
 * diff" read its risk from the contract, so it counted no high-risk fix and read 0.
 *
 * ci-sync's sweep (every 10 minutes) fills the missing ones from the file list each fix recorded
 * (expectation-contract.ts expectationFromFileList: the check's own risk rule). Only a missing
 * contract is written (`expectation is null`), so the check's fuller contract is never replaced; the
 * check overwrites this one when it runs. A fix with no file list keeps none: readers say Not checked.
 * MUSHI_EXPECTATION_FILL=off holds the phase.
 *
 * 2026-12-17: an open fix whose contract predates the rule that the bug's report counts (tax, money,
 * whose data; risk-words.ts) is judged again here, once. The risk only goes up.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { expectationFromFileList, raiseForReport, type Expectation } from './expectation-contract.ts'
import { fixAboutAreas } from './fix-about-db.ts'

const DAY_MS = 86_400_000
/** Fixes created in this many days are filled. */
export const EXPECTATION_FILL_DAYS = 30
/** At most this many a tick. */
export const EXPECTATION_FILL_LIMIT = 50

export interface ExpectationFillResult {
  scanned: number
  filled: number
  /** Rows whose file list held no path (only blanks): left without a contract. */
  noFiles: number
  failed: number
  /** Open fixes whose older contract was judged again by today's risk rules. */
  rejudged: number
}

/** Fill the missing contracts of recent fixes with a PR. Never throws. */
export async function fillMissingExpectations(
  db: SupabaseClient,
  opts: { now: Date; days?: number; limit?: number },
): Promise<ExpectationFillResult> {
  const out: ExpectationFillResult = { scanned: 0, filled: 0, noFiles: 0, failed: 0, rejudged: 0 }
  try {
    const since = new Date(opts.now.getTime() - (opts.days ?? EXPECTATION_FILL_DAYS) * DAY_MS).toISOString()
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, files_changed, lines_changed')
      .is('expectation', null)
      .not('pr_url', 'is', null)
      // A fix with no file list can never get one here; leaving it out keeps it from filling every batch.
      .not('files_changed', 'is', null)
      .neq('files_changed', '{}')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(opts.limit ?? EXPECTATION_FILL_LIMIT)
    if (error) return { ...out, failed: 1 }
    const rows = (data ?? []) as Array<{ id: string; files_changed: Array<string | null> | null; lines_changed: number | null }>
    out.scanned = rows.length
    for (const r of rows) {
      const e = expectationFromFileList(r.files_changed, r.lines_changed, await fixAboutAreas(db, [r.id]))
      if (!e) {
        out.noFiles++
        continue
      }
      const { error: writeErr } = await db.from('fix_attempts').update({ expectation: e }).eq('id', r.id).is('expectation', null)
      if (writeErr) out.failed++
      else out.filled++
    }
    const old = await db
      .from('fix_attempts')
      .select('id, expectation')
      .in('pr_state', ['open', 'draft'])
      .is('merged_at', null)
      .not('expectation', 'is', null)
      .is('expectation->>riskRules', null)
      .limit(opts.limit ?? EXPECTATION_FILL_LIMIT)
    if (old.error) out.failed++
    for (const r of (old.error ? [] : (old.data ?? [])) as Array<{ id: string; expectation: Expectation }>) {
      const { error: writeErr } = await db.from('fix_attempts').update({ expectation: raiseForReport(r.expectation, await fixAboutAreas(db, [r.id])) }).eq('id', r.id).is('merged_at', null)
      if (writeErr) out.failed++
      else out.rejudged++
    }
  } catch {
    out.failed++
  }
  return out
}
