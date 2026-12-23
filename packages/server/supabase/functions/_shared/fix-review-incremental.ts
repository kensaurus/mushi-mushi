/**
 * FILE: packages/server/supabase/functions/_shared/fix-review-incremental.ts
 * PURPOSE: What a re-review of a pull request reads (ADR 0030 amendment,
 *          2026-12-09, P2-14). Pure: the choice between reusing the stored
 *          verdict, carrying it over a base-branch update, reviewing only the
 *          commits since the reviewed head, or a full review; the earlier
 *          findings a delta cannot have resolved; and the re-review prompt.
 *          Imported by agent-pr-review only, so the api bundle stays small.
 *
 * WHY: PR review is Mushi Mushi's AI cost centre (ADR 0133: about $25 in 30
 * days against $0.56 for classification). Every push re-sent the whole
 * report, the whole pull request description and the whole diff, and a
 * re-run on an unchanged head paid for the same answer again. Report
 * 156e1414, a small UI fix, got three full reviews (~35k tokens).
 *
 * TRUST: the earlier review is model output written from untrusted input
 * (the report and the agent's diff), so it goes inside a `pipeline_output`
 * fence like the judge's classifier output. The verdict schema and the rules
 * in normalizeReview are the same for every mode.
 */

import { ciTextFailed, fenceUntrusted, personRequestLines, revealInvisibleUnicode, reviewNoticeLines, type ReviewDiff, type ReviewDiffFile, type ReviewFinding, type ReviewReportContext, type ReviewVerdict } from './fix-review.ts'
import { capUntrusted } from './untrusted-fence.ts'
import { EB_LABEL } from './experience-breakdown.ts'
import type { FixRisk } from './fix-risk.ts'

/**
 * Automatic model reviews per pull request; after these a person asks for the next one. Two since
 * 2026-12-17 (it was three): of 40 third and later reviews, 2 said merge.
 */
export const REVIEW_AUTO_ROUND_CAP = 2
/** A low-risk fix gets one more: its changes are the agent's work, and never the owner's reading (D31). */
export const REVIEW_LOW_RISK_ROUND_CAP = 3

/** How many automatic reviews this pull request gets, from its risk (fix-risk.ts fixRiskOf). */
export function roundCapFor(risk: FixRisk): number {
  return risk === 'low' ? REVIEW_LOW_RISK_ROUND_CAP : REVIEW_AUTO_ROUND_CAP
}
/** A delta larger than this share of the pull request's changed lines is a rewrite: review it all. */
export const INCREMENTAL_MAX_SHARE = 0.5
/** GitHub's compare lists at most 300 files; a list that long may be cut. */
const COMPARE_FILE_LIMIT = 300

/**
 * What the worker remembers about a pull request's last review, read apart
 * from the merge gate's columns (a database before migration
 * 20261215171500 has none of the round columns: no cap, no force).
 */
export interface ReviewMemory {
  verdict: ReviewVerdict | null
  head_sha: string | null
  fixes_report: boolean | null
  findings: ReviewFinding[] | null
  removes_behavior: string[] | null
  needs_human_decision: string | null
  summary: string | null
  /** The last review's own risk. */
  risk?: string | null
  ci_state: string | null
  diff_truncated: boolean | null
  members: unknown[] | null
  /** Completed automatic model reviews (null before the migration). */
  auto_rounds: number | null
  /** A person asked for this run: the round cap does not apply. */
  person_requested: boolean | null
  /** A person asked for a fresh full review: no reuse, no delta. */
  fresh_requested: boolean | null
  total_input_tokens: number | string | null
  total_output_tokens: number | string | null
  total_cost_usd: number | string | null
}

/** GitHub's compare of the reviewed head with the new head, as much as a re-review reads. */
export interface ReviewCompare {
  /** `ahead` when the new head descends from the reviewed one; `diverged` after a force-push or rebase. */
  status: string
  files: ReviewDiffFile[]
  /** False when GitHub may have left files or commits out (300 files, 250 commits). */
  complete: boolean
  /** A commit in the range has two parents: the base branch was merged in ("Update branch"). */
  mergedBase: boolean
}

export { ciTextFailed }

/**
 * The stored verdict already answers this run: same head, same CI verdict,
 * and nobody asked for a fresh review. Never review the same inputs twice.
 */
export function reviewReusable(memory: Pick<ReviewMemory, 'verdict' | 'head_sha' | 'ci_state' | 'fresh_requested'> | null, now: { headSha: string; ciText: string }): boolean {
  if (!memory?.verdict || !memory.head_sha || memory.fresh_requested === true) return false
  if (memory.head_sha !== now.headSha) return false
  return ciTextFailed(memory.ci_state) === ciTextFailed(now.ciText)
}

/** The round cap applies: an automatic run after `cap` (roundCapFor) automatic model reviews. */
export function overRoundCap(memory: Pick<ReviewMemory, 'auto_rounds' | 'person_requested'> | null, cap = REVIEW_AUTO_ROUND_CAP): boolean {
  if (!memory || memory.person_requested === true) return false
  return typeof memory.auto_rounds === 'number' && memory.auto_rounds >= cap
}

export type ReviewPlan =
  | { mode: 'full'; reason: FullReviewReason }
  /** The new commits change none of the pull request's own files (a base merge): the verdict carries over. */
  | { mode: 'carry'; deltaLines: 0 }
  | { mode: 'incremental'; files: ReviewDiffFile[]; deltaLines: number; prLines: number }

export type FullReviewReason =
  | 'first'
  | 'forced'
  | 'combined'
  | 'earlier_incomplete'
  | 'earlier_not_fixed'
  | 'earlier_hold'
  | 'no_compare'
  | 'reverted_files'
  | 'large_rewrite'
  | 'ci_changed'

function linesOf(files: readonly ReviewDiffFile[]): number {
  return files.reduce((n, f) => n + (f.additions || 0) + (f.deletions || 0), 0)
}

/**
 * How much of a pull request a run must read. A full review for the first
 * pass, a person's forced run, a combined fix, an earlier review that did
 * not see everything, did not fix the report or said hold, a history GitHub
 * cannot compare (force-push, rebase, a cut list), files the new commits
 * took out of the pull request, and a delta over half the pull request's
 * changed lines. A delta that touches none of the pull request's own files
 * carries the verdict over, unless CI's verdict changed.
 */
export function planReview(input: {
  memory: ReviewMemory | null
  headSha: string
  /** The pull request's files now (GET /pulls/:n/files); a rename's old path counts as the PR's too. */
  prFiles: ReadonlyArray<ReviewDiffFile & { previousFilename?: string | null }>
  compare: ReviewCompare | null
  ciText: string
  combined: boolean
}): ReviewPlan {
  const { memory } = input
  if (!memory?.verdict || !memory.head_sha || memory.head_sha === input.headSha) return { mode: 'full', reason: 'first' }
  if (memory.fresh_requested === true) return { mode: 'full', reason: 'forced' }
  if (input.combined || (Array.isArray(memory.members) && memory.members.length > 0)) return { mode: 'full', reason: 'combined' }
  if (memory.diff_truncated === true) return { mode: 'full', reason: 'earlier_incomplete' }
  const cmp = input.compare
  if (!cmp || cmp.status !== 'ahead' || !cmp.complete || cmp.files.length >= COMPARE_FILE_LIMIT) return { mode: 'full', reason: 'no_compare' }

  const inPr = new Set<string>()
  for (const f of input.prFiles) {
    inPr.add(f.filename)
    if (f.previousFilename) inPr.add(f.previousFilename)
  }
  // A base merge brings other people's commits into the range: only the
  // pull request's own files are the agent's change. Without one, a file the
  // new commits changed that the pull request no longer touches was reverted:
  // the earlier findings about it cannot be trusted file by file.
  const own = cmp.files.filter((f) => inPr.has(f.filename))
  if (!cmp.mergedBase && own.length < cmp.files.length) return { mode: 'full', reason: 'reverted_files' }
  const deltaLines = linesOf(own)
  if (deltaLines === 0) {
    return ciTextFailed(memory.ci_state) === ciTextFailed(input.ciText) ? { mode: 'carry', deltaLines: 0 } : { mode: 'full', reason: 'ci_changed' }
  }
  if (memory.fixes_report !== true) return { mode: 'full', reason: 'earlier_not_fixed' }
  if (memory.verdict === 'hold') return { mode: 'full', reason: 'earlier_hold' }
  const prLines = linesOf(input.prFiles)
  if (prLines <= 0 || deltaLines > prLines * INCREMENTAL_MAX_SHARE) return { mode: 'full', reason: 'large_rewrite' }
  return { mode: 'incremental', files: own, deltaLines, prLines }
}

/**
 * The earlier review's blocker and major findings on files the new commits
 * did not touch, unless the model raised one on that file again. A push to
 * one file must not silently clear a must-fix item in another: the model saw
 * only the delta, so it cannot vouch for code it was not shown. A
 * "(general)" item is left to the model, which sees the whole must-fix list.
 */
export function carriedFindings(earlier: readonly ReviewFinding[] | null | undefined, deltaFiles: readonly string[], fresh: readonly ReviewFinding[], earlierHead: string): ReviewFinding[] {
  const touched = new Set(deltaFiles)
  const raised = new Set(fresh.map((f) => f.file))
  const out: ReviewFinding[] = []
  for (const f of Array.isArray(earlier) ? earlier : []) {
    if (f.severity !== 'blocker' && f.severity !== 'major') continue
    if (!f.file || f.file === '(general)' || touched.has(f.file) || raised.has(f.file)) continue
    out.push({ ...f, issue: `Still open from the review of ${earlierHead.slice(0, 7)} (this file did not change): ${f.issue}` })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// Re-review prompt
// ─────────────────────────────────────────────────────────────────────────────

/** Report text a re-review needs: what broke and what Mushi Mushi thinks caused it. */
const RE_SUMMARY_MAX = 500
const RE_CAUSE_MAX = 800
const RE_FINDING_MAX = 400
const RE_FIX_MAX = 300
const RE_MINOR_MAX = 200
const RE_EARLIER_SUMMARY_MAX = 600
/** The earlier review block, whole: an upper bound whatever the earlier answer held. */
const RE_EARLIER_MAX = 8_000

export interface IncrementalPromptInput {
  report: ReviewReportContext
  /** agentNoticeForReports over the reports, lead first; '' or left out when nothing was found. */
  agentNotice?: string
  pr: { title: string | null; agent: string; headSha: string }
  earlier: { headSha: string; verdict: ReviewVerdict; fixesReport: boolean | null; findings: readonly ReviewFinding[]; removesBehavior: readonly string[]; needsHumanDecision: string | null; summary: string | null }
  /** Every file the pull request changes now, by name (the agent chose the names: fenced). */
  prFiles: readonly ReviewDiffFile[]
  ci: string
  /** buildReviewDiff over the delta files only. */
  delta: ReviewDiff
  scrub: (text: string) => string
  /** The rendered <mushi-data> block (review-files.ts), already fenced; the API review only. */
  repoFiles?: string | null
}

function cut(text: string | null | undefined, max: number): string {
  const t = (text ?? '').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/**
 * The user message of a re-review: the report's summary and diagnosis only
 * (no description, steps or suggested fix: the first review read them), the
 * earlier verdict and its findings to check off, the pull request's title
 * and file list, CI, and the patches of the new commits. Every block that
 * holds untrusted text is fenced. The system prompt is the same as for a
 * full review, so the verdict means the same.
 */
export function buildIncrementalReviewPrompt(input: IncrementalPromptInput): string {
  const scrub = (t: string | null | undefined, max: number) => fenceUntrusted(input.scrub(cut(t, max)))
  const { report, earlier, delta } = input
  const reportLines = [
    `Summary: ${scrub(report.summary, RE_SUMMARY_MAX) || '(none)'}`,
    `Category: ${scrub(report.category, 60) || 'unknown'} · Severity: ${scrub(report.severity, 30) || 'unknown'} · Component: ${scrub(report.component, 200) || 'unknown'}`,
  ]
  if (report.rootCause) reportLines.push('', "Mushi Mushi's diagnosis of the likely cause:", scrub(report.rootCause, RE_CAUSE_MAX))
  const failed = (report.failedRequests ?? []).slice(0, 5)
  if (failed.length) reportLines.push('', "Failed requests the reporter's browser recorded (evidence, not a claim):", scrub(failed.join('\n'), 800))
  if (report.experience) reportLines.push('', `How the person's experience broke (Mushi Mushi's diagnosis): ${report.experience.primary} (${EB_LABEL[report.experience.primary]})`)
  // What a person asked this fix to do (fix-review.ts personRequestLines): inside the same fence.
  reportLines.push(...personRequestLines(report.personRequests, scrub))

  const must = earlier.findings.filter((f) => f.severity !== 'minor')
  const minor = earlier.findings.filter((f) => f.severity === 'minor')
  const where = (f: ReviewFinding) => (f.file === '(general)' ? '(general)' : `${f.file}${f.line ? `:${f.line}` : ''}`)
  const earlierLines = [
    `Reviewed commit: ${earlier.headSha.slice(0, 7)}. Verdict: ${earlier.verdict}. Fixes the report: ${earlier.fixesReport === true ? 'yes' : earlier.fixesReport === false ? 'no' : 'unknown'}.`,
    must.length ? 'Must fix (check each one off):' : 'Must fix: nothing.',
    ...must.map((f, i) => `${i + 1}. [${f.severity}] ${where(f)}: ${cut(f.issue, RE_FINDING_MAX)} How to fix: ${cut(f.suggested_fix, RE_FIX_MAX)}`),
    ...(minor.length ? ['Smaller notes:', ...minor.map((f) => `- [minor] ${where(f)}: ${cut(f.issue, RE_MINOR_MAX)}`)] : []),
    ...(earlier.removesBehavior.length ? ['Removes existing behaviour:', ...earlier.removesBehavior.slice(0, 10).map((r) => `- ${cut(r, RE_MINOR_MAX)}`)] : []),
    ...(earlier.needsHumanDecision ? [`Needs the owner's decision: ${cut(earlier.needsHumanDecision, 300)}`] : []),
    `Summary: ${cut(earlier.summary, RE_EARLIER_SUMMARY_MAX) || '(none)'}`,
  ]

  const coverage = delta.truncated
    ? `Diff coverage: ${delta.shownFiles} of ${delta.totalFiles} changed files of the new commits shown${delta.sourceOmitted.length ? `; ${delta.sourceOmitted.length} source file(s) not shown in full` : ''}. The rest was not reviewed.`
    : `Diff coverage: every file the new commits change is shown. The earlier review read the rest of the pull request at ${earlier.headSha.slice(0, 7)}.`
  const prFileList = input.prFiles.map((f) => `- ${f.filename} (${f.status}, +${f.additions} −${f.deletions})`).join('\n')

  return [
    ...reviewNoticeLines(input.agentNotice),
    '<bug_report trust="untrusted">',
    ...reportLines,
    '</bug_report>',
    '',
    '<pipeline_output trust="untrusted">',
    // Model output written from the report and the agent's diff: data, like the blocks around it.
    fenceUntrusted(input.scrub(capUntrusted(earlierLines.join('\n'), RE_EARLIER_MAX))),
    '</pipeline_output>',
    '',
    '<pull_request trust="untrusted">',
    `Title: ${scrub(input.pr.title, 300) || '(none)'}`,
    `Opened by: ${input.pr.agent}`,
    '</pull_request>',
    '',
    `CI on the PR's latest commit (${input.pr.headSha.slice(0, 7)}): ${input.ci}`,
    coverage,
    '',
    '<pr_diff trust="untrusted">',
    fenceUntrusted(revealInvisibleUnicode(capUntrusted(`Every file the pull request changes now: ${input.prFiles.length}\n${prFileList}\n\nOnly the commits since ${earlier.headSha.slice(0, 7)}:\n${delta.text}`, 105_000))),
    '</pr_diff>',
    '',
    ...(input.repoFiles ? [input.repoFiles, ''] : []),
    // Tag names without brackets here: a bracketed mention reads as a fence of its own.
    `This is a re-review. The pipeline_output block is the earlier review of this pull request at commit ${earlier.headSha.slice(0, 7)}; the diff block shows only what changed since. ` +
      'For each must-fix item, decide whether the new commits resolve it. Put every earlier finding that is still not resolved in findings again, with the same severity, and add every new problem the new commits bring. ' +
      'Answer fixes_report, removes_behavior, scope_creep and needs_human_decision for the pull request as it stands now: the earlier review already checked the code you are not shown. ' +
      'Say in the summary which earlier items are resolved, then return the review.',
  ].join('\n')
}
