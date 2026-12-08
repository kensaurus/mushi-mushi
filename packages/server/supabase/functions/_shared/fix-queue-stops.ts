/**
 * FILE: packages/server/supabase/functions/_shared/fix-queue-stops.ts
 * PURPOSE: The Fixes queue's andon (ADR 0092, ADR 0131 N3): the app's open safety stops,
 *          grouped by cause with a count and the oldest trip, so the queue says why fixes are
 *          paused next to the fixes themselves. Reset stays on Health > Safety stops.
 *
 *          `loadOpenStopsByCause` reads `safety_stops` once; a database before
 *          20261202230000 has no table and reads as no stops (the queue never fails on it).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export interface OpenStopRow {
  cause: string
  tripped_at: string
}

export interface OpenStopGroup {
  cause: string
  count: number
  /** The oldest open stop of this cause (ISO). */
  since: string
}

/** Most stops first, then the longest-standing. Pure. */
export function groupOpenStops(rows: readonly OpenStopRow[]): OpenStopGroup[] {
  const byCause = new Map<string, OpenStopGroup>()
  for (const r of rows) {
    if (!r.cause) continue
    const g = byCause.get(r.cause)
    if (!g) byCause.set(r.cause, { cause: r.cause, count: 1, since: r.tripped_at })
    else {
      g.count += 1
      if (Date.parse(r.tripped_at) < Date.parse(g.since)) g.since = r.tripped_at
    }
  }
  return [...byCause.values()].sort((a, b) => b.count - a.count || Date.parse(a.since) - Date.parse(b.since) || a.cause.localeCompare(b.cause))
}

/** Missing table / column: the migration has not reached this database. */
const NOT_DEPLOYED = new Set(['42P01', 'PGRST205', '42703', 'PGRST204'])

/** Open stops of one app, grouped; null when the read failed (the console then shows nothing). */
export async function loadOpenStopsByCause(db: SupabaseClient, projectId: string): Promise<OpenStopGroup[] | null> {
  const { data, error } = await db
    .from('safety_stops')
    .select('cause, tripped_at')
    .eq('project_id', projectId)
    .is('reset_at', null)
    .order('tripped_at', { ascending: true })
    .limit(100)
  if (error) return NOT_DEPLOYED.has(error.code ?? '') ? [] : null
  return groupOpenStops((data ?? []) as OpenStopRow[])
}
