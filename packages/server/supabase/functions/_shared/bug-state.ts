/**
 * FILE: packages/server/supabase/functions/_shared/bug-state.ts
 * PURPOSE: One status per bug (ADR 0075 §4), computed here and nowhere else.
 *          GET /v1/admin/reports and GET /v1/admin/reports/:id return it as
 *          `bug_state`; the bug page's header and the Bugs list read it.
 *
 * REGRESSION (2026-11-30, live bug page): one report read "Failed at Fix",
 * "Not started" and "CI NOT STARTED" at the same time. The pipeline strip,
 * the fix stream and the branch graph each derived their own answer from
 * different inputs, so nobody could tell what was going on or what to do.
 *
 * States, each with one plain line and one main action:
 *   New · Diagnosed · Needs you · Drafting · Ready to review · Fix failed ·
 *   Merged · Live · Closed
 *
 * This layers on `deriveReportFixTruth` (fix-report-truth.ts), which already
 * answers "what is the fix state of this report?" for every count; it never
 * re-reads attempts on its own. The fix-offer rule moved here from the
 * console's lib/fixOffer.ts, so the server is its one source: Fix leads for a
 * person's report, and for any other report unless no model diagnosed it,
 * Stage 2 called it ambiguous, or fixes for its kind of report provably ship
 * less than one time in three (ADR 0134, fix-outcome-strata.ts). Until
 * 2026-12-08 the rule was "the model is at least 80% sure", a number that did
 * not rank which fixes shipped.
 *
 * Pure (only pure imports, no env): vitest and the permission-less Deno CI
 * run import it directly.
 */

import {
  AGENT_VERDICT_CATEGORIES,
  isAttemptCurrentFix,
  isAttemptMerged,
  undoneFixOf,
  type CredentialProvider,
  type ReportFixTruth,
  type TruthAttempt,
} from './fix-report-truth.ts'
import { AGENT_OUT_OF_USAGE_BUCKET } from './agent-out-of-usage.ts'
import { REPEATED_VERDICT_NOTE, repeatedAgentVerdict } from './repeated-verdict.ts'
import { readFixCiInfra } from './ci-infra.ts'
import { reportSourceKindOf } from './report-source-kind.ts'
import { PRAISE_REPORT, reportLane } from './report-signal.ts'
import { serverPartsNote } from './fix-parts.ts'
import { NO_GO_LIVE_LINE, noGoLiveReason, type NoGoLive } from './live-observation.ts'
import { SAMPLE_REPORT_METADATA_SOURCE } from './sample-report-source.ts'
import type { AskStatus } from './person-changes-status.ts'
import { clipAtBoundary } from './clip-text.ts'
import { requestOf, splitAgentAnswer } from './agent-request.ts'
import { humanizeFixError } from './humanize-error.ts'
import { hookCheckNames, isHookRefusal, type RepoCheckBlock } from './repo-hook-check.ts'
import { lookFirstReason, lookFirstSentence, type FixOutcomeStrata } from './fix-outcome-strata.ts'
import { CONFIRMED_BY_LINE, confirmedBy, type ConfirmedBy, type LiveConfirmation } from './assessment.ts'
import { activeAutoPause, autoPauseLine, type AutoPause } from './report-auto-budget.ts'
import { isHeldByLimit, limitLine } from './diagnosis-limit.ts'
import { notDraftedNote, notDraftedOf, type NotDrafted } from './not-drafted.ts'

type BugStateName =
  | 'new'
  | 'diagnosed'
  | 'needs_you'
  | 'drafting'
  | 'ready_to_review'
  | 'fix_failed'
  | 'merged'
  | 'live'
  | 'closed'

/** The chip at E4 (ADR 0139): the fix is in production and proved to work. Below E4 a done bug says Live, Shipped, Merged or Closed. */
const CONFIRMED_LABEL = 'Confirmed'

const BUG_STATE_LABEL: Readonly<Record<BugStateName, string>> = {
  new: 'New',
  diagnosed: 'Diagnosed',
  // "Needs you" is one number: the Fixes queue section (a PR to review, a
  // failed fix, a decision) that Home counts. The row chip for a decision
  // has its own name, so a section never holds a chip with its own title
  // beside "Ready to review" and "Fix failed" (live walk 2026-12-01, U1).
  needs_you: 'Your decision',
  drafting: 'Drafting',
  ready_to_review: 'Ready to review',
  fix_failed: 'Fix failed',
  merged: 'Merged',
  live: 'Live',
  closed: 'Closed',
}

/**
 * What the one main button does. The console maps each kind to its own
 * control (the page's dispatch gate for `fix` / `retry`, a link for the rest).
 *   fix             — copy the fix prompt into an editor (ADR 0069; sending
 *                     it to an agent stays a secondary control, ADR 0075 §5)
 *   retry           — send it again after a failed attempt
 *   review_pr       — open the fix PR (`url`)
 *   triage          — read the evidence and decide
 *   retry_diagnosis — run the diagnosis again
 *   connect_key     — replace a refused key (`provider`)
 *   promote         — a machine guess: a person confirms it is a bug
 *                     (POST /v1/admin/reports/:id/promote, ADR 0075 §7)
 *   link_shipped    — say whether a merged batch shipped the fix ("Shipped in PR #N", shippedIn.ts)
 *   none            — nothing to do
 */
type BugActionKind = 'fix' | 'retry' | 'review_pr' | 'triage' | 'retry_diagnosis' | 'connect_key' | 'promote' | 'link_shipped' | 'none'

interface BugAction {
  kind: BugActionKind
  /** Button text; empty for `none`. */
  label: string
  /** The PR for `review_pr`. */
  url?: string | null
  /** The refused key for `connect_key`. */
  provider?: CredentialProvider
}

interface BugState {
  state: BugStateName
  /** "Needs you", "Fix failed", … */
  label: string
  /** One plain sentence (two at most) for a solo builder. */
  line: string
  action: BugAction
  /** The bug may lead with Fix (review B1, ADR 0134). The Bugs list's row button reads it. */
  fix_offered: boolean
  /** When it does not: the one sentence why (never a number, ADR 0133). */
  fix_offer_reason?: string
  /** An agent's whole answer to "Ask for changes" when `line` had to be shortened (the bug page shows it on request). */
  answer?: string
  /**
   * The coding agent's own answer when it opened no PR (needs_human,
   * already_fixed, not_actionable, wrong_repo). The Fixes queue offers the
   * decision right on the row (It is fixed / Not a code bug / Send to my
   * worker), so no one has to open the bug (live walk 2026-12-01, item 28).
   */
  agent_verdict?: string
  /**
   * Its fix PR closed without merging and the line says "or close the bug":
   * the bug page offers "Close as fixed" beside the main button, asking how it
   * was fixed (P-SBC2, live walk 2026-12-04: the only close was the Status
   * select further down, with no place for the evidence).
   */
  close_offered?: boolean
  /** Another PR merged and says it did the work of the open fix PR (BL-254): `line` begins with it, and a person decides. */
  replaced_by_pr?: number
  /**
   * `live`: when the first production deploy containing the fix ran (ISO).
   * The console says "Live since 22 Nov" in the viewer's own day: the
   * server cannot know it (re-check 2026-12-01 night, R10).
   */
  live_since?: string
  /** `merged`, and no deploy is waited for: why there is no go-live date (live-observation.ts). */
  no_go_live?: NoGoLive
  /**
   * The agent's own reason in one short sentence, from its notes (null when
   * it left none). The bug page quotes it beside the three decision buttons
   * (re-check 2026-12-01, R19).
   */
  agent_reason?: string | null
  /**
   * The agent gave the same answer twice in a row, so Mushi Mushi stopped retrying it
   * (repeated-verdict.ts). `line` still ends with REPEATED_VERDICT_NOTE for text clients; the
   * console draws a "paused" mark instead (owner 2026-12-08, "text wall").
   */
  agent_repeated?: boolean
  /**
   * ADR 0131 N3/N4: the repo's own git hook check refused this fix AND the fixes of other bugs in the
   * last 14 days (repo-hook-check.ts). The console says "since <date>" in the viewer's day, keeps
   * Try again as a second control, and the Fixes queue groups the rows that share `checks`.
   */
  repo_check?: RepoCheckBlock
  /**
   * The bug came back after its fix shipped (review r3 P1-1): the earlier fix, as history. The
   * console says "Shipped in #1418 on 7 Dec, then reopened." in the viewer's own day; `line` is
   * the same without the date for text clients. Never set on a done state.
   */
  reopened?: { pr_number: number | null; shipped_at: string | null; reopened_at: string | null; line: string }
}

// ── Fix offer (moved from apps/admin/src/lib/fixOffer.ts; ADR 0134) ───────────

/** SDK triggers that file a report on their own, with nobody writing it. */
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set([
  'window-error',
  'unhandled-rejection',
  'captureException',
  'captureMessage',
])

function isAutoCapture(trigger: string | null | undefined): boolean {
  if (!trigger) return false
  return AUTO_CAPTURE_TRIGGERS.has(trigger) || trigger.startsWith('node-')
}

interface FixOfferInput {
  source?: string | null
  /** custom_metadata.source ('admin_test_report' marks a test sample). */
  metadata_source?: string | null
  /** environment.platform ('audit' marks an older code-audit finding). */
  platform?: string | null
  proactive_trigger?: string | null
  /** The model's own number (`p_raw`): kept for calibration, gates nothing (ADR 0134). */
  confidence?: number | null
  /** Which models diagnosed it, for its kind of report (fix-outcome-strata.ts). */
  stage1_model?: string | null
  stage2_model?: string | null
  /** Stage 2's own number: under 0.5 it called the report ambiguous. */
  stage2_confidence?: number | null
  /** An unpromoted machine guess (report-signal.ts): never offered a fix. */
  signal?: boolean
  /** A thumbs-up an app sent as a report; known only where the row has its text. */
  praise?: boolean
}

/**
 * A person wrote this report. A prompt such as a rage-click or shake opens the
 * widget, and the person still sends it, so it counts; an error the SDK
 * captured by itself does not.
 * @internal Exported for unit tests only.
 */
export function reportFromPerson(r: FixOfferInput): boolean {
  const kind = reportSourceKindOf(r)
  if (kind !== 'user' && kind !== 'test') return false
  return !isAutoCapture(r.proactive_trigger)
}

/**
 * Why the report should lead with "look first", or null when it may lead with Fix. A signal and
 * the labelled sample never lead with Fix; a person's report always does; any other report does
 * unless no model diagnosed it, Stage 2 called it ambiguous, or its kind of report provably ships
 * less than one time in three (ADR 0134). Missing strata never hold a report back: a person decides.
 * @internal Exported for unit tests only.
 */
export function fixOfferReason(r: FixOfferInput, strata?: FixOutcomeStrata | null): string | null {
  // ADR 0075 §7: a guess has no Fix button, however sure the diagnosis.
  if (r.signal) return machineGuessReason()
  // The labelled sample bug: its files are not in the user's repo.
  if (r.metadata_source === SAMPLE_REPORT_METADATA_SOURCE) return machineGuessReason()
  if (reportFromPerson(r)) return null
  const reason = lookFirstReason(
    {
      source: r.source,
      confidence: r.confidence,
      stage1_model: r.stage1_model,
      stage2_model: r.stage2_model,
      stage2_analysis: r.stage2_confidence != null ? { confidence: r.stage2_confidence } : null,
    },
    strata,
  )
  return reason ? lookFirstSentence(reason, r.source) : null
}

/**
 * True when the report may lead with Fix; false means "look at it first".
 * @internal Exported for unit tests only.
 */
export function offersFix(r: FixOfferInput, strata?: FixOutcomeStrata | null): boolean {
  return fixOfferReason(r, strata) == null
}

/**
 * The sentence a machine guess shows instead of a Fix button. It never says how sure Mushi Mushi
 * is: a model's own number is not a probability (ADR 0133). Mirrors apps/admin/src/lib/fixOffer.ts.
 */
function machineGuessReason(): string {
  return 'No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.'
}

// ── Report input: one adapter for the list row and the detail row ────────────

/** @internal Exported for unit tests only. */
export interface BugStateReport extends FixOfferInput {
  status?: string | null
  /** The report's own title, summary and description: an agent's request that only repeats them is not a question. */
  words?: string | null
  processing_error?: string | null
  /** A diagnosis exists (stage 1 or stage 2 ran, or a person classified it). */
  diagnosed: boolean
  /**
   * Only the first check ran: it sorted the report but did not look for a cause (no Stage 2).
   * The bug page's "Why Mushi Mushi thinks this" says "Sorted; cause not diagnosed" for the same
   * fact (console reportDiagnosisView 'stage1_only'), so the header never says "found the likely
   * cause" above it (owner's live walk 2026-12-09, F15). Absent = a cause was diagnosed.
   */
  stage1_only?: boolean
  /**
   * custom_metadata.folded_into.pr_number: its fix PR closed because it was
   * folded into this batch PR, and the report stays in Fixing until the batch
   * ships (fix-merge.ts F8).
   */
  folded_into_pr?: number | null
  /**
   * custom_metadata.folded_into.merged_at is set: that batch merged and Mushi found no proof it
   * carried this fix (fix-release-ship.ts noteFoldMergedWithoutProof, R11).
   */
  folded_into_merged?: boolean
  /** custom_metadata.folded_into.replaces: that PR only says it replaces the fix (fix-replaced.ts). */
  folded_into_replaces?: boolean
  /**
   * custom_metadata.folded_into.from_pr_number: the fix PR the fold note is about. The note stays
   * on the report after that fix, so it never describes a later fix's PR (review r3 P1-1:
   * "PR #1457 closed, folded into #1418" when #1414 was the one folded).
   */
  folded_from_pr?: number | null
  /** custom_metadata.folded_into.at: when the fold was recorded (legacy notes have no from_pr_number). */
  folded_at?: string | null
  /** When the report was last reopened: a fix shipped before it is history (fix-report-truth.ts isFixUndone). */
  reopened_at?: string | null
  /**
   * custom_metadata.auto_paused: an automatic path stopped work on this report (review r3 P1-2/P1-3,
   * report-auto-budget.ts): its budget is spent, or the AI review thinks it may already be fixed.
   */
  auto_paused?: AutoPause | null
  /** custom_metadata.not_drafted: Mushi drafted no fix on its own, and why (not-drafted.ts). */
  not_drafted?: NotDrafted | null
  /** Who confirmed a `verified` report (assessment.ts confirmedBy); absent when the row was read without its proof. */
  confirmed_by?: ConfirmedBy
}

/** Statuses a report reaches only after the pipeline (or a person) classified it. */
const CLASSIFIED_STATUSES: ReadonlySet<string> = new Set(['classified', 'triaged', 'grouped', 'fixing', 'fixed', 'verified', 'resolved'])

/**
 * Report columns the list selects for `bugStateReportInput`. The detail route
 * selects `*`, which carries the full jsonb instead of these aliases.
 * @internal Exported for unit tests only.
 */
export const BUG_STATE_LIST_COLUMNS = [
  'status',
  'source',
  'proactive_trigger',
  'confidence',
  'stage1_model',
  'stage2_model',
  'processing_error',
  'metadata_source:custom_metadata->>source',
  'folded_into_pr:custom_metadata->folded_into->>pr_number',
  'folded_into_merged_at:custom_metadata->folded_into->>merged_at',
  'folded_into_replaces:custom_metadata->folded_into->>replaces',
  'folded_from_pr:custom_metadata->folded_into->>from_pr_number',
  'folded_at:custom_metadata->folded_into->>at',
  'reopened_at',
  'auto_paused:custom_metadata->auto_paused',
  'not_drafted:custom_metadata->not_drafted',
  'env_platform:environment->>platform',
  'stage1_category:stage1_classification->>category',
  'stage2_category:stage2_analysis->>category',
  'stage2_confidence:stage2_analysis->>confidence',
  'lane',
  'verified_at',
  'resolution_kind:custom_metadata->resolution->>kind',
  'resolution_at:custom_metadata->resolution->>at',
] as const

function obj(v: unknown): Record<string, unknown> | null {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * Read a report row (the list's aliased columns, or the detail's full row)
 * into the state function's input. Confidence is the column, else Stage 2's.
 */
export function bugStateReportInput(row: Record<string, unknown>): BugStateReport {
  const meta = obj(row.custom_metadata)
  const stage1 = obj(row.stage1_classification)
  const stage2 = obj(row.stage2_analysis)
  const status = typeof row.status === 'string' ? row.status : null
  const metadataSource =
    typeof row.metadata_source === 'string' ? row.metadata_source : typeof meta?.source === 'string' ? meta.source : null
  const env = obj(row.environment)
  const platform =
    typeof row.env_platform === 'string' ? row.env_platform : typeof env?.platform === 'string' ? env.platform : null
  const diagnosed =
    (status != null && CLASSIFIED_STATUSES.has(status.toLowerCase())) ||
    stage1 != null ||
    stage2 != null ||
    Boolean(row.stage1_category) ||
    Boolean(row.stage2_category) ||
    row.stage2_confidence != null ||
    Boolean(row.classified_at)
  // Stage 1 only: the full row's jsonb, or the list's aliases (no Stage 2 column of any kind).
  const stage1Only =
    (stage1 != null || Boolean(row.stage1_category)) &&
    stage2 == null &&
    !row.stage2_category &&
    row.stage2_confidence == null &&
    !(typeof row.stage2_model === 'string' && row.stage2_model)
  // A row read without its proof says nobody: "a person confirmed it" is never a guess.
  const resolution = obj(meta?.resolution)
  const proofRead = row.resolution_kind !== undefined || row.custom_metadata !== undefined
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  const words = [row.title, row.summary, row.description].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join('\n')
  return {
    status,
    ...(words ? { words } : {}),
    source: typeof row.source === 'string' ? row.source : null,
    metadata_source: metadataSource,
    platform,
    proactive_trigger: typeof row.proactive_trigger === 'string' ? row.proactive_trigger : null,
    confidence: num(row.confidence) ?? num(stage2?.confidence) ?? num(row.stage2_confidence),
    stage1_model: typeof row.stage1_model === 'string' ? row.stage1_model : null,
    stage2_model: typeof row.stage2_model === 'string' ? row.stage2_model : null,
    stage2_confidence: num(stage2?.confidence) ?? num(row.stage2_confidence),
    processing_error: typeof row.processing_error === 'string' ? row.processing_error : null,
    diagnosed,
    ...(stage1Only ? { stage1_only: true } : {}),
    ...(status?.toLowerCase() === 'verified' && proofRead
      ? { confirmed_by: confirmedBy({ verified_at: str(row.verified_at), resolution_kind: str(row.resolution_kind ?? resolution?.kind), resolution_at: str(row.resolution_at ?? resolution?.at) }) }
      : {}),
    folded_into_pr: num(row.folded_into_pr) ?? num(obj(meta?.folded_into)?.pr_number),
    folded_into_merged: typeof (row.folded_into_merged_at ?? obj(meta?.folded_into)?.merged_at) === 'string',
    folded_into_replaces: String(row.folded_into_replaces ?? obj(meta?.folded_into)?.replaces) === 'true',
    folded_from_pr: num(row.folded_from_pr) ?? num(obj(meta?.folded_into)?.from_pr_number),
    folded_at: typeof row.folded_at === 'string' ? row.folded_at : typeof obj(meta?.folded_into)?.at === 'string' ? (obj(meta?.folded_into)!.at as string) : null,
    reopened_at: typeof row.reopened_at === 'string' ? row.reopened_at : null,
    // A stop from before the last reopen no longer applies (a reopen starts a fresh budget).
    auto_paused: activeAutoPause(row.auto_paused ?? meta?.auto_paused ?? null, typeof row.reopened_at === 'string' ? row.reopened_at : null),
    not_drafted: notDraftedOf(row.not_drafted ?? meta?.not_drafted, typeof row.reopened_at === 'string' ? row.reopened_at : null),
    ...(typeof row.description === 'string' && PRAISE_REPORT.test(row.description) ? { praise: true } : {}),
    signal:
      reportLane({
        lane: typeof row.lane === 'string' ? row.lane : null,
        source: typeof row.source === 'string' ? row.source : null,
        description: typeof row.description === 'string' ? row.description : null,
        status,
        signal_promoted_at: typeof row.signal_promoted_at === 'string' ? row.signal_promoted_at : null,
      }) === 'signal',
  }
}

// ── The state ────────────────────────────────────────────────────────────────

const PROVIDER_NAME: Readonly<Record<CredentialProvider, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  cursor: 'Cursor',
  github: 'GitHub',
}

const CI_HARD_FAIL: ReadonlySet<string> = new Set(['failure', 'timed_out', 'cancelled', 'action_required'])

/**
 * How long after a fix PR closes without merging the page says Mushi is still
 * checking whether another PR, such as a batch, shipped its change (P-SBC5,
 * 2026-12-04: for ~5 min after 56 worker PRs closed, 17 reports invited a
 * retry although the merged batch listed them; the release-ship check that
 * links them reads the whole batch diff and takes minutes).
 * @internal Exported for unit tests only.
 */
export const SHIP_CHECK_WINDOW_MS = 15 * 60_000

const NONE: BugAction = { kind: 'none', label: '' }
const COPY_PROMPT: BugAction = { kind: 'fix', label: 'Copy the fix prompt' }

function ts(a: TruthAttempt): number {
  const t = Date.parse(a.created_at ?? a.started_at ?? '')
  return Number.isFinite(t) ? t : 0
}

function prName(a: TruthAttempt | null | undefined): string {
  return a?.pr_number != null ? `PR #${a.pr_number}` : 'the fix PR'
}

function prLabel(verb: string, a: TruthAttempt | null | undefined): string {
  return a?.pr_number != null ? `${verb} PR #${a.pr_number}` : `${verb} the PR`
}

function make(state: BugStateName, line: string, action: BugAction, fixOffered: boolean): BugState {
  return { state, label: BUG_STATE_LABEL[state], line, action, fix_offered: fixOffered }
}

/** Agent notes that say the report is too thin to tie to code, not a choice to make. */
const THIN_EVIDENCE =
  /\bno concrete defect\b|\bnothing (?:in|from) the (?:evidence|report)\b|\b(?:couldn['’]t|could not|can['’]t|cannot) find (?:a|any) (?:code path|root cause|cause)\b|\bnothing (?:i could check|in the repo) (?:shows|ties|points)\b|\b(?:gives|has) an error (?:string|message) and nothing else\b|\bdoesn['’]t name (?:the|which)\b/i
/** Agent notes that say this is a larger piece of work (a backlog item), not a bug a patch closes. */
const LARGER_TASK = /\bbacklog (?:feature|item|tracker|row)\b|\blarge (?:cleanup|clean-up|job|task)\b|\btracker for\b|\bnot a bug\b|\bcan['’]t be patched\b|\bcannot be patched\b/i
/**
 * Agent notes that say the change is already live or done (needs_human with
 * "already live", "already in place"): a close for a person to confirm, with
 * the agent's notes as the evidence (ADR 0104). Never a close on its own.
 */
const ALREADY_DONE = /\balready (?:live|done|shipped|deployed|in place|implemented|present|handled|merged|on (?:main|master|the default branch))\b|\b(?:is|was|were|are) already (?:fixed|resolved)\b/i
/** Agent notes that say it was not given the files the fix needs (a cloud agent reads part of the repo). */
const MISSING_FILES = /\b(?:supplied|provided|given) files (?:do not|don['’]t) (?:contain|include)\b|\bnot (?:in|among) the (?:supplied|provided|given) files\b/i
/** Openers that say only "I changed nothing". */
const NOTHING_CHANGED = /^(?:i (?:didn['’]t|did not) change (?:anything|any files)|i changed nothing|i made no changes)\b[^.]*\.?$/i

/**
 * Inline markdown to plain text, keeping what the agent quoted: a code span's
 * text stays as written (`Bash(*)`, `ETAX_PAY_STEPS`), and only emphasis pairs
 * at word edges lose their marks, so snake_case and globs survive. The quote
 * read "ETAXPAYSTEPS / ETAXUNVERIFIE" (live 2026-12-05). Same rules as the
 * console's inlinePlain (apps/admin/src/lib/proposedFix.ts).
 */
function inlinePlain(s: string): string {
  const spans: string[] = []
  const held = s.replace(/\u0000/g, ' ').replace(/(?<!`)`+([^`\n]+?)`+/g, (_m, c: string) => `\u0000${spans.push(c) - 1}\u0000`).replace(/`/g, '')
  const plain = held
    .replace(/(^|[^\w*])(\*\*|__)(?=[^\s*_])([^\n]*?[^\s*_])\2(?![\w*])/g, '$1$3')
    .replace(/(^|[^\w*])\*(?=[^\s*).,;:])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1$2')
    // A bold mark the stored text cut open ("1. **script").
    .replace(/\*{2,}/g, '')
  return plain.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)] ?? '')
}

/** The agent's stored answer without the prefix and the verdict line. */
function answerBody(error: string | null | undefined): string {
  return (error ?? '')
    .replace(/^agent (?:says this needs a person|found nothing to change|says the code is in another repo|found nothing it can tie to code):\s*/i, '')
    .replace(/^[\s>*_#-]*mushi verdict[*_]*\s*[:：][\s*_`]*\w+[*_`]*[ \t]*[.:—–-]?\s*/i, '')
}

/** What the agent asks a person for, in plain text, or null when it asks for nothing (agent-request.ts). */
function agentRequest(category: string, error: string | null | undefined, reportText: string | null | undefined): { request: string | null; declared: boolean; notes: string } {
  const answer = splitAgentAnswer(answerBody(error))
  const found = category === 'needs_human' || category === 'not_actionable' ? requestOf(answer, reportText) : null
  return { request: found ? inlinePlain(found) : null, declared: answer.declared !== 'unsaid', notes: answer.notes }
}

const questionLine = (request: string): string => `The coding agent needs your decision: "${request}"`

/** How much of the answer is read for its first sentence. */
const REASON_READ_MAX = 4_000

/**
 * The agent's own reason, without the stored prefix and verdict line: its
 * first sentence that says more than "I changed nothing", at most 140 chars.
 * @internal Exported for unit tests only.
 */
export function agentReasonHead(error: string | null | undefined): string | null {
  const text = inlinePlain(
    splitAgentAnswer(answerBody(error)).notes
      // Headings and quote marks only at a line start: "PR #1431" and "a > b" keep theirs.
      .replace(/(^|\n)\s*((?:#{1,6}|>)\s*)?/g, (all, start: string, mark?: string) => (mark ? start : all))
      .slice(0, REASON_READ_MAX),
  )
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  // A sentence ends at . ! ? before a space and a capital or digit, never inside
  // a file name: "The root .mcp.json launches ..." once read as "The root ."
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/)
  const pick = sentences.map((x) => x.trim()).find((x) => x && !NOTHING_CHANGED.test(x)) ?? null
  if (!pick) return null
  return pick.length > 140 ? `${pick.slice(0, 139).trimEnd()}…` : pick
}

/**
 * The agent's own answer when it opened no PR (cloud-agent-no-pr.ts).
 *
 * `needs_human` was one line for every case ("a person must decide this"):
 * on glot.it 21 of the 30 rows in Needs you said it, while the agent's notes
 * said the report was too thin to tie to code, or that the row was a backlog
 * item, not a bug (live walk 2026-12-01). Each still waits on a person (add
 * detail, plan it, or close it), so it stays in Needs you, but now says which.
 * @internal Exported for unit tests only.
 */
const ALREADY_DONE_LINE = 'The coding agent says this is already done. Check its notes, then close the bug with them as the evidence.'

export function verdictLine(category: string, error?: string | null, reportText?: string | null): string {
  const { request, declared, notes } = agentRequest(category, error, reportText)
  // A request the agent put on its own line leads, whatever its notes say.
  if (request && declared) return questionLine(request)
  switch (category) {
    case 'already_fixed':
      return 'The coding agent says this is already fixed. Check it, then close the bug.'
    case 'wrong_repo':
      return 'The coding agent says this code lives in another repository. Pick the right one, then try again.'
    case 'not_actionable':
      // "Nothing to change" because the default branch already handles it: a close, not a question (F10).
      if (ALREADY_DONE.test(notes)) return ALREADY_DONE_LINE
      return 'The coding agent found nothing in the code to change. Read the evidence and decide.'
    default: {
      // Stopped before the upload (fix-upload-guard.ts NEVER_UPLOADS): the sentence names the files.
      if (notes.includes('never uploads that by itself')) return 'The fix wanted to change files that Mushi Mushi never uploads by itself. Make that change yourself, or close the bug.'
      if (ALREADY_DONE.test(notes)) return ALREADY_DONE_LINE
      if (THIN_EVIDENCE.test(notes)) return 'The report has too little detail to tie to code. Add what you know, or close the bug.'
      if (LARGER_TASK.test(notes)) return 'The coding agent says this is a larger task, not a bug one fix can close. Plan it, or close the bug.'
      // Screens check 2026-12-05 (Fixes, "Missing recovery action for unavailable files"): say which button retries it.
      if (MISSING_FILES.test(notes)) return 'The coding agent was not given the files this needs. Send it to your worker, which has the whole repo, or close the bug.'
      if (request) return questionLine(request)
      if (declared) return 'The coding agent asked you for nothing. Read its notes, then try again or close the bug.'
      return agentReasonHead(error)
        ? 'The coding agent left notes and no question. Read them, then try again or close the bug.'
        : 'The coding agent says a person must decide this. Read its notes, then decide.'
    }
  }
}

interface DeriveBugStateInput {
  report: BugStateReport
  /** From deriveReportFixTruth; null when the report has no fix attempt. */
  truth: ReportFixTruth | null | undefined
  /** Every attempt on the report (any order), for PR numbers and links. */
  attempts?: TruthAttempt[]
  /**
   * The detail route's recipe deploy check (report-deploy-live.ts). A fix
   * proven live by fix-live.ts (an attempt's `live_at`) is Live on the list
   * and the bug page alike, without it.
   */
  deployLive?: { state: 'live' | 'not_live' | 'unknown' } | null
  /** Now, in ms (tests); defaults to Date.now(). */
  now?: number
  /**
   * E4 (ADR 0139): proof the fix works in production (assessment.ts liveConfirmation), read by the
   * detail route. The chip says Confirmed only with it, or on a `verified` report; Live otherwise.
   */
  confirmed?: LiveConfirmation | null
  /**
   * The latest AI review verdict per attempt id (fix_reviews.verdict:
   * 'merge', 'fix_first', 'hold'), from loadReportFixTruths. An open PR the
   * review said not to merge is a decision, never "Ready to review".
   */
  reviewVerdicts?: ReadonlyMap<string, string | null> | null
  /** The scope note of a review whose only objection is scope (scope-decision.ts), per attempt. */
  scopeNotes?: ReadonlyMap<string, string> | null
  /** The newest "Ask for changes" per attempt that owns a PR (MB-007), from loadReportFixTruths. */
  asks?: ReadonlyMap<string, AskStatus> | null
  /** This report's repo-check evidence (loadReportFixTruths `repoChecks`, ADR 0131 N3/N4). */
  repoCheck?: RepoCheckBlock | null
  /** How often fixes for each kind of report shipped (fix-outcome-strata-db.ts), for the Fix offer. */
  strata?: FixOutcomeStrata | null
}

/** A line on the bug stays short; the fix row has the whole reason. */
const ASK_LINE_MAX = 260

/** Review verdicts that mean "do not merge this PR as it is". */
const REVIEW_BLOCKS: ReadonlySet<string> = new Set(['hold', 'fix_first'])

/** The chip of a bug that came back after its fix shipped, when no decision waits on a person: the word of the console's lists (doneWords.ts CAME_BACK_WORD). */
const CAME_BACK_LABEL = 'Came back'

/**
 * One status per bug (ADR 0075 §4). A bug whose earlier fix a reopen or a regression undid never
 * reads Live: it says Came back, and the earlier fix is history (`reopened`).
 */
export function deriveBugState(input: DeriveBugStateInput): BugState {
  const state = deriveBugStateCore(input)
  if (state.state === 'live' || state.state === 'merged' || state.state === 'closed') return state
  const undone = input.truth?.undoneFix ?? undoneFixOf(input.attempts ?? [], input.report)
  if (!undone) return state
  const reopened = {
    pr_number: undone.prNumber,
    shipped_at: undone.shippedAt,
    reopened_at: undone.reopenedAt,
    line: undone.prNumber != null ? `Shipped in PR #${undone.prNumber}, then reopened.` : 'Its fix shipped, then the bug was reopened.',
  }
  // A decision keeps its own chip ("Your decision" is the Fixes queue section); the rest say Came back.
  if (state.state === 'needs_you') return { ...state, reopened }
  const label = state.label === BUG_STATE_LABEL[state.state] || state.label === SORTED_LABEL ? CAME_BACK_LABEL : state.label
  // In flight: "Came back — a new fix is under way" (review r3 P1-1).
  const line = input.truth?.state === 'in_flight' ? 'A new fix is under way. A coding agent is writing it; this usually takes a few minutes.' : state.line
  return { ...state, label, line, reopened }
}

/** "25 October 2026", in UTC. */
const longDay = (iso: string | null | undefined): string => new Date(iso ?? '').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

function deriveBugStateCore(input: DeriveBugStateInput): BugState {
  const { report, truth, deployLive } = input
  const attempts = [...(input.attempts ?? [])].sort((a, b) => ts(b) - ts(a))
  const latest = attempts[0] ?? null
  const status = (report.status ?? '').toLowerCase()
  const fixOfferWhyNot = fixOfferReason(report, input.strata)
  const fixOffered = fixOfferWhyNot == null
  // What a failed fix means reads only the person rule and the two vetoes, never the kind's counts:
  // the state names (and so every Needs you / Working / Done count) then need no extra read, and
  // the sidebar counts stay inside the MB-089 read budget (fix-queue-load.ts countsOnly).
  const offeredWithoutCounts = fixOfferReason(report, null) == null

  // ── Done ──
  if (status === 'dismissed') return make('closed', 'Dismissed. Nothing more to do here.', NONE, false)
  if (truth?.state === 'resolved' || status === 'fixed' || status === 'resolved' || status === 'verified') {
    // Only the current fix: one a reopen or a regression undid is history (review r3 P1-1).
    const merged = attempts.find((a) => isAttemptCurrentFix(a, report)) ?? null
    // Verified: a person, a rescan or a probe confirmed the fix works (report status 'verified').
    // ADR 0139: the chip says Confirmed only at E4 (verified, or input.confirmed); below it, Live.
    const verified = status === 'verified'
    const confirmed = input.confirmed ?? null
    const isConfirmed = verified || confirmed != null
    const provedBy = confirmed?.by ?? report.confirmed_by
    const confirmedLine = provedBy ? CONFIRMED_BY_LINE[provedBy] : 'It is confirmed.'
    const confirmedTail = ` ${confirmedLine}`
    const asConfirmed = (s: BugState): BugState => (isConfirmed ? { ...s, label: CONFIRMED_LABEL } : s)
    const markedAs = verified ? confirmedLine : 'Closed as done, not confirmed.'
    if (!merged) {
      // Its newest PR closed unmerged: the change may have shipped in another
      // PR (a batch folded by hand), which the page can link (F1, 2026-12-04).
      const newestPr = attempts.find((a) => Boolean(a.pr_url))
      if (newestPr && newestPr.pr_state === 'closed') {
        return asConfirmed(make('closed', `${markedAs} Its fix ${prName(newestPr)} closed without merging. If its change shipped in another PR, link that PR.`, NONE, false))
      }
      return asConfirmed(make('closed', `${markedAs} No fix PR was merged from Mushi Mushi.`, NONE, false))
    }
    // Shipped inside another merged PR (a release or a batch): name that PR,
    // never the fix's own closed one (F1, 2026-12-04).
    const via = merged.merged_via_pr_number
    const shipped = typeof via === 'number' && via > 0
    const liveLine = shipped
      ? `The fix shipped in PR #${via} and is running in production.`
      : `The fix in ${prName(merged)} is merged and running in production.`
    // A production deploy containing the merge commit was seen (fix-live.ts):
    // the list and the bug page say Live from the same stored column.
    const liveAt = attempts.filter((a) => isAttemptCurrentFix(a, report) && a.live_at).map((a) => a.live_at as string).sort()[0]
    // Live: in production, nobody has proved it works yet (ADR 0139). Confirmed: E4.
    const liveOrConfirmed = isConfirmed ? `${liveLine}${confirmedTail}` : `${liveLine} Not confirmed yet.`
    if (liveAt) {
      return asConfirmed({ ...make('live', liveOrConfirmed, NONE, false), live_since: liveAt })
    }
    if (deployLive?.state === 'live') {
      return asConfirmed(make('live', liveOrConfirmed, NONE, false))
    }
    // Verified outranks "not seen in production": the fix was confirmed working (2026-12-05).
    if (verified) {
      return asConfirmed(make('live', shipped ? `The fix shipped in PR #${via}.${confirmedTail}` : `The fix in ${prName(merged)} is merged.${confirmedTail}`, NONE, false))
    }
    // A deploy check that saw the old commit running says more than a missing date.
    const noDate = deployLive?.state === 'not_live' ? null : noGoLiveReason(merged, input.now ?? Date.now())
    const serverNote = noDate && noDate !== 'gave_up' ? null : serverPartsNote(merged.files_changed)
    const tail = serverNote
      ? ` ${serverNote}`
      : noDate
        ? ` ${NO_GO_LIVE_LINE[noDate]}`
        : deployLive?.state === 'not_live'
          ? ' It is not in production yet.'
          : ' Mushi Mushi has not seen it in production yet.'
    const on = noDate === 'not_recorded' || noDate === 'gave_up' ? ` on ${longDay(merged.shipped_at ?? merged.merged_at)}` : ''
    const why = noDate ? { no_go_live: noDate } : {}
    if (shipped) {
      // ADR 0119: its own PR closed and the change shipped inside another one, so the chip says
      // Shipped, not Merged (live walk 2026-12-05: "Merged" above "The fix shipped in PR #1392").
      return { ...make('merged', `The fix shipped in PR #${via}${on}.${tail}`, NONE, false), label: 'Shipped', ...why }
    }
    return { ...make('merged', `The fix in ${prName(merged)} ${on ? `was merged${on}` : 'is merged'}.${tail}`, NONE, false), ...why }
  }

  // A machine guess waits for a person (ADR 0075 §7), whatever its fix
  // attempts did: it is never "Needs you" or "Fix failed" until someone
  // promotes it. Before 2026-12-01 this check ran after the fix states, so
  // 143 of glot.it's 230 "bugs need you" were unpromoted guesses.
  if (report.signal) {
    return make(
      'new',
      report.praise
        ? 'A person sent a thumbs-up. There is nothing to fix. Promote it to a bug if it is one, or dismiss it.'
        : 'No person reported this. Mushi Mushi guessed it on its own. Promote it to a bug if it is real, or dismiss it.',
      { kind: 'promote', label: 'Promote to bug' },
      false,
    )
  }

  // ── A fix under way ──
  if (truth?.state === 'in_flight') {
    return make('drafting', 'A coding agent is writing a fix. This usually takes a few minutes.', NONE, fixOffered)
  }
  if (truth?.state === 'pr_open') {
    const pr = attempts.find((a) => a.pr_url && !isAttemptMerged(a) && a.pr_state !== 'closed') ?? null
    // Another PR merged and says it did this work (BL-254): closing this one makes the bug ask about it.
    // Every state of an open PR below says so, whatever else it waits for.
    const instead = pr && report.folded_into_replaces && report.folded_into_merged && foldIsAbout(report, pr) ? `PR #${report.folded_into_pr} merged and says it replaces ${prName(pr)}. If it does, close ${prName(pr)}. ` : ''
    const replaced = instead ? { replaced_by_pr: report.folded_into_pr! } : {}
    // A person asked for changes: an agent is making them, or it could not and the person decides.
    // Either says more than a review of the commit they asked to change.
    const ask = pr ? input.asks?.get(pr.combined_into ?? pr.id) : null
    // Shortened at a sentence or a word, never mid-word or inside a code span (live test run 3, 2026-12-07).
    const askLine = ask ? clipAtBoundary(ask.line, ASK_LINE_MAX) : undefined
    if (ask?.state === 'making') return { ...make('drafting', `${instead}${askLine}`, NONE, fixOffered), label: 'Changing', ...replaced }
    if (ask?.state === 'needs_person') {
      const state = { ...make('needs_you', `${instead}${askLine}`, { kind: 'review_pr', label: prLabel('Open', pr), url: pr?.pr_url ?? null }, fixOffered), ...replaced }
      // The agent's whole answer (up to 1000 characters, as stored) when the line had to be shortened.
      return askLine !== ask.line ? { ...state, answer: ask.line } : state
    }
    // The AI review thinks the bug may already be fixed (review r3 P1-3): a person checks; nothing redoes it.
    if (pr && report.auto_paused?.why === 'maybe_fixed') {
      return { ...make('needs_you', `${instead}${autoPauseLine(report.auto_paused)}`, { kind: 'review_pr', label: prLabel('Open', pr), url: pr.pr_url ?? null }, fixOffered), close_offered: true, ...replaced }
    }
    // The AI review said not to merge it: a decision for a person, not a PR to merge.
    const verdict = pr ? (input.reviewVerdicts?.get(pr.id) ?? '').toLowerCase() : ''
    const scope = pr && verdict === 'fix_first' ? input.scopeNotes?.get(pr.id) : null
    if (pr && scope) return { ...make('needs_you', `${instead}${prName(pr)} fixes it. ${scope}`, { kind: 'review_pr', label: prLabel('Open', pr), url: pr.pr_url ?? null }, fixOffered), ...replaced }
    if (pr && REVIEW_BLOCKS.has(verdict)) {
      return {
        ...make(
          'needs_you',
          verdict === 'hold'
            ? `${instead}The review says not to merge ${prName(pr)}. Read why, then decide.`
            : `${instead}The review asked for changes to ${prName(pr)}. Read them, then decide.`,
          { kind: 'review_pr', label: prLabel('Open', pr), url: pr.pr_url ?? null },
          fixOffered,
        ),
        ...replaced,
      }
    }
    return {
      ...make(
        'ready_to_review',
        ask?.state === 'changed' ? `${instead}${ask.line}` : `${instead}A fix is ready in ${prName(pr)}. Review it, and merge it if it looks right.`,
        { kind: 'review_pr', label: prLabel('Review', pr), url: pr?.pr_url ?? null },
        fixOffered,
      ),
      ...replaced,
    }
  }
  // Review r3 P1-2/P1-3: automatic work stopped on this report (its budget is spent, or the AI
  // review thinks it may already be fixed). A person decides; the line says why, with the counts.
  // The coding agent's own answer keeps its decision buttons (failedState).
  const agentAnswered = truth?.state === 'failed' && latest != null && AGENT_VERDICT_CATEGORIES.has((latest.failure_category ?? '').toLowerCase())
  if (report.auto_paused && !agentAnswered && status !== 'dismissed') {
    const check = report.auto_paused.why === 'maybe_fixed'
    return {
      ...make('needs_you', autoPauseLine(report.auto_paused), { kind: 'triage', label: check ? 'Check it' : 'Read the evidence' }, fixOffered),
      close_offered: true,
    }
  }
  if (truth?.state === 'failed' && latest) return failedState(report, truth, latest, offeredWithoutCounts, input.now ?? Date.now(), attempts, input.repoCheck ?? null)

  // A person set 'fixing' by hand, with no attempt behind it.
  if (status === 'fixing') return make('drafting', 'Someone marked this as being fixed. No fix is running in Mushi Mushi.', NONE, fixOffered)

  // ── No fix yet ──
  // Before `diagnosed`: the first check ran, so the row reads as sorted, but the diagnosis waits.
  if (isHeldByLimit(report)) return { ...make('new', limitLine(report.processing_error)!, NONE, false), label: WAITING_LABEL }
  if (!report.diagnosed) {
    const err = report.processing_error?.trim()
    // fix-worker stamps 'autofix_blocked: …' on the same column; that is about the fix.
    if (err && !err.startsWith('autofix_blocked:')) {
      return make(
        'needs_you',
        'The diagnosis did not finish. Run it again.',
        { kind: 'retry_diagnosis', label: 'Diagnose again' },
        false,
      )
    }
    return make('new', 'Mushi Mushi is reading this report. The diagnosis usually takes under a minute.', NONE, false)
  }
  if (report.metadata_source === SAMPLE_REPORT_METADATA_SOURCE) {
    return make('diagnosed', 'This is a sample bug, so you can see what a diagnosis looks like. Dismiss it when you are done.', NONE, false)
  }
  // Sorted, not diagnosed (F15): the chip and the line say what ran, as the Why section does.
  const sorted = (b: BugState): BugState => (report.stage1_only ? { ...b, label: SORTED_LABEL } : b)
  if (!fixOffered) {
    // A report that leads with "look first" stays out of "Needs you": that count is for bugs a person must act on.
    return sorted({ ...make('diagnosed', fixOfferWhyNot ?? machineGuessReason(), { kind: 'triage', label: 'Check the evidence' }, false), fix_offer_reason: fixOfferWhyNot ?? machineGuessReason() })
  }
  const line =
    status === 'reopened'
      ? 'This bug came back after a fix. Copy the fix prompt into your editor, or send it to a coding agent below.'
      : report.stage1_only
        ? SORTED_LINE
        : 'Mushi Mushi found the likely cause. Copy the fix prompt into your editor, or send it to a coding agent below.'
  return sorted(make('diagnosed', report.not_drafted ? `${line} ${notDraftedNote(report.not_drafted)}` : line, COPY_PROMPT, true))
}

/** The chip of a report whose diagnosis waits for the plan limit or spend cap. */
const WAITING_LABEL = 'Limit reached'

/** The chip and line of a report only the first check read (F15). @internal Exported for unit tests only. */
export const SORTED_LABEL = 'Sorted'
/** @internal Exported for unit tests only. */
export const SORTED_LINE = 'Mushi Mushi sorted this report but has not diagnosed its cause. Read the evidence, then copy the fix prompt into your editor or send it to a coding agent below.'

function failedState(
  report: BugStateReport,
  truth: ReportFixTruth,
  latest: TruthAttempt,
  fixOffered: boolean,
  now: number,
  attempts: readonly TruthAttempt[],
  repoCheck: RepoCheckBlock | null = null,
): BugState {
  // A refused key is cleared by a working key, not by running again.
  if (truth.credential && truth.credential.keyHealthy !== true) {
    const name = PROVIDER_NAME[truth.credential.provider]
    return make(
      'needs_you',
      `The ${name} key was refused, so the fix did not run. Add a working key, then try again.`,
      { kind: 'connect_key', label: `Fix the ${name} key`, provider: truth.credential.provider },
      fixOffered,
    )
  }
  const category = (latest.failure_category ?? '').toLowerCase()
  if (AGENT_VERDICT_CATEGORIES.has(category)) {
    // The same answer twice in a row: Mushi stops retrying it (repeated-verdict.ts), and says so.
    const repeated = repeatedAgentVerdict(attempts) === category
    const said = verdictLine(category, latest.error, report.words)
    const line = repeated ? `${said} ${REPEATED_VERDICT_NOTE}` : said
    const asked = agentRequest(category, latest.error, report.words)
    const question = asked.request && said === questionLine(asked.request) ? asked.request : null
    // Its notes say the default branch already has it: the row offers "It is fixed: close" first (F10).
    const alreadyDone = (category === 'needs_human' || category === 'not_actionable') && !question && ALREADY_DONE.test(asked.notes)
    return {
      ...make('needs_you', line, { kind: 'triage', label: 'Read the notes' }, fixOffered),
      agent_verdict: category,
      // The question when there is one: the console quotes it, and the answer box repeats it.
      agent_reason: question ?? agentReasonHead(latest.error),
      ...(repeated ? { agent_repeated: true } : {}),
      ...(alreadyDone ? { close_offered: true } : {}),
    }
  }
  // Folded into a batch PR (F8): the report stays in Fixing until the batch
  // ships, so the chip says Fixing too, never Diagnosed beside a Status of
  // Fixing (console walk 2026-12-04, report page gap B).
  if (latest.pr_state === 'closed' && report.folded_into_pr != null && foldIsAbout(report, latest) && (report.status ?? '').toLowerCase() === 'fixing') {
    // R11: the batch merged and Mushi found no proof it carried this fix (a reworked fix needs a
    // person's word). Ask now instead of holding it in Fixing until the 14-day hold lets go.
    if (report.folded_into_merged) {
      const n = report.folded_into_pr
      return {
        ...make(
          'needs_you',
          `PR #${n} merged${report.folded_into_replaces ? ` and says it replaces ${prName(latest)}` : `, but Mushi Mushi can't find the lines of ${prName(latest)} in it`}. Did #${n} ship this fix? Say so, close the bug, or try the fix again.`,
          { kind: 'link_shipped', label: `Say if #${n} shipped it` },
          fixOffered,
        ),
        close_offered: true,
      }
    }
    return {
      ...make(
        'drafting',
        `${prName(latest).replace(/^the/, 'The')} closed, ${report.folded_into_replaces ? 'replaced by' : 'folded into'} PR #${report.folded_into_pr}. The bug stays in Fixing until #${report.folded_into_pr} ships.`,
        NONE,
        fixOffered,
      ),
      label: 'Fixing',
    }
  }
  // A closed PR is a decision someone already made (closed by hand, or by
  // the PR clean-up): the bug is back to Diagnosed, waiting for a fix. Every
  // one counted as "Needs you" until 2026-12-01 (48 of one app's 230). Since
  // 2027-01-01 the queue counts those nothing will try again (stuck-causes.ts
  // stoppedTrying); the state stays Diagnosed.
  if (latest.pr_state === 'closed') {
    const closedAt = Date.parse(latest.updated_at ?? '')
    const since = now - closedAt
    // A later rewrite of the row is no new close.
    const closedBefore = now - Date.parse(latest.auto_decide_checked_at ?? '') > 86_400_000
    if (latest.merged_via_pr_number == null && !closedBefore && Number.isFinite(since) && since >= 0 && since < SHIP_CHECK_WINDOW_MS) {
      return {
        ...make(
          'drafting',
          `${prName(latest).replace(/^the/, 'The')} closed without merging a moment ago. Mushi Mushi is checking whether another PR, such as a batch, shipped this change. If none did, you can try again here in a few minutes.`,
          NONE,
          fixOffered,
        ),
        label: 'Checking',
      }
    }
    return {
      ...make(
        'diagnosed',
        `${prName(latest).replace(/^the/, 'The')} was closed without merging. Copy the fix prompt to try again, or close the bug.`,
        fixOffered ? COPY_PROMPT : { kind: 'triage', label: 'Check the evidence' },
        fixOffered,
      ),
      close_offered: true,
    }
  }
  const conclusion = (latest.check_run_conclusion ?? '').toLowerCase()
  if (latest.pr_url && !isAttemptMerged(latest) && CI_HARD_FAIL.has(conclusion)) {
    const infra = readFixCiInfra(latest.ci_infra)?.infra
    return make(
      'fix_failed',
      infra
        ? `The test machine stopped, so the fix in ${prName(latest)} was not tested. Run the checks again.`
        : `The checks failed on ${prName(latest)}. Open it to see why.`,
      { kind: 'review_pr', label: prLabel('Open', latest), url: latest.pr_url },
      fixOffered,
    )
  }
  if ((latest.status ?? '').toLowerCase().startsWith('skipped')) {
    return make('needs_you', 'Mushi Mushi skipped the fix. The reason is below.', { kind: 'triage', label: 'See why' }, fixOffered)
  }
  // ADR 0075 §6: on a low-confidence bug, stop after a failed attempt and ask.
  if (!fixOffered) {
    // ADR 0133: no model's own number in the words.
    return make(
      'needs_you',
      'The fix failed, and no person reported this bug. Check the evidence before you try again.',
      { kind: 'triage', label: 'Check the evidence' },
      false,
    )
  }
  if (truth.failureBucket === AGENT_OUT_OF_USAGE_BUCKET) {
    return make(
      'fix_failed',
      "The coding agent's account ran out of credits. Try again when they are back.",
      { kind: 'retry', label: 'Try again' },
      true,
    )
  }
  // ADR 0131 N3/N4 (live walk 2026-12-08): the repo's own git hook refused the push. When the same
  // check refused other bugs' fixes too, Try again fails the same way: the main action is the check.
  const status = (latest.status ?? '').toLowerCase()
  if (truth.retryable && status === 'failed' && isHookRefusal(latest.error)) {
    const checks = hookCheckNames(latest.error)
    const named = checks.length ? ` (${checks.slice(0, 3).join(', ')})` : ''
    const hook = /pre-commit|git commit failed/i.test(latest.error ?? '') && !/git push failed|pre-push/i.test(latest.error ?? '') ? 'commit' : 'push'
    if (repoCheck && repoCheck.others > 0) {
      return {
        ...make(
          'fix_failed',
          `Your repo's own ${hook} check${named} stopped this fix, and the fixes of ${repoCheck.others} other bug${repoCheck.others === 1 ? '' : 's'}. Trying again stops the same way until that check passes in your repo: fix it there first.`,
          { kind: 'triage', label: 'See the failing check' },
          true,
        ),
        repo_check: repoCheck,
      }
    }
    return make(
      'fix_failed',
      `Your repo's own ${hook} check${named} stopped this fix before it opened a pull request.`,
      { kind: 'retry', label: 'Try again' },
      true,
    )
  }
  // The reason in one plain sentence beside the status (ADR 0131 N3: "details are below" pointed at
  // a closed disclosure). Never the raw log; nothing when no rule knows the error.
  const reason = failureReason(latest)
  if (truth.retryable) {
    return make(
      'fix_failed',
      latest.pr_url
        ? `The last fix attempt failed after it opened ${prName(latest)}.${reason}`
        : `The last fix attempt failed before it opened a pull request.${reason}`,
      { kind: 'retry', label: 'Try again' },
      true,
    )
  }
  return make('fix_failed', `The last fix attempt failed.${reason}`, { kind: 'triage', label: 'See what happened' }, true)
}

/**
 * The report's fold note is about this attempt's PR: the note names it (`from_pr_number`), or, on
 * a note written before that field, it was recorded after the attempt started. A later fix's PR is
 * never "folded into" the batch an earlier fix went to (review r3 P1-1).
 * @internal Exported for unit tests only.
 */
export function foldIsAbout(report: Pick<BugStateReport, 'folded_from_pr' | 'folded_at'>, a: TruthAttempt): boolean {
  if (report.folded_from_pr != null) return a.pr_number != null && report.folded_from_pr === a.pr_number
  const at = Date.parse(report.folded_at ?? '')
  return !Number.isFinite(at) || at >= ts(a)
}

/** " " + the humanized title of a failed attempt's error, or "" when no rule knows it. */
function failureReason(a: TruthAttempt): string {
  const h = humanizeFixError(a.error, { category: a.failure_category ?? null })
  if (!h || h.known === false) return ''
  return ` ${clipAtBoundary(h.title, 160)}`
}
