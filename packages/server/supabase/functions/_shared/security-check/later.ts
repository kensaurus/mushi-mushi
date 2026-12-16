/**
 * FILE: packages/server/supabase/functions/_shared/security-check/later.ts
 * PURPOSE: A "fix later" choice on a security finding (ADR 0095): kept in the
 *          report's custom_metadata.security_check.later, never a closed
 *          status, because the finding is real. Tiny and import-free, so the
 *          fix-worker and spend-down gates can honour it without the detectors.
 */

/** A "fix later" choice: until which day (YYYY-MM-DD, UTC), why, and when it was made. */
export interface SecLater {
  until: string
  reason: string | null
  at: string | null
}

export function laterOf(meta: Record<string, unknown> | null | undefined): SecLater | null {
  const l = ((meta ?? {}) as { security_check?: { later?: Record<string, unknown> } }).security_check?.later
  if (!l || typeof l.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(l.until)) return null
  return { until: l.until, reason: typeof l.reason === 'string' ? l.reason : null, at: typeof l.at === 'string' ? l.at : null }
}

/** True while a "fix later" date is still ahead (it ends at the start of that day, UTC). */
export function laterActive(later: SecLater | null, now: Date): boolean {
  return Boolean(later && Date.parse(`${later.until}T00:00:00Z`) > now.getTime())
}

/** The day a report set for later comes back, while it is still put off; null otherwise. */
export function putOffUntil(meta: Record<string, unknown> | null | undefined, now: Date): string | null {
  const l = laterOf(meta)
  return laterActive(l, now) ? l!.until : null
}

/**
 * A finding only a person may start a fix for: "made outside your migrations", where keeping or
 * removing each object is their call (custom_metadata.security_check.person_only, set by the scan).
 */
export function personOnly(meta: Record<string, unknown> | null | undefined): boolean {
  return ((meta ?? {}) as { security_check?: { person_only?: unknown } }).security_check?.person_only === true
}

/** Why only a person may start it: 'tenancy' (who can reach each tenant's data), else the drift choice. */
export function personOnlyWhy(meta: Record<string, unknown> | null | undefined): 'tenancy' | 'drift' | null {
  if (!personOnly(meta)) return null
  return ((meta ?? {}) as { security_check?: { person_why?: unknown } }).security_check?.person_why === 'tenancy' ? 'tenancy' : 'drift'
}
