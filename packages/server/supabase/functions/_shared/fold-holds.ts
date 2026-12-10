/**
 * FILE: packages/server/supabase/functions/_shared/fold-holds.ts
 * PURPOSE: A fix the AI review held must not ride a batch pull request unseen (N6, ADR 0124, 0132).
 *
 * 2026-12-07: fix #1414 (report 156e1414) ended on "hold". Batch #1418 changed every one of its
 * four files but listed no "Mushi report:" line, so the Mushi check said "Folded fixes: none
 * listed"; #1414 was closed as "Folded into #1418" eight minutes after #1418 merged. Nothing
 * recorded that a held fix shipped with no person deciding.
 *
 *   - Before the merge (pr-check-db.ts): a Mushi fix PR, open or closed in the last week without
 *     shipping, whose latest AI review said hold or fix first, and whose every file the batch
 *     changes, is a member the batch did not list. The check holds until the batch lists it (then
 *     the usual "Resolved" rule applies) or says "Not in this batch: #N".
 *   - After the merge (fix-merge.ts): a fix shipped inside a batch past a hold, with no person's
 *     decision on record, says so on its timeline (pending: a person should look) instead of a plain
 *     "Shipped in #N".
 *
 * 2026-12-10 (review r3 P0-2; D22 as changed by the lead, on the owner's delegation): in 31 days
 * 202 held fixes shipped inside batches with no person deciding, 49 of them on a high-risk path.
 * A fold agent's "Resolved <id>" line no longer clears a hold. Only a person's decision does:
 * fix_hold_decisions.outcome 'fine', from a signed-in console session, on the head being shipped
 * (personClearedHold). The "Resolved" line is still read, and shown as the batch's explanation.
 *
 * Pure: no Deno or database imports, so vitest imports it directly.
 */

import { needFromPaths, type DiffReadNeed } from './diff-read-gate.ts'

/** AI review verdicts that stop a fix from merging as it is. */
export const HELD_VERDICTS = ['hold', 'fix_first'] as const
export type HeldVerdict = (typeof HELD_VERDICTS)[number]

export function isHeldVerdict(v: unknown): v is HeldVerdict {
  return typeof v === 'string' && (HELD_VERDICTS as readonly string[]).includes(v)
}

/** How far back a closed, unshipped fix PR still counts as a possible unlisted member. */
export const UNLISTED_CLOSED_WINDOW_MS = 7 * 24 * 3600_000
/** Candidate fix PRs read per check (newest first), and of those, file lists read from GitHub. */
export const UNLISTED_CANDIDATES_MAX = 12
export const UNLISTED_FILE_READS_MAX = 6

/** "Not in this batch: #1414" (also "#1414 is not in this batch"): the batch says it does not carry that fix. */
const NOT_IN_BATCH = /not\s+in\s+this\s+batch\s*:?\s*((?:#\d{1,6}(?:\s*(?:,|;|\band\b)\s*)?)+)|#(\d{1,6})\s+is\s+not\s+in\s+this\s+batch/gi

export function notInBatchNumbers(text: string | null | undefined): Set<number> {
  const out = new Set<number>()
  for (const m of (text ?? '').matchAll(NOT_IN_BATCH)) {
    if (m[2]) out.add(Number(m[2]))
    for (const n of (m[1] ?? '').matchAll(/#(\d{1,6})/g)) out.add(Number(n[1]))
  }
  return out
}

/**
 * Does the batch change every file of the member fix PR? An empty or unread file list is no
 * evidence (false): a fix whose files Mushi cannot see is never named as carried.
 */
export function carriesEveryFile(memberFiles: readonly string[] | null | undefined, batchFiles: ReadonlySet<string>): boolean {
  if (!memberFiles || memberFiles.length === 0) return false
  return memberFiles.every((f) => batchFiles.has(f))
}

/** "kensaurus/mushi-mushi" of a PR URL, lower case; null when it is not a GitHub PR URL. */
export function repoOfPullUrl(url: string | null | undefined): string | null {
  const m = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/\d+/i.exec(url ?? '')
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null
}

const VERDICT_WORDS: Record<HeldVerdict, string> = { hold: 'hold', fix_first: '"fix first"' }

/** A person's decision on the hold of one attempt (a fix_hold_decisions row). */
export interface HoldDecision {
  outcome: 'fine' | 'needs_fix' | null
  /** Only 'console_session' is a person's (API keys, MCP and automated consoles never record one). */
  evidence: string | null
  /** The attempt's head when the person decided. */
  headSha: string | null
  decidedAt: string | null
  decidedBy?: string | null
  note?: string | null
}

/** The table and columns a reader selects for holdDecisionFromRow (migration 20261216130000). */
export const HOLD_DECISION_TABLE = 'fix_hold_decisions'
export const HOLD_DECISION_COLUMNS = 'fix_attempt_id, outcome, evidence, head_sha, decided_at, decided_by, note'

/** A fix_hold_decisions row; null when there is none or its outcome is not one we know. */
export function holdDecisionFromRow(row: Record<string, unknown> | null | undefined): HoldDecision | null {
  if (!row) return null
  const outcome = row.outcome === 'fine' || row.outcome === 'needs_fix' ? row.outcome : null
  if (!outcome) return null
  const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)
  return {
    outcome,
    evidence: str(row.evidence),
    headSha: str(row.head_sha),
    decidedAt: str(row.decided_at),
    decidedBy: str(row.decided_by),
    note: str(row.note),
  }
}

/**
 * Where a held fix stands with a person, on the head being shipped:
 *   cleared    a person said fine, from a signed-in console, on this head
 *   needs_fix  a person said it needs a fix, on this head
 *   null       no person decided on this head (a decision on an older commit, an API key's or an
 *              automated console's word, or a batch's "Resolved" line never counts)
 * Deny by default: anything missing or unreadable is null.
 */
export type HoldState = 'cleared' | 'needs_fix' | null

export function holdState(d: HoldDecision | null | undefined, head: string | null | undefined): HoldState {
  if (!d || d.evidence !== 'console_session' || !d.outcome) return null
  // Pinned to the head: a "fine" on an older commit says nothing about the code that ships now.
  if ((d.headSha ?? null) !== (head ?? null)) return null
  return d.outcome === 'fine' ? 'cleared' : 'needs_fix'
}

/** The one predicate the Mushi check, the timeline, the console list and N6 share. */
export function personClearedHold(d: HoldDecision | null | undefined, head: string | null | undefined): boolean {
  return holdState(d, head) === 'cleared'
}

/**
 * The timeline event for a fix that shipped inside batch #n. Past a hold that no person cleared it
 * waits for a person and says so; otherwise it is the plain "Shipped in #n".
 */
export function shippedInBatchEvent(n: number, latestVerdict: string | null | undefined, person: HoldState): {
  status: 'ok' | 'pending'
  label: string
  pastHold: HeldVerdict | null
} {
  if (!isHeldVerdict(latestVerdict)) return { status: 'ok', label: `Shipped in #${n}`, pastHold: null }
  if (person === 'cleared') return { status: 'ok', label: `Shipped in #${n}; a person decided the AI review's ${VERDICT_WORDS[latestVerdict]}`, pastHold: null }
  // 'pending', like the other "needs a person" events ("CI failed after the merge: needs a person").
  return {
    status: 'pending',
    label: person === 'needs_fix'
      ? `Shipped in #${n} though a person said it needs a fix`
      : `Shipped in #${n} past the AI review's ${VERDICT_WORDS[latestVerdict]}: no person decided`,
    pastHold: latestVerdict,
  }
}

/** One fix that shipped, as the console list and the N6 metric read it. */
export interface HeldShipRow {
  attemptId: string
  /** The fix's own pull request. */
  prNumber: number | null
  /** The batch pull request it shipped in (fix_attempts.merged_via_pr_number). */
  mergedViaPrNumber: number | null
  shippedAt: string | null
  /** The latest finished AI review's verdict. */
  verdict: string | null
  /** The fix's head (fix_attempts.commit_sha). */
  headSha: string | null
  decision: HoldDecision | null
  filesChanged?: readonly string[] | null
}

/** Shipped inside another pull request (a batch), past an AI review that said hold or fix first. */
export function isHeldBatchShip(r: HeldShipRow): boolean {
  return isHeldVerdict(r.verdict) && !!r.shippedAt && r.mergedViaPrNumber != null && r.mergedViaPrNumber !== r.prNumber
}

/**
 * N6 "held fixes shipped without a person decision" (promise-health): the held batch ships whose
 * hold no person cleared on the shipped head at or before the ship. A person who reads one after it
 * shipped does not change that it shipped unseen; see heldShipsUnreviewed for what is still open.
 */
export function heldShipsWithoutPerson(rows: readonly HeldShipRow[]): HeldShipRow[] {
  return rows.filter((r) => {
    if (!isHeldBatchShip(r)) return false
    if (!personClearedHold(r.decision, r.headSha)) return true
    const decided = Date.parse(r.decision?.decidedAt ?? '')
    const shipped = Date.parse(r.shippedAt ?? '')
    return !(Number.isFinite(decided) && Number.isFinite(shipped) && decided <= shipped)
  })
}

/** The held batch ships no person has decided on yet, either way (the console's "Not read yet"). */
export function heldShipsUnreviewed(rows: readonly HeldShipRow[]): HeldShipRow[] {
  return rows.filter((r) => isHeldBatchShip(r) && holdState(r.decision, r.headSha) === null)
}

/**
 * Whether a held member needs a person to read its diff (ADR 0132) when no expectation contract was
 * stored (all 202 held ships to 2026-12-10 had none, so the fold check never asked): from the
 * member's own files (the same path classifier, quality-gate.ts pathRisk), else from the batch's
 * whole diff. Never "not needed" for want of a file list.
 */
export function heldMemberNeed(
  stored: DiffReadNeed | null,
  memberFiles: readonly string[] | null | undefined,
  batchNeed: DiffReadNeed | null,
): DiffReadNeed {
  if (stored) return stored
  const own = needFromPaths(memberFiles)
  if (own) return own
  if (batchNeed) return batchNeed
  // Nothing to read the risk from: a person reads it (an unread file list counts as high, ADR 0102).
  return { required: true, areas: ['files Mushi could not read'] }
}

/** Sort for the console list: high-risk first, then the ones nobody read yet, then the newest. */
export function heldShipOrder(a: { high: boolean; unreviewed: boolean; shippedAt: string | null }, b: { high: boolean; unreviewed: boolean; shippedAt: string | null }): number {
  if (a.high !== b.high) return a.high ? -1 : 1
  if (a.unreviewed !== b.unreviewed) return a.unreviewed ? -1 : 1
  return (Date.parse(b.shippedAt ?? '') || 0) - (Date.parse(a.shippedAt ?? '') || 0)
}
