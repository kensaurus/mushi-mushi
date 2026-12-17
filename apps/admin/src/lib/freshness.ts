/**
 * FILE: apps/admin/src/lib/freshness.ts
 * PURPOSE: One freshness rule (owner's console audit, 2026-12-16): a value is current only while its
 *          newest data is younger than the age it may reach. The audit found Home's "Last test 2
 *          months ago" beside a green light. Home's health lights and the promise numbers (half their
 *          window, promiseTiles.ts) both ask this one function; nothing reads green past its age.
 */

const DAY_MS = 86_400_000

/** How old each Home health light's newest data may be before it stops reading green. */
export const HEALTH_MAX_AGE_MS: Readonly<Record<string, number>> = {
  // The site check runs several times a day.
  site: 2 * DAY_MS,
  // The report button: quiet up to 7 days, then silent (Apps › Last check-in).
  sdk: 7 * DAY_MS,
  // Tests on the app's code: a week without a run says nothing about today's code.
  ci: 7 * DAY_MS,
  // The setup's own test: two weeks.
  setup: 14 * DAY_MS,
}

/**
 * True when `at` is older than `maxAgeMs` at `now`. No time or no limit: not stale (there is nothing
 * to be old). An unreadable time is stale: it cannot be shown to be current.
 */
export function isStaleAt(at: string | null | undefined, maxAgeMs: number | null | undefined, now: number = Date.now()): boolean {
  if (!at || !maxAgeMs) return false
  const t = Date.parse(at)
  return !Number.isFinite(t) || now - t > maxAgeMs
}
