/**
 * FILE: packages/server/supabase/functions/_shared/security-line.ts
 * PURPOSE: The first line of Home: how many security findings are open on an app, how sure each is, and
 *          what is being done about them (ADR 0143, Proposed), so a held finding is never invisible.
 *          And the app's findings read in code, which no promise counts. Counts only, never a title.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mergedFixOf } from './bug-guards-ship.ts'
import { REAL_REPORT_OR_FILTER, OPEN_REPORT_STATUSES } from './open-bugs.ts'
import { putOffUntil } from './security-check/later.ts'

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

export interface SecurityLine extends EvidenceCounts {
  /** Put off to a later day by someone. */
  held: number
  beingFixed: number
  /** Its fix merged and is not live yet. */
  waitingForRelease: number
}

interface LineRow {
  id: string
  status: string
  evidence_level: string | null
  custom_metadata: Record<string, unknown> | null
}

/** A level that is missing reads as suspected. */
function addLevel(to: EvidenceCounts, level: string | null): void {
  to.open++
  to[level === 'verified' || level === 'reproduced' ? level : 'suspected']++
}

/** The rows as the line counts them. Pure. @internal Exported for tests. */
export function countSecurityLine(rows: readonly LineRow[], now: Date): SecurityLine {
  const out: SecurityLine = { open: 0, suspected: 0, verified: 0, reproduced: 0, held: 0, beingFixed: 0, waitingForRelease: 0 }
  for (const r of rows) {
    addLevel(out, r.evidence_level)
    // One thing is being done about each: the furthest along wins.
    if (mergedFixOf(r.custom_metadata)) out.waitingForRelease++
    else if (r.status === 'fixing') out.beingFixed++
    else if (putOffUntil(r.custom_metadata, now)) out.held++
  }
  return out
}

/** Null when it could not be read: never "0 findings". */
export async function securityLine(db: Db, projectId: string, now = new Date()): Promise<SecurityLine | null> {
  const rows: LineRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('reports')
      .select('id, status, evidence_level, custom_metadata')
      .eq('project_id', projectId)
      .in('status', UNSETTLED)
      // Reports from before risk_kind are found by their source, or the state the Security page keeps on them.
      .or('risk_kind.eq.security,source.in.(security_check,security_advisory,security_scan,ai_scan),custom_metadata->security_check.not.is.null')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) return null
    const page = (data ?? []) as LineRow[]
    rows.push(...page)
    if (page.length < PAGE) return countSecurityLine(rows, now)
  }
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
