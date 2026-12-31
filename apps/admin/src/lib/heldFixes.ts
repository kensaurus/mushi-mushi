/**
 * FILE: apps/admin/src/lib/heldFixes.ts
 * PURPOSE: Fixes, Shipped past a hold (review r3 P0-2; D22 as changed by the lead, on the owner's
 *          delegation, 2026-12-10): fixes the AI review held that shipped inside a batch with no
 *          person deciding. GET /v1/admin/projects/:id/held-fixes lists them (high-risk first);
 *          POST …/held-fixes/:attemptId/decide records a person's "fine" or "needs a fix". A batch's
 *          "Resolved" line never clears a hold: only a person's decision here does.
 *
 *          R4-2 (the lead's decision, on the owner's delegation, 2026-12-10): "fine" needs a fresh
 *          check ("Verify it's you", lib/personProof.ts) and is refused without one;
 *          "needs a fix" without one is saved, not counted as the person's. POST
 *          …/held-fixes/decide-batch decides many with one check.
 */

import { apiFetch } from './supabase'
import type { ApiResult } from './apiEnvelope'
import { automationField } from './automatedBrowser'
import type { StatusWordState } from './statusWords'
import type { HeldCounts } from './heldCounts'
import type { ReviewTimeBucket } from './diffRead'
import { BROKE_AFTER_MERGE, CAME_BACK } from './facts'
export { HELD_SCOPE, heldCountsLine } from './heldCounts'

/**
 * Where a held fix stands with a person. 'acknowledged' (review r4 P0-1): a verified "fine" on a
 * high-risk fix given without opening its diff; recorded, never a read, so it still waits.
 * 'accepted_*' (ADR 0142): a verified person let it stay without reading it: settled, never a read.
 */
type HoldPerson = 'cleared' | 'needs_fix' | 'acknowledged' | 'accepted_unread' | 'accepted_sample' | null

/** One finding of the AI review on a held fix (server `HeldFinding`, hold-decisions-db.ts). */
export interface HeldFinding {
  severity: 'blocker' | 'major' | 'minor'
  file: string | null
  line: number | null
  issue: string
}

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
  /**
   * The AI review's findings, blocker first (server 2026-12-14+; absent from an older server, which
   * is not "no findings"). Model output from untrusted input: shown as the reviewer's words.
   */
  findings?: HeldFinding[]
  /** The review's "a person decides this" sentence (model output, as above). */
  needsHumanDecision?: string | null
  /** The one check that would settle a cause the review could not prove (model output; absent: older server). */
  causeCheck?: string | null
  /** How long the diff takes to read (ADR 0124 buckets); null: not known; absent: older server. */
  readBucket?: ReviewTimeBucket | null
  readBasis?: 'contract' | 'file_list' | null
  /** High risk, or risk unknown: a person reads it either way. */
  high: boolean
  /** No file list was stored, so the risk is unknown (r8 #2a); absent from an older server. */
  riskUnknown?: boolean
  areas: string[]
  highFiles: string[]
  /** r4 P1-5: 1 sign-in, payments, the database, server functions…; 2 dependencies, deploy config; 3 a check's own baseline. */
  riskTier?: 1 | 2 | 3 | null
  person: HoldPerson
  decidedAt: string | null
  note: string | null
  /**
   * R4-2: a decision on this head nobody verified, or an AI agent's own account made
   * (`evidence` 'agent_account'): recorded, not counted (null otherwise; absent from older servers).
   */
  unverified?: { outcome: 'fine' | 'needs_fix'; decidedAt: string | null; note: string | null; evidence?: 'console_unverified' | 'console_session' | 'agent_account' | null } | null
  /** Its bug returned, or the merge broke something: it sorts first. */
  cameBack: boolean
  /** The same bug was seen again after the fix went live; absent from an older server. */
  bugBack?: boolean
  /** Shipped over 30 days ago and never read. */
  agedOut?: boolean
  /** Undone by a merged revert: nothing left to read. */
  reverted?: boolean
  pending: boolean
}

export interface HeldFixesData {
  projectId: string
  days: number
  rows: HeldFixRow[]
  counts: HeldCounts
}

export type HeldFilter = 'unread' | 'sample' | 'all'

/** The rows a filter shows: "Not read yet" keeps the ones no person decided (and the one a link opened). */
export function heldRowsShown(rows: readonly HeldFixRow[], filter: HeldFilter, focus: string | null, sample: ReadonlySet<string> = new Set()): HeldFixRow[] {
  if (filter === 'all') return [...rows]
  if (filter === 'sample') return rows.filter((r) => sample.has(r.attemptId))
  return rows.filter((r) => heldUnread(r) || r.attemptId === focus)
}

/**
 * May this row be picked for "I read them: fine" (one check for many)? Only an undecided low-risk
 * one (review r4 P0-1): a high-risk or unknown-risk fix is decided on its own after reading its diff,
 * and the server refuses it in a batch.
 */
export function heldPickable(r: Pick<HeldFixRow, 'person' | 'high' | 'reverted'>): boolean {
  return r.person === null && !r.high && !r.reverted
}

/** Still waiting for a person's read: nobody decided, or a "fine" was given without opening the diff. */
export function heldUnread(r: Pick<HeldFixRow, 'person' | 'reverted'>): boolean {
  return !r.reverted && (r.person === null || r.person === 'acknowledged')
}

/** One status word per row: a person decided (OK), said it needs a fix (Blocks), or nobody did yet (Needs you). */
export function heldRowState(r: Pick<HeldFixRow, 'person' | 'reverted'>): StatusWordState {
  // Accepted without reading is settled, and still nobody checked it.
  if (r.person === 'accepted_unread' || r.person === 'accepted_sample') return 'not_checked'
  if (r.reverted && r.person !== 'needs_fix') return 'ok'
  // An acknowledged "fine" still waits for a read (r4 P0-1).
  return r.person === 'cleared' ? 'ok' : r.person === 'needs_fix' ? 'blocks' : 'needs_you'
}

/** "fine", "needs a fix", or what is still owed, in plain words. */
export function heldPersonWords(r: Pick<HeldFixRow, 'person' | 'pending' | 'unverified' | 'reverted'>): string {
  if (r.person === 'accepted_unread') return 'A person accepted it without reading it (verified), so it is not counted as read'
  if (r.person === 'accepted_sample') return 'Nobody read it: a person accepted it after a clean sample (verified)'
  if (r.reverted && (r.person === null || r.person === 'acknowledged')) return 'Reverted since, so nothing is left to read'
  if (r.person === 'cleared') return 'A person said fine (verified)'
  if (r.person === 'needs_fix') return 'A person said it needs a fix (verified)'
  if (r.person === 'acknowledged') return 'Said fine without opening the diff, so not counted as read. Open the diff, then decide again'
  // R4-2: an AI agent's own account (the owner's decision, 2026-12-10): shown as the agent's, never a person's.
  if (r.unverified?.outcome === 'needs_fix' && r.unverified.evidence === 'agent_account') {
    return 'An agent account (Claude) said it needs a fix, so it still waits for a person'
  }
  // R4-2: saved in the console without the check: shown, not counted, still waiting for a person.
  if (r.unverified?.outcome === 'needs_fix') return 'Someone in the console said it needs a fix (not verified), so it still waits for a verified person'
  return r.pending ? 'Waiting in a batch: a person decides before it merges' : 'Nobody read it yet'
}

/** "Fix #1414 shipped in #1418" (or "Fix #1414, not shipped yet"). */
export function heldShipLine(r: Pick<HeldFixRow, 'prNumber' | 'batchPrNumber' | 'pending'>): string {
  const fix = r.prNumber ? `Fix #${r.prNumber}` : 'The fix'
  if (r.pending) return `${fix}, not shipped yet`
  return r.batchPrNumber ? `${fix} shipped in #${r.batchPrNumber}` : `${fix} shipped`
}

/**
 * Why a fix no longer stands, or null when it does. "Came back" only when the bug was seen again
 * (lib/facts.ts CAME_BACK); otherwise the merge broke something, which is also all an older server can say.
 */
export function heldUndoneWords(r: Pick<HeldFixRow, 'cameBack' | 'bugBack'>): string | null {
  if (!r.cameBack) return null
  return r.bugBack ? `The bug ${CAME_BACK.words} after it shipped` : BROKE_AFTER_MERGE.name
}

export function verdictWords(v: HeldFixRow['verdict']): string {
  return v === 'fix_first' ? 'AI review: fix first' : 'AI review: hold'
}

/** What each tier means, in a few words (r4 P1-5). */
const TIER_WORDS: Readonly<Record<1 | 2 | 3, string>> = {
  1: 'sign-in, money, data or server code',
  2: 'dependencies or deploy settings',
  3: "only a check's own baseline or settings",
}

/**
 * Why a row is high risk (r4 P1-5): "High risk, sign-in, money, data or server code: sign-in
 * (src/lib/auth/session.ts and 2 more)". The tier says how serious; the areas and the first file say why.
 */
export function riskLine(r: Pick<HeldFixRow, 'high' | 'areas' | 'highFiles' | 'riskUnknown' | 'riskTier'>): string | null {
  if (r.riskUnknown) return 'Risk unknown: no file list was stored for this fix. Read the diff.'
  if (!r.high) return null
  const areas = r.areas.slice(0, 3).join(', ') || 'a sensitive area'
  const first = r.highFiles[0]
  const more = r.highFiles.length > 1 ? ` and ${r.highFiles.length - 1} more` : ''
  const tier = r.riskTier ? `, ${TIER_WORDS[r.riskTier]}` : ''
  return `High risk${tier}: ${areas}${first ? ` (${first}${more})` : ''}`
}

/** The short tag a queue row shows (r4 P1-5): the tier says why without opening the fix. */
export function riskTag(r: Pick<HeldFixRow, 'high' | 'riskUnknown' | 'riskTier' | 'areas'>): string | null {
  if (r.riskUnknown) return 'Risk unknown'
  if (!r.high) return null
  if (r.riskTier === 3) return "High risk: a check's baseline"
  return r.areas[0] ? `High risk: ${r.areas[0]}` : 'High risk'
}

export interface DecideResult {
  ok: boolean
  error?: string
  reopened?: boolean
  rechecked?: number[]
  /** A person's check proved it (R4-2). */
  verified?: boolean
  /** r4 P0-1: false when a high-risk "fine" was given without opening the diff (acknowledged, not read). */
  read?: boolean
}

type DecideData = { reopened?: boolean; rechecked?: number[]; verified?: boolean; read?: boolean }

/** Record a person's decision ("needs_fix" needs a note); `personProof` after "Verify it's you". A new request each call. */
export function decideHeldFixRequest(projectId: string, attemptId: string, outcome: 'fine' | 'needs_fix', note: string | null, personProof = false): Promise<ApiResult<DecideData>> {
  return apiFetch<DecideData>(`/v1/admin/projects/${projectId}/held-fixes/${attemptId}/decide`, {
    method: 'POST',
    body: JSON.stringify({ outcome, ...(note ? { note } : {}), ...(personProof ? { personProof: true } : {}), ...automationField() }),
  })
}

export function decideResultOf(res: ApiResult<DecideData>): DecideResult {
  if (!res.ok) return { ok: false, error: res.error?.message ?? 'The decision was not saved.' }
  return { ok: true, reopened: res.data?.reopened ?? false, rechecked: res.data?.rechecked ?? [], verified: res.data?.verified === true, read: res.data?.read !== false }
}

/** At most this many in one check (the server's PROOF_ITEMS_MAX). */
export const HELD_BATCH_MAX = 50

interface BatchItemResult {
  attemptId: string
  ok: boolean
  verified?: boolean
  reopened?: boolean
  message?: string
}

type BatchData = { results?: BatchItemResult[]; verified?: boolean }

/** "Fine" for many held fixes with one check (decide-batch). A new request each call. */
export function decideHeldBatchRequest(projectId: string, attemptIds: readonly string[], personProof: boolean): Promise<ApiResult<BatchData>> {
  return apiFetch<BatchData>(`/v1/admin/projects/${projectId}/held-fixes/decide-batch`, {
    method: 'POST',
    body: JSON.stringify({
      items: attemptIds.slice(0, HELD_BATCH_MAX).map((attemptId) => ({ attemptId, outcome: 'fine' })),
      ...(personProof ? { personProof: true } : {}),
      ...automationField(),
    }),
  })
}

/** "3 saved." or "2 saved · 1 not: <why>". */
export function batchOutcomeWords(results: readonly BatchItemResult[]): string {
  const ok = results.filter((r) => r.ok).length
  const failed = results.filter((r) => !r.ok)
  if (failed.length === 0) return `${ok} saved.`
  return `${ok} saved · ${failed.length} not: ${failed[0]!.message ?? 'Not recorded.'}`
}

/** The title a held fix goes by in the "Verify it's you" list. */
export function heldItemWords(r: Pick<HeldFixRow, 'reportTitle' | 'prNumber'>): string {
  return `${r.prNumber ? `Fix #${r.prNumber}: ` : ''}${r.reportTitle ?? 'Untitled bug'}`
}
