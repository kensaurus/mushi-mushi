/**
 * FILE: packages/server/supabase/functions/_shared/monitoring-impact.ts
 * PURPOSE: What Stage 1 and the grader are told about who a monitoring event reached (D27,
 *          review r3, 2026-12-10, lead, on the owner's delegation): a monitoring event (Sentry,
 *          CloudWatch; no reporter) is `none` only when no person was affected, a background or
 *          server job with no user-facing request, or Sentry counting 0 users. When it hit a
 *          user-facing page or request, or Sentry counts 1 or more users, it gets the code for
 *          what that person met.
 *
 *          Sentry's own counts are stored at ingest (sentry-ingest.ts, custom_metadata
 *          `sentryUserCount` / `sentryEventCount`; reports filed before 2026-12-10 have none). The
 *          line says an unknown count is unknown, so the route decides.
 *
 * Pure: no Deno, database or npm imports.
 */

/** reports.source values that are monitoring events: no person filed them. */
const MONITORING_SOURCES: ReadonlySet<string> = new Set(['sentry', 'cloudwatch'])

/** A stored count, or null when it is not a whole number of 0 or more. */
export function monitoringCount(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isInteger(n) && n >= 0 ? n : null
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * One line for a prompt about a monitoring event's reach, or '' when the report is not a
 * monitoring event. Numbers and fixed words only: nothing a reporter or a page wrote.
 */
export function monitoringImpactLine(report: { source?: unknown; users?: unknown; events?: unknown }): string {
  if (typeof report.source !== 'string' || !MONITORING_SOURCES.has(report.source)) return ''
  const users = monitoringCount(report.users)
  const events = monitoringCount(report.events)
  const reach = users === null
    ? 'the monitor did not say how many users it affected'
    : `the monitor counts ${plural(users, 'affected user', 'affected users')}`
  return `Monitoring event (no reporter): ${reach}${events === null ? '' : `, over ${plural(events, 'event', 'events')}`}.`
}

/**
 * D27's rule in the words both prompts use (stage1-prompt.ts STAGE1_EXPERIENCE_BLOCK as R6, and the
 * grader's breakdown ask). A test keeps the two equal.
 */
export const MONITORING_BREAKDOWN_RULE =
  'a monitoring event with no reporter: none only if no person was affected (a background job, or 0 affected users); if it hit a user-facing page or request, or 1 or more users, the code for what that person met (a page stopped by an unhandled error: dead)'
