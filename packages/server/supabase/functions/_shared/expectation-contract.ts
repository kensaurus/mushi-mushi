/**
 * FILE: packages/server/supabase/functions/_shared/expectation-contract.ts
 * PURPOSE: The expectation contract of an agent fix PR (ADR 0124, phase 1):
 *          what the PR asks of its reviewer, computed in code from the diff
 *          and Mushi's own check, never by a model. Pure: no I/O.
 *
 *   change type   what most changed lines are: migration, CI, dependencies,
 *                 configuration, screen, copy, tests, generated files, docs,
 *                 logic; "mixed" when no kind is more than half
 *   size          files and changed lines (unknown when GitHub sent no diff)
 *   risk          low / medium / high, and the areas a high risk touches, each
 *                 with where it comes from: the change, a file name, the report
 *   checked       what Mushi's check looked at and found fine
 *   not checked   what nobody checked, always shown, always beside the time:
 *                 at least "whether the change is right", which no Mushi check
 *                 looks at
 *   time          about 2 / 10 / 30 minutes, or more than 30: a FIXED lookup
 *                 on size and risk. This repo's history is not used yet
 *                 (the ledger phase of ADR 0124 waits for 2 weeks of data).
 *
 * The time counts what a person can read: lockfiles and other generated files are left out. A
 * library update (version lines, their lockfile, and the tests and documents beside them) is about
 * 10 minutes unless its own lines ask for more, also when it is high risk or held. It stays high
 * risk, because a new version runs new code.
 *
 * Two rules against rubber-stamping (automation bias; Parasuraman & Manzey
 * 2010): a high-risk change never gets "about 2 minutes", and neither does a
 * change with anything not checked. Show only: nothing reads the contract to
 * merge, hold, close or dispatch.
 */

import { changeRisk, isCopyPath, isTestPath, isUiPath, NAMED_BY_A_WORD, pathRisk, STARTS_PROGRAMS, THE_REPORT, type RiskTier } from './quality-gate-risk.ts'
import { changedAreas } from './risk-words.ts'
import type { PrCheckItem, PrCheckOutcome } from './pr-check-types.ts'
import { textOnly } from './outbound-text.ts'

export type ChangeType = 'migration' | 'ci' | 'dependency' | 'config' | 'screen' | 'copy' | 'test_only' | 'docs' | 'logic' | 'generated' | 'mixed'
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
  /**
   * The areas nothing in the change itself shows: `file` names the file whose name suggests it, `report`
   * means only the bug's report does. An area without an entry is one the change touches.
   */
  areaFrom?: Record<string, { file: string } | { report: true }>
  /** Of `lines`, how many are in tests and in generated files (absent: none, or unknown). */
  testLines?: number
  generatedLines?: number
  /** 2 (2026-12-24): changeType is what most lines are. Absent: it was the most sensitive file's kind, and is not said. */
  kindRules?: 2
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
  generated: 'a change to generated files only',
  mixed: 'a mixed change',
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

const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|deno\.lock|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|Podfile\.lock|Package\.resolved)$/i
const GENERATED_FILE = /(^|\/)(__generated__|generated|__snapshots__)\/|\.(generated|gen)\.[^/]+$|\.min\.(js|css)$|\.(snap|map)$/i

/** The kind of one changed file. */
function kindOf(path: string): ChangeType {
  if (LOCK_FILE.test(path) || GENERATED_FILE.test(path)) return 'generated'
  if (isTestPath(path)) return 'test_only'
  const area = pathRisk(path).what
  if (area === 'the database') return 'migration'
  if (area === 'CI') return 'ci'
  if (area === 'dependencies') return 'dependency'
  if (area && CONFIG_AREAS.has(area)) return 'config'
  if (isCopyPath(path)) return 'copy'
  if (DOC_FILE.test(path)) return 'docs'
  return isUiPath(path) ? 'screen' : 'logic'
}

/**
 * What kind of change it is: the kind of most changed lines (of most files, when a line count is
 * missing). Tests and generated files never name a change that also has other files; the summary
 * says how many lines they are. 'mixed' when no kind is more than half.
 */
export function changeTypeOf(files: ReadonlyArray<{ filename: string; lines: number | null }>): ChangeType {
  const kinds = files.map((f) => ({ kind: kindOf(f.filename), lines: f.lines }))
  const own = kinds.filter((k) => k.kind !== 'test_only' && k.kind !== 'generated')
  if (own.length === 0) {
    if (files.length === 0) return 'logic'
    if (kinds.every((k) => k.kind === 'test_only')) return 'test_only'
    if (files.every((f) => LOCK_FILE.test(f.filename))) return 'dependency'
    return kinds.every((k) => k.kind === 'generated') ? 'generated' : 'mixed'
  }
  const byLines = own.every((k) => k.lines !== null) && own.some((k) => k.lines! > 0)
  const share = new Map<ChangeType, number>()
  for (const k of own) share.set(k.kind, (share.get(k.kind) ?? 0) + (byLines ? k.lines! : 1))
  const total = [...share.values()].reduce((a, b) => a + b, 0)
  return [...share].find(([, n]) => n * 2 > total)?.[0] ?? 'mixed'
}

const MANIFEST_FILE = /(^|\/)(package\.json|pnpm-workspace\.yaml)$/i
/**
 * One `name: version` line of a manifest; the name is captured. Versions and ranges only: a script, a
 * setting, another package's name or an address is not one. Each space can be read in one way only, or a
 * crafted line takes minutes (CodeQL js/redos).
 */
const VERSION_LINE = /^[+-]\s*["']?([^"':\s][^"':]*)["']?\s*:\s*["']?(?:[\^~<>=]+\s*)?\d+\.\d[\w.+-]*(?:\s+(?:[\^~<>=]+\s*)?\d[\w.+-]*)*["']?,?\s*$/
/** No version line is longer; the patch of a pull request is text a stranger can write. */
const VERSION_LINE_MAX = 400
/** `minimatch@>=7.0.0 <11.0.10` is an override for a range; the package's name is captured. */
const RANGE_KEY = /^(.+?)@[\^~<>=\d].*$/

/**
 * A library update: every file is a manifest whose changed lines move versions, a lockfile, a test
 * or a document, so nothing else of what the app runs changed. An override for a range moves a
 * package the app already has, so a new one is an update; a new plain entry may be a new package
 * and is not. Neither is a manifest nobody saw the diff of.
 */
function isVersionUpdate(files: ReadonlyArray<{ filename: string; patch: string | null }>): boolean {
  const beside = (f: string) => LOCK_FILE.test(f) || kindOf(f) === 'test_only' || kindOf(f) === 'docs'
  const manifests = files.filter((f) => !beside(f.filename))
  if (manifests.length === 0) return files.some((f) => LOCK_FILE.test(f.filename))
  return manifests.every((f) => {
    if (!MANIFEST_FILE.test(f.filename) || !f.patch) return false
    const moved = { '+': new Set<string>(), '-': new Set<string>() }
    const added: string[] = []
    for (const line of f.patch.split('\n')) {
      // Not a change, a file header, an empty line or a comment.
      if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line) || /^[+-]\s*(#.*)?$/.test(line)) continue
      const key = line.length > VERSION_LINE_MAX ? undefined : VERSION_LINE.exec(line)?.[1]
      if (!key) return false
      const range = RANGE_KEY.exec(key)
      moved[line[0] as '+' | '-'].add(range?.[1] ?? key)
      if (line[0] === '+' && !range) added.push(key)
    }
    return moved['+'].size > 0 && added.every((n) => moved['-'].has(n)) && [...moved['-']].every((n) => moved['+'].has(n))
  })
}

/** The files and lines a person reads: without lockfiles and other generated files. Lines are null when one of them came without a diff. */
function toRead(sized: ReadonlyArray<{ filename: string; lines: number | null }>): { files: number; lines: number | null } {
  const own = sized.filter((f) => kindOf(f.filename) !== 'generated')
  return { files: own.length, lines: own.reduce<number | null>((n, f) => (n === null || f.lines === null ? null : n + f.lines), 0) }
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
    areaFrom: { ...Object.fromEntries(about.filter((a) => !(e.riskAreas ?? []).includes(a)).map((a) => [a, { report: true as const }])), ...e.areaFrom },
    bucket: about.some((a) => MOST_SENSITIVE.has(a)) ? 'gt30' : atLeast(e.bucket, 'le30'),
    riskRules: RISK_RULES,
  }
}

/** Where each area comes from, for those the change itself does not show (Expectation.areaFrom). */
function areaSources(changed: ReadonlyArray<{ filename: string; patch: string | null }>, high: ReadonlyArray<{ file: string; what: string }>): Expectation['areaFrom'] {
  const said = new Set(changed.filter((f) => !isTestPath(f.filename)).flatMap((f) => changedAreas(f)))
  const from: NonNullable<Expectation['areaFrom']> = {}
  for (const what of new Set(high.map((h) => h.what))) {
    const files = high.filter((h) => h.what === what && h.file !== THE_REPORT).map((h) => h.file)
    if (files.length === 0) from[what] = { report: true }
    else if (NAMED_BY_A_WORD.has(what) && !said.has(what)) from[what] = { file: files.find((f) => !isTestPath(f)) ?? files[0]! }
  }
  return Object.keys(from).length ? from : undefined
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
  const sized = changed.map((f) => ({ filename: f.filename, lines: patchLines(f.patch) }))
  const linesOf = (kind: ChangeType) => (lines === null || sized.some((f) => f.lines === null) ? 0 : sized.reduce((n, f) => n + (kindOf(f.filename) === kind ? f.lines! : 0), 0))
  const [testLines, generatedLines] = [linesOf('test_only'), linesOf('generated')]
  const areaFrom = areaSources(changed, risk.high)
  notChecked.push(NOT_CHECKED_CORRECTNESS)

  // Without the diffs (a fix's own file list) only the total is known; an incomplete list is unknown.
  const read = complete && sized.some((f) => f.lines !== null) ? toRead(sized) : { files: paths.length, lines }
  // What a high risk or a hold asks for at least.
  const careful: ReviewBucket = complete && isVersionUpdate(changed) && riskAreas.every((a) => a === 'dependencies') ? 'le10' : 'le30'
  let bucket = sizeBucket(read.files, read.lines)
  if (risk.tier === 'medium') bucket = atLeast(bucket, 'le10')
  if (risk.tier === 'high') bucket = atLeast(bucket, careful)
  if (riskAreas.includes('the database') || riskAreas.some((a) => MOST_SENSITIVE.has(a))) bucket = 'gt30'
  // Anything Mushi did not check (beyond the logic, which it never checks) is the reviewer's to check.
  if (notChecked.length > 1) bucket = atLeast(bucket, 'le10')
  if (held.length > 0 || outcome === 'hold') bucket = atLeast(bucket, careful)

  return {
    version: 1,
    changeType: changeTypeOf(sized),
    kindRules: 2,
    files: paths.length,
    lines,
    ...(testLines ? { testLines } : {}),
    ...(generatedLines ? { generatedLines } : {}),
    risk: risk.tier,
    riskAreas,
    ...(areaFrom ? { areaFrom } : {}),
    checked,
    held,
    notChecked,
    bucket,
    basis: 'size_and_risk',
    riskRules: RISK_RULES,
  }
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

const count = (n: number) => n.toLocaleString('en-US')

function sizeWords(e: Expectation): string {
  const files = `${count(e.files)} ${e.files === 1 ? 'file' : 'files'}`
  if (e.lines === null) return `${files}, changed lines unknown`
  const parts = [
    e.testLines && e.changeType !== 'test_only' ? `${count(e.testLines)} in tests` : '',
    e.generatedLines && e.changeType !== 'generated' && e.changeType !== 'dependency' ? `${count(e.generatedLines)} in generated files` : '',
  ].filter(Boolean)
  // Said when the kind named first is not most of the lines: "a code change" that is mostly tests.
  const most = ((e.testLines ?? 0) + (e.generatedLines ?? 0)) * 2 > e.lines && parts.length > 0
  return `${files}, ${count(e.lines)} changed ${e.lines === 1 ? 'line' : 'lines'}${most ? ` (${parts.join(', ')})` : ''}`
}

/** The areas a kind of change is about by itself: "it also touches" is for the others. */
const OWN_AREAS: Partial<Record<ChangeType, ReadonlySet<string>>> = {
  migration: new Set(['the database']),
  ci: new Set(['CI']),
  dependency: new Set(['dependencies']),
  config: CONFIG_AREAS,
}

const AREA_WORDS: Readonly<Record<string, string>> = { 'checks and build config': 'build settings' }
const listed = (parts: readonly string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)

/** The risk as its own sentence. What a file name only suggests, or only the report names, is said as that. */
function riskWords(e: Expectation, code: (name: string) => string): string {
  if (e.risk !== 'high') return `${e.risk[0]!.toUpperCase()}${e.risk.slice(1)} risk.`
  const word = (a: string) => AREA_WORDS[a] ?? a
  const from = e.areaFrom ?? {}
  const touched = e.riskAreas.filter((a) => !from[a])
  const areas = [...touched, ...e.riskAreas.filter((a) => from[a])].slice(0, 3)
  // A contract stored before kindRules 2 does not know where its areas came from.
  if (!e.kindRules) return areas.length ? `High risk: ${listed(areas.map(word))}.` : 'High risk.'
  const own = OWN_AREAS[e.changeType]
  const shown = areas.filter((a) => !from[a])
  const parts = shown.length ? [`it ${e.changeType === 'mixed' || shown.some((a) => own?.has(a)) ? '' : 'also '}touches ${listed(shown.map(word))}`] : []
  const byFile = new Map<string, string[]>()
  const byReport: string[] = []
  for (const a of areas) {
    const src = from[a]
    if (src && 'file' in src) byFile.set(src.file, [...(byFile.get(src.file) ?? []), word(a)])
    else if (src) byReport.push(word(a))
  }
  for (const [file, whats] of byFile) {
    const name = file.split('/').at(-1)!
    const inName = whats.every((w) => pathRisk(name).what === w)
    parts.push(`a file ${inName ? 'name' : 'path'} (${code(inName ? name : file)}) suggests ${listed(whats)}`)
  }
  if (byReport.length) parts.push(`the report names ${listed(byReport)}`)
  return parts.length ? `High risk: ${parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`}.` : 'High risk.'
}

/**
 * What the change is, its size and its risk: "A code change: 3 files, 42 changed lines. Medium risk."
 * `code` wraps a file name (GitHub: as code).
 */
export function expectationSummary(e: Expectation, code: (name: string) => string = (name) => name): string {
  const what = e.kindRules ? CHANGE_WORDS[e.changeType] : 'a change'
  return `${what[0]!.toUpperCase()}${what.slice(1)}: ${sizeWords(e)}. ${riskWords(e, code)}`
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
    `**Review: ${BUCKET_WORDS[e.bucket]}.** ${expectationSummary(e, (name) => `\`${md(name)}\``)}`,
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
