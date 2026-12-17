/**
 * FILE: packages/server/supabase/functions/_shared/read-in-code.ts
 * PURPOSE: The app's open findings worked out from code or settings (ADR 0143): no promise counts them,
 *          so promise health gives them their own count, by how sure each is.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { REAL_REPORT_OR_FILTER, OPEN_REPORT_STATUSES } from './open-bugs.ts'

type Db = Pick<SupabaseClient, 'from'>

/** Open, or with a fix under way. */
const UNSETTLED = [...OPEN_REPORT_STATUSES, 'fixing']
const PAGE = 1000

export interface EvidenceCounts {
  open: number
  suspected: number
  verified: number
  reproduced: number
}

/** A level that is missing reads as suspected. */
function addLevel(to: EvidenceCounts, level: string | null): void {
  to.open++
  to[level === 'verified' || level === 'reproduced' ? level : 'suspected']++
}

/** The open findings worked out from code or settings, by how sure each is. Null: not read. */
export async function readInCode(db: Db, projectId: string): Promise<EvidenceCounts | null> {
  const out: EvidenceCounts = { open: 0, suspected: 0, verified: 0, reproduced: 0 }
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('reports')
      .select('id, evidence_level')
      .eq('project_id', projectId)
      .eq('known_by', 'inferred')
      .in('status', UNSETTLED)
      .or(REAL_REPORT_OR_FILTER)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as Array<{ evidence_level: string | null }>
    for (const r of page) addLevel(out, r.evidence_level)
    if (page.length < PAGE) return out
  }
}
