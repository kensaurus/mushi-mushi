/**
 * FILE: apps/admin/src/lib/homeOwnerGates.ts
 * PURPOSE: Home's Needs you leads with the signed-in person's own gates, with counts (review r7
 *          S5, also r5 R5-1 and r6 R6-5; the lead, on the owner's delegation, 2026-12-11), so the
 *          owner learns everything waiting on them from Home alone:
 *
 *            1. Authenticator app: not set up → add it (Settings › Security); added but not
 *               counting yet → when it starts to count, in this browser's time.
 *            2. Fixes shipped past a hold, not read yet, with the high-risk count (the counts
 *               Fixes › Shipped past a hold shows).
 *            3. Mushi Mushi's own decisions waiting for an answer (platform operator, Mushi
 *               Mushi app only: lib/delegatedDecisions.ts).
 *
 *          1 and 2 come from the server (GET …/home `ownerGates`, only for members who can act);
 *          3 is generated into the console at build time.
 */

import type { NeedsYouItem, OwnerGateItem } from './projectHome'

const ORDER: Record<string, number> = { gate_authenticator: 0, gate_held_ships: 1, delegated_decisions: 2 }

/** "Dec 11, 14:05" in this browser's time, the words Settings › Security uses (lib/personProof.ts). */
function localWhen(iso: string): string | null {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** One server gate as a Needs you row. A waiting authenticator app says when it counts, in local time. */
function gateRow(g: OwnerGateItem): NeedsYouItem {
  const when = g.id === 'gate_authenticator' && g.state === 'waiting' && g.countsFrom ? localWhen(g.countsFrom) : null
  return {
    id: g.id,
    impact: 0,
    text: when ? `Your new authenticator app counts from ${when}. Confirm it from the email to use it now.` : g.text,
    action: g.action,
    ...(typeof g.count === 'number' ? { count: g.count } : {}),
  }
}

/** The gates in the order the owner clears them: the authenticator unlocks the other two. */
export function ownerGateRows(server: readonly OwnerGateItem[] | null | undefined, decisions: NeedsYouItem | null): NeedsYouItem[] {
  const rows = [...(server ?? []).map(gateRow), ...(decisions ? [decisions] : [])]
  return rows.sort((a, b) => (ORDER[a.id] ?? 9) - (ORDER[b.id] ?? 9))
}
