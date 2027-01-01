/**
 * FILE: packages/server/supabase/functions/_shared/ci-repeats.ts
 * PURPOSE: One CI failure counts once (BL-430). A "CI Gate" job that only sums up the others fails
 *          because they did. The database names those rows (ci_repeated_failures, migration
 *          20261230111300); the CI page, All apps and the Slack answer leave them out of their counts.
 */

import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('ci-repeats')

// deno-lint-ignore no-explicit-any
type RpcDb = { rpc?: (fn: string, args: Record<string, unknown>) => any }

/** Ids of the jobs since `from` that failed only because another job of their run did. Empty when it cannot be read: they count as before. */
export async function repeatedFailureIds(db: RpcDb, projectIds: string[], from: string): Promise<Set<string>> {
  if (typeof db.rpc !== 'function' || projectIds.length === 0) return new Set()
  try {
    const { data, error } = await db.rpc('ci_repeated_failures', { p_project_ids: projectIds, p_from: from })
    if (error) throw new Error(error.message ?? String(error))
    return new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id))
  } catch (err) {
    log.warn('repeated CI failures not read: a summing-up job counts too', { err: errorForLog(err) })
    return new Set()
  }
}
