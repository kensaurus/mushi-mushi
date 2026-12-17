/**
 * FILE: packages/server/supabase/functions/_shared/fix-about-db.ts
 * PURPOSE: The sensitive areas the bugs behind a fix are about (risk-words.ts saidAreas), for the
 *          gates that judge a pull request by its files: the quality gate and the read every high-risk
 *          fix needs (ADR 0102, 0132). A combined fix answers for each of its reports (ADR 0111).
 *
 *          A report that cannot be read is never "nothing sensitive": it comes back as an area of its
 *          own, so the fix waits for a person.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { saidAreas } from './risk-words.ts'

/** The area of a fix whose report Mushi could not read. */
export const REPORT_UNREAD = 'something Mushi Mushi could not check: it could not read the report'

const COLUMNS =
  'id, title, summary, description, root_cause:stage2_analysis->>rootCause, suggested_fix:stage2_analysis->>suggestedFix'

/** The text risk is read from: what the report says and what the diagnosis says, never who filed it. */
function reportText(r: Record<string, unknown>): string {
  return [r.title, r.summary, r.description, r.root_cause, r.suggested_fix].filter((t): t is string => typeof t === 'string').join('\n')
}

export async function fixAboutAreas(db: SupabaseClient, attemptIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(attemptIds.filter(Boolean))]
  if (ids.length === 0) return []
  try {
    const list = ids.join(',')
    const { data, error } = await db.from('fix_attempts').select('report_id').or(`id.in.(${list}),combined_into.in.(${list})`).limit(100)
    if (error) return [REPORT_UNREAD]
    const reports = [...new Set(((data ?? []) as Array<{ report_id: string | null }>).map((a) => a.report_id).filter((x): x is string => !!x))]
    if (reports.length === 0) return []
    const read = await db.from('reports').select(COLUMNS).in('id', reports)
    const rows = (read.data ?? []) as unknown as Array<Record<string, unknown>>
    const areas = new Set(rows.flatMap((r) => saidAreas(reportText(r))))
    if (read.error || rows.length < reports.length) areas.add(REPORT_UNREAD)
    return [...areas]
  } catch {
    return [REPORT_UNREAD]
  }
}
