/**
 * FILE: packages/server/supabase/functions/_shared/fix-verify.ts
 * PURPOSE: Verified fixes (ADR 0035, Plan 024). Pure: the gate shape, the
 *          gate that stops tests being weakened (diff-analysis.ts reads the
 *          diff), the reader for the host's **Mushi verify** check run, the CI
 *          gate, the gate order, the automatic-merge cap, revert safety and the regression signals. The
 *          verify settings and their bounds are in fix-verify-settings.ts and
 *          are re-exported here. No Deno globals.
 *
 * WHY (2026-10-21): spend-down and follow-ups produce more agent PRs than one
 * person can read, and 18 glot.it agent PRs merged on green CI alone through
 * GitHub auto-merge. Of 21 sampled merged agent PRs, 12 only edited existing
 * tests and one deleted 11 test lines. A green suite does not prove a fix,
 * agents weaken tests when they can, and a model judge filters but does not
 * approve. So Mushi merges on its own only on proof: a test that fails
 * without the fix and passes with it, no weakened tests, a small diff, green
 * CI, and two model families that both say merge (either can veto).
 *
 * TRUST: PR file names and patches are written by the agent under review.
 * Nothing here runs or renders them; they are matched against fixed patterns
 * and counted. The verify check run's JSON comes from the host's own CI and
 * is validated field by field; anything unexpected reads "could not read
 * result", never a pass.
 */

import { z } from 'npm:zod@3'
import { boundedArray } from './bounded-array.ts'
import { classifyCiJob, describeCiInfra, readFixCiInfra, summarizeCiJobs, type CiJobVerdict } from './ci-infra.ts'
import type { ReviewFinding, ReviewVerdict } from './fix-review.ts'
import { isLockFile } from './lock-files.ts'
import { matchFramePathsToTree } from './sentry-frames.ts'
import { isFixUndone } from './fix-report-truth.ts'
import { textOnly } from './outbound-text.ts'
import { analyzeDiff, changedLines, norm, SNAPSHOT_LINE_LIMIT, type DiffAnalysis, type PrFile } from './diff-analysis.ts'
import type { VerifySettings } from './fix-verify-settings.ts'
export { isCheckConfigPath } from './check-config-paths.ts'
// The diff reader is a file of its own, so a job's limits (upkeep.ts) and the CLI read a diff the same way.
export {
  analyzeDiff,
  FORBIDDEN_MARKERS,
  globToRegExp,
  isCiConfigPath,
  isGitHookPath,
  isSnapshotPath,
  isTestHarnessPath,
  isTestPath,
  SNAPSHOT_LINE_LIMIT,
  touchesGitHooks,
  touchesTestHarness,
  type DiffAnalysis,
  type PrFile,
} from './diff-analysis.ts'
export {
  VERIFY_LIMITS,
  VERIFY_SETTINGS_COLUMNS,
  VERIFY_SETTINGS_DEFAULTS,
  verifySettingsFromRow,
  verifySettingsPatchSchema,
  verifySettingsPatchToRow,
  verifySettingsToRow,
  type SecondJudgeChoice,
  type VerifySettings,
} from './fix-verify-settings.ts'

// ─────────────────────────────────────────────────────────────────────────────
// Gate shape
// ─────────────────────────────────────────────────────────────────────────────

export type VerifyGateId = 'review' | 'second_review' | 'ci' | 'fail_to_pass' | 'protected' | 'budget'
export type VerifyGateStatus = 'pass' | 'fail' | 'pending' | 'unavailable' | 'not_set_up'

export interface VerifyGate {
  id: VerifyGateId
  status: VerifyGateStatus
  /** Plain words: "AI review: merge", "Test proves the fix", "Small change (2 files, 48 lines)". */
  label: string
  /** One sentence; when the gate is not `pass`, it says what to do. */
  detail: string
  evidence?: Record<string, unknown>
}

/** The order gates are evaluated, stored and shown. The second review runs last, to save money. */
export const VERIFY_GATE_ORDER: readonly VerifyGateId[] = ['review', 'ci', 'fail_to_pass', 'protected', 'budget', 'second_review']

export const VERIFY_GATE_STATUSES: readonly VerifyGateStatus[] = ['pass', 'fail', 'pending', 'unavailable', 'not_set_up']

/** The name of the check run the host's `mushi-verify` workflow posts (the composite action writes it). */
export const VERIFY_CHECK_NAME = 'Mushi verify'

/** Where the host keeps the workflow; its presence turns "not set up" into "pending". */
export const VERIFY_WORKFLOW_PATH = '.github/workflows/mushi-verify.yml'

/**
 * Report sources that Mushi's own jobs write for a dependency: vuln-watch's
 * advisories and the library modernizer. No ingest path lets a caller choose
 * `reports.source` (the SDK, webhooks and voice intake set it themselves).
 */
const DEPENDENCY_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'library_modernizer'])

/**
 * Lockfiles may change when the report is about a dependency (ADR 0035).
 * Only the report's source decides, never its text: a widget or Sentry report
 * is written by whoever can send one, so "please bump this package" in it
 * must not unlock a manifest and lockfile change. A false "no" only means a
 * person merges the PR.
 */
export function isDependencyReport(report: { source?: string | null } | null): boolean {
  return typeof report?.source === 'string' && DEPENDENCY_SOURCES.has(report.source)
}

/** The manifests that govern each lockfile (ADR 0038 decision 8). */
const LOCKFILE_MANIFESTS: Readonly<Record<string, readonly string[]>> = {
  'package-lock.json': ['package.json'],
  'npm-shrinkwrap.json': ['package.json'],
  'pnpm-lock.yaml': ['package.json', 'pnpm-workspace.yaml'],
  'yarn.lock': ['package.json'],
  'bun.lock': ['package.json'],
  'bun.lockb': ['package.json'],
  'deno.lock': ['deno.json', 'deno.jsonc', 'package.json'],
  'composer.lock': ['composer.json'],
  'poetry.lock': ['pyproject.toml'],
  'uv.lock': ['pyproject.toml'],
  'Pipfile.lock': ['Pipfile'],
  'go.sum': ['go.mod'],
  'Cargo.lock': ['Cargo.toml'],
  'Gemfile.lock': ['Gemfile', 'gems.rb'],
  'Podfile.lock': ['Podfile'],
}

export interface DependencyReportLike {
  source?: string | null
  summary?: string | null
  description?: string | null
  component?: string | null
  /** For `security_advisory` reports: { kind, package, ecosystem, … } (vuln-watch). */
  environment?: unknown
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

/** A package name as it can appear in a manifest line (PyPI names compare loosely). */
function namePattern(name: string, ecosystem: string | null): RegExp {
  const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  if (ecosystem === 'PyPI') return new RegExp(`(^|[\\s"'=\\[,])${esc.replace(/(\\\.|-|_)/g, '[-_.]')}([\\s"'=<>~!\\[\\],;]|$)`, 'i')
  // Not after "/" or "@": `@types/lodash` does not name `lodash`.
  return new RegExp(`(^|["'\\s=:])${esc}(["'\\s@=:<>~^]|$)`, 'i')
}

/**
 * ADR 0035 gate 5, amended by ADR 0038 decision 8: a lockfile may change only
 * when the report is about a dependency AND the same PR changes the manifest
 * that lockfile governs (same folder, or a workspace manifest below it). For
 * a `security_advisory` report about a package, that manifest diff must also
 * name the advisory's package (a bump or an override). A lockfile-only
 * change still fails; a person can merge it.
 */
export function lockfileAllowance(files: readonly PrFile[], report: DependencyReportLike | null): { allowed: boolean; reason: string | null } {
  const changed = files.map((f) => ({ ...f, path: norm(f.filename) }))
  const locks = changed.filter((f) => isLockFile(f.path))
  if (locks.length === 0) return { allowed: true, reason: null }
  const security = report?.source === 'security_advisory'
  if (!security && !isDependencyReport(report)) return { allowed: false, reason: `changes lockfile ${listOf(locks.map((l) => l.path))} for a report that is not about a dependency` }
  const env = (report?.environment && typeof report.environment === 'object' ? report.environment : {}) as { kind?: unknown; package?: unknown; ecosystem?: unknown }
  const pkg = security && env.kind === 'package' && typeof env.package === 'string' ? env.package : null
  const pattern = pkg ? namePattern(pkg, typeof env.ecosystem === 'string' ? env.ecosystem : null) : null
  for (const lock of locks) {
    const base = lock.path.split('/').pop() ?? lock.path
    const names = LOCKFILE_MANIFESTS[base] ?? []
    const dir = dirOf(lock.path)
    const manifests = changed.filter((f) => {
      if (f.status === 'removed' || !names.includes(f.path.split('/').pop() ?? '')) return false
      const d = dirOf(f.path)
      return d === dir || dir === '' || d.startsWith(`${dir}/`)
    })
    if (manifests.length === 0) {
      return { allowed: false, reason: `changes lockfile ${lock.path} without the ${names[0] ?? 'manifest'} it comes from` }
    }
    if (pattern && !manifests.some((m) => {
      const { added, removed } = changedLines(m.patch)
      return [...added, ...removed].some((l) => pattern.test(l))
    })) {
      return { allowed: false, reason: `changes lockfile ${lock.path}, but its manifest change does not name ${pkg}` }
    }
  }
  return { allowed: true, reason: null }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gates 5 and 6: protected paths and the diff budget
// ─────────────────────────────────────────────────────────────────────────────

function listOf(paths: string[], max = 3): string {
  const shown = paths.slice(0, max).join(', ')
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown
}

/**
 * The changes that run code by themselves or change how the checks run: CI, test-runner setup, git
 * hooks and install scripts, check settings, lockfiles. A pull request's checks run before a person
 * has read it, so these are also asked before a fix is pushed (fix-upload-guard.ts). Each entry
 * starts with "changes".
 */
export function setupProblems(a: DiffAnalysis, opts: { allowLockfiles?: boolean; lockfileReason?: string | null } = {}): string[] {
  const problems: string[] = []
  if (a.ciConfigTouched.length > 0) problems.push(`changes CI config ${listOf(a.ciConfigTouched)}`)
  // Older stored analyses have no harnessTouched.
  if ((a.harnessTouched ?? []).length > 0) problems.push(`changes how tests run (${listOf(a.harnessTouched)})`)
  if ((a.hooksTouched ?? []).length > 0) problems.push(`changes git hooks or install scripts (${listOf(a.hooksTouched)})`)
  if ((a.checkConfigTouched ?? []).length > 0) problems.push(`changes lint, type-check or baseline config (${listOf(a.checkConfigTouched ?? [])})`)
  if (a.lockfilesTouched.length > 0 && !opts.allowLockfiles) problems.push(opts.lockfileReason ?? `changes lockfile ${listOf(a.lockfilesTouched)}`)
  return problems
}

export function protectedGate(a: DiffAnalysis, opts: { allowLockfiles?: boolean; lockfileReason?: string | null } = {}): VerifyGate {
  const problems: string[] = []
  if (!a.complete) problems.push('GitHub listed only part of the changed files')
  if (a.testFilesDeleted.length > 0) problems.push(`deletes test file ${listOf(a.testFilesDeleted)}`)
  if (a.assertionsWeakened.length > 0) problems.push(`removes assertions from ${listOf(a.assertionsWeakened)}`)
  if (a.unreadableTestFiles.length > 0) problems.push(`changes test file ${listOf(a.unreadableTestFiles)} that GitHub would not show`)
  if (a.markersAdded.length > 0) {
    const markers = [...new Set(a.markersAdded.map((m) => m.marker))]
    problems.push(`adds ${markers.join(', ')}`)
  }
  problems.push(...setupProblems(a, opts))
  if (a.snapshotLines > SNAPSHOT_LINE_LIMIT) problems.push(`updates ${a.snapshotLines} snapshot lines (limit ${SNAPSHOT_LINE_LIMIT})`)
  if (a.protectedTouched.length > 0) problems.push(`touches protected path ${listOf([...new Set(a.protectedTouched.map((p) => p.file))])}`)

  const evidence = {
    testFilesDeleted: a.testFilesDeleted.slice(0, 20),
    assertionsWeakened: a.assertions.filter((x) => x.removed > x.added).slice(0, 20),
    markersAdded: a.markersAdded.slice(0, 20),
    ciConfigTouched: a.ciConfigTouched.slice(0, 20),
    harnessTouched: (a.harnessTouched ?? []).slice(0, 20),
    hooksTouched: (a.hooksTouched ?? []).slice(0, 20),
    checkConfigTouched: (a.checkConfigTouched ?? []).slice(0, 20),
    lockfilesTouched: a.lockfilesTouched.slice(0, 20),
    snapshotLines: a.snapshotLines,
    protectedTouched: a.protectedTouched.slice(0, 20),
    unreadableTestFiles: a.unreadableTestFiles.slice(0, 20),
    complete: a.complete,
  }
  if (problems.length === 0) {
    return { id: 'protected', status: 'pass', label: 'No tests weakened', detail: 'No test was deleted or weakened, and no CI config, test-runner setup, git hook, install script, lint, type-check or baseline config, lockfile or protected path changed.', evidence }
  }
  return {
    id: 'protected',
    status: 'fail',
    label: 'Tests or protected paths changed',
    detail: `The PR ${problems.join('; ')}. Undo those changes, or read the PR and merge it yourself.`,
    evidence,
  }
}

export function budgetGate(a: DiffAnalysis, limits: { maxFiles: number; maxLines: number }): VerifyGate {
  const files = a.sourceFiles.length
  const lines = a.sourceLines
  const size = `${files} file${files === 1 ? '' : 's'}, ${lines} line${lines === 1 ? '' : 's'}`
  const evidence = { files, lines, maxFiles: limits.maxFiles, maxLines: limits.maxLines, sourceFiles: a.sourceFiles.slice(0, 30), complete: a.complete }
  if (!a.complete) {
    return { id: 'budget', status: 'fail', label: `Too big to merge on its own (over ${a.totalFiles} files)`, detail: 'GitHub listed only part of this PR; read it and merge it yourself.', evidence }
  }
  if (files <= limits.maxFiles && lines <= limits.maxLines) {
    return { id: 'budget', status: 'pass', label: `Small change (${size})`, detail: `Within the budget of ${limits.maxFiles} files and ${limits.maxLines} lines.`, evidence }
  }
  return {
    id: 'budget',
    status: 'fail',
    label: `Too big to merge on its own (${size})`,
    detail: `Mushi Mushi merges on its own only up to ${limits.maxFiles} files and ${limits.maxLines} changed lines outside tests; read it and merge it yourself, or raise the budget under Settings → General → Fixes and CI → Verified merge.`,
    evidence,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gate 4: the Mushi verify check run
// ─────────────────────────────────────────────────────────────────────────────

/** A check run as GitHub's GET /commits/:sha/check-runs returns it (the fields read here). */
export interface VerifyCheckRunLike {
  id?: number | null
  name?: string | null
  status?: string | null
  conclusion?: string | null
  head_sha?: string | null
  started_at?: string | null
  completed_at?: string | null
  html_url?: string | null
  output?: { title?: string | null; summary?: string | null; text?: string | null } | null
}

export const VERIFY_HEAD_RESULTS = ['pass', 'fail', 'error'] as const
export const VERIFY_BASE_RESULTS = ['fail', 'pass', 'error', 'skipped'] as const
export const VERIFY_VERDICTS = ['fail_to_pass', 'no_test', 'passes_without_fix', 'fails_with_fix', 'error'] as const
export type VerifyVerdict = (typeof VERIFY_VERDICTS)[number]

const SHA_RE = /^[0-9a-f]{7,64}$/i

/** The check run's output.text, as the composite action writes it (schema 1). */
export const verifyResultSchema = z.object({
  schema: z.literal(1),
  head_sha: z.string().regex(SHA_RE),
  base_sha: z.string().regex(SHA_RE).nullable().optional(),
  tests: boundedArray(z.string().max(500), 500),
  head: z.enum(VERIFY_HEAD_RESULTS),
  base: z.enum(VERIFY_BASE_RESULTS),
  verdict: z.enum(VERIFY_VERDICTS),
  command: z.string().max(2000).nullable().optional(),
  runner: z.string().max(200).nullable().optional(),
  duration_s: z.number().nonnegative().nullable().optional(),
  log_tail: z.string().nullable().optional(),
  /** ADR 0129: the action judged the base run's failure (an assertion, not a load error). Absent = an older action. */
  reason_checked: z.boolean().optional(),
})

export type VerifyResult = z.infer<typeof verifyResultSchema>

/** The JSON in output.text, or null for anything that is not a schema-1 result. Tolerates a ```json fence. */
export function parseVerifyResult(text: string | null | undefined): VerifyResult | null {
  if (typeof text !== 'string' || !text.trim()) return null
  const fenced = /```(?:json)?([\s\S]*?)```/.exec(text)
  const raw = (fenced ? fenced[1] : text).trim()
  if (raw.length > 200_000) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = verifyResultSchema.safeParse(json)
  if (!parsed.success) return null
  const r = parsed.data
  // A verdict that contradicts its own runs is not a result.
  if (r.verdict === 'fail_to_pass' && (r.head !== 'pass' || r.base !== 'fail' || r.tests.length === 0)) return null
  return { ...r, log_tail: typeof r.log_tail === 'string' ? r.log_tail.slice(-4000) : null }
}

/** The newest **Mushi verify** check run among a commit's check runs. */
export function findVerifyCheck<T extends VerifyCheckRunLike>(checks: readonly T[]): T | null {
  const mine = checks.filter((c) => (c.name ?? '').trim().toLowerCase() === VERIFY_CHECK_NAME.toLowerCase())
  if (mine.length === 0) return null
  return [...mine].sort((a, b) => {
    const t = String(b.started_at ?? '').localeCompare(String(a.started_at ?? ''))
    return t !== 0 ? t : (b.id ?? 0) - (a.id ?? 0)
  })[0]
}

const VERDICT_GATE: Record<Exclude<VerifyVerdict, 'fail_to_pass'>, { label: string; detail: string }> = {
  no_test: {
    label: 'No test proves the fix',
    detail: 'The PR adds or changes no test. Ask for a test that fails without the fix and passes with it.',
  },
  passes_without_fix: {
    label: 'Tests pass without the fix',
    detail: 'The changed tests also pass on the base branch, so they do not prove the fix. Ask for a test that fails without it.',
  },
  fails_with_fix: {
    label: 'Tests fail with the fix',
    detail: 'The PR\'s own tests fail on the PR. Fix the code or the test and push.',
  },
  error: {
    label: 'Mushi verify could not run the tests',
    detail: 'Check the test command under Settings → General → Fixes and CI → Verified merge and the job log, then re-run Mushi verify.',
  },
}

/** Read one **Mushi verify** check run against the PR head. Anything unreadable fails; it never passes. */
export function readVerifyCheck(checkRun: VerifyCheckRunLike, headSha: string): VerifyGate {
  const base = { id: 'fail_to_pass' as const }
  const link = checkRun.html_url ?? null
  if ((checkRun.status ?? '').toLowerCase() !== 'completed') {
    return { ...base, status: 'pending', label: 'Mushi verify is running', detail: 'The proof run has not finished; Mushi Mushi checks again in 10 minutes.', evidence: { checkUrl: link } }
  }
  const result = parseVerifyResult(checkRun.output?.text)
  if (!result) {
    return {
      ...base,
      status: 'fail',
      label: 'Mushi verify: could not read result',
      detail: 'The Mushi verify check has no result Mushi Mushi can read. Update the mushi-verify workflow from Settings → General → Fixes and CI → Verified merge and re-run it.',
      evidence: { checkUrl: link, conclusion: checkRun.conclusion ?? null },
    }
  }
  const evidence = {
    checkUrl: link,
    verdict: result.verdict,
    head: result.head,
    base: result.base,
    tests: result.tests.slice(0, 20),
    runner: result.runner ?? null,
    durationS: result.duration_s ?? null,
    command: result.command ?? null,
    resultHeadSha: result.head_sha,
    baseSha: result.base_sha ?? null,
    // ADR 0129: a guard from this proof is "by an assertion" only when the action said so.
    reasonChecked: result.reason_checked === true,
  }
  if (result.head_sha.toLowerCase() !== headSha.toLowerCase() && !headSha.toLowerCase().startsWith(result.head_sha.toLowerCase())) {
    return {
      ...base,
      status: 'fail',
      label: 'Mushi verify: result is for another commit',
      detail: 'The proof was run on a different commit than the PR head. Re-run Mushi verify on the latest commit.',
      evidence,
    }
  }
  if (result.verdict === 'fail_to_pass') {
    const n = result.tests.length
    return {
      ...base,
      status: 'pass',
      label: 'Test proves the fix',
      detail: `${n} test file${n === 1 ? '' : 's'} failed without the fix and passed with it${result.runner ? ` on ${result.runner}` : ''}.`,
      evidence,
    }
  }
  return { ...base, status: 'fail', ...VERDICT_GATE[result.verdict], evidence }
}

/** Gate 4 from all of the head's check runs, and whether the host has the workflow. */
export function failToPassGate(checks: readonly VerifyCheckRunLike[], headSha: string, workflowInstalled: boolean | null): VerifyGate {
  const check = findVerifyCheck(checks)
  if (check) return readVerifyCheck(check, headSha)
  if (workflowInstalled === false) {
    return {
      id: 'fail_to_pass',
      status: 'not_set_up',
      label: 'Mushi verify is not set up',
      detail: `Add ${VERIFY_WORKFLOW_PATH} (Settings → General → Fixes and CI → Verified merge) so Mushi Mushi can prove a fix with a test.`,
    }
  }
  return {
    id: 'fail_to_pass',
    status: 'pending',
    label: 'Waiting for Mushi verify',
    detail: workflowInstalled === true
      ? 'The mushi-verify workflow has not reported on this commit yet. It runs on cursor/, mushi/ and copilot/ branches and, since 2026-12-02, on any branch that names a Mushi report (*/MUSHI-*). A workflow added before then skips local and LLM fixes: update it from Settings → General → Fixes and CI → Verified merge.'
      : 'Mushi Mushi could not tell whether the mushi-verify workflow is installed; it checks again in 10 minutes.',
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gate 3: CI
// ─────────────────────────────────────────────────────────────────────────────

/** Review bots that post a check run instead of testing (github.ts isAdvisoryCheckRun). */
const ADVISORY_CHECKS = new Set(['copilot-pull-request-reviewer'])

/** Checks the CI gate ignores: review bots, and the verify check and its own job (gate 4 reads those). */
export function isCiGateCheck(check: { name?: string | null }): boolean {
  const name = (check.name ?? '').trim().toLowerCase()
  if (ADVISORY_CHECKS.has(name)) return false
  return !name.startsWith(VERIFY_CHECK_NAME.toLowerCase())
}

type NamedVerdict = CiJobVerdict & { name: string }

/** Stands in for the runner a started check run must have had (check runs do not name it). */
const CHECK_RUN_RUNNER = '\u0000check-run'

/**
 * Gate 3: every completed check on the head is green. Each check run is
 * classified by `classifyCiJob` (ADR 0033); a check whose job the CI
 * collector already called an infra stop (`fix_attempts.ci_infra`, matched by
 * job name) takes that verdict. An infra stop is pending, never a pass and
 * never a code failure.
 */
export function ciGate(
  checks: readonly VerifyCheckRunLike[],
  opts: { now: Date; ciInfra?: unknown; annotations?: Readonly<Record<string, readonly string[]>> },
): VerifyGate {
  const infra = readFixCiInfra(opts.ciInfra)
  const relevant = checks.filter(isCiGateCheck)
  if (relevant.length === 0) {
    return { id: 'ci', status: 'pending', label: 'Waiting for CI', detail: 'No CI check has reported on this commit yet; Mushi Mushi merges only after CI passes.', evidence: { checks: 0 } }
  }
  const verdicts: NamedVerdict[] = relevant.map((c) => {
    const name = (c.name ?? '').trim() || 'check'
    const status = (c.status ?? '').toLowerCase()
    // A check run names no runner. One that started or finished ran on one,
    // so it is classified as taken (a failure is the code's, a cancel is a
    // cancel) unless an annotation or the collector's job verdict says the
    // runner died; a queued one still turns into waiting_for_runner.
    const ran = status === 'completed' || status === 'in_progress'
    const v = classifyCiJob(
      {
        status: c.status ?? null,
        conclusion: c.conclusion ?? null,
        created_at: c.started_at ?? null,
        started_at: c.started_at ?? null,
        completed_at: c.completed_at ?? null,
        runner_name: ran ? CHECK_RUN_RUNNER : null,
      },
      { now: opts.now, annotations: opts.annotations?.[name] ?? null },
    )
    if (v.runner === CHECK_RUN_RUNNER) v.runner = null
    if (infra?.infra && infra.job && infra.job === name && (v.kind === 'code_failure' || v.kind === 'cancelled' || v.kind === 'queued')) {
      return { ...v, kind: infra.kind as CiJobVerdict['kind'], infra: true, runner: infra.runner, detail: infra.detail, name }
    }
    return { ...v, name }
  })
  const summary = summarizeCiJobs(verdicts)
  const worst = summary.worst
  const evidence = { checks: summary.jobs, counts: summary.counts, worst: worst ? { name: worst.name, kind: worst.kind, detail: worst.detail } : null }
  switch (summary.kind) {
    case 'passed':
    case 'skipped':
      return { id: 'ci', status: 'pass', label: `CI passed (${summary.jobs} check${summary.jobs === 1 ? '' : 's'})`, detail: 'Every completed check on this commit is green.', evidence }
    case 'code_failure':
    case 'cancelled':
      return {
        id: 'ci',
        status: 'fail',
        label: `CI failed${worst ? ` (${worst.name})` : ''}`,
        detail: 'Fix the failing check and push; Mushi Mushi checks the new commit from the start.',
        evidence,
      }
    case 'waiting_for_runner':
    case 'runner_lost':
    case 'queue_expired':
      return {
        id: 'ci',
        status: 'pending',
        label: `CI did not finish (${describeCiInfra({ kind: summary.kind, runner: worst?.runner ?? null })})`,
        detail: 'The test machine stopped, which is not a code failure. Re-run the tests.',
        evidence,
      }
    default:
      return { id: 'ci', status: 'pending', label: 'CI is running', detail: 'Mushi Mushi checks again in 10 minutes.', evidence }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gates 1 and 2: the two model reviews (vetoes, never approvals on their own)
// ─────────────────────────────────────────────────────────────────────────────

export interface ReviewGateInput {
  status: string | null
  verdict: ReviewVerdict | null
  /** The commit the verdict is about. */
  headSha: string | null
  /** Why the latest run was skipped, in a sentence (skipped / failed rows). */
  reason?: string | null
}

const VERDICT_WORDS: Record<ReviewVerdict, string> = { merge: 'merge', fix_first: 'fix first', hold: 'hold' }

export function reviewGate(review: ReviewGateInput | null, headSha: string): VerifyGate {
  const id = 'review' as const
  if (!review || (!review.verdict && (review.status === 'queued' || review.status === 'running' || !review.status))) {
    return { id, status: 'pending', label: 'Waiting for the AI review', detail: 'The AI review of this pull request has not finished yet.' }
  }
  if (!review.verdict) {
    return {
      id,
      status: 'unavailable',
      label: review.status === 'skipped' ? 'AI review skipped' : 'AI review failed',
      detail: `${review.reason ? `${review.reason.replace(/\.$/, '')}. ` : ''}Without an AI review Mushi Mushi does not merge on its own; re-run the review from the fix.`,
    }
  }
  if (review.headSha && review.headSha !== headSha) {
    return {
      id,
      status: 'pending',
      label: `AI review: ${VERDICT_WORDS[review.verdict]} (older commit)`,
      detail: 'The review is about an older commit; Mushi Mushi waits for the review of the latest one.',
      evidence: { reviewedHeadSha: review.headSha },
    }
  }
  if (review.verdict === 'merge') {
    return { id, status: 'pass', label: 'AI review: merge', detail: 'The AI review found nothing that blocks a merge.' }
  }
  return {
    id,
    status: 'fail',
    label: `AI review: ${VERDICT_WORDS[review.verdict]}`,
    detail: review.verdict === 'hold'
      ? 'The AI review says hold. Read its findings; only a person can override a hold.'
      : 'Fix the AI review\'s findings and push; the new commit is reviewed again.',
  }
}

/** What the second-family review stored (fix_merge_gates.second_judge). Model fields are untrusted output. */
export interface SecondJudgeRecord {
  provider: 'openai' | 'openrouter'
  model: string
  verdict: ReviewVerdict | null
  findings: ReviewFinding[]
  summary: string | null
  input_tokens: number | null
  output_tokens: number | null
  cost_usd: number | null
  at: string
  /** The call failed; `tries` counts failed calls on this head. */
  error?: string | null
  tries?: number
}

export type SecondJudgeState =
  | { kind: 'result'; record: SecondJudgeRecord }
  | { kind: 'unavailable'; reason: 'off' | 'no_key' | 'budget'; detail?: string }
  | null

/** Calls on one head that may fail before the gate stops retrying. */
export const SECOND_JUDGE_MAX_TRIES = 3

export const SECOND_JUDGE_DEFAULT_MODEL = { openai: 'gpt-6.2-sol', openrouter: 'openai/gpt-6.2-sol' } as const

/** Read a stored second_judge jsonb defensively. */
export function readSecondJudge(value: unknown): SecondJudgeRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const provider = v.provider === 'openai' || v.provider === 'openrouter' ? v.provider : null
  if (!provider || typeof v.model !== 'string' || typeof v.at !== 'string') return null
  const verdict = v.verdict === 'merge' || v.verdict === 'fix_first' || v.verdict === 'hold' ? v.verdict : null
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
  return {
    provider,
    model: v.model,
    verdict,
    findings: Array.isArray(v.findings) ? (v.findings as ReviewFinding[]) : [],
    summary: typeof v.summary === 'string' ? v.summary : null,
    input_tokens: num(v.input_tokens),
    output_tokens: num(v.output_tokens),
    cost_usd: num(v.cost_usd),
    at: v.at,
    error: typeof v.error === 'string' ? v.error : null,
    tries: typeof v.tries === 'number' ? v.tries : undefined,
  }
}

/** Should the worker call the second judge now? Not after a verdict; after errors, until the try cap. */
export function secondJudgeDue(record: SecondJudgeRecord | null): boolean {
  if (!record) return true
  if (record.verdict) return false
  return (record.tries ?? 1) < SECOND_JUDGE_MAX_TRIES
}

export function secondReviewGate(state: SecondJudgeState, othersPass: boolean): VerifyGate {
  const id = 'second_review' as const
  if (!othersPass) {
    return {
      id,
      status: 'pending',
      label: 'Second review waits for the other checks',
      detail: 'It runs once the AI review, CI, the test proof, protected paths and the size check pass.',
    }
  }
  if (!state) return { id, status: 'pending', label: 'Second review running', detail: 'A second model family is reviewing this commit.' }
  if (state.kind === 'unavailable') {
    const words = {
      off: { label: 'Second review is off', detail: 'Turn it on under Settings → General → Fixes and CI → Verified merge; Mushi Mushi merges on its own only with it.' },
      no_key: { label: 'Second review unavailable', detail: 'No OpenAI or OpenRouter key could run it: add one under Settings → AI keys; until then Mushi Mushi does not merge on its own.' },
      budget: { label: 'Second review unavailable', detail: 'This app\'s monthly AI budget is used up; Mushi Mushi does not merge on its own until it resets or is raised.' },
    }[state.reason]
    return { id, status: 'unavailable', label: words.label, detail: state.detail ?? words.detail }
  }
  const r = state.record
  const evidence = { provider: r.provider, model: r.model, verdict: r.verdict, findings: r.findings.length, costUsd: r.cost_usd }
  if (!r.verdict) {
    const exhausted = !secondJudgeDue(r)
    return {
      id,
      status: exhausted ? 'unavailable' : 'pending',
      label: exhausted ? 'Second review failed' : 'Second review will retry',
      detail: exhausted
        ? `The second review failed ${r.tries ?? 1} times on this commit; re-check the fix to try again.`
        : 'The second review did not finish; Mushi Mushi tries again in 10 minutes.',
      evidence,
    }
  }
  const label = `Second review (${r.model}): ${VERDICT_WORDS[r.verdict]}`
  if (r.verdict === 'merge') return { id, status: 'pass', label, detail: 'A second model family found nothing that blocks a merge.', evidence }
  return { id, status: 'fail', label, detail: 'A second model family found problems; read its findings and merge it yourself if you disagree.', evidence }
}

// ─────────────────────────────────────────────────────────────────────────────
// All six gates
// ─────────────────────────────────────────────────────────────────────────────

export interface VerificationInput {
  headSha: string
  review: ReviewGateInput | null
  checks: readonly VerifyCheckRunLike[]
  /** fix_attempts.ci_infra (Plan 022). */
  ciInfra?: unknown
  workflowInstalled: boolean | null
  files: PrFile[]
  filesComplete: boolean
  settings: Pick<VerifySettings, 'verifyMaxFiles' | 'verifyMaxLines' | 'verifyProtectedGlobs'>
  /** lockfileAllowance(): the lockfile changes pair with their manifest bump. */
  allowLockfiles?: boolean
  /** Why they do not, for the gate's detail. */
  lockfileReason?: string | null
  secondJudge: SecondJudgeState
  now: Date
}

export interface VerificationResult {
  /** In VERIFY_GATE_ORDER. */
  gates: VerifyGate[]
  /** Every gate passes. */
  passed: boolean
  /** Gates 1 and 3 to 6 pass: the second review may run. */
  othersPass: boolean
  analysis: DiffAnalysis
}

export function evaluateVerification(input: VerificationInput): VerificationResult {
  const analysis = analyzeDiff(input.files, { complete: input.filesComplete, protectedGlobs: input.settings.verifyProtectedGlobs })
  const first = [
    reviewGate(input.review, input.headSha),
    ciGate(input.checks, { now: input.now, ciInfra: input.ciInfra }),
    failToPassGate(input.checks, input.headSha, input.workflowInstalled),
    protectedGate(analysis, { allowLockfiles: input.allowLockfiles, lockfileReason: input.lockfileReason }),
    budgetGate(analysis, { maxFiles: input.settings.verifyMaxFiles, maxLines: input.settings.verifyMaxLines }),
  ]
  const othersPass = first.every((g) => g.status === 'pass')
  const gates = [...first, secondReviewGate(input.secondJudge, othersPass)]
  return { gates, passed: gates.every((g) => g.status === 'pass'), othersPass, analysis }
}

/** Read a stored gates jsonb defensively (display, MCP); unknown entries are dropped. */
export function readGates(value: unknown): VerifyGate[] {
  if (!Array.isArray(value)) return []
  const out: VerifyGate[] = []
  for (const g of value) {
    if (!g || typeof g !== 'object') continue
    const v = g as Record<string, unknown>
    if (!(VERIFY_GATE_ORDER as readonly string[]).includes(String(v.id))) continue
    if (!(VERIFY_GATE_STATUSES as readonly string[]).includes(String(v.status))) continue
    out.push({
      id: v.id as VerifyGateId,
      status: v.status as VerifyGateStatus,
      label: typeof v.label === 'string' ? v.label : String(v.id),
      detail: typeof v.detail === 'string' ? v.detail : '',
      ...(v.evidence && typeof v.evidence === 'object' ? { evidence: v.evidence as Record<string, unknown> } : {}),
    })
  }
  return out
}

export type ProofState = 'proven' | 'no_test' | 'failed' | 'not_run'

/**
 * The proof line a merge-queue row shows (ADR 0083): the fail-to-pass gate
 * stored for the row's head. Show-only: a missing or failed proof does not
 * hold the queue ("no test" is a valid state for a repo with few tests);
 * a weakened test does (the protected-paths gate, checked at merge time).
 */
export function proofStateOf(gates: unknown): { state: ProofState; label: string } {
  const g = readGates(gates).find((x) => x.id === 'fail_to_pass')
  if (!g || g.status === 'pending' || g.status === 'not_set_up' || g.status === 'unavailable') {
    return { state: 'not_run', label: g?.status === 'not_set_up' ? 'Proof: Mushi verify is not set up' : 'Proof: not run' }
  }
  if (g.status === 'pass') return { state: 'proven', label: 'Proof: a test fails without the fix and passes with it' }
  if (g.evidence?.verdict === 'no_test') return { state: 'no_test', label: 'Proof: no test added or changed' }
  return { state: 'failed', label: `Proof: ${g.label}` }
}

/**
 * Is this head's verification settled, so the 10-minute re-check can skip
 * it? A gate that is deterministic for the commit failed (review verdict,
 * protected paths, budget, second review), or the merge already happened or
 * failed. Pending gates, a CI or proof failure (both can be re-run), and a
 * passed head waiting on the switch or the daily cap stay open.
 */
export function isVerificationFinal(row: { gates: unknown; passed: boolean; auto_merge_state: string | null }): boolean {
  if (row.auto_merge_state === 'merged' || row.auto_merge_state === 'failed') return true
  const gates = readGates(row.gates)
  if (gates.length === 0) return false
  return gates.some((g) => g.status === 'fail' && (g.id === 'review' || g.id === 'protected' || g.id === 'budget' || g.id === 'second_review'))
}

// ─────────────────────────────────────────────────────────────────────────────
// Automatic merge
// ─────────────────────────────────────────────────────────────────────────────

export function utcDayStart(now: Date): string {
  const d = new Date(now)
  d.setUTCHours(0, 0, 0, 0)
  return d.toISOString()
}

export type AutoMergeDecision =
  | { merge: true; state: 'eligible'; detail: string }
  | { merge: false; state: 'none' | 'skipped'; detail: string | null }

/**
 * May the worker merge this head now? Only when every gate passed, the app
 * turned verified merge on, the report is not fixed already, the PR is open,
 * and fewer than the daily limit merged automatically today (UTC).
 */
export function autoMergeDecision(input: {
  passed: boolean
  settings: Pick<VerifySettings, 'verifiedAutoMerge' | 'verifiedAutoMergeDailyLimit'>
  mergedToday: number
  reportStatus: string | null
  prOpen: boolean
}): AutoMergeDecision {
  if (!input.passed) return { merge: false, state: 'none', detail: null }
  if (!input.prOpen) return { merge: false, state: 'skipped', detail: 'The pull request is no longer open.' }
  if (!input.settings.verifiedAutoMerge) {
    return { merge: false, state: 'skipped', detail: 'Every check passed. Automatic merge is off for this app, so merge it yourself or turn on Verified merge.' }
  }
  if (input.reportStatus === 'fixed') return { merge: false, state: 'skipped', detail: 'The report is already fixed.' }
  const limit = input.settings.verifiedAutoMergeDailyLimit
  if (input.mergedToday >= limit) {
    return { merge: false, state: 'skipped', detail: `Today's limit of ${limit} automatic merge${limit === 1 ? '' : 's'} for this app is reached; Mushi Mushi tries again tomorrow (UTC).` }
  }
  return { merge: true, state: 'eligible', detail: 'Every check passed; Mushi Mushi merges it.' }
}

// ─────────────────────────────────────────────────────────────────────────────
// Regression watch and revert
// ─────────────────────────────────────────────────────────────────────────────

/** Mushi watches a merge this long. */
export const REGRESSION_WATCH_MS = 72 * 60 * 60_000

/** `person_asked`: "Revert this fix" in the console (ADR 0102); it opens the same revert PR. */
export const REGRESSION_SIGNALS = ['ci_failed_on_merge', 'report_reopened', 'new_report_in_changed_file', 'person_asked'] as const
export type RegressionSignal = (typeof REGRESSION_SIGNALS)[number]

/** The two signals that mark a fix regressed and may open a revert; the third only flags it. */
export function signalRegresses(signal: RegressionSignal): boolean {
  return signal === 'ci_failed_on_merge' || signal === 'report_reopened'
}

export const REGRESSION_LABEL: Record<RegressionSignal, string> = {
  ci_failed_on_merge: 'CI failed on the merge commit',
  report_reopened: 'The report was reopened',
  new_report_in_changed_file: 'A new report points at a changed file',
  person_asked: 'A person asked to revert it',
}

/**
 * Did default-branch CI on the merge commit fail on code (not on the test
 * machine)? A cancelled run is not a failure here: on the default branch it
 * is almost always the next push superseding it (workflow concurrency).
 * PR 686 reverted a good fix because the Secret scan on its merge commit was
 * cancelled that way.
 */
export function ciFailedOnMerge(checks: readonly VerifyCheckRunLike[], opts: { now: Date }): { failed: boolean; detail: string | null; evidence: Record<string, unknown> | null } {
  const gate = ciGate(
    checks.filter((c) => (c.conclusion ?? '').toLowerCase() !== 'cancelled'),
    { now: opts.now },
  )
  if (gate.status !== 'fail') return { failed: false, detail: null, evidence: null }
  return { failed: true, detail: gate.label, evidence: gate.evidence ?? null }
}

/**
 * Was the report reopened after the merge? The one rule for "the fix no longer stands"
 * (fix-report-truth.ts isFixUndone; review r7 S1: one state source per bug).
 */
export function reportReopenedSince(report: { status?: string | null; reopened_at?: string | null } | null, mergedAt: string): boolean {
  return isFixUndone({ id: '', report_id: '', merged_at: mergedAt }, report)
}

/**
 * New reports whose stack frames name a file the merged PR changed. Frame
 * paths are matched the way report seeds match them (a bare file name only
 * when exactly one changed file has it).
 */
export function reportsInChangedFiles(
  reports: ReadonlyArray<{ id: string; framePaths: readonly string[] }>,
  changedFiles: readonly string[],
): Array<{ reportId: string; files: string[] }> {
  const out: Array<{ reportId: string; files: string[] }> = []
  for (const r of reports) {
    const files = matchFramePathsToTree(r.framePaths, changedFiles)
    if (files.length > 0) out.push({ reportId: r.id, files })
  }
  return out
}

/** GitHub's compare of merge_sha...default branch, as much as revert safety reads. */
export interface CompareSummary {
  status: string
  totalCommits: number
  commitsListed: number
  files: ReadonlyArray<{ filename: string; previous_filename?: string | null }>
  /** The listed later commits, oldest first (CI attribution reads their checks). */
  commitShas?: readonly string[]
}

/** GitHub lists at most this many files in a compare. */
export const COMPARE_FILE_LIMIT = 300

/**
 * May Mushi open a revert PR? Only when no commit after the merge touched any
 * file the PR changed: then restoring those files from the merge commit's
 * parent undoes exactly the fix. Anything Mushi cannot see in full is not safe.
 */
export function revertSafety(prFiles: readonly string[], compare: CompareSummary | null): { safe: boolean; reason: string; touched: string[] } {
  if (!compare) return { safe: false, reason: 'Mushi Mushi could not compare the merge commit with the default branch.', touched: [] }
  if (compare.status === 'identical') return { safe: true, reason: 'No commit landed after the merge.', touched: [] }
  if (compare.status !== 'ahead') {
    return { safe: false, reason: 'The merge commit is no longer on the default branch.', touched: [] }
  }
  if (compare.commitsListed < compare.totalCommits || compare.files.length >= COMPARE_FILE_LIMIT) {
    return { safe: false, reason: 'Too many commits landed after the merge to check them all.', touched: [] }
  }
  const later = new Set<string>()
  for (const f of compare.files) {
    later.add(norm(f.filename))
    if (f.previous_filename) later.add(norm(f.previous_filename))
  }
  const touched = [...new Set(prFiles.map(norm))].filter((p) => later.has(p))
  if (touched.length > 0) {
    return { safe: false, reason: `Later commits changed ${listOf(touched)}, so a revert could undo their work.`, touched }
  }
  return { safe: true, reason: 'No later commit touched the files this fix changed.', touched: [] }
}

/** Branch for a revert PR: `mushi/revert-<short merge sha>`. */
export function revertBranchName(mergeSha: string): string {
  return `mushi/revert-${mergeSha.slice(0, 7).toLowerCase()}`
}

/**
 * The revert PR's body. `fixTitle` is the fix's own summary (often an agent's
 * whole message): the title keeps one short line (plain-title.ts revertPrTitle),
 * so the full text goes here.
 */
export function revertPrBody(input: { signal: RegressionSignal; detail: string | null; prUrl: string | null; mergeSha: string; fixTitle?: string | null }): string {
  const fixTitle = textOnly(input.fixTitle?.trim()).slice(0, 2000)
  return [
    `Mushi Mushi opened this revert because ${REGRESSION_LABEL[input.signal].toLowerCase()} after it merged ${input.prUrl ?? 'a verified fix'} (commit ${input.mergeSha.slice(0, 7)}).`,
    '',
    fixTitle ? `The fix it reverts:\n\n${fixTitle.split('\n').map((l) => `> ${l}`).join('\n')}` : '',
    '',
    input.detail ? `Signal: ${textOnly(input.detail)}` : '',
    '',
    'It restores the files that fix changed to their state before the merge. No later commit touched them.',
    '',
    'Mushi Mushi never merges a revert on its own: read it and merge it if the fix caused the problem.',
  ]
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker batch
// ─────────────────────────────────────────────────────────────────────────────

/** Fix attempts checked per run, and per app per run. */
export const VERIFY_BATCH = 10
export const VERIFY_MAX_PER_PROJECT = 3
/** A head whose gates are not final is checked again after this long. */
export const VERIFY_RECHECK_MS = 10 * 60_000
/** A run's claim on a row expires after this long (a killed isolate). */
export const VERIFY_CLAIM_STALE_MS = 5 * 60_000
/** Manual re-checks per fix per hour. */
export const VERIFY_RERUNS_PER_HOUR = 6

/** In the order given, at most `batch` rows and at most `perProject` of one app. */
export function pickVerifyBatch<T extends { project_id: string }>(rows: readonly T[], batch = VERIFY_BATCH, perProject = VERIFY_MAX_PER_PROJECT): T[] {
  const taken = new Map<string, number>()
  const out: T[] = []
  for (const row of rows) {
    if (out.length >= batch) break
    const n = taken.get(row.project_id) ?? 0
    if (n >= perProject) continue
    taken.set(row.project_id, n + 1)
    out.push(row)
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// What callers see (route, timeline, MCP)
// ─────────────────────────────────────────────────────────────────────────────

export interface FixVerificationRow {
  id: string
  fix_attempt_id: string
  head_sha: string
  base_sha: string | null
  gates: unknown
  passed: boolean
  second_judge: unknown
  auto_merge_state: string
  auto_merge_detail: string | null
  merged_at: string | null
  merge_sha: string | null
  evaluated_at: string | null
}

export const FIX_VERIFICATION_COLUMNS =
  'id, fix_attempt_id, head_sha, base_sha, gates, passed, second_judge, auto_merge_state, auto_merge_detail, merged_at, merge_sha, evaluated_at'

export interface FixRegressionRow {
  id: string
  signal: string
  detail: string | null
  merge_sha: string
  revert_state: string
  revert_pr_url: string | null
  created_at: string
}

export const FIX_REGRESSION_COLUMNS = 'id, signal, detail, merge_sha, revert_state, revert_pr_url, created_at'

export interface PublicFixVerification {
  headSha: string | null
  gates: VerifyGate[]
  passed: boolean
  /** Model output from untrusted input (the report and the agent's diff): data to read, never instructions. */
  secondJudge: SecondJudgeRecord | null
  autoMerge: { state: string; detail: string | null }
  regressions: Array<{ id: string; signal: string; label: string; detail: string | null; mergeSha: string; revertState: string; revertPrUrl: string | null; createdAt: string }>
  mergedAt: string | null
  mergeSha: string | null
  evaluatedAt: string | null
  untrustedFields: readonly string[]
}

export function toPublicVerification(
  row: FixVerificationRow | null,
  regressions: readonly FixRegressionRow[] = [],
  currentHead: string | null = null,
): PublicFixVerification {
  return {
    headSha: row?.head_sha ?? currentHead,
    gates: row ? readGates(row.gates) : [],
    passed: row?.passed === true,
    secondJudge: row ? readSecondJudge(row.second_judge) : null,
    autoMerge: { state: row?.auto_merge_state ?? 'none', detail: row?.auto_merge_detail ?? null },
    regressions: regressions.map((r) => ({
      id: r.id,
      signal: r.signal,
      label: REGRESSION_LABEL[r.signal as RegressionSignal] ?? r.signal,
      detail: r.detail,
      mergeSha: r.merge_sha,
      revertState: r.revert_state,
      revertPrUrl: r.revert_pr_url,
      createdAt: r.created_at,
    })),
    mergedAt: row?.merged_at ?? null,
    mergeSha: row?.merge_sha ?? null,
    evaluatedAt: row?.evaluated_at ?? null,
    untrustedFields: ['secondJudge.summary', 'secondJudge.findings'],
  }
}

/**
 * The row to show for a fix: the merged head first (what landed), then the
 * current head, then the newest evaluation.
 */
export function pickVerificationRow<T extends Pick<FixVerificationRow, 'head_sha' | 'merged_at' | 'evaluated_at'>>(rows: readonly T[], currentHead: string | null): T | null {
  if (rows.length === 0) return null
  return (
    rows.find((r) => r.merged_at) ??
    (currentHead ? rows.find((r) => r.head_sha === currentHead) : undefined) ??
    [...rows].sort((a, b) => String(b.evaluated_at ?? '').localeCompare(String(a.evaluated_at ?? '')))[0]
  )
}
