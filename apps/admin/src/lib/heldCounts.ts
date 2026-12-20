/**
 * FILE: apps/admin/src/lib/heldCounts.ts
 * PURPOSE: The counts of Fixes › Shipped past a hold, and their one wording, shared by that page and
 *          Home's Needs you (lib/homeOwnerGates.ts). Only the facts registry, so Home reads it without the
 *          held-fixes client.
 */

import { factAttrs, factWords, heldNotReadSinceShip, heldShippedPastHold } from './facts'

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
  /**
   * Review 2026-12-16: the least the unread high-risk ones take to read, in minutes (each fix's own
   * time, summed by the server). Home and Sign-offs show this one number (lib/facts.ts). Older servers omit it.
   */
  highUnreadLeastMinutes?: number
  /** ADR 0142: shipped over 30 days ago and never read; inside the counts above. Older servers omit these. */
  agedOutUnread?: number
  /** Accepted by a verified person without reading, alone or after a clean sample: never a read. */
  acceptedUnread?: number
  acceptedSample?: number
}

/**
 * "16 of them high risk" or "16 of them high risk, 5 with no file list (risk unknown)": the one wording
 * Fixes › Shipped past a hold and Home use. The server counts a fix with no stored file list with the
 * high-risk ones (a person reads it; never low risk: console walk r8, 2026-12-11, #2a), and the line
 * names the two parts so neither is called the other.
 */
export function heldRiskWords(c: Pick<HeldCounts, 'highUnreviewed' | 'riskUnknownUnreviewed' | 'leadUnreviewed'>): string {
  // The same number as Home's card and headline (signOffs.ts leadCount): fixes that only change a check's
  // own baseline are said apart, once (live walk 2026-12-19: the card said 17 and this row said 18).
  const lead = Math.min(c.highUnreviewed, c.leadUnreviewed ?? c.highUnreviewed)
  const baseline = c.highUnreviewed - lead
  const unknown = Math.min(lead, c.riskUnknownUnreviewed ?? 0)
  const parts = [`${lead - unknown} of them high risk`]
  if (baseline > 0) parts.push(`${baseline} more that only ${baseline === 1 ? 'changes' : 'change'} a check's own baseline`)
  if (unknown > 0) parts.push(`${unknown} with no file list (risk unknown)`)
  return parts.join(', ')
}

/**
 * Review r9 #2: Holds' "62 shipped past a hold, 62 not read yet" sat beside Queue › Supervision's
 * "Shipped unread 78/78" and read as one count. They are two:
 *   - Supervision counts a read BEFORE the fix shipped, over every fix shipped in 30 days (78);
 *   - Holds counts a read AFTER it shipped ("I read it" on this page), over the held fixes that
 *     shipped in the same 30 days (62, a part of the 78: both read fix_attempts.shipped_at).
 * This page's words say "since they shipped"; Supervision's say "before".
 */
export function heldCountsLine(c: HeldCounts): { text: string; parts: Array<{ text: string; fact?: ReturnType<typeof factAttrs>; repeats?: boolean }> } {
  const past = heldShippedPastHold(c)
  const notRead = heldNotReadSinceShip(c)
  // Each registered fact in its own part, so the page tags it (lib/facts.ts, review 2026-12-16).
  // None read yet: both facts are the same number, so the page draws it once (`repeats`: for screen readers only).
  const repeats = c.unreviewed === c.shipped
  const parts: Array<{ text: string; fact?: ReturnType<typeof factAttrs>; repeats?: boolean }> = [
    { text: factWords('held.shipped_past_hold_30d', past), fact: factAttrs('held.shipped_past_hold_30d', past), repeats },
    { text: ', ', repeats },
    { text: factWords('held.not_read_since_ship_30d', notRead), fact: factAttrs('held.not_read_since_ship_30d', notRead) },
    { text: `, ${heldRiskWords(c)}` },
  ]
  if (c.agedOutUnread) parts.push({ text: `, ${c.agedOutUnread} shipped over 30 days ago` })
  const accepted = (c.acceptedUnread ?? 0) + (c.acceptedSample ?? 0)
  if (accepted > 0) parts.push({ text: ` · ${accepted} accepted without reading` })
  return { text: parts.map((p) => p.text).join(''), parts }
}

/** The line under it: where the held fixes sit among all shipped fixes. */
export const HELD_SCOPE = "A part of the fixes shipped in the last 30 days, and older ones nobody read: none leaves the list by getting old. Fixes › Supervision counts the fixes shipped before a person read them; this page counts a read after shipping."
