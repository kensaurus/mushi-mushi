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
 *          Pure: fix-worker reads the rows and calls these. The vitest suite
 *          imports this file directly (src/__tests__/autofix-brakes.test.ts),
 *          so it has no runtime imports.
 */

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

export type BrakeVerdict = { allowed: true } | { allowed: false; brake: 'open_pr_cap' | 'base_branch_red'; reason: string }

/**
 * The open-PR cap. `cap` is project_settings.autofix_max_open_prs: null means
 * no cap (the owner cleared it), undefined means the column is not there yet
 * (before its migration), which falls back to the default.
 */
export function decideOpenPrCap(openPrs: number, cap: number | null | undefined): BrakeVerdict {
  const limit = cap === undefined ? DEFAULT_AUTOFIX_MAX_OPEN_PRS : cap
  if (limit == null || openPrs < limit) return { allowed: true }
  const fixes = openPrs === 1 ? '1 Mushi fix is' : `${openPrs} Mushi fixes are`
  return {
    allowed: false,
    brake: 'open_pr_cap',
    reason:
      `Skipped: ${fixes} waiting for review; review those first. ` +
      `Mushi starts new fixes on its own again below ${limit} open (Settings → General → Spend limits).`,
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
