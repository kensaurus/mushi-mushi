/**
 * FILE: packages/server/supabase/functions/_shared/waiting-on-owner.ts
 * PURPOSE: A per-report "waiting on the owner, don't retry" hold (lost-bugs gap 12, 2026-12-06).
 *
 *          Some bugs only the owner can move (a payment account step, a store setting): an
 *          automatic fix keeps retrying them week after week, and the only way to stop it was the
 *          app-wide autonomy dial. A person sets this on one report, with a reason; while it is set
 *          no lane picks the report from its ranked list and no automatic cloud fix starts. A
 *          person can still start a fix or queue it to a lane themselves. Stored in
 *          reports.custom_metadata.waiting_on_owner = { since, by, reason }.
 */

export interface WaitingOnOwner {
  since: string
  by: string | null
  reason: string | null
}

/** The hold on a report, or null. */
export function waitingOnOwner(meta: Record<string, unknown> | null | undefined): WaitingOnOwner | null {
  const w = (meta ?? {})['waiting_on_owner'] as Partial<WaitingOnOwner> | null | undefined
  if (!w || typeof w !== 'object' || typeof w.since !== 'string') return null
  return { since: w.since, by: typeof w.by === 'string' ? w.by : null, reason: typeof w.reason === 'string' ? w.reason : null }
}

export const WAITING_ON_OWNER_REASON = 'Skipped: this bug waits on the owner, so Mushi Mushi does not retry it on its own. Start a fix yourself, or clear the hold.'

export type WaitingOnOwnerUpdate = { set: true; reason: string | null } | { set: false }

/**
 * The PATCH field `waiting_on_owner`: `null` or `false` clears the hold; `true` or
 * `{ reason }` sets it. Absent means no change; anything else is invalid.
 */
export function parseWaitingOnOwnerUpdate(v: unknown): WaitingOnOwnerUpdate | undefined | 'invalid' {
  if (v === undefined) return undefined
  if (v === null || v === false) return { set: false }
  if (v === true) return { set: true, reason: null }
  if (typeof v === 'object' && !Array.isArray(v)) {
    const r = (v as { reason?: unknown }).reason
    if (r === undefined || r === null) return { set: true, reason: null }
    if (typeof r !== 'string' || r.trim().length > 1000) return 'invalid'
    return { set: true, reason: r.trim() || null }
  }
  return 'invalid'
}

/** custom_metadata with the hold set or cleared; every other key is kept. */
export function withWaitingOnOwner(
  meta: Record<string, unknown> | null | undefined,
  change: WaitingOnOwnerUpdate,
  by: string | null,
  nowIso: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(meta ?? {}) }
  if (change.set) next.waiting_on_owner = { since: nowIso, by, reason: change.reason }
  else delete next.waiting_on_owner
  return next
}
