/**
 * FILE: packages/server/supabase/functions/_shared/hold-decisions-db.ts
 * PURPOSE: A person's decision on a fix the AI review held (review r3 P0-2; D22 as changed by the
 *          lead, on the owner's delegation, 2026-12-10): the reads the Mushi check, the timeline
 *          and the console share, and the one writer (record_hold_decision, migration
 *          20261216150000). The rules themselves are pure, in fold-holds.ts.
 *
 *   readHoldDecisions   the fix_hold_decisions rows of some attempts. A read that fails
 *                       (the migration not applied yet, a network error) is an empty map, so every
 *                       held member reads as undecided: deny by default.
 *   recordHoldDecision  write a "fine" or "needs a fix". Only the console route calls it: "fine"
 *                       only with a person's proof (person_verified, R4-2); "needs a fix" with or
 *                       without (console_unverified, recorded, never a person's).
 *   loadHeldShips       the console list: fixes that shipped inside a batch past a hold, with the
 *                       risk of their files, the AI review's summary and where they stand.
 *   foldHeldRefusal    a fold merged through Mushi (gated-merge.ts) with a held member no person
 *                       decided is refused, never overridable.
 *   batchChecksCarrying the pull requests whose Mushi check names an attempt in its Folded fixes
 *                       item (to check them again after a person decided).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { changeRisk, riskSeverity, type RiskSeverity } from './quality-gate-risk.ts'
import { isUnverifiedConsole } from './person-proof.ts'
import { isFixUndone } from './fix-report-truth.ts'
import { mushiReportIds } from './release-ship.ts'
import { reportTitle } from './report-display-title.ts'
import { expectationFromFileList, type ReviewBucket } from './expectation-contract.ts'
import {
  HOLD_DECISION_COLUMNS,
  HOLD_DECISION_TABLE,
  heldShipOrder,
  holdDecisionFromRow,
  holdState,
  isHeldBatchShip,
  isHeldVerdict,
  stillUnread,
  type HeldShipRow,
  type HoldDecision,
  type HoldOutcome,
  type HoldState,
} from './fold-holds.ts'

/** The hold decisions of these attempts (fix_hold_decisions), by attempt id. Never throws; empty on any error. */
export async function readHoldDecisions(db: SupabaseClient, attemptIds: readonly string[]): Promise<Map<string, HoldDecision>> {
  const out = new Map<string, HoldDecision>()
  const ids = [...new Set(attemptIds.filter(Boolean))]
  if (ids.length === 0) return out
  try {
    const { data, error } = await db.from(HOLD_DECISION_TABLE).select(HOLD_DECISION_COLUMNS).in('fix_attempt_id', ids).limit(ids.length)
    if (error) return out
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const d = holdDecisionFromRow(r)
      if (d && typeof r.fix_attempt_id === 'string') out.set(r.fix_attempt_id, d)
    }
  } catch {
    // Undecided, every one.
  }
  return out
}

/** How a verified "fine" was read (fix_hold_decisions.read_via): 'none' is acknowledged, never a read. */
export type HoldReadVia = 'console' | 'github_review' | 'not_required' | 'none'

/** Write a person's decision. Returns the RPC's word ('inserted', 'updated', 'no_attempt', and for an accept 'not_shipped' or 'already_decided') or an error. */
export async function recordHoldDecision(
  db: SupabaseClient,
  input: { attemptId: string; outcome: HoldOutcome; userId: string; note: string | null; proofId: string | null; agent?: boolean; readVia?: HoldReadVia | null },
): Promise<{ ok: true; result: string } | { ok: false; error: string }> {
  // "Fine" lets a held fix ship: never without a person's proof, never from an agent's account (the SQL refuses both too).
  if (input.outcome === 'fine' && (!input.proofId || input.agent)) return { ok: false, error: 'fine needs a verified person' }
  if (input.outcome.startsWith('accepted_') && (!input.proofId || input.agent)) return { ok: false, error: 'accepting without reading needs a verified person' }
  // r4 P0-1: a "fine" says how the diff was read, stored in the same statement (migration 20261217120000).
  if (input.outcome === 'fine' && !input.readVia) return { ok: false, error: 'fine needs read_via' }
  const { data, error } = await db.rpc('record_hold_decision', {
    p_fix_attempt_id: input.attemptId,
    p_outcome: input.outcome,
    p_user: input.userId,
    p_note: input.note,
    p_evidence: input.agent ? 'agent_account' : input.proofId ? 'person_verified' : 'console_unverified',
    p_proof_id: input.agent ? null : input.proofId,
    p_read_via: input.outcome === 'fine' ? input.readVia : null,
  })
  if (error) return { ok: false, error: String(error.message ?? 'record_hold_decision failed').slice(0, 200) }
  return { ok: true, result: typeof data === 'string' ? data : 'updated' }
}

/** One row of the console's "Shipped past a hold" list. */
export interface HeldShipView {
  attemptId: string
  reportId: string
  reportTitle: string | null
  prNumber: number | null
  prUrl: string | null
  /** The fix's diff on GitHub (its pull request's Files tab). */
  diffUrl: string | null
  batchPrNumber: number | null
  batchPrUrl: string | null
  shippedAt: string | null
  verdict: 'hold' | 'fix_first' | null
  reviewSummary: string | null
  /**
   * The AI review's findings, blocker first (at most HELD_FINDINGS_MAX): what the Sign-offs pane
   * lists to look at in the diff (owner's North Star UI spec, 2026-12-14, §3.4). Model output from
   * untrusted input: shown as the reviewer's words, never as instructions.
   */
  findings: HeldFinding[]
  /** The review's "a person decides this" sentence, if it wrote one (model output, as above). */
  needsHumanDecision: string | null
  /** The one check that would settle a cause the review could not prove (model output, as above). */
  causeCheck: string | null
  /**
   * How long the diff takes to read (ADR 0124's fixed lookup on size and risk): the fix's stored
   * contract, else one from its recorded file list; null when it has neither (spec §3.4, G9).
   */
  readBucket: ReviewBucket | null
  readBasis: 'contract' | 'file_list' | null
  /** High risk, or risk unknown (no stored file list): either way a person reads it. */
  high: boolean
  /** No file list was stored, so its risk is unknown; `high` is true and `areas` is empty. */
  riskUnknown: boolean
  /** What a high-risk change touches, in plain words ("sign-in", "dependencies"). */
  areas: string[]
  /** The files that made it high-risk (at most 8). */
  highFiles: string[]
  /**
   * How serious its high-risk areas are (quality-gate.ts riskSeverity; review r4 P1-5): 1 sign-in,
   * payments, the database, server functions…; 2 dependencies and deploy config; 3 a check's own
   * baseline or settings. Null when not high risk or the risk is unknown.
   */
  riskTier: RiskSeverity | null
  /** Where it stands with a person on its shipped head. */
  person: HoldState
  decidedAt: string | null
  note: string | null
  /**
   * R4-2: the latest decision on this head that no person proved ('console_unverified', a pre-proof
   * 'console_session', or an AI agent's own account, 'agent_account'): recorded, never a person's,
   * so `person` stays null. `evidence` says which. Null otherwise.
   */
  unverified: { outcome: 'fine' | 'needs_fix'; decidedAt: string | null; note: string | null; evidence: string | null } | null
  /** The report regressed or was reopened after the ship. */
  /** The fix no longer stands: its bug returned, or the merge broke something (CI failed on it). It sorts first. */
  cameBack: boolean
  /** Shipped more than 30 days ago and never read: it stays on the list until someone settles it. */
  agedOut: boolean
  /** The fix was undone by a merged revert: nothing left to read. */
  reverted: boolean
  /** Of those, the same bug was seen again after the fix went live. False: only the merge broke something. */
  bugBack: boolean
  /** Not shipped yet (the fix a Mushi check pointed to before its batch merged). */
  pending: boolean
}

/** The list's counts. `high` includes `riskUnknown` (no file list stored): unknown is never low. */
export interface HeldShipCounts {
  shipped: number
  unreviewed: number
  high: number
  highUnreviewed: number
  riskUnknown: number
  riskUnknownUnreviewed: number
  /**
   * Review r4 P1-5: the unread ones whose risk is unknown or tier 1–2, the count Home leads with;
   * tier 3 (a check's own baseline) is listed but never leads.
   */
  leadUnreviewed: number
  /** Review r4 P0-1: a verified "fine" on a high-risk fix given without opening its diff (not a read). */
  acknowledged: number
  /**
   * Review 2026-12-16 (one fact, one place): the least the unread high-risk ones take to read, in
   * minutes. Each fix's own reading-time bucket at its lower bound (heldReadLeastMinutes), summed;
   * Home and Sign-offs both show this one number, never a count times a floor.
   */
  highUnreadLeastMinutes: number
  /**
   * ADR 0142: shipped over HELD_SHIPS_DAYS ago and never read. All of them are already inside the
   * counts above, so nothing leaves the list, or the debt, by getting old.
   */
  agedOutUnread: number
  agedOutHigh: number
  /** Of highUnreadLeastMinutes, the aged-out ones' share. */
  agedOutLeastMinutes: number
  /** Accepted by a verified person without reading: never counted as read. */
  acceptedUnread: number
  acceptedSample: number
  /** Undone by a merged revert, so nothing is left to read. */
  reverted: number
}

const NO_COUNTS: Readonly<HeldShipCounts> = {
  shipped: 0, unreviewed: 0, high: 0, highUnreviewed: 0, riskUnknown: 0, riskUnknownUnreviewed: 0, leadUnreviewed: 0, acknowledged: 0,
  highUnreadLeastMinutes: 0, agedOutUnread: 0, agedOutHigh: 0, agedOutLeastMinutes: 0, acceptedUnread: 0, acceptedSample: 0, reverted: 0,
}

/** One finding of the AI review, as the Sign-offs pane shows it. */
export interface HeldFinding {
  severity: 'blocker' | 'major' | 'minor'
  file: string | null
  line: number | null
  issue: string
}

/** Findings a row carries (the pane shows 3; the rest are on the fix's own page). */
export const HELD_FINDINGS_MAX = 6
const FINDING_ISSUE_MAX = 300
const SEVERITY_RANK: Record<HeldFinding['severity'], number> = { blocker: 0, major: 1, minor: 2 }
const BUCKETS: ReadonlySet<string> = new Set(['le2', 'le10', 'le30', 'gt30'])

/**
 * @internal The stored findings (fix_reviews.findings, jsonb) as rows can show them: well-formed
 * ones only, blocker first then major then minor (stable), the issue trimmed. Anything else is dropped.
 */
export function heldFindings(raw: unknown): HeldFinding[] {
  if (!Array.isArray(raw)) return []
  const out: Array<HeldFinding & { i: number }> = []
  raw.forEach((f, i) => {
    if (!f || typeof f !== 'object') return
    const x = f as { severity?: unknown; file?: unknown; line?: unknown; issue?: unknown }
    const issue = typeof x.issue === 'string' ? x.issue.replace(/\s+/g, ' ').trim() : ''
    if (!issue) return
    const severity = x.severity === 'blocker' || x.severity === 'major' || x.severity === 'minor' ? x.severity : 'minor'
    const file = typeof x.file === 'string' && x.file.trim() ? x.file.trim().slice(0, 200) : null
    const line = typeof x.line === 'number' && Number.isInteger(x.line) && x.line > 0 ? x.line : null
    out.push({ severity, file, line, issue: issue.slice(0, FINDING_ISSUE_MAX), i })
  })
  return out
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.i - b.i)
    .slice(0, HELD_FINDINGS_MAX)
    .map(({ i: _i, ...f }) => f)
}

/** @internal The check a review named because it could not prove the cause (fix_reviews.experience); null when it did, or named none. */
export function openCauseCheck(experience: unknown): string | null {
  const x = experience && typeof experience === 'object' ? (experience as { cause_shown?: unknown; cause_proof_step?: unknown }) : null
  if (!x || (x.cause_shown !== 'no' && x.cause_shown !== 'unknown') || typeof x.cause_proof_step !== 'string') return null
  return x.cause_proof_step.replace(/\s+/g, ' ').trim().slice(0, 400) || null
}

/**
 * @internal How long a held fix's diff takes to read: its stored contract's bucket (ADR 0124),
 * else the same lookup on its recorded file list, else unknown.
 */
export function heldReadBucket(expectation: unknown, files: readonly string[], linesChanged: number | null): { bucket: ReviewBucket | null; basis: 'contract' | 'file_list' | null } {
  const stored = expectation && typeof expectation === 'object' ? (expectation as { version?: unknown; bucket?: unknown }) : null
  if (stored?.version === 1 && typeof stored.bucket === 'string' && BUCKETS.has(stored.bucket)) {
    return { bucket: stored.bucket as ReviewBucket, basis: 'contract' }
  }
  const fromList = expectationFromFileList(files, linesChanged)
  return fromList ? { bucket: fromList.bucket, basis: 'file_list' } : { bucket: null, basis: null }
}

/**
 * A held fix's risk from its stored file list (the quality gate's path classifier). An empty list is
 * no evidence of low risk: changeRisk([]) is medium. Unknown needs a person, so it counts with high
 * risk, and apart (console walk r8, 2026-12-11, #2a). The list and the decide routes share it, so a
 * row shown as high risk is the one decide-batch refuses (review r4 P0-1). A stored contract that says
 * high counts too: it also read the changed lines and the bug's report (2026-12-17).
 */
export function heldRiskOf(files: readonly string[], expectation?: unknown): { unknownRisk: boolean; risk: ReturnType<typeof changeRisk> | null; isHigh: boolean; tier: RiskSeverity | null } {
  const unknownRisk = files.length === 0
  const stored = expectation && typeof expectation === 'object' ? (expectation as { risk?: unknown; riskAreas?: unknown }) : null
  const said = stored?.risk === 'high' && Array.isArray(stored.riskAreas) ? stored.riskAreas.filter((a): a is string => typeof a === 'string') : []
  const risk = unknownRisk ? null : changeRisk(files.map((filename) => ({ filename, patch: null })), true, said)
  const isHigh = unknownRisk || risk?.tier === 'high'
  const tier = risk?.tier === 'high' ? riskSeverity([...new Set(risk.high.map((h) => h.what))]) : null
  return { unknownRisk, risk, isHigh, tier }
}

/** The least minutes a high-risk fix with no reading-time bucket takes: ADR 0124's high-risk floor ("about 10 minutes"). */
export const HIGH_RISK_READ_FLOOR_MINUTES = 10
const BUCKET_LEAST_MINUTES: Readonly<Record<ReviewBucket, number>> = { le2: 2, le10: 10, le30: 30, gt30: 30 }

/**
 * @internal The least one high-risk fix takes to read: its bucket's lower bound ("about 30 minutes"
 * and "more than 30 minutes" are both at least 30), else the high-risk floor. A sum of these is a
 * lower bound, said as one ("at least").
 */
export function heldReadLeastMinutes(bucket: ReviewBucket | null): number {
  return bucket ? BUCKET_LEAST_MINUTES[bucket] : HIGH_RISK_READ_FLOOR_MINUTES
}

/**
 * The regression signals that say a fix failed (fix-verify.ts signalRegresses; a test keeps them the
 * same). A person asking for a revert, or a new report nearby, proves nothing about the fix.
 */
export const UNDONE_SIGNALS = ['ci_failed_on_merge', 'report_reopened'] as const

/** Days the list reads back; older fixes stay on it while nobody settled them (held_ship_marks). */
export const HELD_SHIPS_DAYS = 30
const HELD_SHIPS_MAX = 400

const reviewUrl = (prUrl: string | null) => (prUrl && /\/pull\/\d+$/.test(prUrl) ? `${prUrl}/files` : prUrl)

/**
 * The held fixes that shipped inside a batch in the last `days` days, and the older ones nobody read,
 * accepted or reverted since (`agedOut`), high-risk first (the same
 * path classifier as the quality gate, quality-gate.ts changeRisk, on fix_attempts.files_changed),
 * then the ones nobody read yet. `focus`: one attempt to include even when it has not shipped (the
 * fix a Mushi check's "Decide it here" link points to).
 *
 * `countsOnly` (Home's Needs you, review r7 S5): the same counts from the same loop, without the
 * reports and regressions reads only the rows need; `rows` is empty. A failed review read throws,
 * so neither caller shows "0 shipped past a hold" for a list it could not read (review r7 S1).
 */
export async function loadHeldShips(
  db: SupabaseClient,
  projectId: string,
  opts: { now?: Date; days?: number; focus?: string | null; countsOnly?: boolean } = {},
): Promise<{ rows: HeldShipView[]; counts: HeldShipCounts }> {
  const now = opts.now ?? new Date()
  const since = new Date(now.getTime() - (opts.days ?? HELD_SHIPS_DAYS) * 86_400_000).toISOString()
  // The reading-time contract and lines changed: the rows show each fix's time, and the counts sum
  // them (highUnreadLeastMinutes), so Home and Sign-offs say one reading time (review 2026-12-16).
  const cols = 'id, report_id, pr_number, pr_url, merged_via_pr_number, merged_via_pr_url, shipped_at, commit_sha, files_changed, regressed_at, expectation, lines_changed'
  const { data, error } = await db
    .from('fix_attempts')
    .select(cols)
    .eq('project_id', projectId)
    .not('merged_via_pr_number', 'is', null)
    .gte('shipped_at', since)
    .order('shipped_at', { ascending: false })
    .limit(HELD_SHIPS_MAX)
  if (error) throw new Error(`held ships read failed: ${error.message}`)
  type A = { id: string; report_id: string; pr_number: number | null; pr_url: string | null; merged_via_pr_number: number | null; merged_via_pr_url: string | null; shipped_at: string | null; commit_sha: string | null; files_changed: unknown; regressed_at: string | null; expectation?: unknown; lines_changed?: number | null }
  // The column list is built at run time, so the client cannot type the rows: they are A.
  const attempts = [...((data ?? []) as unknown as A[])]
  if (opts.focus && !attempts.some((a) => a.id === opts.focus)) {
    const { data: f } = await db.from('fix_attempts').select(cols).eq('project_id', projectId).eq('id', opts.focus).maybeSingle()
    if (f) attempts.push(f as unknown as A)
  }
  const { data: marks, error: marksError } = await db.rpc('held_ship_marks', { p_project: projectId, p_before: since })
  // A read that failed is never "nothing is left over".
  if (marksError) throw new Error(`held ships: older unread fixes read failed: ${marksError.message}`)
  const marked = (mark: string) => new Set(((marks ?? []) as Array<{ fix_attempt_id: string; mark: string }>).filter((m) => m.mark === mark).map((m) => m.fix_attempt_id))
  const agedOut = marked('aged_out')
  const revertedAttempts = marked('reverted')
  const missing = [...agedOut].filter((id) => !attempts.some((a) => a.id === id))
  for (let i = 0; i < missing.length; i += 100) {
    const { data: more, error: moreError } = await db.from('fix_attempts').select(cols).eq('project_id', projectId).in('id', missing.slice(i, i + 100))
    if (moreError) throw new Error(`held ships: older unread fixes read failed: ${moreError.message}`)
    attempts.push(...((more ?? []) as unknown as A[]))
  }
  if (attempts.length === 0) return { rows: [], counts: { ...NO_COUNTS } }
  const ids = attempts.map((a) => a.id)
  type Review = { verdict: string; summary: string | null; findings?: unknown; needs_human_decision?: string | null; experience?: unknown }
  const reviews = new Map<string, Review>()
  const reviewCols = `fix_attempt_id, verdict, summary, completed_at${opts.countsOnly ? '' : ', findings, needs_human_decision, experience'}`
  for (let i = 0; i < ids.length; i += 100) {
    const { data: r, error: reviewError } = await db
      .from('fix_reviews')
      .select(reviewCols)
      .in('fix_attempt_id', ids.slice(i, i + 100))
      .eq('status', 'completed')
      .not('verdict', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1000)
    // Without the verdicts nothing reads as held: an empty list here would be a false "none".
    if (reviewError) throw new Error(`held ships: fix reviews read failed: ${reviewError.message}`)
    for (const x of (r ?? []) as unknown as Array<Review & { fix_attempt_id: string }>) {
      if (!reviews.has(x.fix_attempt_id)) reviews.set(x.fix_attempt_id, { verdict: x.verdict, summary: x.summary, findings: x.findings, needs_human_decision: x.needs_human_decision ?? null, experience: x.experience })
    }
  }
  const held = attempts.filter((a) => isHeldVerdict(reviews.get(a.id)?.verdict))
  const decisions = await readHoldDecisions(db, held.map((a) => a.id))
  // The rows' titles and "came back" lines; the counts never read them.
  const reportIds = opts.countsOnly ? [] : [...new Set(held.map((a) => a.report_id))]
  const reports = new Map<string, { title: string | null; status: string | null; cameBackAt: string | null }>()
  for (let i = 0; i < reportIds.length; i += 100) {
    const { data: r } = await db.from('reports').select('id, title, summary, description, status, reopened_at, regressed_at').in('id', reportIds.slice(i, i + 100))
    for (const x of (r ?? []) as Array<{ id: string; title: string | null; summary: string | null; description: string | null; status: string | null; reopened_at: string | null; regressed_at: string | null }>) {
      // The report came back at its latest reopen or regression (the newest ISO time).
      const later = [x.reopened_at, x.regressed_at].filter((t): t is string => !!t).sort().pop() ?? null
      reports.set(x.id, { title: reportTitle(x), status: x.status ?? null, cameBackAt: later })
    }
  }
  const regressedAttempts = new Set<string>()
  const reopenedAttempts = new Set<string>()
  if (held.length > 0 && !opts.countsOnly) {
    const { data: g } = await db.from('fix_regressions').select('fix_attempt_id, signal').in('signal', [...UNDONE_SIGNALS]).in('fix_attempt_id', held.map((a) => a.id).slice(0, 400))
    for (const x of (g ?? []) as Array<{ fix_attempt_id: string; signal: string }>) {
      regressedAttempts.add(x.fix_attempt_id)
      if (x.signal === 'report_reopened') reopenedAttempts.add(x.fix_attempt_id)
    }
  }
  const rows: HeldShipView[] = []
  const counts: HeldShipCounts = { ...NO_COUNTS }
  for (const a of held) {
    const review = reviews.get(a.id)!
    const files = Array.isArray(a.files_changed) ? a.files_changed.filter((f): f is string => typeof f === 'string') : []
    const ship: HeldShipRow = { attemptId: a.id, prNumber: a.pr_number, mergedViaPrNumber: a.merged_via_pr_number, shippedAt: a.shipped_at, verdict: review.verdict, headSha: a.commit_sha, decision: decisions.get(a.id) ?? null, filesChanged: files }
    const isShip = isHeldBatchShip(ship)
    const pending = !a.shipped_at
    // A focus fix that has not shipped is shown for its decision; anything else must be a batch ship.
    if (!isShip && !(pending && a.id === opts.focus)) continue
    const { unknownRisk, risk, isHigh, tier } = heldRiskOf(files, a.expectation)
    const person = holdState(ship.decision, a.commit_sha)
    const reverted = revertedAttempts.has(a.id)
    const unread = !reverted && stillUnread(person)
    const aged = agedOut.has(a.id)
    const report = reports.get(a.report_id)
    // The one rule for "the fix no longer stands" (fix-report-truth.ts isFixUndone; review r7 S1). A
    // fix that has not shipped only came back through its own regression.
    const undone = (regressed_at: string | null) =>
      isFixUndone({ id: a.id, report_id: a.report_id, shipped_at: a.shipped_at, regressed_at }, a.shipped_at && report ? { status: report.status, reopened_at: report.cameBackAt } : null)
    const cameBack = regressedAttempts.has(a.id) || undone(a.regressed_at)
    const bugBack = reopenedAttempts.has(a.id) || undone(null)
    const read = heldReadBucket(a.expectation, files, typeof a.lines_changed === 'number' ? a.lines_changed : null)
    if (isShip) {
      counts.shipped++
      if (unread) counts.unreviewed++
      if (person === 'acknowledged') counts.acknowledged++
      if (person === 'accepted_unread') counts.acceptedUnread++
      if (person === 'accepted_sample') counts.acceptedSample++
      if (reverted) counts.reverted++
      if (isHigh) counts.high++
      if (isHigh && unread) {
        counts.highUnreviewed++
        counts.highUnreadLeastMinutes += heldReadLeastMinutes(read.bucket)
        if (unknownRisk || (tier ?? 1) <= 2) counts.leadUnreviewed++
        if (aged) {
          counts.agedOutHigh++
          counts.agedOutLeastMinutes += heldReadLeastMinutes(read.bucket)
        }
      }
      if (aged && unread) counts.agedOutUnread++
      if (unknownRisk) counts.riskUnknown++
      if (unknownRisk && unread) counts.riskUnknownUnreviewed++
    }
    if (opts.countsOnly) continue
    rows.push({
      attemptId: a.id,
      reportId: a.report_id,
      reportTitle: report?.title ?? null,
      prNumber: a.pr_number,
      prUrl: a.pr_url,
      diffUrl: reviewUrl(a.pr_url),
      batchPrNumber: a.merged_via_pr_number,
      batchPrUrl: a.merged_via_pr_url,
      shippedAt: a.shipped_at,
      verdict: review.verdict === 'hold' || review.verdict === 'fix_first' ? review.verdict : null,
      reviewSummary: review.summary ? review.summary.trim().slice(0, 600) : null,
      findings: heldFindings(review.findings),
      needsHumanDecision: review.needs_human_decision ? review.needs_human_decision.trim().slice(0, 400) || null : null,
      causeCheck: openCauseCheck(review.experience),
      readBucket: read.bucket,
      readBasis: read.basis,
      high: isHigh,
      riskUnknown: unknownRisk,
      areas: risk?.tier === 'high' ? [...new Set(risk.high.map((h) => h.what))] : [],
      highFiles: risk?.tier === 'high' ? risk.high.map((h) => h.file).slice(0, 8) : [],
      riskTier: tier,
      person,
      decidedAt: person ? ship.decision?.decidedAt ?? null : null,
      note: person ? ship.decision?.note ?? null : null,
      // Also an AI agent's own account (agent_account): shown as the agent's, never a person's.
      unverified: !person && (ship.decision?.outcome === 'fine' || ship.decision?.outcome === 'needs_fix') && (isUnverifiedConsole(ship.decision.evidence) || ship.decision.evidence === 'agent_account') && (ship.decision.headSha ?? null) === (a.commit_sha ?? null)
        ? { outcome: ship.decision.outcome, decidedAt: ship.decision.decidedAt ?? null, note: ship.decision.note ?? null, evidence: ship.decision.evidence ?? null }
        : null,
      cameBack,
      agedOut: aged && unread,
      reverted,
      bugBack,
      pending,
    })
  }
  rows.sort((x, y) => {
    // The fix a check's link opened comes first.
    if (opts.focus && (x.attemptId === opts.focus) !== (y.attemptId === opts.focus)) return x.attemptId === opts.focus ? -1 : 1
    return heldShipOrder({ high: x.high, unreviewed: x.person === null, shippedAt: x.shippedAt }, { high: y.high, unreviewed: y.person === null, shippedAt: y.shippedAt })
  })
  return { rows, counts }
}

/**
 * The pull requests whose newest-stored Mushi check names the attempt in its Folded fixes item
 * (evidence heldAttemptIds), at most `limit`: a person's decision checks the open ones again
 * (checkPullNow skips a closed or merged one).
 */
export async function batchChecksCarrying(db: SupabaseClient, projectId: string, attemptId: string, limit = 3): Promise<Array<{ repo: string; prNumber: number }>> {
  try {
    const { data, error } = await db
      .from('pr_checks')
      .select('id, repo, pr_number, updated_at')
      .eq('project_id', projectId)
      // A JSON string: postgrest-js sends an array as a Postgres array literal (`cs.{…}`), which a
      // jsonb column refuses, and the catch below would then quietly re-check nothing.
      .contains('checks', JSON.stringify([{ id: 'folded_fixes', evidence: { heldAttemptIds: [attemptId] } }]))
      .order('updated_at', { ascending: false })
      .limit(20)
    if (error) return []
    const seen = new Set<string>()
    const out: Array<{ repo: string; prNumber: number }> = []
    for (const r of (data ?? []) as Array<{ id: string; repo: string; pr_number: number }>) {
      const key = `${r.repo}#${r.pr_number}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ repo: r.repo, prNumber: r.pr_number })
      if (out.length >= limit) break
    }
    return out
  } catch {
    return []
  }
}

/** Why a fold merged through Mushi is refused: a held member no person decided (D22). Never overridable. */
export interface HoldRefusal {
  code: 'HOLD_NOT_DECIDED'
  message: string
  overridable: false
}

/**
 * The gate on a fold or release PR merged through Mushi (gated-merge.ts, the Pull requests page):
 * every listed member whose latest AI review said hold or fix first needs a person's "fine" on its
 * own head (fold-holds.ts personClearedHold). An override with a reason is the rubber stamp this rule
 * stops, so it cannot pass it. A read that fails refuses (deny by default). Null when it may merge.
 */
export async function foldHeldRefusal(
  db: SupabaseClient,
  input: { projectId: string; prNumber: number; body: string | null | undefined },
): Promise<HoldRefusal | null> {
  const ids = mushiReportIds(input.body).slice(0, 60)
  if (ids.length === 0) return null
  const unreadable: HoldRefusal = { code: 'HOLD_NOT_DECIDED', message: 'Mushi Mushi could not read whether a person decided the held fixes this pull request carries, so it does not merge it; it tries again.', overridable: false }
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, report_id, pr_number, commit_sha, created_at')
    .eq('project_id', input.projectId)
    .in('report_id', ids)
    .order('created_at', { ascending: false })
    .limit(300)
  if (error) return unreadable
  // The attempt this PR ships, per report, chosen as the Mushi check chooses it (pr-check-db.ts
  // foldedFixes), so the check and a console merge agree: its own PR's, else one the description names
  // (#495), else the report's newest. A hold on an older attempt is not this change's (#505).
  type Member = { id: string; report_id: string; pr_number: number | null; commit_sha: string | null }
  const named = new Set([...(input.body ?? '').matchAll(/(?<![\w/&])#(\d{1,6})\b/g)].map((m) => Number(m[1])))
  const listOf = new Map<string, Member[]>()
  for (const a of (data ?? []) as Member[]) listOf.set(a.report_id, [...(listOf.get(a.report_id) ?? []), a])
  const members: Array<[string, Member]> = []
  for (const [reportId, list] of listOf) {
    const m = list.find((a) => a.pr_number === input.prNumber) ?? list.find((a) => a.pr_number != null && named.has(a.pr_number)) ?? list[0]
    if (m) members.push([reportId, m])
  }
  if (members.length === 0) return null
  const { data: reviews, error: reviewErr } = await db
    .from('fix_reviews')
    .select('fix_attempt_id, verdict, completed_at')
    .in('fix_attempt_id', members.map(([, m]) => m.id))
    .eq('status', 'completed')
    .not('verdict', 'is', null)
    .order('completed_at', { ascending: false })
    .limit(600)
  if (reviewErr) return unreadable
  const latest = new Map<string, string>()
  for (const r of (reviews ?? []) as Array<{ fix_attempt_id: string; verdict: string }>) if (!latest.has(r.fix_attempt_id)) latest.set(r.fix_attempt_id, r.verdict)
  const held = members.filter(([, m]) => isHeldVerdict(latest.get(m.id)))
  if (held.length === 0) return null
  const decisions = await readHoldDecisions(db, held.map(([, m]) => m.id))
  const open = held.filter(([, m]) => holdState(decisions.get(m.id), m.commit_sha) !== 'cleared')
  if (open.length === 0) return null
  const [reportId, first] = open[0]!
  const said = holdState(decisions.get(first.id), first.commit_sha) === 'needs_fix'
  return {
    code: 'HOLD_NOT_DECIDED',
    message: said
      ? `A person said the fix for report ${reportId.slice(0, 8)} needs a fix. Take it out of this pull request, or ship a new fix for it first.`
      : `The AI review held the fix for report ${reportId.slice(0, 8)}${open.length > 1 ? ` and ${open.length - 1} more` : ''}, and no person decided it. A person decides in Mushi Mushi (Fixes, Shipped past a hold) before this pull request merges.`,
    overridable: false,
  }
}
