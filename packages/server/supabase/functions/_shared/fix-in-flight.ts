/**
 * FILE: packages/server/supabase/functions/_shared/fix-in-flight.ts
 * PURPOSE: Which of these reports have a fix on the way that has not opened a
 *          pull request yet: a cloud dispatch queued or running (its own
 *          report and the other reports of a combined fix, ADR 0111), a local
 *          worker's active claim, or a worker lane's queue that holds it.
 *
 *          A report turns 'fixing' only when its PR opens (fix-loop-status.ts),
 *          so right after Fix all the Security page still read "Open" with a
 *          live Fix it on every row (live 2026-12-05, Solo Boss AI findings).
 *
 *          Best effort: a failed read adds nothing, so a row falls back to its
 *          report status, as before. It never marks a report fixing wrongly.
 */

import { activeWorkClaims, cloudFixesInFlight, queuedForLocalLanes } from './work-claims.ts'

// deno-lint-ignore no-explicit-any
type Db = any

export async function reportsBeingFixed(db: Db, projectId: string, reportIds: readonly string[], now: Date = new Date()): Promise<Set<string>> {
  const wanted = new Set(reportIds)
  const out = new Set<string>()
  if (wanted.size === 0) return out
  const [claims, queued, jobs] = await Promise.all([
    activeWorkClaims(db, [...wanted], now).catch(() => ({ error: 'read failed' })),
    queuedForLocalLanes(db, [...wanted], undefined, now).catch(() => ({ error: 'read failed' })),
    cloudFixesInFlight(db, projectId).catch(() => ({ error: 'read failed' })),
  ])
  for (const r of [claims, queued, jobs]) if ('ids' in r) for (const id of r.ids) if (wanted.has(id)) out.add(id)
  return out
}
