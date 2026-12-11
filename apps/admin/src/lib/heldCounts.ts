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
