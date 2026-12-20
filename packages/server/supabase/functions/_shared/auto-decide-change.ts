/**
 * FILE: packages/server/supabase/functions/_shared/auto-decide-change.ts
 * PURPOSE: Why "Decide for me" (ADR 0055, auto-merge) was turned on or off, and by whom.
 *          Turning it on lets Mushi merge without a person, so it needs a reason; turning
 *          it off takes one if given. The reason goes into the audit row, and the merge
 *          queue panel reads the latest change back: "Paused by ke***@x.com at ...: why".
 */

/** Longest reason kept. */
export const AUTO_DECIDE_REASON_MAX = 300
/** Shortest reason accepted when turning it on. */
export const AUTO_DECIDE_REASON_MIN = 5

/** The reason sent with a change of autoDecide: required to turn it on, optional to turn it off. */
export function autoDecideReason(raw: unknown, turningOn: boolean): { ok: true; reason: string | null } | { ok: false; message: string } {
  if (raw !== undefined && raw !== null && typeof raw !== 'string') return { ok: false, message: 'reason is text.' }
  const reason = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, AUTO_DECIDE_REASON_MAX) : ''
  if (turningOn && reason.length < AUTO_DECIDE_REASON_MIN) {
    return { ok: false, message: `Say why Mushi Mushi may merge on its own for this app (${AUTO_DECIDE_REASON_MIN} to ${AUTO_DECIDE_REASON_MAX} characters). It goes to the audit log.` }
  }
  return { ok: true, reason: reason || null }
}

/** "ke***@example.com": never a whole address on screen. */
function maskAddress(email: string | null): string | null {
  if (!email) return null
  const at = email.indexOf('@')
  if (at <= 0) return '***'
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`
}

export interface AutoDecideChange {
  on: boolean
  by: string | null
  at: string
  reason: string | null
}

/** The latest Decide-for-me change of each app, from audit rows (newest first or any order). */
export function latestAutoDecideChanges(
  rows: ReadonlyArray<{ project_id: string | null; actor_email: string | null; actor_id?: string | null; created_at: string; metadata: unknown }>,
  /**
   * Names for actor ids (user-display.ts). A console change logs the user id and no email, so
   * the panel read "Turned on by someone" (walk r8 #41); the name wins over a masked address.
   */
  names?: ReadonlyMap<string, { name: string | null }>,
): Map<string, AutoDecideChange> {
  const out = new Map<string, AutoDecideChange>()
  for (const r of rows) {
    const m = (r.metadata ?? {}) as { auto_decide_enabled?: unknown; reason?: unknown }
    if (!r.project_id || typeof m.auto_decide_enabled !== 'boolean') continue
    const prev = out.get(r.project_id)
    if (prev && Date.parse(prev.at) >= Date.parse(r.created_at)) continue
    out.set(r.project_id, {
      on: m.auto_decide_enabled,
      by: (r.actor_id ? names?.get(r.actor_id)?.name : null) ?? maskAddress(r.actor_email),
      at: r.created_at,
      reason: typeof m.reason === 'string' && m.reason.trim() ? m.reason.trim() : null,
    })
  }
  return out
}
