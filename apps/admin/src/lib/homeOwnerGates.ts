/**
 * FILE: apps/admin/src/lib/homeOwnerGates.ts
 * PURPOSE: Home's Needs you leads with the signed-in person's own gates, with counts (review r7
 *          S5, also r5 R5-1 and r6 R6-5; the lead, on the owner's delegation, 2026-12-11), so the
 *          owner learns everything waiting on them from Home alone:
 *
 *            1. Authenticator app: not set up → add it (Settings › Security); added but not
 *               counting yet → when it starts to count, in this browser's time (or, never
 *               announced, to finish adding it). Only while something waits that needs it (the
 *               lead's decision, on the owner's delegation, 2026-12-11): fixes shipped past a hold
 *               not read yet, decisions waiting, or a Needs you row whose action needs a fresh
 *               check (PERSON_GATED). Nothing to sign off: no row, no nag.
 *            2. Fixes shipped past a hold and not read since, with the high-risk count (the counts
 *               Sign-offs shows; Home's Sign-offs line replaces this row while a high-risk one waits).
 *            3. Mushi Mushi's own decisions waiting for an answer (platform operator, Mushi
 *               Mushi app only: lib/delegatedDecisions.ts).
 *
 *          1 comes with Home (GET …/home `ownerGates`, only for members who can act); 2 is its own
 *          read, GET …/held-fixes?view=counts (api-more: the page's own counts, whose risk
 *          classifier does not fit api-ext's upload budget); 3 is generated into the console at
 *          build time.
 */

import type { NeedsYouItem, OwnerGateItem } from './projectHome'
import { factorCountsFrom } from './personProof'
import { heldRiskWords, type HeldCounts } from './heldCounts'
import { factAttrs, factWords, heldNotReadSinceShip } from './facts'
import { SIGN_OFFS_PATH } from './signOffs'

/**
 * Needs you rows whose action needs "Verify it's you" (an authenticator app): approving a merge
 * request (approve_merge), merging a fix or a batch from Fixes (merge, merge_batch, queue_merge),
 * deciding a held PR (pipeline hold).
 */
const PERSON_GATED: ReadonlySet<string> = new Set(['approvals_waiting', 'fixes_need_you', 'pipeline_hold', 'pipeline_not_queued'])

/** GET …/held-fixes?view=counts: the counts Fixes › Shipped past a hold shows. */
export interface HeldShipCounts {
  counts?: HeldCounts
}

/** The path Home reads for the held-fixes row; null for someone who cannot act on them. */
export function heldCountsPath(projectId: string | null, canAct: boolean): string | null {
  return projectId && canAct ? `/v1/admin/projects/${projectId}/held-fixes?view=counts` : null
}

/**
 * The held-fixes row, in the words of Fixes › Shipped past a hold ("N shipped past a hold, N not
 * read since they shipped, N of them high risk": heldCounts.ts heldCountsLine, review r9 #2); none
 * when every one was read. Counts the server did not send
 * give no row (the caller marks the read as failed): never "0 not read".
 */
export function heldShipsGate(data: HeldShipCounts | null, projectId: string): NeedsYouItem | null {
  const c = data?.counts
  if (!c || !(c.unreviewed > 0)) return null
  const n = c.unreviewed
  return {
    id: 'gate_held_ships',
    impact: 0,
    count: n,
    text: 'Read the fixes that shipped past a hold',
    // The fact's one wording (lib/facts.ts), as Sign-offs says it.
    detail: `${factWords('held.not_read_since_ship_30d', heldNotReadSinceShip(c))}, ${heldRiskWords(c)}.`,
    fact: factAttrs('held.not_read_since_ship_30d', heldNotReadSinceShip(c)),
    action: { label: 'Read them', to: `${SIGN_OFFS_PATH}?project=${encodeURIComponent(projectId)}` },
  }
}

const ORDER: Record<string, number> = { gate_authenticator: 0, gate_held_ships: 1, delegated_decisions: 2 }

/** "Dec 11, 14:05" in this browser's time, the words Settings › Security uses (lib/personProof.ts). */
function localWhen(iso: string): string | null {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** One server gate as a Needs you row. A waiting authenticator app says when it counts, in local time. */
function gateRow(g: OwnerGateItem): NeedsYouItem {
  const from = g.state === 'waiting' && g.alertedAt ? factorCountsFrom({ counts: false, alertedAt: g.alertedAt, confirmedAt: null }) : null
  const when = from ? localWhen(from.toISOString()) : null
  return {
    id: g.id,
    impact: 0,
    text: when ? `Your new authenticator app counts from ${when}. Confirm it from the email to use it now.` : g.text,
    action: g.action,
  }
}

/**
 * The gates in the order the owner clears them: the authenticator unlocks the other two. The
 * authenticator row shows only while something needs it: a held-fixes or decisions row, or a
 * Needs you row (`needsYouIds`) whose action needs a fresh check.
 */
export function ownerGateRows(
  server: readonly OwnerGateItem[] | null | undefined,
  held: NeedsYouItem | null,
  decisions: NeedsYouItem | null,
  needsYouIds: readonly string[] = [],
): NeedsYouItem[] {
  const needed = !!held || !!decisions || needsYouIds.some((id) => PERSON_GATED.has(id))
  const fromServer = (server ?? []).filter((g) => g.id !== 'gate_authenticator' || needed)
  const rows = [...fromServer.map(gateRow), ...(held ? [held] : []), ...(decisions ? [decisions] : [])]
  return rows.sort((a, b) => (ORDER[a.id] ?? 9) - (ORDER[b.id] ?? 9))
}
