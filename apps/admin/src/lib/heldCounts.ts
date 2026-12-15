/**
 * FILE: apps/admin/src/lib/heldCounts.ts
 * PURPOSE: The counts of Fixes › Shipped past a hold, and their one wording, shared by that page and
 *          Home's Needs you (lib/homeOwnerGates.ts). No imports, so Home reads it without the
 *          held-fixes client.
 */

/** The counts the server sends with the list (and alone for Home). `high` includes `riskUnknown`. */
export interface HeldCounts {
  shipped: number
  unreviewed: number
  high: number
  highUnreviewed: number
  /** Absent from an older server. */
  riskUnknown?: number
  riskUnknownUnreviewed?: number
  /** r4 P1-5: unread with unknown risk or high risk in tier 1–2; Home leads with these. Older servers omit it. */
  leadUnreviewed?: number
  /** r4 P0-1: a verified "fine" on a high-risk fix given without opening its diff (not a read). */
  acknowledged?: number
}

/**
 * "16 of them high risk" or "16 of them high risk, 5 with no file list (risk unknown)": the one wording
 * Fixes › Shipped past a hold and Home use. The server counts a fix with no stored file list with the
 * high-risk ones (a person reads it; never low risk: console walk r8, 2026-12-11, #2a), and the line
 * names the two parts so neither is called the other.
 */
export function heldRiskWords(c: Pick<HeldCounts, 'highUnreviewed' | 'riskUnknownUnreviewed'>): string {
  const unknown = Math.min(c.highUnreviewed, c.riskUnknownUnreviewed ?? 0)
  const known = `${c.highUnreviewed - unknown} of them high risk`
  return unknown > 0 ? `${known}, ${unknown} with no file list (risk unknown)` : known
}

/**
 * Review r9 #2: Holds' "62 shipped past a hold, 62 not read yet" sat beside Queue › Supervision's
 * "Shipped unread 78/78" and read as one count. They are two:
 *   - Supervision counts a read BEFORE the fix shipped, over every fix shipped in 30 days (78);
 *   - Holds counts a read AFTER it shipped ("I read it" on this page), over the held fixes that
 *     shipped in the same 30 days (62, a part of the 78: both read fix_attempts.shipped_at).
 * This page's words say "since they shipped"; Supervision's say "before".
 */
export function heldCountsLine(c: HeldCounts): string {
  return `${c.shipped} shipped past a hold, ${c.unreviewed} not read since ${c.unreviewed === 1 ? 'it' : 'they'} shipped, ${heldRiskWords(c)}`
}

/** The line under it: where the held fixes sit among all shipped fixes. */
export const HELD_SCOPE = "A part of the fixes shipped in the last 30 days. Fixes › Supervision counts the fixes shipped before a person read them; this page counts a read after shipping."
