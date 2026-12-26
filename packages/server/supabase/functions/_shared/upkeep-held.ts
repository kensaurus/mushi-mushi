/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-held.ts
 * PURPOSE: May this upkeep pull request (ADR 0161) ride in a release train? Asked before the train is put together,
 *          because the same rule at its merge would take the whole train apart again.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { weakenedTestsRefusal } from './gated-merge.ts'
import type { GithubRepoRef } from './github.ts'
import { upkeepRemovedAssertions } from './upkeep-pull-request.ts'
import type { UpkeepJobRow } from './upkeep-queue.ts'

/** Null: it may. Otherwise what its row says; `wait` when it is only not known yet. */
export async function upkeepHeld(
  db: SupabaseClient,
  m: { projectId: string; fixAttemptId: string; prNumber: number },
  token: string,
  ref: GithubRepoRef,
): Promise<{ wait: boolean; detail: string } | null> {
  const refusal = await weakenedTestsRefusal(db, token, ref, m.projectId, m.prNumber, m.fixAttemptId)
  if (!refusal) return null
  if (refusal.code !== 'TESTS_WEAKENED') return { wait: true, detail: refusal.message }
  const { data } = await db.from('skill_run_rounds').select('job, server_check, machine_proof').eq('skill_run_id', m.fixAttemptId).in('state', ['accepted', 'machine_only']).order('job')
  // Why the assertions left, for the person who decides (ADR 0083). It never lifts the hold.
  const why = upkeepRemovedAssertions((data ?? []) as UpkeepJobRow[])
  return { wait: false, detail: [`It stays out of release trains: ${refusal.message}`, why].filter(Boolean).join(' ') }
}
