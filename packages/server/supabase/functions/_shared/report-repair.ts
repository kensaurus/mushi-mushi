/**
 * FILE: packages/server/supabase/functions/_shared/report-repair.ts
 * PURPOSE: How a report was repaired, on the axes of docs/experience/repair.md (ADR 0131): who
 *          noticed it first, who fixed it, by which path, when, and what the reporter was told.
 *          The view `public.report_repair` (migration 20261215100000) derives them in SQL from
 *          reports, fix_attempts, fix_decisions and the notices sent; nothing is stored twice.
 *          This file holds the same rules so they are tested without a database
 *          (packages/server/src/__tests__/report-repair.test.ts also pins the view's values to
 *          the lists here). Change one, change both.
 *
 * What a report can show. The in-app paths (fix in place, guided, fallback, automatic) and
 * support escalation happen inside the host app and leave no report, so they are never derived
 * here; nor are the timings "immediate" and "same session". They stay in the vocabulary for
 * Signals and journey data.
 *
 * Pure: no Deno or database imports.
 */

/** Who noticed it first, and who fixed it (repair.md "Axes"). */
export const REPAIR_ACTORS = ['user', 'system', 'agent', 'owner', 'other_user'] as const
export type RepairActor = (typeof REPAIR_ACTORS)[number]

export const REPAIR_PATHS = ['self_in_place', 'guided', 'fallback', 'auto', 'agent_fix', 'owner_fix', 'escalation', 'none'] as const
export type RepairPath = (typeof REPAIR_PATHS)[number]

export const REPAIR_TIMINGS = ['immediate', 'same_session', 'later', 'never'] as const
export type RepairTiming = (typeof REPAIR_TIMINGS)[number]

export const REPAIR_VISIBILITIES = ['silent', 'acknowledged', 'narrated'] as const
export type RepairVisibility = (typeof REPAIR_VISIBILITIES)[number]

/** The paths a report row can prove today; the view emits only these. */
export const OBSERVED_REPAIR_PATHS: readonly RepairPath[] = ['agent_fix', 'owner_fix', 'none']

/** reports.reporter_kind (reporter-kind.ts) to who noticed first. */
export const INITIATOR_OF_REPORTER_KIND: Readonly<Record<string, RepairActor>> = {
  end_user: 'user',
  operator: 'owner',
  agent: 'agent',
  machine: 'system',
}

/**
 * Close reasons that say there was no breakdown to repair (or that another report carries it):
 * such a dismissal is not a repair at all, so its path stays null instead of "none".
 */
export const NOT_A_BREAKDOWN_CLOSE_REASONS: ReadonlySet<string> = new Set([
  'duplicate',
  'spam',
  'false_alarm',
  'sample_data',
  'moved_to_other_app',
])

/** Statuses a team member sets when it is fixed. */
const FIXED_STATUSES: ReadonlySet<string> = new Set(['fixed', 'resolved', 'verified'])

/** The facts the view reads for one report. */
export interface RepairFacts {
  reporter_kind?: string | null
  status?: string | null
  closed_reason?: string | null
  /** The newest fix attempt whose change reached the default branch (fix_attempts.shipped_at). */
  shipped_at?: string | null
  /** That attempt's first production deploy (fix-live.ts). */
  live_at?: string | null
  fixed_at?: string | null
  closed_at?: string | null
  /**
   * First `merged` notice that reached the reporter: in the app (reporter_notifications) or by
   * email or push (notification_deliveries), status sent, their own token (not a follower's).
   */
  told_merged_at?: string | null
  /** First `fixed` or `released` notice that reached the reporter. */
  told_fixed_at?: string | null
  /** First `dismissed` or `closed` notice that reached the reporter. */
  told_closed_at?: string | null
}

export interface ReportRepair {
  initiator: RepairActor | null
  repairer: RepairActor | null
  path: RepairPath | null
  timing: RepairTiming | null
  visibility: RepairVisibility | null
  /** When the person got the repair: live (else shipped) for a code fix, fixed_at, or closed_at. */
  repaired_at: string | null
}

function pathOf(f: RepairFacts): RepairPath | null {
  const status = (f.status ?? '').toLowerCase()
  if (status === 'dismissed') return f.closed_reason && NOT_A_BREAKDOWN_CLOSE_REASONS.has(f.closed_reason) ? null : 'none'
  // It came back: the repair did not hold, and the next one counts.
  if (status === 'reopened') return null
  if (f.shipped_at) return 'agent_fix'
  if (FIXED_STATUSES.has(status)) return 'owner_fix'
  return null
}

function visibilityOf(path: RepairPath | null, initiator: RepairActor | null, f: RepairFacts): RepairVisibility | null {
  // Only a person of the app is told; a machine's or an agent's report has nobody to tell.
  if (path == null || initiator !== 'user') return null
  if (path === 'none') return f.told_closed_at ? 'acknowledged' : 'silent'
  if (f.told_merged_at && f.told_fixed_at) return 'narrated'
  if (f.told_merged_at || f.told_fixed_at) return 'acknowledged'
  return 'silent'
}

/**
 * "Bugs with a fix, last N days": the one rule Judge (Promise health N3) and the Timeline use (console
 * walk r8, 2026-12-11, #1: Timeline "Live, last 30 days 139" read reports.fixed_at, Judge "Bugs
 * repaired 149" counted the `none` path too, beside the Fixes queue's 74). A report whose repair path
 * is a fix (`agent_fix`, a fix that reached the default branch; `owner_fix`, marked fixed by the team)
 * and whose repair time falls in the window. Never "fixed" in the console (ADR 0139: not confirmed).
 */
export const FIX_REPAIR_PATHS: ReadonlySet<RepairPath> = new Set<RepairPath>(['agent_fix', 'owner_fix'])

/** A report whose repair path is a fix, with its repair time: one "bug with a fix" at `repaired_at`. */
export function hasFix(r: { path: string | null; repaired_at: string | null }): r is { path: RepairPath; repaired_at: string } {
  return !!r.path && FIX_REPAIR_PATHS.has(r.path as RepairPath) && !!r.repaired_at && Number.isFinite(Date.parse(r.repaired_at))
}

export function withFixInWindow<T extends { path: string | null; repaired_at: string | null }>(rows: readonly T[], days: number, now: number): T[] {
  return rows.filter((r) => hasFix(r) && now - Date.parse(r.repaired_at as string) <= days * 86_400_000)
}

/** The repair axes of one report. Mirrors the SQL of public.report_repair. */
export function deriveReportRepair(f: RepairFacts): ReportRepair {
  const initiator = (f.reporter_kind && INITIATOR_OF_REPORTER_KIND[f.reporter_kind]) || null
  const path = pathOf(f)
  const repairer: RepairActor | null = path === 'agent_fix' ? 'agent' : path === 'owner_fix' ? 'owner' : null
  const timing: RepairTiming | null = path === 'agent_fix' || path === 'owner_fix' ? 'later' : path === 'none' ? 'never' : null
  const repaired_at =
    path === 'agent_fix' ? (f.live_at ?? f.shipped_at ?? null) : path === 'owner_fix' ? (f.fixed_at ?? null) : path === 'none' ? (f.closed_at ?? null) : null
  return { initiator, repairer, path, timing, visibility: visibilityOf(path, initiator, f), repaired_at }
}
