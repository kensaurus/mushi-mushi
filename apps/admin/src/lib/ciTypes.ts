/**
 * FILE: apps/admin/src/lib/ciTypes.ts
 * PURPOSE: The CI contract the console reads (Plan 022, ADR 0033).
 *
 * Copied from the server's `_shared/ci-overview-types.ts` (the source of
 * truth for `GET /v1/admin/ci/overview`), plus the `fix_attempts.ci_infra`
 * verdict (`_shared/ci-infra.ts`) and the rerun route (`api/routes/ci.ts`).
 * Change the server first, then copy; the console never reshapes them.
 */

type CiJobKind =
  | 'passed'
  | 'skipped'
  | 'running'
  | 'queued'
  | 'waiting_for_runner'
  | 'runner_lost'
  | 'queue_expired'
  | 'cancelled'
  | 'code_failure'

/** Latest infra verdict for a fix attempt's PR head (`fix_attempts.ci_infra`). */
export interface CiInfraVerdict {
  kind: CiJobKind
  infra: boolean
  job: string | null
  runner: string | null
  queuedSeconds: number | null
  detail: string | null
  runId: number | null
  at: string
}

type CiPermission = 'ok' | 'missing' | 'unknown'
export type CiRunnerKind = 'self_hosted' | 'github_hosted' | 'unknown'
export type CiPlatform = 'linux' | 'wsl2' | 'macos' | 'windows'

interface CiHostRunner {
  name: string
  repo: string | null
  service: string | null
  active: boolean
  restarts: number | null
  memCurrentMb: number | null
  memMaxMb: number | null
  oomKills: number | null
}

export interface CiHost {
  hostId: string
  hostname: string
  platform: CiPlatform
  cpuCount: number | null
  memTotalMb: number | null
  lastHeartbeatAt: string
  stale: boolean
  mushiVersion: string | null
  metrics: { load1?: number; memUsedMb?: number; swapUsedMb?: number; swapTotalMb?: number; diskFreeGb?: number }
  runners: CiHostRunner[]
}

interface CiRunner {
  projectId: string
  repo: string
  name: string
  status: 'online' | 'offline' | 'unknown'
  busy: boolean | null
  labels: string[]
  kind: CiRunnerKind
  hostId: string | null
  lastJobAt: string | null
  jobs24h: number
  infraFailures7d: number
}

interface CiRepo {
  projectId: string
  projectName: string
  repo: string
  queued: number
  running: number
  jobs7d: number
  /** Passed ÷ jobs that finished testing on this repo. Machine stops are not included. */
  passRate: number | null
  queueP95s: number | null
  durationP50s: number | null
}

export interface CiJob {
  id: string
  projectId: string
  repo: string
  runId: number
  jobId: number
  workflowName: string | null
  jobName: string
  headBranch: string | null
  prNumber: number | null
  status: string
  conclusion: string | null
  ciKind: CiJobKind
  infra: boolean
  infraDetail: string | null
  runnerName: string | null
  runnerKind: CiRunnerKind
  /** The job's runs-on labels: a queued job's say which machine it waits for. */
  labels: string[]
  queueSeconds: number | null
  durationSeconds: number | null
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  htmlUrl: string | null
  memPeakMb: number | null
  /** The first step that failed ("Dead code (production)"); older servers omit it. */
  failedStep?: string | null
  /** It failed only because another job of its run did (a "CI Gate"): shown, not counted. */
  repeats?: true
  /** It tested a pull request or ran for the update bot, not the code people have: All apps leaves it out. */
  notLive?: true
  /** It fails on the app's default branch now: the checks Home and the menu count. */
  failsNow?: true
}

export interface CiAdvice {
  id: string
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  evidence: string
  fix: string
  repo?: string | null
  runner?: string | null
  hostId?: string | null
  /** Projected saving per 30 days if applied (USD, estimated); null when it cannot be priced. */
  monthSavingUsd?: number | null
  /** Mushi can open a PR that applies this fix (POST /v1/admin/ci/cost-fixes). */
  autofix?: CiCostAutofix | null
}

/** Copy of `CI_COST_FIX_KINDS` in `_shared/ci-overview-types.ts`; change it there first. */
export type CiCostFixKind = 'add_concurrency' | 'skip_drafts' | 'weekly_cron' | 'ignore_docs_paths'

export interface CiCostAutofix {
  kind: CiCostFixKind
  projectId: string
  repo: string
  workflowPath: string
}

interface CiStats {
  jobs: number
  /** Passed ÷ jobs that finished testing (passed + code failures). Null when none finished. Machine stops are not included. */
  passRate: number | null
  /** Jobs that finished testing and passed. */
  passed: number
  queueP50s: number | null
  queueP95s: number | null
  durationP50s: number | null
  durationP95s: number | null
  infraFailures: number
  codeFailures: number
  byRunner: Array<{ runner: string; jobs: number; busySeconds: number; infraFailures: number; queueP95s: number | null }>
  byWorkflow: Array<{ repo: string; workflow: string; jobs: number; durationP50s: number | null; durationP95s: number | null; failRate: number | null }>
  slowSteps: Array<{ repo: string; job: string; step: string; p50s: number; runs: number }>
  /** Jobs started per UTC hour over the window, oldest first, zeros included. Optional: older servers do not send it. */
  hourly?: CiHourly[]
  /** The first hour `hourly` fully covers; earlier hours are partial. */
  hourlyFrom?: string
  /** Every job in the window, counted in the database; `jobs` above is the newest jobs read (at most 1,000 finished). */
  windowJobs?: number
  /** The window's pass rate over every job (passed ÷ passed + code failures). */
  windowPassRate?: number | null
  /** Per job type, slowest p90 first. Optional: older servers do not send it. */
  byJob?: CiJobType[]
}

/** Jobs started in one UTC hour (`stats.hourly`). */
export interface CiHourly {
  at: string
  jobs: number
  passed: number
  codeFailures: number
  infraFailures: number
}

/** One job type (repo + workflow + job name) over the window. Skipped runs are left out. */
export interface CiJobType {
  repo: string
  workflow: string
  job: string
  runs: number
  durationP50s: number | null
  durationP90s: number | null
  durationMaxS: number | null
  queueP50s: number | null
  codeFailures: number
  infraFailures: number
  /** Code failures ÷ runs that finished testing. */
  failRate: number | null
  lastRunAt: string | null
}

export interface CiOverview {
  generatedAt: string
  /**
   * When the newest live sync of the scoped projects ran (`refresh=1`, at
   * most once a minute per project); null when none ever ran.
   */
  refreshedAt: string | null
  window: { days: number; from: string }
  /** `jobsMissingRepos`: the repos without Actions: read (older servers omit it). */
  permissions: { jobs: CiPermission; runners: CiPermission; jobsMissingRepos?: string[] }
  hosts: CiHost[]
  runners: CiRunner[]
  repos: CiRepo[]
  /** Every queued / in-progress job first (never cut off), then the newest finished jobs, up to 200. */
  jobs: CiJob[]
  stats: CiStats
  advice: CiAdvice[]
}

/** `POST /v1/admin/fixes/:id/ci/rerun` success body (`data`). */
export interface CiRerunResult {
  rerun: Array<{ runId: number }>
  headSha: string
}

// ── Job debug panel (`api/routes/ci-job-debug.ts`, `_shared/ci-job-debug.ts`) ──────────────────

type CiExplanationKind = 'code' | 'flaky' | 'infra' | 'cancelled'

/** A failed job in plain English: from its verdict (`rule`) or the model reading the log (`ai`). */
export interface CiJobExplanation {
  cause: string
  nextStep: string
  kind: CiExplanationKind
  source: 'rule' | 'ai'
  model: string | null
  createdAt: string
}

export type CiJobLogStatus = 'ok' | 'running' | 'no_token' | 'not_bound' | 'forbidden' | 'unavailable'

/** `GET /v1/admin/ci/jobs/:id/debug` (`id` = the overview's `jobs[].id`). */
export interface CiJobDebug {
  job: {
    id: string
    projectId: string
    repo: string
    runId: number
    runAttempt: number
    jobId: number
    jobName: string
    workflowName: string | null
    prNumber: number | null
    headBranch: string | null
    status: string
    conclusion: string | null
    ciKind: string
    infra: boolean
    infraDetail: string | null
    htmlUrl: string | null
    runUrl: string
    completedAt: string | null
    durationSeconds: number | null
  }
  steps: Array<{ name: string; conclusion: string | null; seconds: number | null }>
  failedStep: string | null
  /** The screened excerpt around the failure (never stored server-side). */
  log: { status: CiJobLogStatus; excerpt: string | null; linesDropped: number }
  annotations: string[]
  /** The same texts in the same order, each with GitHub's level; null when GitHub gave none. An older server leaves the list out. */
  notes?: Array<{ text: string; level: 'failure' | 'warning' | 'notice' | null }>
  explanation: CiJobExplanation | null
  actions: {
    rerun: boolean
    cancel: boolean
    explain: boolean
    ciRepair: { fixId: string; reportId: string | null } | null
  }
}

/** `POST /v1/admin/ci/jobs/:id/explain` body (`data`). */
export interface CiExplainResult {
  explanation: CiJobExplanation
  cached: boolean
}

/** `POST /v1/admin/ci/jobs/:id/rerun` and `/cancel` body (`data`). */
export interface CiRunActionResult {
  runId: number
  action: 'rerun' | 'cancel'
}
