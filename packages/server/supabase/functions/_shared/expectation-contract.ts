/**
 * FILE: packages/server/supabase/functions/_shared/expectation-contract.ts
 * PURPOSE: The expectation contract of an agent fix PR (ADR 0124, phase 1):
 *          what the PR asks of its reviewer, computed in code from the diff
 *          and Mushi's own check, never by a model. Pure: no I/O.
 *
 *   change type   migration, CI, dependencies, configuration, screen, copy,
 *                 tests only, docs, logic
 *   size          files and changed lines (unknown when GitHub sent no diff)
 *   risk          low / medium / high, and the areas a high risk touches
 *   checked       what Mushi's check looked at and found fine
 *   not checked   what nobody checked, always shown, always beside the time:
 *                 at least "whether the change is right", which no Mushi check
 *                 looks at
 *   time          about 2 / 10 / 30 minutes, or more than 30: a FIXED lookup
 *                 on size and risk. This repo's history is not used yet
 *                 (the ledger phase of ADR 0124 waits for 2 weeks of data).
 *
 * Two rules against rubber-stamping (automation bias; Parasuraman & Manzey
 * 2010): a high-risk change never gets "about 2 minutes", and neither does a
 * change with anything not checked. Show only: nothing reads the contract to
 * merge, hold, close or dispatch.
 */

import { changeRisk, isCopyPath, isTestPath, isUiPath, pathRisk, STARTS_PROGRAMS, type RiskTier } from './quality-gate-risk.ts'
import type { PrCheckItem, PrCheckOutcome } from './pr-check-types.ts'
import { textOnly } from './outbound-text.ts'

export type ChangeType = 'migration' | 'ci' | 'dependency' | 'config' | 'screen' | 'copy' | 'test_only' | 'docs' | 'logic'
export type ReviewBucket = 'le2' | 'le10' | 'le30' | 'gt30'

export interface Expectation {
  version: 1
  changeType: ChangeType
  files: number
  /** Added plus removed lines; null when a file came without a diff. */
  lines: number | null
  risk: RiskTier
  /** What a high-risk change touches, in plain words ("the database", "sign-in"). */
  riskAreas: string[]
  /** What Mushi checked and found fine. */
  checked: string[]
  /** What Mushi's check held, one line each. */
  held: string[]
  /** What nobody checked; never empty. */
  notChecked: string[]
  bucket: ReviewBucket
  /** Always 'size_and_risk' until the ledger phase. */
  basis: 'size_and_risk'
  /**
   * Where the files came from. Absent: Mushi's check read the PR's own diff (pr-check-db.ts).
   * 'file_list': the check never read the fix's own PR, so the contract comes from the file list
   * the fix recorded (fix_attempts.files_changed; expectation-fill.ts). The check's contract
   * replaces it when the check runs.
   */
  from?: 'file_list'
  /**
   * The risk rules it was judged by. 2 (2026-12-17): the changed lines and the bug's report count, not
   * only the file names. 3 (2026-12-23): settings that start programs, and keys in any file (ADR 0154).
   * Absent: an older contract; expectation-fill.ts judges an open fix's again.
   */
  riskRules?: number
}

export const RISK_RULES = 3

export interface ExpectationInput {
  files: ReadonlyArray<{ filename: string; patch: string | null; status?: string; changes?: number | null }>
  filesComplete: boolean
  checks: readonly PrCheckItem[]
  outcome: PrCheckOutcome
  /** The sensitive areas the bug's report names (fix-about-db.ts). */
  about?: readonly string[]
}

const ORDER: readonly ReviewBucket[] = ['le2', 'le10', 'le30', 'gt30']
const atLeast = (b: ReviewBucket, floor: ReviewBucket): ReviewBucket => (ORDER.indexOf(b) >= ORDER.indexOf(floor) ? b : floor)

export const BUCKET_WORDS: Record<ReviewBucket, string> = {
  le2: 'about 2 minutes',
  le10: 'about 10 minutes',
  le30: 'about 30 minutes',
  gt30: 'more than 30 minutes',
}

const CHANGE_WORDS: Record<ChangeType, string> = {
  migration: 'a database migration',
  ci: 'a CI change',
  dependency: 'a dependency change',
  config: 'a configuration change',
  screen: 'a screen change',
  copy: 'a copy change',
  test_only: 'a change to tests only',
  docs: 'a docs change',
  logic: 'a code change',
}

/** Never empty: no Mushi check reads the logic of a change. */
export const NOT_CHECKED_CORRECTNESS = 'Whether the change is right: Mushi Mushi checks screens, rules and risk, not the logic. CI and you do.'
/** The same line as expectations stored before 2026-12-14 carry it (fix_attempts.expectation). */
const LEGACY_NOT_CHECKED_CORRECTNESS = 'Whether the change is right: Mushi checks screens, rules and risk, not the logic. CI and you do.'

const DOC_FILE = /\.(md|mdx|txt|rst|adoc)$/i
const CONFIG_AREAS = new Set(['checks and build config', 'security headers', 'access rules', 'deploy and app configuration', 'instructions for coding agents', STARTS_PROGRAMS])

/** Added plus removed lines of a unified diff; null when there is none. */
export function patchLines(patch: string | null): number | null {
  if (patch === null) return null
  let n = 0
  for (const line of patch.split('\n')) {
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) n++
  }
  return n
}

/** What kind of change it is: the most sensitive kind any file makes it. */
export function changeTypeOf(paths: readonly string[]): ChangeType {
  const areas = new Set(paths.map((p) => pathRisk(p).what).filter((w): w is string => !!w))
  if (areas.has('the database')) return 'migration'
  if (areas.has('CI')) return 'ci'
  if (areas.has('dependencies')) return 'dependency'
  if ([...areas].some((a) => CONFIG_AREAS.has(a))) return 'config'
  if (paths.length > 0 && paths.every(isTestPath)) return 'test_only'
  const product = paths.filter((p) => !isTestPath(p))
  if (product.length > 0 && product.every(isCopyPath)) return 'copy'
  if (product.some(isUiPath)) return 'screen'
  if (product.length > 0 && product.every((p) => DOC_FILE.test(p))) return 'docs'
  return 'logic'
}

/** The time a review asks for, from size alone. */
function sizeBucket(files: number, lines: number | null): ReviewBucket {
  if (lines === null) return 'le30'
  if (lines <= 20 && files <= 2) return 'le2'
  if (lines <= 150 && files <= 10) return 'le10'
  if (lines <= 400) return 'le30'
  return 'gt30'
}

export function computeExpectation(input: ExpectationInput): Expectation {
  let lines: number | null = 0
  for (const f of input.files) {
    const n = patchLines(f.patch)
    if (n === null) {
      lines = null
      break
    }
    lines += n
  }
  if (!input.filesComplete) lines = null

  const checked = input.checks.filter((c) => c.status === 'pass').map((c) => c.label)
  const held = input.checks.filter((c) => c.status === 'fail').map((c) => c.label)
  const notChecked = input.checks.filter((c) => c.status === 'not_checked').map((c) => c.label)
  if (!input.filesComplete) notChecked.push('Some changed files: GitHub listed more than Mushi Mushi reads')
  else if (input.files.some((f) => f.patch === null)) notChecked.push('Files GitHub sent no diff for (binary or too large)')
  return contractOf(input.files.map((f) => ({ filename: f.filename, patch: f.patch, additions: f.status === 'removed' ? 0 : f.changes })), input.filesComplete, lines, checked, held, notChecked, input.outcome, input.about)
}

/** Areas whose review never reads as "about 2 minutes". */
const MOST_SENSITIVE: ReadonlySet<string> = new Set(['permissions', 'payments', 'tax and accounting', 'sign-in', 'secrets'])

/**
 * An older contract judged again by today's rules: the areas the bug's report names are added, and the
 * risk and the reading time go up with them. Nothing is ever lowered.
 */
export function raiseForReport(e: Expectation, about: readonly string[]): Expectation {
  if (about.length === 0) return { ...e, riskRules: RISK_RULES }
  return {
    ...e,
    risk: 'high',
    riskAreas: [...new Set([...(e.riskAreas ?? []), ...about])],
    bucket: about.some((a) => MOST_SENSITIVE.has(a)) ? 'gt30' : atLeast(e.bucket, 'le30'),
    riskRules: RISK_RULES,
  }
}

/** The contract from its parts; `notChecked` gets the line no Mushi check can remove. */
function contractOf(
  changed: ReadonlyArray<{ filename: string; patch: string | null }>,
  complete: boolean,
  lines: number | null,
  checked: string[],
  held: string[],
  notChecked: string[],
  outcome: PrCheckOutcome | null,
  about: readonly string[] = [],
): Expectation {
  const paths = changed.map((f) => f.filename)
  const risk = changeRisk(changed, complete, about)
  const riskAreas = [...new Set(risk.high.map((h) => h.what))]
  const changeType = changeTypeOf(paths)
  notChecked.push(NOT_CHECKED_CORRECTNESS)

  let bucket = sizeBucket(paths.length, lines)
  if (risk.tier === 'medium') bucket = atLeast(bucket, 'le10')
  if (risk.tier === 'high') bucket = atLeast(bucket, 'le30')
  if (changeType === 'migration' || riskAreas.some((a) => MOST_SENSITIVE.has(a))) bucket = 'gt30'
  // Anything Mushi did not check (beyond the logic, which it never checks) is the reviewer's to check.
  if (notChecked.length > 1) bucket = atLeast(bucket, 'le10')
  if (held.length > 0 || outcome === 'hold') bucket = atLeast(bucket, 'le30')

  return { version: 1, changeType, files: paths.length, lines, risk: risk.tier, riskAreas, checked, held, notChecked, bucket, basis: 'size_and_risk', riskRules: RISK_RULES }
}

/** The not-checked line of a contract made from a fix's own file list. */
export const NOT_CHECKED_OWN_PR = "This fix's own pull request: Mushi Mushi's check never read its diff"

/** A fix's recorded file list, cleaned; empty when it recorded none (null, [] or only blanks). */
function fileList(files: readonly (string | null)[] | null | undefined): string[] {
  return Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0) : []
}

/**
 * The contract of a fix whose own PR Mushi's check never read (review r3, N6): from the file list
 * the fix recorded (`fix_attempts.files_changed`) and its line count, with the same risk rule as
 * the check (quality-gate.ts changeRisk). Null when it recorded no files: an empty list says
 * nothing about the change, and is never read as "medium".
 */
export function expectationFromFileList(files: readonly (string | null)[] | null | undefined, linesChanged: number | null | undefined, about: readonly string[] = []): Expectation | null {
  const paths = fileList(files)
  if (paths.length === 0) return null
  const lines = typeof linesChanged === 'number' && Number.isFinite(linesChanged) && linesChanged >= 0 ? Math.round(linesChanged) : null
  return { ...contractOf(paths.map((filename) => ({ filename, patch: null })), true, lines, [], [], [NOT_CHECKED_OWN_PR], null, about), from: 'file_list' }
}

const RISK_TIERS: ReadonlySet<string> = new Set(['low', 'medium', 'high'])

/**
 * A fix's risk: its stored contract's, else its recorded file list's by the same rule
 * (changeRisk); null when it has neither, so a reader can say Not checked instead of guessing.
 */
export function fixRisk(storedRisk: unknown, files: readonly (string | null)[] | null | undefined): RiskTier | null {
  if (typeof storedRisk === 'string' && RISK_TIERS.has(storedRisk)) return storedRisk as RiskTier
  const paths = fileList(files)
  return paths.length > 0 ? changeRisk(paths.map((filename) => ({ filename, patch: null })), true).tier : null
}

function sizeWords(e: Pick<Expectation, 'files' | 'lines'>): string {
  const files = `${e.files} ${e.files === 1 ? 'file' : 'files'}`
  return e.lines === null ? `${files}, changed lines unknown` : `${files} and ${e.lines} changed ${e.lines === 1 ? 'line' : 'lines'}`
}

function riskWords(e: Pick<Expectation, 'risk' | 'riskAreas'>): string {
  if (e.risk !== 'high') return `${e.risk} risk`
  return e.riskAreas.length ? `high risk (it changes ${e.riskAreas.slice(0, 3).join(', ')})` : 'high risk'
}

/** What the change is, its size and its risk: "A code change: 3 files and 42 changed lines, medium risk." */
export function expectationSummary(e: Expectation): string {
  const what = CHANGE_WORDS[e.changeType]
  return `${what[0]!.toUpperCase()}${what.slice(1)}: ${sizeWords(e)}, ${riskWords(e)}.`
}

/** One line for the console: time first, what was not checked beside it. */
export function expectationSentence(e: Expectation): string {
  const gaps = e.notChecked.filter((n) => n !== NOT_CHECKED_CORRECTNESS && n !== LEGACY_NOT_CHECKED_CORRECTNESS)
  const notChecked = gaps.length ? `Not checked: ${gaps.slice(0, 2).join('; ')}, and whether the change is right.` : 'Not checked: whether the change is right.'
  return `Review ${BUCKET_WORDS[e.bucket]}. ${expectationSummary(e)} ${notChecked}`
}

/** Text from outside (labels carry file names) never breaks the Markdown. */
const md = (s: string) => textOnly(s.replace(/[\r\n]+/g, ' ').replace(/[<>]/g, '').replace(/`/g, "'")).slice(0, 200)

/** The section for the Mushi check summary and the PR body. No line can read as a "Mushi report:" or "Resolved" line. */
export function expectationMarkdown(e: Expectation): string {
  const lines = [
    '### What this pull request asks of you',
    '',
    `**Review: ${BUCKET_WORDS[e.bucket]}.** ${expectationSummary(e)}`,
    '',
    `- **Not checked:** ${e.notChecked.map(md).join('; ')}`,
  ]
  if (e.held.length) lines.push(`- **Held:** ${e.held.map(md).join('; ')}`)
  if (e.checked.length) lines.push(`- **Checked by Mushi Mushi:** ${e.checked.map(md).join('; ')}`)
  lines.push('', "_The time comes from the change's size and risk only; this repo's own history is not used yet._")
  return lines.join('\n')
}

export const EXPECTATION_START = '<!-- mushi:expectation -->'
export const EXPECTATION_END = '<!-- /mushi:expectation -->'

/**
 * The PR body with the contract block added at the end, or replaced where it
 * already is. Everything outside the markers is kept as it was (the
 * `Mushi report:` lines stay first). Null when the body would not change.
 */
export function withExpectationBlock(body: string | null, e: Expectation): string | null {
  const block = `${EXPECTATION_START}\n${expectationMarkdown(e)}\n${EXPECTATION_END}`
  const src = body ?? ''
  const start = src.indexOf(EXPECTATION_START)
  const end = start >= 0 ? src.indexOf(EXPECTATION_END, start) : -1
  const next = start >= 0 && end >= 0 ? `${src.slice(0, start)}${block}${src.slice(end + EXPECTATION_END.length)}` : `${src.trimEnd()}${src.trim() ? '\n\n' : ''}${block}`
  return next === src ? null : next
}
