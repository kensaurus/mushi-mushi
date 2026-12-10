/**
 * FILE: apps/admin/src/lib/heldFixes.ts
 * PURPOSE: Fixes, Shipped past a hold (review r3 P0-2; D22 as changed by the lead, on the owner's
 *          delegation, 2026-12-10): fixes the AI review held that shipped inside a batch with no
 *          person deciding. GET /v1/admin/projects/:id/held-fixes lists them (high-risk first);
 *          POST …/held-fixes/:attemptId/decide records a person's "fine" or "needs a fix". A batch's
 *          "Resolved" line never clears a hold: only a person's decision here does.
 */

import { apiFetch } from './supabase'
import { automationField } from './automatedBrowser'
import type { StatusWordState } from './statusWords'

export type HoldPerson = 'cleared' | 'needs_fix' | null

export interface HeldFixRow {
  attemptId: string
  reportId: string
  reportTitle: string | null
  prNumber: number | null
  prUrl: string | null
  diffUrl: string | null
  batchPrNumber: number | null
  batchPrUrl: string | null
  shippedAt: string | null
  verdict: 'hold' | 'fix_first' | null
  reviewSummary: string | null
  high: boolean
  areas: string[]
  highFiles: string[]
  person: HoldPerson
  decidedAt: string | null
  note: string | null
  cameBack: boolean
  pending: boolean
}

export interface HeldFixesData {
  projectId: string
  days: number
  rows: HeldFixRow[]
  counts: { shipped: number; unreviewed: number; high: number; highUnreviewed: number }
}

export type HeldFilter = 'unread' | 'all'

/** The rows a filter shows: "Not read yet" keeps the ones no person decided (and the one a link opened). */
export function heldRowsShown(rows: readonly HeldFixRow[], filter: HeldFilter, focus: string | null): HeldFixRow[] {
  if (filter === 'all') return [...rows]
  return rows.filter((r) => r.person === null || r.attemptId === focus)
}

/** One status word per row: a person decided (OK), said it needs a fix (Blocks), or nobody did yet (Needs you). */
export function heldRowState(r: Pick<HeldFixRow, 'person'>): StatusWordState {
  return r.person === 'cleared' ? 'ok' : r.person === 'needs_fix' ? 'blocks' : 'needs_you'
}

/** "fine", "needs a fix", or what is still owed, in plain words. */
export function heldPersonWords(r: Pick<HeldFixRow, 'person' | 'pending'>): string {
  if (r.person === 'cleared') return 'A person said fine'
  if (r.person === 'needs_fix') return 'A person said it needs a fix'
  return r.pending ? 'Waiting in a batch: a person decides before it merges' : 'Nobody read it yet'
}

/** "Fix #1414 shipped in #1418" (or "Fix #1414, not shipped yet"). */
export function heldShipLine(r: Pick<HeldFixRow, 'prNumber' | 'batchPrNumber' | 'pending'>): string {
  const fix = r.prNumber ? `Fix #${r.prNumber}` : 'The fix'
  if (r.pending) return `${fix}, not shipped yet`
  return r.batchPrNumber ? `${fix} shipped in #${r.batchPrNumber}` : `${fix} shipped`
}

export function verdictWords(v: HeldFixRow['verdict']): string {
  return v === 'fix_first' ? 'AI review: fix first' : 'AI review: hold'
}

/** "High risk: sign-in, dependencies (src/lib/auth/session.ts and 2 more)". */
export function riskLine(r: Pick<HeldFixRow, 'high' | 'areas' | 'highFiles'>): string | null {
  if (!r.high) return null
  const areas = r.areas.slice(0, 3).join(', ') || 'a sensitive area'
  const first = r.highFiles[0]
  const more = r.highFiles.length > 1 ? ` and ${r.highFiles.length - 1} more` : ''
  return `High risk: ${areas}${first ? ` (${first}${more})` : ''}`
}

export interface DecideResult {
  ok: boolean
  error?: string
  reopened?: boolean
  rechecked?: number[]
}

/** Record a person's decision. "needs_fix" needs a note (what is wrong). */
export async function decideHeldFix(projectId: string, attemptId: string, outcome: 'fine' | 'needs_fix', note: string | null): Promise<DecideResult> {
  const res = await apiFetch<{ reopened?: boolean; rechecked?: number[] }>(`/v1/admin/projects/${projectId}/held-fixes/${attemptId}/decide`, {
    method: 'POST',
    body: JSON.stringify({ outcome, ...(note ? { note } : {}), ...automationField() }),
  })
  if (!res.ok) return { ok: false, error: res.error?.message ?? 'The decision was not saved.' }
  return { ok: true, reopened: res.data?.reopened ?? false, rechecked: res.data?.rechecked ?? [] }
}
