/**
 * FILE: packages/server/supabase/functions/_shared/fix-queue-stops.ts
 * PURPOSE: The Fixes queue's andon (ADR 0092, ADR 0131 N3): the app's open safety stops,
 *          grouped by cause with a count and the oldest trip, so the queue says why fixes are
 *          paused next to the fixes themselves. Reset stays on Health > Safety stops.
 *
 *          `loadOpenStopsByCause` reads `safety_stops` once; a database before
 *          20261202230000 has no table and reads as no stops (the queue never fails on it).
 *
 *          `loadHeldByCheck` (plan B4): open fixes the quality gate holds (ADR 0102), grouped
 *          by the check that failed (`fix_quality_checks.checks[].id`, a stable code), with a
 *          count, the oldest hold and that fix's report. Only each open attempt's latest
 *          stored verdict counts. Two limits: a new head not evaluated yet still counts its
 *          older head's hold, and "since" is when that verdict was last evaluated (the upsert
 *          per head refreshes it), not when the hold began. It reads the stored rows only:
 *          quality-gate.ts and quality-gate-db.ts stay out of the api function (its upload
 *          limit, quality-gate-read.ts).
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

export interface HeldRow {
  fix_attempt_id: string
  verdict: string
  checks: unknown
  approved_at: string | null
  evaluated_at: string
  fix_attempts?: { report_id?: string | null } | Array<{ report_id?: string | null }> | null
}

export interface HeldGroup {
  /** The failed check's id (quality-gate.ts QualityCheckId), or 'other' when none is named. */
  check: string
  count: number
  /** The oldest of these verdicts' last evaluation (ISO); not when the hold began. */
  since: string
  /** The report of that oldest held fix, for "Open the oldest". */
  reportId: string | null
}

function reportOf(row: HeldRow): string | null {
  const a = Array.isArray(row.fix_attempts) ? row.fix_attempts[0] : row.fix_attempts
  return a?.report_id ?? null
}

/** The ids of the checks that held this head: failed and counted (an advisory check never holds). */
function failedChecks(checks: unknown): string[] {
  if (!Array.isArray(checks)) return []
  const ids = checks
    .filter((c): c is { id: string; status: string; advisory?: boolean } => !!c && typeof c === 'object' && typeof (c as { id?: unknown }).id === 'string')
    .filter((c) => c.status === 'fail' && c.advisory !== true)
    .map((c) => c.id)
  return [...new Set(ids)]
}

/**
 * Pure: rows newest first (the loader's order). The first row of an attempt is its latest
 * verdict; it counts when it is a hold no person approved. Most held first, then the oldest.
 */
export function groupHeldFixes(rows: readonly HeldRow[]): HeldGroup[] {
  const seen = new Set<string>()
  const byCheck = new Map<string, HeldGroup>()
  for (const r of rows) {
    if (seen.has(r.fix_attempt_id)) continue
    seen.add(r.fix_attempt_id)
    if (r.verdict !== 'hold' || r.approved_at) continue
    const ids = failedChecks(r.checks)
    for (const check of ids.length ? ids : ['other']) {
      const g = byCheck.get(check)
      if (!g) byCheck.set(check, { check, count: 1, since: r.evaluated_at, reportId: reportOf(r) })
      else {
        g.count += 1
        if (Date.parse(r.evaluated_at) < Date.parse(g.since)) {
          g.since = r.evaluated_at
          g.reportId = reportOf(r)
        }
      }
    }
  }
  return [...byCheck.values()].sort((a, b) => b.count - a.count || Date.parse(a.since) - Date.parse(b.since) || a.check.localeCompare(b.check))
}

/** Held open fixes of one app, grouped by the failed check; null when the read failed. */
export async function loadHeldByCheck(db: SupabaseClient, projectId: string): Promise<HeldGroup[] | null> {
  const { data, error } = await db
    .from('fix_quality_checks')
    .select('fix_attempt_id, verdict, checks, approved_at, evaluated_at, fix_attempts!inner(report_id, merged_at, pr_state)')
    .eq('project_id', projectId)
    .is('fix_attempts.merged_at', null)
    .in('fix_attempts.pr_state', ['open', 'draft'])
    .order('evaluated_at', { ascending: false })
    .limit(500)
  if (error) return NOT_DEPLOYED.has(error.code ?? '') ? [] : null
  return groupHeldFixes((data ?? []) as HeldRow[])
}
