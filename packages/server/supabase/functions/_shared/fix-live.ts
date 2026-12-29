/**
 * FILE: packages/server/supabase/functions/_shared/fix-live.ts
 * PURPOSE: A merged fix becomes "Live since <date>" when a production deploy
 *          that contains it is seen (owner's re-check, night of 1 Dec 2026,
 *          R10). fix-verifier runs `sweepFixLive` on its cron tick and stores
 *          the answer on the attempt (migration 20261202110000), so the bug
 *          page, the Bugs list, Progress and Home read one column and never
 *          call GitHub on page load.
 *
 * REGRESSION: bug 5b386672 (mushi-mushi) read "Mushi Mushi has not seen it in
 * production yet" nine days after its fix shipped. The fix (PR #1214) merged
 * through release batch #1217 on 21 Nov at 15:35 UTC, and the GitHub
 * deployment of #1217's merge commit 0e9fb5d was recorded at 15:37. The old
 * check (report-deploy-live.ts) only counted deploy targets declared in an
 * app recipe, and no app declared any. glot.it, which ships through GitHub
 * Actions to S3 and CloudFront with no GitHub deployment, recorded no deploy
 * at all ("0 Deployed", "no deploy recorded in 14 days").
 *
 * What proves a fix live, per app, from what Mushi already collects:
 *   - production deploy observations with a commit: GitHub deployments
 *     (`github_deployment`), a version.json probe, a recipe deploy webhook;
 *   - successful deploy workflow runs on the default branch (ci_jobs, every
 *     10 minutes), mirrored here as `workflow_run` observations. A run counts
 *     when its name says deploy, it ran on main, master or the repo's own
 *     default branch (release-branch.ts) from a push (or a dispatch, a
 *     schedule, a workflow_run), and every job that ran passed.
 *     Docs, preview, staging and edge-function-only deploys are left out:
 *     they do not ship the app a bug was seen in.
 *
 * Those prove the app's own code only. A fix that changes a Supabase function
 * needs a function deploy that contains it, one that changes the database
 * needs its migration in the database's own list, and a fix with several
 * parts is live when the last of them is (fix-parts.ts, 2026-12-29). A
 * function deployed by hand leaves no trace Mushi Mushi reads: such a fix
 * stays "merged" and the bug says why.
 *
 * The commit that must be deployed is the merge commit on the default branch:
 * the release batch PR's (merged_via_pr_number) when the fix merged through
 * one, else its own PR's. Never the PR head (`fix_attempts.commit_sha`): a
 * squash or batch merge leaves it off the default branch.
 *
 * A deploy contains the fix when its commit IS the merge commit, or when
 * GitHub's compare says the merge commit is behind or equal to it. Deploys of
 * one branch only move forward, so the first one that contains it is found
 * by binary search over the deploys seen after the merge (a handful of
 * compare calls at most).
 *
 * Pure except `sweepFixLive`, which takes its database and GitHub calls as
 * arguments: vitest imports this file directly.
 */

import { fixParts } from './fix-parts.ts'
import { isLiveObservation, LIVE_LOOKBACK_DAYS } from './live-observation.ts'
import { shipsFrom } from './release-branch.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/**
 * A fix found not live yet is checked again after this. Shorter than fix-verifier's 10-minute tick:
 * at 15 minutes every second tick skipped the fix, so its deploy stood on Releases for up to
 * 20 minutes while the fix still read "not live yet" (2026-12-24).
 */
const LIVE_RECHECK_MS = 8 * MINUTE
/** Merged fixes checked per tick. */
const LIVE_BATCH = 30
/** GitHub compare calls per fix. */
const MAX_COMPARES = 6

type LiveSource = 'github_deployment' | 'version_json' | 'webhook' | 'workflow_run' | 'database'

/** @internal Exported for unit tests. */
export interface DeployEvidence {
  at: string
  commit: string
  source: LiveSource
}

/** Same commit, full or abbreviated (at least 7 characters). The deploy timeline (deploy-timeline.ts) matches with it too. */
export function sameCommit(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x.length < 7 || y.length < 7) return x === y
  return x.startsWith(y) || y.startsWith(x)
}

// ── Deploy workflow runs (ci_jobs) ──────────────────────────────────────────

const DEPLOY_NAME = /deploy/i
/** Deploys that do not ship the app a bug was seen in. */
const NOT_APP_DEPLOY = /\b(docs?|documentation|preview|staging|storybook|edge[- ]functions?|functions?)\b/i
const DEPLOY_EVENTS: ReadonlySet<string> = new Set(['push', 'workflow_run', 'workflow_dispatch', 'schedule', 'release'])
/** A job that ships: its success is the deploy, whatever else the run did. */
const DEPLOY_JOB = /deploy|publish|release|upload|sync|ship/i

/** One ci_jobs row, as the sweep reads it. @internal Exported for unit tests. */
export interface CiJobRow {
  project_id: string
  run_id: number | string
  run_attempt?: number | null
  workflow_name: string | null
  /** The job's own name ("Build & Deploy"): a run counts on its deploy job, not a build that ran beside it. */
  job_name?: string | null
  event: string | null
  head_branch: string | null
  /** The run was on its repo's own default branch (release-branch.ts markDefaultBranch). */
  on_default_branch?: boolean
  head_sha: string | null
  status: string | null
  conclusion: string | null
  completed_at: string | null
  /** The run's end, set only by a job list read after the run completed (all its jobs stored). */
  run_updated_at?: string | null
  steps?: Array<{ name: string; conclusion: string | null }> | null
}

interface DeployRun {
  project_id: string
  run_id: string
  workflow_name: string
  head_sha: string
  completed_at: string
}

/** Does this workflow ship the app to production? @internal Exported for unit tests. */
export function isAppDeployWorkflow(name: string | null | undefined): boolean {
  const n = (name ?? '').trim()
  return DEPLOY_NAME.test(n) && !NOT_APP_DEPLOY.test(n)
}

/**
 * Successful app deploy runs from their jobs: a run on a branch that ships
 * (release-branch.ts) from a push (or a dispatch, a schedule, a workflow_run) with no failed job. When a
 * job is named for shipping ("Build & Deploy", "Publish"), one of those must
 * have succeeded and the deploy is when it finished: a run whose deploy job
 * was skipped, or not stored yet, is no deploy. Otherwise every job must have
 * run and passed, and the deploy is when the run ended. A run counts only once
 * its jobs were read after it completed (run_updated_at): before that a later
 * job may be missing, and its end would be an early "live" (2026-12-17: a
 * deploy read live at 11:05, its last job ended 11:15). A rerun is its own attempt.
 * @internal Exported for unit tests.
 */
export function deployRunsFromJobs(jobs: readonly CiJobRow[]): DeployRun[] {
  const runs = new Map<string, CiJobRow[]>()
  for (const j of jobs) {
    if (!isAppDeployWorkflow(j.workflow_name)) continue
    if (!shipsFrom(j)) continue
    if (!DEPLOY_EVENTS.has((j.event ?? '').toLowerCase())) continue
    const key = `${j.project_id}:${j.run_id}:${j.run_attempt ?? 1}`
    const list = runs.get(key) ?? []
    list.push(j)
    runs.set(key, list)
  }
  const out: DeployRun[] = []
  for (const list of runs.values()) {
    if (list.some((j) => j.status !== 'completed')) continue
    if (list.some((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped')) continue
    // Every job of the run is stored only once a job list was read after it completed.
    const runEnd = list.map((j) => j.run_updated_at).filter((t): t is string => !!t && Number.isFinite(Date.parse(t))).sort().pop()
    if (!runEnd) continue
    const shipJobs = list.filter((j) => DEPLOY_JOB.test(j.job_name ?? ''))
    const proof = shipJobs.length > 0 ? shipJobs.filter((j) => j.conclusion === 'success') : list.every((j) => j.conclusion === 'success') ? list : []
    if (proof.length === 0) continue
    const sha = list.find((j) => j.head_sha)?.head_sha
    // A job named for shipping: when it finished. Otherwise the run is the deploy: when it ended.
    const done = shipJobs.length > 0 ? proof.map((j) => j.completed_at).filter((t): t is string => !!t).sort().pop() : runEnd
    if (!sha || !done) continue
    out.push({ project_id: list[0].project_id, run_id: String(list[0].run_id), workflow_name: list[0].workflow_name ?? 'Deploy', head_sha: sha, completed_at: done })
  }
  return out.sort((a, b) => a.completed_at.localeCompare(b.completed_at))
}

/** "Deploy each function", "Deploy edge functions": never a CDN function or a Lambda. */
const FUNCTION_DEPLOY_STEP = /^deploy (each|all|changed|supabase|edge)\b.*\bfunctions?\b/i

/** Jobs that deployed the app's Supabase functions, oldest first: the deploy step itself ran and worked. */
export function functionDeploysFromJobs(jobs: readonly CiJobRow[]): DeployEvidence[] {
  return jobs
    .filter((j) => j.conclusion === 'success' && !!j.head_sha && !!j.completed_at && shipsFrom(j) && DEPLOY_EVENTS.has((j.event ?? '').toLowerCase()))
    .filter((j) => (j.steps ?? []).some((s) => s.conclusion === 'success' && FUNCTION_DEPLOY_STEP.test(s.name)))
    .map((j) => ({ at: j.completed_at as string, commit: j.head_sha as string, source: 'workflow_run' as const }))
    .sort((a, b) => a.at.localeCompare(b.at))
}

/** A deploy run that failed: the same workflows, branches and events as a deploy, with a failed job. */
export interface FailedDeployRun {
  project_id: string
  run_id: string
  workflow_name: string
  head_sha: string
  completed_at: string
  /** The run on GitHub (its job link without the job), when the collector stored one. */
  run_url: string | null
}

const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure'])

/**
 * App deploy runs that failed, by the rules `deployRunsFromJobs` uses for a deploy (an app deploy
 * workflow on a branch that ships, from a push, dispatch, schedule or workflow_run): a finished run with a
 * job that failed or timed out. A cancelled run is neither: it never tried to ship. The Releases
 * timeline shows these beside the deploys, because deploy_observations only holds the ones that worked.
 * @internal Exported for unit tests.
 */
export function failedDeployRunsFromJobs(jobs: ReadonlyArray<CiJobRow & { html_url?: string | null }>): FailedDeployRun[] {
  const runs = new Map<string, Array<CiJobRow & { html_url?: string | null }>>()
  for (const j of jobs) {
    if (!isAppDeployWorkflow(j.workflow_name)) continue
    if (!shipsFrom(j)) continue
    if (!DEPLOY_EVENTS.has((j.event ?? '').toLowerCase())) continue
    const key = `${j.project_id}:${j.run_id}:${j.run_attempt ?? 1}`
    const list = runs.get(key) ?? []
    list.push(j)
    runs.set(key, list)
  }
  const out: FailedDeployRun[] = []
  for (const list of runs.values()) {
    if (list.some((j) => j.status !== 'completed')) continue
    const failed = list.filter((j) => FAILED_CONCLUSIONS.has(j.conclusion ?? ''))
    if (failed.length === 0) continue
    const sha = list.find((j) => j.head_sha)?.head_sha
    const done = list.map((j) => j.completed_at).filter((t): t is string => !!t).sort().pop()
    if (!sha || !done) continue
    const jobUrl = failed.find((j) => j.html_url)?.html_url ?? list.find((j) => j.html_url)?.html_url ?? null
    out.push({
      project_id: list[0].project_id,
      run_id: String(list[0].run_id),
      workflow_name: list[0].workflow_name ?? 'Deploy',
      head_sha: sha,
      completed_at: done,
      run_url: jobUrl ? jobUrl.replace(/\/job\/\d+.*$/, '') : null,
    })
  }
  return out.sort((a, b) => a.completed_at.localeCompare(b.completed_at))
}

// ── The first deploy that contains a merge ──────────────────────────────────

/**
 * Does the deployed commit contain the merge commit? true / false, or null
 * when GitHub could not say (the search then stops: never a guess).
 */
type ContainsCheck = (deployedCommit: string) => Promise<boolean | null>

/**
 * The first deploy, at or after the merge, that contains `mergeSha`. Deploys
 * must be sorted oldest first. An exact match needs no GitHub call; a deploy
 * of a later commit is placed with `contains` by binary search (deploys of
 * one branch only move forward). Null when none is proven yet.
 * @internal Exported for unit tests.
 */
export async function firstLiveDeploy(
  mergeSha: string,
  mergedAt: string,
  deploys: readonly DeployEvidence[],
  contains: ContainsCheck | null,
  maxCalls = MAX_COMPARES,
): Promise<DeployEvidence | null> {
  const mergedT = Date.parse(mergedAt)
  const after = deploys.filter((d) => Date.parse(d.at) >= mergedT)
  const exact = after.findIndex((d) => sameCommit(d.commit, mergeSha))
  // Only deploys before the first exact one can be an earlier answer.
  const end = exact === -1 ? after.length : exact
  if (end > 0 && contains) {
    let lo = 0
    let hi = end - 1
    let found = -1
    let calls = 0
    // The last deploy before `end` first: when it does not contain the merge, none before it does.
    while (lo <= hi && calls < maxCalls) {
      const mid = found === -1 && calls === 0 ? hi : Math.floor((lo + hi) / 2)
      calls++
      const yes = await contains(after[mid].commit)
      if (yes === null) break
      if (yes) {
        found = mid
        hi = mid - 1
      } else {
        lo = mid + 1
      }
    }
    if (found !== -1) return after[found]
  }
  return exact === -1 ? null : after[exact]
}

/** When the first of these phone updates (phone-update.ts) that contains the merge went out; null while none is proven. */
export async function firstUpdateWith(
  mergeSha: string,
  shippedAt: string,
  updates: ReadonlyArray<{ at: string; commit: string | null }>,
  contains: ContainsCheck | null,
): Promise<string | null> {
  const evidence = updates.flatMap((u) => (u.commit ? [{ at: u.at, commit: u.commit, source: 'workflow_run' as const }] : []))
  return (await firstLiveDeploy(mergeSha, shippedAt, evidence, contains))?.at ?? null
}

// ── The sweep ───────────────────────────────────────────────────────────────

export interface MergedAttemptRow {
  id: string
  project_id: string
  pr_url: string | null
  merged_at: string
  merged_via_pr_number: number | null
  merge_commit_sha: string | null
  /** The report the fix is for (absent in older callers). */
  report_id?: string | null
  files_changed?: unknown
}

export interface FixLiveDeps {
  now: Date
  /** ci_jobs rows of deploy-named workflows completed since `sinceIso`. */
  readDeployJobs: (sinceIso: string) => Promise<CiJobRow[]>
  /** Commits already recorded as `workflow_run` observations, per project. */
  readMirroredCommits: (projectIds: string[], sinceIso: string) => Promise<Array<{ project_id: string; observed_commit: string }>>
  insertObservations: (rows: Array<Record<string, unknown>>) => Promise<void>
  readMergedAttempts: (sinceIso: string, recheckBeforeIso: string, limit: number) => Promise<MergedAttemptRow[]>
  /** Production deploys with a commit, observed at or after `sinceIso`, oldest first. */
  readDeploys: (projectId: string, sinceIso: string) => Promise<Array<{ observed_at: string; observed_commit: string | null; source: string; environment: string | null; ok: boolean }>>
  /** The merge commit Mushi already stored for this attempt (fix_merge_gates) or its batch (release_trains). */
  storedMergeSha: (attempt: MergedAttemptRow) => Promise<string | null>
  /** GitHub: the merge commit of the PR the fix landed through; null when unknown. */
  githubMergeSha: (attempt: MergedAttemptRow) => Promise<string | null>
  /** GitHub compare: is `base` an ancestor of (or equal to) `head`? null when GitHub could not say. */
  githubContains: (attempt: MergedAttemptRow, base: string, head: string) => Promise<boolean | null>
  /** The files the fix changed; null when nobody could say. */
  fixFiles: (attempt: MergedAttemptRow) => Promise<string[] | null>
  /** Deploys of the app's Supabase functions since `sinceIso`, oldest first. */
  readFunctionDeploys: (projectId: string, sinceIso: string) => Promise<DeployEvidence[]>
  /** When the database was seen to list every one of these migrations as applied; null when it was not. */
  migrationsAppliedAt: (projectId: string, files: readonly string[]) => Promise<string | null>
  updateAttempt: (id: string, patch: Record<string, unknown>) => Promise<void>
  /** Once, when a fix is first proven live (after live_at is stored): e.g. re-test a security finding. Its failure never stops the sweep. */
  onLive?: (attempt: MergedAttemptRow) => Promise<void>
}

export interface FixLiveSummary {
  mirrored: number
  checked: number
  live: number
  waiting: number
  unknownMerge: number
}

/** Observations from deploy runs not recorded yet. @internal Exported for unit tests. */
export function newDeployObservations(runs: readonly DeployRun[], known: ReadonlyArray<{ project_id: string; observed_commit: string }>): Array<Record<string, unknown>> {
  const seen = new Set(known.map((k) => `${k.project_id}:${k.observed_commit.toLowerCase()}`))
  const out: Array<Record<string, unknown>> = []
  for (const r of runs) {
    const key = `${r.project_id}:${r.head_sha.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      project_id: r.project_id,
      target_id: r.workflow_name.slice(0, 80),
      environment: 'production',
      // No version: Home's "seen live" version compares versions, never a sha.
      observed_version: null,
      observed_commit: r.head_sha,
      source: 'workflow_run',
      ok: true,
      error: null,
      observed_at: r.completed_at,
    })
  }
  return out
}


/** Production deploys that can prove a fix live, oldest first. @internal Exported for unit tests. */
export function liveEvidence(rows: ReadonlyArray<{ observed_at: string; observed_commit: string | null; source: string; environment: string | null; ok: boolean }>): DeployEvidence[] {
  return rows
    .filter(isLiveObservation)
    .map((r) => ({ at: r.observed_at, commit: r.observed_commit as string, source: r.source as LiveSource }))
    .sort((a, b) => a.at.localeCompare(b.at))
}

/**
 * One tick: mirror new deploy runs, then check merged fixes not proven live.
 * Every failure is per fix: one bad read never stops the rest.
 */
export async function sweepFixLive(deps: FixLiveDeps): Promise<FixLiveSummary> {
  const summary: FixLiveSummary = { mirrored: 0, checked: 0, live: 0, waiting: 0, unknownMerge: 0 }
  const nowIso = deps.now.toISOString()

  // 1. Deploy workflow runs of the last two days (ci_jobs is collected every 10 minutes).
  const runSince = new Date(deps.now.getTime() - 2 * DAY).toISOString()
  const runs = deployRunsFromJobs(await deps.readDeployJobs(runSince))
  if (runs.length > 0) {
    const projects = [...new Set(runs.map((r) => r.project_id))]
    const fresh = newDeployObservations(runs, await deps.readMirroredCommits(projects, new Date(deps.now.getTime() - 3 * DAY).toISOString()))
    if (fresh.length > 0) {
      await deps.insertObservations(fresh)
      summary.mirrored = fresh.length
    }
  }

  // 2. Merged fixes not proven live yet.
  const since = new Date(deps.now.getTime() - LIVE_LOOKBACK_DAYS * DAY).toISOString()
  const recheckBefore = new Date(deps.now.getTime() - LIVE_RECHECK_MS).toISOString()
  const attempts = await deps.readMergedAttempts(since, recheckBefore, LIVE_BATCH)
  const deploysByProject = new Map<string, DeployEvidence[]>()
  const read = async (kind: string, a: MergedAttemptRow, load: () => Promise<DeployEvidence[]>) => {
    const key = `${kind}:${a.project_id}`
    if (!deploysByProject.has(key)) deploysByProject.set(key, await load())
    return deploysByProject.get(key) ?? []
  }
  /** The proof of the part that went live last; null while one part has none. */
  const provenLive = async (a: MergedAttemptRow, mergeSha: string, files: readonly string[]): Promise<DeployEvidence | null> => {
    const parts = fixParts(files)
    const proofs: DeployEvidence[] = []
    if (parts.migrations.length > 0) {
      const at = await deps.migrationsAppliedAt(a.project_id, parts.migrations)
      if (!at) return null
      // Applied before the merge: the database had it first.
      proofs.push({ at: Date.parse(at) < Date.parse(a.merged_at) ? a.merged_at : at, commit: mergeSha, source: 'database' })
    }
    const contains = (head: string) => deps.githubContains(a, mergeSha, head)
    const deployed = async (deploys: DeployEvidence[]) => {
      const first = await firstLiveDeploy(mergeSha, a.merged_at, deploys, contains)
      if (first) proofs.push(first)
      return first !== null
    }
    if (parts.functions && !(await deployed(await read('functions', a, () => deps.readFunctionDeploys(a.project_id, since))))) return null
    if (parts.app && !(await deployed(await read('app', a, async () => liveEvidence(await deps.readDeploys(a.project_id, since)))))) return null
    return proofs.sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).pop() ?? null
  }
  for (const a of attempts) {
    summary.checked++
    try {
      const mergeSha = a.merge_commit_sha ?? (await deps.storedMergeSha(a)) ?? (await deps.githubMergeSha(a))
      if (!mergeSha) {
        summary.unknownMerge++
        await deps.updateAttempt(a.id, { live_checked_at: nowIso })
        continue
      }
      const files = await deps.fixFiles(a)
      const live = files && (await provenLive(a, mergeSha, files))
      if (live) {
        summary.live++
        await deps.updateAttempt(a.id, { merge_commit_sha: mergeSha, files_changed: files, live_at: live.at, live_commit: live.commit, live_source: live.source, live_checked_at: nowIso })
        // Only this branch sets live_at, and only attempts without one are read: this runs once per fix.
        if (deps.onLive) await deps.onLive(a).catch(() => {})
      } else {
        summary.waiting++
        await deps.updateAttempt(a.id, { merge_commit_sha: mergeSha, ...(files ? { files_changed: files } : {}), live_checked_at: nowIso })
      }
    } catch {
      // Checked again next tick.
    }
  }
  return summary
}
