/**
 * FILE: packages/server/supabase/functions/_shared/autofix-brakes.ts
 * PURPOSE: Two brakes on fixes Mushi starts ON ITS OWN (trigger 'automatic').
 *          A fix a person starts is never stopped by them.
 *
 *   1. Open-PR cap. When this many Mushi fix PRs are already waiting for
 *      review, a new automatic fix only adds to the pile. In one week of
 *      2026-11 an owner had 73 fix PRs opened, 6 merged and 44 stuck (the
 *      oldest for 40 days).
 *   2. Red base branch. When most recent runs of a workflow on the default
 *      branch failed, a fix PR branched from it cannot go green either, so
 *      the dispatch waits until main is green again.
 *
 *   3. The autonomy dial (autofix-mode.ts). Only "Draft fixes for confident
 *      diagnoses" lets Mushi start a fix on its own, and then only for a kind
 *      of report whose fixes provably ship more often than not (ADR 0134,
 *      fix-outcome-strata.ts certifiedFor), whoever sent the report (since
 *      2026-12-05 a widget report gets no pass). The model's own confidence
 *      gates nothing: on 2026-12-08 it did not rank which fixes shipped.
 *   4. Stop after one failed try on an uncertified kind (ADR 0075 §6, 0134):
 *      once such a fix failed (or its PR was closed unmerged), no automatic
 *      retry. The report waits for a person.
 *   5. Content, not code (content-claim.ts): a report that says a fact, a
 *      price, hours, legal or tax wording, a translation or a plan's contents
 *      is wrong never goes to an agent on its own, in any position.
 *   6. Public reports wait for the team (ADR 0075 amendment, 2026-12-06):
 *      a report that came through the app's public widget or SDK key, which anyone can use, goes to an agent
 *      only when a member clicks Fix it or queues it.
 *
 *          Pure: fix-worker reads the rows and calls these. The vitest suite
 *          imports this file directly (src/__tests__/autofix-brakes.test.ts),
 *          so it imports only other import-free files.
 */

import { allowsAutomaticFixes, automaticFixBlockedByMode, type AutofixMode } from './autofix-mode.ts'
import { SOURCE_VALUES_BY_KIND, reportSourceKindOf } from './report-source-kind.ts'
import { personOnlyWhy, putOffUntil } from './security-check/later.ts'
import { contentClaimOf, contentClaimReason } from './content-claim.ts'
import { isAgentOutOfUsageError } from './agent-out-of-usage.ts'
import { REPEATED_VERDICT_NOTE, repeatedAgentVerdict } from './repeated-verdict.ts'
import { WAITING_ON_OWNER_REASON, waitingOnOwner } from './waiting-on-owner.ts'
import { certifiedFor, SOURCES_OF_KIND, type CertifyPurpose, type FixOutcomeStrata, type StrataSource } from './fix-outcome-strata.ts'
import { automaticFixRefusal, type AutoPauseWhy } from './report-auto-budget.ts'

/**
 * Open Mushi fix PRs at which automatic fixes stop, when the project sets no cap.
 * @internal Exported for unit tests only.
 */
export const DEFAULT_AUTOFIX_MAX_OPEN_PRS = 5

/** Completed runs per workflow the red-branch check looks at (newest first). @internal */
export const BASE_RED_WINDOW = 10
/** Failed runs within that window that count as "the branch is red". @internal */
export const BASE_RED_MIN_FAILURES = 7
/**
 * Runs older than this are ignored. ci_workflow_runs keeps 90 days and is
 * filled by a daily collector: if the connector stops, old red runs must not
 * pause auto-fix for weeks. @internal
 */
export const BASE_RED_MAX_AGE_DAYS = 7

/** Conclusions that count as failed (merge-queue.ts uses the same set). */
const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'action_required', 'startup_failure'])
/**
 * Conclusions that count as passed. Anything else (cancelled by concurrency,
 * skipped, neutral) says nothing about the code and is left out.
 */
const PASSED_CONCLUSIONS = new Set(['success'])

export interface OpenFixPrRow {
  pr_url?: string | null
  pr_number?: number | null
  pr_state?: string | null
  merged_at?: string | null
  status?: string | null
}

/**
 * True while the attempt's PR is still open on GitHub: not merged, not
 * closed. Unlike fix-report-truth's isAttemptPrOpen, a PR whose CI went red
 * still counts: it is still open and still waiting for a person.
 * @internal Exported for unit tests only.
 */
export function isOpenFixPr(a: OpenFixPrRow): boolean {
  if (!a.pr_url || a.merged_at) return false
  if (a.pr_state === 'open' || a.pr_state === 'draft') return true
  // PR state not read yet: a completed attempt that opened a PR is waiting on review.
  return a.pr_state == null && (a.status ?? '').toLowerCase() === 'completed'
}

/** Distinct open fix PRs: a retry that reused a PR is one PR, not two. */
export function countOpenFixPrs(rows: readonly OpenFixPrRow[]): number {
  const keys = new Set<string>()
  for (const r of rows) {
    if (!isOpenFixPr(r)) continue
    keys.add((r.pr_url ?? '').trim().toLowerCase().replace(/\/+$/, ''))
  }
  return keys.size
}

type BrakeName = 'open_pr_cap' | 'base_branch_red' | 'autonomy' | 'uncertified_kind' | 'needs_you' | 'content_claim' | 'public_report' | 'source_floor' | 'ask_cap' | 'report_budget'
/** `pause`: the per-report stop to store on the report (report-auto-budget.ts), for `report_budget`. */
export type BrakeVerdict = { allowed: true } | { allowed: false; brake: BrakeName; reason: string; pause?: AutoPauseWhy }

// ─────────────────────────────────────────────────────────────────────────────
// 7. Per-source drafting floor and the ask cap (owner decision (b),
//    2026-12-05; every app since 2026-12-24). Tighten-only
//    until ADR 0124's two-week baseline: a source whose fix PRs rarely ship
//    is diagnosed but not drafted unasked, and at most AI_ASK_CAP fixes Mushi
//    started on its own wait on a person at once, across the owner's apps.
//    A person's report, a security source and a person's "Fix it" are exempt.
// ─────────────────────────────────────────────────────────────────────────────

/** A source drafts unasked only when its PR-yield lower bound is at least this. */
export const SOURCE_DRAFT_YIELD_FLOOR = 0.15

/**
 * PR-yield lower bounds per `reports.source` (Beta(1,3) p10 of shipped ÷
 * (shipped + closed unshipped), 30 days to 2026-12-05; status/signal-audit.md
 * §2b). Keyed by the raw source, not its kind: "check" spans code_audit
 * (0.45) and ai_scan (0.01). A source missing here has no measured yield and
 * drafts as before.
 * @internal Exported for unit tests only.
 */
export const SOURCE_PR_YIELD_LB_2026_12_05: Readonly<Record<string, number>> = {
  code_audit: 0.45,
  widget: 0.21,
  ux_scorecard: 0.54,
  sentry: 0.11,
  security_advisory: 0.24,
  api: 0.26,
  library_modernizer: 0.02,
  security_check: 0.01,
  ai_scan: 0.01,
  // n = 6; below the floor, so diagnose-only (lead, 2026-12-06). Tighten-only: a person can still Fix it.
  skill_run: 0.06,
}

/** Security sources: never held by the floor or the cap (owner decision (b)). */
const SECURITY_SOURCES: ReadonlySet<string> = new Set(['security_check', 'security_advisory', 'security_scan'])

/** A report the floor and the cap never hold: a person wrote it, or it is a security finding. */
export function askExempt(r: DiagnosisReportRow): boolean {
  return reportFromPerson(r) || (r.source != null && SECURITY_SOURCES.has(r.source))
}

/** May Mushi draft this report unasked, by its source's measured PR yield? */
export function decideSourceDraft(r: DiagnosisReportRow, yields: Readonly<Record<string, number>> = SOURCE_PR_YIELD_LB_2026_12_05): BrakeVerdict {
  if (askExempt(r) || !r.source) return { allowed: true }
  const lb = yields[r.source]
  if (lb === undefined || lb >= SOURCE_DRAFT_YIELD_FLOOR) return { allowed: true }
  return {
    allowed: false,
    brake: 'source_floor',
    reason: `Diagnosed, not drafted: measured across Mushi Mushi's own apps, few fixes it drafted on its own for ${r.source} reports shipped, so it drafts one when you click Fix it.`,
  }
}

/** Fixes Mushi started on its own that may wait on a person at once. */
export const AI_ASK_CAP = 2

/** MUSHI_AI_ASK_CAP_OVERRIDE "<n> until <ISO>": a raise (to at most 10, never lower) that lapses at its time. */
export function askCapFor(now: Date, v?: string | null): number {
  const [n, , t] = (v ?? '').trim().split(/\s+/)
  return now.getTime() < Date.parse(t) ? Math.min(10, Math.max(AI_ASK_CAP, Number(n) || 0)) : AI_ASK_CAP
}

export interface AskRow extends OpenFixPrRow {
  /** fix_attempts.id: a row in fix_decisions means a decision was made. */
  id?: string | null
  report: DiagnosisReportRow | null
}

/**
 * Asks waiting on a person: distinct open Mushi fix PRs (a combined or retried
 * PR is one ask) with no decision, whose report is neither a person's nor a
 * security finding. `inFlight`: fixes Mushi started on its own that have no
 * PR yet (a queued cloud job, a lane's own pick); each will be one, so each
 * counts now, or a burst would pass the cap before the first PR opens.
 */
export function countAiAsks(
  rows: readonly AskRow[],
  decided: ReadonlySet<string>,
  inFlight: ReadonlyArray<{ key: string; report: DiagnosisReportRow | null }> = [],
): number {
  const keys = new Set<string>()
  for (const f of inFlight) if (f.report && !askExempt(f.report)) keys.add(`in-flight:${f.key}`)
  for (const r of rows) {
    if (!isOpenFixPr(r)) continue
    if (r.id && decided.has(r.id)) continue
    if (!r.report || askExempt(r.report)) continue
    keys.add((r.pr_url ?? '').trim().toLowerCase().replace(/\/+$/, ''))
  }
  return keys.size
}

/** The ask cap for a fix Mushi would start on its own. */
export function decideAskCap(openAsks: number, cap = AI_ASK_CAP): BrakeVerdict {
  if (openAsks < cap) return { allowed: true }
  return {
    allowed: false,
    brake: 'ask_cap',
    reason: `${openAsks} ${openAsks === 1 ? 'fix' : 'fixes'} Mushi Mushi started on its own wait for your OK before another draft is written. Review them, or press Fix it on this one.`,
  }
}

/**
 * The open-PR cap. `cap` is project_settings.autofix_max_open_prs: null means
 * no cap (the owner cleared it), undefined means the column is not there yet
 * (before its migration), which falls back to the default. `waitingForRead`: open PRs `openPrs`
 * leaves out because they wait only for a person to read them (open-fix-prs-db.ts), said in the reason.
 */
export function decideOpenPrCap(openPrs: number, cap: number | null | undefined, waitingForRead = 0): BrakeVerdict {
  const limit = cap === undefined ? DEFAULT_AUTOFIX_MAX_OPEN_PRS : cap
  if (limit == null || openPrs < limit) return { allowed: true }
  const fixes = openPrs === 1 ? '1 Mushi Mushi fix is' : `${openPrs} Mushi Mushi fixes are`
  const one = waitingForRead === 1
  return {
    allowed: false,
    brake: 'open_pr_cap',
    reason:
      (waitingForRead > 0
        ? `Skipped: ${fixes} open and not finished. ${waitingForRead} more ${one ? 'waits' : 'wait'} only for you to read and ${one ? 'does' : 'do'} not count. `
        : `Skipped: ${fixes} waiting for review; review those first. `) +
      `Mushi Mushi starts new fixes on its own again below ${limit} open (Settings → General → Spend limits).`,
  }
}

export interface CiRunRow {
  repo?: string | null
  name?: string | null
  workflow_path?: string | null
  event?: string | null
  head_branch?: string | null
  status?: string | null
  conclusion?: string | null
  started_at?: string | null
  completed_at?: string | null
}

/** @internal */
export interface RedWorkflow {
  workflow: string
  failed: number
  counted: number
}

export interface RedBranchOptions {
  /** Defaults to the clock. Runs older than BASE_RED_MAX_AGE_DAYS before it are ignored. */
  now?: Date
  /**
   * Workflow files that run on pull requests (prTriggeredWorkflowPaths). When
   * known, a workflow that never runs on a PR (a deploy, a release) cannot
   * hold a fix PR and is left out. Null: not known, every workflow counts.
   */
  prWorkflowPaths?: ReadonlySet<string> | null
}

function runTime(r: CiRunRow): number {
  const t = Date.parse(r.completed_at ?? r.started_at ?? '')
  return Number.isFinite(t) ? t : 0
}

/** `.github/workflows/ci.yml@refs/heads/main` → `.github/workflows/ci.yml`. */
function workflowFile(path: string | null | undefined): string | null {
  const p = (path ?? '').trim().split('@')[0]!
  return p || null
}

/**
 * The workflow files, from the GitHub connector's snapshot
 * (facts.workflowFiles: path → YAML), that run on pull requests. Null when
 * no file is known. A plain text match: a file that only mentions
 * `pull_request` elsewhere is kept, which errs toward counting it.
 */
export function prTriggeredWorkflowPaths(workflowFiles: unknown): Set<string> | null {
  if (!workflowFiles || typeof workflowFiles !== 'object') return null
  const entries = Object.entries(workflowFiles as Record<string, unknown>).filter(([, yaml]) => typeof yaml === 'string')
  if (entries.length === 0) return null
  return new Set(entries.filter(([, yaml]) => /\b(pull_request|pull_request_target|merge_group)\b/.test(yaml as string)).map(([path]) => path))
}

/**
 * The workflows that are red on the default branch: within the last
 * BASE_RED_WINDOW decided runs (success or failed; cancelled and skipped
 * runs say nothing about the code) at least BASE_RED_MIN_FAILURES failed,
 * and the newest one failed too, so a branch that just went green again is
 * not reported red. Runs older than BASE_RED_MAX_AGE_DAYS are ignored.
 *
 * Only push runs count (or runs with no event, from the CI webhook): a
 * scheduled audit or a manual run that fails is not what holds a PR.
 * Workflows are kept apart, so a red deploy workflow is not mixed into the
 * CI workflow's numbers, and when the workflow files are known only those
 * that run on PRs count.
 * @internal Exported for unit tests only.
 */
export function redWorkflows(runs: readonly CiRunRow[], defaultBranch: string, opts: RedBranchOptions = {}): RedWorkflow[] {
  const oldest = (opts.now ?? new Date()).getTime() - BASE_RED_MAX_AGE_DAYS * 86_400_000
  const prPaths = opts.prWorkflowPaths ?? null
  const byWorkflow = new Map<string, { workflow: string; runs: CiRunRow[] }>()
  for (const r of runs) {
    if ((r.status ?? 'completed') !== 'completed') continue
    if (r.head_branch != null && r.head_branch !== defaultBranch) continue
    if (r.event != null && r.event !== 'push') continue
    if (runTime(r) < oldest) continue
    const file = workflowFile(r.workflow_path)
    if (prPaths && file && !prPaths.has(file)) continue
    const conclusion = (r.conclusion ?? '').toLowerCase()
    if (!FAILED_CONCLUSIONS.has(conclusion) && !PASSED_CONCLUSIONS.has(conclusion)) continue
    const workflow = (r.name ?? '').trim() || (r.workflow_path ?? '').trim() || 'CI'
    const key = JSON.stringify([r.repo ?? '', workflow])
    const group = byWorkflow.get(key) ?? { workflow, runs: [] }
    group.runs.push(r)
    byWorkflow.set(key, group)
  }
  const red: RedWorkflow[] = []
  for (const { workflow, runs: list } of byWorkflow.values()) {
    const recent = [...list].sort((a, b) => runTime(b) - runTime(a)).slice(0, BASE_RED_WINDOW)
    const failed = recent.filter((r) => FAILED_CONCLUSIONS.has((r.conclusion ?? '').toLowerCase())).length
    const newestFailed = FAILED_CONCLUSIONS.has((recent[0]?.conclusion ?? '').toLowerCase())
    if (failed >= BASE_RED_MIN_FAILURES && newestFailed) {
      red.push({ workflow, failed, counted: recent.length })
    }
  }
  return red.sort((a, b) => b.failed - a.failed || a.workflow.localeCompare(b.workflow))
}

/** Pause automatic fixes while the default branch is red. No CI data never blocks. */
export function decideBaseBranchRed(runs: readonly CiRunRow[], defaultBranch: string, opts: RedBranchOptions = {}): BrakeVerdict {
  const [worst] = redWorkflows(runs, defaultBranch, opts)
  if (!worst) return { allowed: true }
  return {
    allowed: false,
    brake: 'base_branch_red',
    reason:
      `Skipped: Your '${worst.workflow}' check is failing on ${defaultBranch} ` +
      `(${worst.failed} of the last ${worst.counted} runs). Fixes cannot go green until it does.`,
  }
}

// ── Certified kinds and the one-try stop (ADR 0075 §5, §6; ADR 0134) ──────────

/** `reports.source` values a person never wrote (Sentry, alarms, setup tasks, Mushi's own checks). */
const MACHINE_SOURCES: ReadonlySet<string> = new Set([
  ...SOURCE_VALUES_BY_KIND.sentry,
  ...SOURCE_VALUES_BY_KIND.alarm,
  ...SOURCE_VALUES_BY_KIND.task,
  ...SOURCE_VALUES_BY_KIND.check,
])

/** SDK triggers that file a report with nobody writing it (fixOffer.ts AUTO_CAPTURE_TRIGGERS). */
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set(['window-error', 'unhandled-rejection', 'captureException', 'captureMessage'])

export interface DiagnosisReportRow {
  source?: string | null
  /** environment.platform: 'audit' marks an older code-audit finding filed through the widget. */
  platform?: string | null
  proactive_trigger?: string | null
  /** The model's own number (`p_raw`). Kept for calibration; it gates nothing (ADR 0134). */
  confidence?: number | null
  custom_metadata?: Record<string, unknown> | null
  /** reports.reopened_at: the per-report budget counts from here (report-auto-budget.ts). */
  reopened_at?: string | null
  /** Its confidence, and its contentClaim label (content-claim.ts). */
  stage2_analysis?: Record<string, unknown> | null
  /** Which models diagnosed it, for its kind (fix-outcome-strata.ts diagnosisMethodOf). */
  stage1_model?: string | null
  stage2_model?: string | null
  /** The report's words, read for a content claim when Stage 2 did not label one. */
  summary?: string | null
  title?: string | null
  description?: string | null
}

/**
 * A person wrote this report: the widget, the SDK, a manual report or the
 * owner's own test sample. A prompt (rage-click, shake) that opens the widget
 * still counts; an error the SDK captured on its own does not.
 * Mirrors fixOffer.ts reportFromPerson.
 * @internal
 */
export function reportFromPerson(r: DiagnosisReportRow): boolean {
  if (r.custom_metadata?.source === 'admin_test_report') return true
  if (r.source && MACHINE_SOURCES.has(r.source)) return false
  // A check filed under another source (an older audit loop used the widget, 2026-12-01):
  // the same answer as bug-state's fix offer, so it is never fixed on its own as a person's report.
  const metaSource = typeof r.custom_metadata?.source === 'string' ? r.custom_metadata.source : null
  if (reportSourceKindOf({ source: r.source ?? null, metadata_source: metaSource, platform: r.platform ?? null }) !== 'user') return false
  const trigger = r.proactive_trigger ?? ''
  return !(AUTO_CAPTURE_TRIGGERS.has(trigger) || trigger.startsWith('node-'))
}

/** Sources anyone holding the app's public SDK key can write (the widget and the SDK's own reports). */
const PUBLIC_CHANNEL_SOURCES: ReadonlySet<string> = new Set(['widget', 'sdk'])

/**
 * The report came through the app's public channel: anyone who loads the app
 * can send one, and its words reach the agent's prompt (ADR 0075 amendment,
 * 2026-12-06; GitHub's coding agent likewise never presents comments from
 * people without write access). A report with no source counts as public, and
 * so does the console's test sample: it is stored as a widget report, and
 * waiting for a click costs its owner nothing.
 */
export function fromPublicChannel(r: DiagnosisReportRow): boolean {
  return r.source == null || PUBLIC_CHANNEL_SOURCES.has(r.source)
}

/** Every report of this kind waits for a person, by the two rules above: Settings must not say it is fixed on its own. */
export function kindWaitsForPerson(kind: StrataSource): boolean {
  const sources = SOURCES_OF_KIND[kind]
  return sources.length > 0 && sources.every((source) => fromPublicChannel({ source }) || !decideSourceDraft({ source }).allowed)
}

export const PUBLIC_REPORT_REASON =
  "Waits for your team: it came through your app's public widget, which anyone can use, so Mushi Mushi starts a fix only when a member clicks Fix it or queues it."

/**
 * Mushi Mushi may not start this fix with no person: its kind of report is not certified for
 * `purpose` (ADR 0134). A person's report gets no pass: anyone can send one through the public
 * widget, and "a person saw something" says nothing about whether a fix for it ships
 * (2026-12-05: widget reports skipped this brake). The one exception is the owner's own test
 * sample from the console. No strata (not loaded, not fitted yet) means not certified.
 */
export function uncertifiedFor(
  r: DiagnosisReportRow,
  strata: FixOutcomeStrata | null | undefined,
  purpose: CertifyPurpose = 'auto',
): boolean {
  if (r.custom_metadata?.source === 'admin_test_report') return false
  return !certifiedFor(r, strata, purpose)
}

/**
 * Why a lane must not pick this open report on its own, or null. A lane
 * owner chose to let it take open reports, so the dial does not apply; a
 * content claim and an unsure diagnosis still need a person to queue it.
 */
export function selfPickBlock(
  r: DiagnosisReportRow,
  opts: { strata?: FixOutcomeStrata | null } = {},
): string | null {
  const claim = contentClaimOf(r)
  if (claim) return contentClaimReason(claim)
  if (fromPublicChannel(r)) return PUBLIC_REPORT_REASON
  if (uncertifiedFor(r, opts.strata)) return UNCERTIFIED_LANE_REASON
  return null
}

/**
 * Why a lane leaves an uncertified kind of report for a person (ADR 0134). Never a number.
 * @internal Exported for tests.
 */
export const UNCERTIFIED_LANE_REASON =
  'Waits for a person: fixes for reports like this have not shipped often enough for Mushi Mushi to start one on its own. Queue it to run it.'

export interface PriorFixAttemptRow {
  status?: string | null
  failure_category?: string | null
  error?: string | null
  pr_url?: string | null
  pr_state?: string | null
  merged_at?: string | null
  /** Its change shipped inside another PR (2026-12-05): its own closed PR was not a failed try. */
  shipped_at?: string | null
  created_at?: string | null
}

/**
 * Failures that say nothing about the bug: the provider was busy, or the
 * agent's account ran out of usage. A new run on another key may work.
 */
const NOT_ABOUT_THE_BUG = /rate.?limit|usage limit|weekly (?:usage )?limit|out of usage|quota|\b429\b|overloaded|^Reaped:/i

/**
 * True when Mushi really tried this bug and it did not work: the run failed
 * with a category (a budget skip writes none), or its PR was closed unmerged.
 * @internal Exported for unit tests only.
 */
export function isFailedFixTry(a: PriorFixAttemptRow): boolean {
  if (a.merged_at || a.shipped_at) return false
  if (a.pr_url && a.pr_state === 'closed') return true
  if ((a.status ?? '').toLowerCase() !== 'failed' || !a.failure_category) return false
  if (a.failure_category === 'llm_rate_limit' || a.failure_category === 'github_rate_limit') return false
  return !NOT_ABOUT_THE_BUG.test(a.error ?? '') && !isAgentOutOfUsageError(a.error)
}

/**
 * The dial and the low-confidence rules for a fix Mushi would start on its
 * own. A fix a person starts never comes here.
 */
export function decideAutomaticFixGate(input: {
  mode: AutofixMode
  report: DiagnosisReportRow
  attempts: readonly PriorFixAttemptRow[]
  now?: Date
  /** How often fixes for each kind of report shipped (fix-outcome-strata-db.ts). Missing = not certified. */
  strata?: FixOutcomeStrata | null
  /** spend_down: a spend-down dispatch, certified at its own bound (ADR 0134 §4, prepaid credits). */
  purpose?: CertifyPurpose
}): BrakeVerdict {
  const byMode = automaticFixBlockedByMode(input.mode)
  if (byMode || !allowsAutomaticFixes(input.mode)) {
    return { allowed: false, brake: 'autonomy', reason: byMode ?? 'Skipped: automatic fixes are off for this app.' }
  }
  // A person set this security finding for later (Security page, ADR 0095): nothing fixes it on its own before then.
  const later = putOffUntil(input.report.custom_metadata ?? null, input.now ?? new Date())
  if (later) return { allowed: false, brake: 'autonomy', reason: `Skipped: you set this for later, until ${later}. Fix it yourself any time, or bring it back on the page "Is it safe to ship?".` }
  // "Made outside your migrations": which objects to keep or remove is the person's call (ADR 0095).
  // A person marked this bug as waiting on the owner (waiting-on-owner.ts): no automatic retries.
  if (waitingOnOwner(input.report.custom_metadata ?? null)) return { allowed: false, brake: 'autonomy', reason: WAITING_ON_OWNER_REASON }
  const personWhy = personOnlyWhy(input.report.custom_metadata ?? null)
  if (personWhy === 'tenancy') return { allowed: false, brake: 'autonomy', reason: `Skipped: this fix changes who can read or write each tenant's data. Read the finding on the page "Is it safe to ship?", then Fix it yourself.` }
  if (personWhy) return { allowed: false, brake: 'autonomy', reason: 'Skipped: only you can choose which of these objects to keep and which to remove. Choose on the page "Is it safe to ship?", then Fix it.' }
  // Content, not code (a price, a translation, opening hours…): a person checks it, in every position of the dial.
  const claim = contentClaimOf(input.report)
  if (claim) return { allowed: false, brake: 'content_claim', reason: contentClaimReason(claim) }
  if (fromPublicChannel(input.report)) return { allowed: false, brake: 'public_report', reason: PUBLIC_REPORT_REASON }
  // The coding agent gave the same no-PR answer twice in a row (repeated-verdict.ts).
  if (repeatedAgentVerdict(input.attempts)) {
    return { allowed: false, brake: 'needs_you', reason: `Needs you: the coding agent opened no pull request, twice in a row, with the same answer. ${REPEATED_VERDICT_NOTE} Read its notes, then fix it yourself or close it.` }
  }
  // Review r3 P1-2: one budget per report across every automatic path, a person's attempts counted.
  const spent = automaticFixRefusal(input.attempts, input.report.custom_metadata ?? null, input.report.reopened_at ?? null)
  if (spent) return { allowed: false, brake: 'report_budget', reason: spent.reason, pause: spent.why }
  if (!uncertifiedFor(input.report, input.strata, input.purpose ?? 'auto')) return { allowed: true }
  // ADR 0134: the kind of report decides, never the model's own number (ADR 0133: no number in the words).
  const rare = 'fixes for reports like this have not shipped often enough'
  const who = reportFromPerson(input.report) ? 'a person reported it, but' : 'no person reported it, and'
  if (input.attempts.some(isFailedFixTry)) {
    return {
      allowed: false,
      brake: 'needs_you',
      reason: `Needs you: one fix for this bug already failed, ${who} ${rare}. Mushi Mushi will not try again on its own. Read the evidence, then start a fix yourself or close it.`,
    }
  }
  return {
    allowed: false,
    brake: 'uncertified_kind',
    reason: `Skipped: ${who} ${rare}, so Mushi Mushi drafts a fix only when you ask.`,
  }
}
