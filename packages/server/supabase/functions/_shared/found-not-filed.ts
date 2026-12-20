/**
 * FILE: packages/server/supabase/functions/_shared/found-not-filed.ts
 * PURPOSE: An audit run's findings that no report was filed from (ADR 0145): they stay with the run,
 *          counted. Apart from filing-limit-db.ts, so `api` does not carry the audit prompts.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { auditFindingCount } from './skill-audit-steps.ts'

type Db = Pick<SupabaseClient, 'from'>

/** Of what an audit run found, how many have no report; null when it was not an audit or could not be read. */
export async function foundNotFiled(db: Db, run: { id: string; project_id: string }, answers: ReadonlyArray<string | null | undefined>): Promise<number | null> {
  const counts = answers.map((a) => (a ? auditFindingCount(a) : null)).filter((n): n is number => n !== null)
  if (counts.length === 0) return null
  const { count, error } = await db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', run.project_id).eq('custom_metadata->evidence->>run_id', run.id)
  return error ? null : Math.max(0, counts.reduce((a, b) => a + b, 0) - (count ?? 0))
}
