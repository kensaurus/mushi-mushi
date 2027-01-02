/**
 * FILE: packages/server/supabase/functions/_shared/deploy-timeline.ts
 * PURPOSE: What is live, what went out in it, and did it work: the Releases page's deploy
 *          timeline (GET /v1/admin/releases/deploys), from what Mushi Mushi already stores. No
 *          GitHub call on page load: fix-verifier's live sweep (fix-live.ts) already wrote
 *          deploy_observations and each fix's live_commit.
 *
 * REGRESSION (lead's walk of the mushi-mushi console, 2026-12-10): /releases said "Your app is at
 * 0.1.787", the version last seen in a bug report five days earlier, while 13856c5 had been live
 * since that morning. "What you shipped" listed three seven-month-old test release notes and none of
 * the batch PRs that actually shipped. The page now leads with the deploys themselves.
 *
 *   - A deploy is one commit seen live in production: the GitHub deployment and the deploy workflow
 *     run of the same commit are one row, at the first time either was seen (209 observations were
 *     about 135 commits). The rule for "a deploy" is live-observation.ts's isLiveObservation, so the timeline
 *     and the live sweep never disagree.
 *   - A failed deploy is a deploy workflow run that failed (ci_jobs, fix-live.ts
 *     failedDeployRunsFromJobs): deploy_observations only holds the ones that worked. A failed run
 *     whose commit later deployed is left out: that deploy worked in the end.
 *   - The fixes a deploy carried are the fixes whose live_commit is that deploy's commit (the first
 *     deploy that contained the fix). Each says Live, or Confirmed at E4 (reports.status
 *     'verified', ADR 0139).
 *   - A fix whose live_commit is not written yet (fix-live writes it on its next tick) is on the deploy
 *     of its merge commit, or of the PR it landed through. Never by time: a deploy after the merge
 *     proves nothing.
 *   - Not live yet: fixes merged or shipped in the window with no deploy seen since. An app with no
 *     live site (projects.no_live_site, J7) never deploys: its merged fixes are done, listed as
 *     "merged" and never as waiting, the rule Home's "Fixes merged (no live site)" station follows.
 *     lazycow-studio had 5 merged fixes the timeline would have called "not live yet" forever.
 *   - The PR on a deploy row is known only when a fix merged through it (merged_via_pr_number) or a
 *     release batch did (release_trains.merge_sha); otherwise the row links the commit.
 *
 * Pure: the route reads the rows and passes them in; vitest imports this file directly.
 */

import { confirmedBy, type ConfirmedBy } from './assessment.ts'
import { failedDeployRunsFromJobs, sameCommit, type CiJobRow } from './fix-live.ts'
import { isLiveObservation } from './live-observation.ts'
import { deployVersion, latestSeenVersion, liveDeployFrom, type LiveDeploy, type SeenVersion, type VersionReport } from './seen-version.ts'
import { repoFullName } from './repo-target.ts'
import { reportTitle } from './report-display-title.ts'

/** How far back the timeline reads. fix-live checks merged fixes for 30 days too. */
export const DEPLOY_TIMELINE_DAYS = 30
/** Deploy rows returned, newest first. The page shows a few and opens the rest on request. */
const DEPLOY_TIMELINE_MAX = 40
/** Fixes listed on one deploy row; the rest are counted. */
const FIXES_PER_DEPLOY = 12

export interface DeployObservationRow {
  observed_at: string
  observed_commit: string | null
  observed_version: string | null
  source: string
  environment: string | null
  ok: boolean
  target_id?: string | null
}

export interface TimelineAttemptRow {
  id: string
  report_id: string | null
  pr_number: number | null
  pr_url: string | null
  merged_at: string | null
  shipped_at: string | null
  live_at: string | null
  live_commit: string | null
  merge_commit_sha: string | null
  merged_via_pr_number: number | null
  merged_via_pr_url: string | null
}

export interface TimelineReportRow {
  id: string
  title?: string | null
  summary?: string | null
  description?: string | null
  status: string | null
  /** The proof of a `verified` report (assessment.ts confirmedBy). */
  verified_at?: string | null
  resolution_kind?: string | null
  resolution_at?: string | null
  app_version?: string | null
  sentry_release?: string | null
  created_at?: string
}

export interface TimelineTrainRow {
  pr_number: number | null
  merge_sha: string | null
  repo?: string | null
}

/** A fix as the timeline shows it. `state` takes the console's done words (doneWords.ts, bug-state.ts). */
interface TimelineFix {
  reportId: string
  title: string
  /** live: in production; confirmed: in production and proved to work (E4); merged: no deploy seen since. */
  state: 'live' | 'confirmed' | 'merged'
  /** For a confirmed fix: who proved it. */
  confirmedBy?: ConfirmedBy
  prNumber: number | null
  prUrl: string | null
  /** For merged fixes: when it merged (or its batch shipped). For live ones: when it went live. */
  at: string | null
}

interface DeployRow {
  commit: string
  at: string
  ok: boolean
  /** The version the deploy recorded, when it is a version and not a sha. */
  version: string | null
  /** The workflow that deployed it ("Deploy Admin Console"), when a run recorded it. */
  workflow: string | null
  /** The failed run on GitHub (failed rows only). */
  runUrl: string | null
  prNumber: number | null
  prUrl: string | null
  fixes: TimelineFix[]
  /** Fixes it carried beyond `fixes`. */
  moreFixes: number
}

interface DeployTimeline {
  /** The newest deploy that worked: what is live now. */
  live: LiveDeploy | null
  /** The highest version a bug report carried: what users' apps reported, not what was deployed. */
  seenInApp: SeenVersion | null
  /** Newest first. */
  deploys: DeployRow[]
  /** Deploys in the window beyond `deploys`. */
  moreDeploys: number
  notLiveYet: TimelineFix[]
  /** The owner said the app has no live site: nothing deploys, so merged fixes are done (`merged`). */
  noLiveSite: boolean
  /** With no live site: the fixes merged in the window (otherwise empty; they are in `notLiveYet`). */
  merged: TimelineFix[]
  /** The connected repo, for commit links ("https://github.com/o/r"); null when none. */
  repoUrl: string | null
  windowDays: number
}

const titleOf = (r: TimelineReportRow | undefined, fallbackId: string): string => reportTitle(r, 140) ?? `Report ${fallbackId.slice(0, 8)}`

/** A repo URL as "https://github.com/owner/repo", or null. @internal Exported for unit tests. */
export function repoWebUrl(repoUrl: string | null | undefined): string | null {
  const name = repoFullName(repoUrl)
  return name ? `https://github.com/${name}` : null
}

/** The PR a fix landed through: its release batch's, else its own. */
function fixPr(a: TimelineAttemptRow): { prNumber: number | null; prUrl: string | null } {
  if (a.merged_via_pr_number) return { prNumber: a.merged_via_pr_number, prUrl: a.merged_via_pr_url ?? null }
  return { prNumber: a.pr_number ?? null, prUrl: a.pr_url ?? null }
}

/** A PR with its repo ("owner/repo#12"), or null when either is unknown: numbers repeat across an app's repos. */
function prKey(repo: string | null | undefined, number: number | null | undefined): string | null {
  return repo && number ? `${repo}#${number}`.toLowerCase() : null
}

/** The key of the PR a fix landed through; the repo is read from the PR's own link. */
function fixPrKey(a: TimelineAttemptRow): string | null {
  const repo = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/i.exec(a.merged_via_pr_url ?? a.pr_url ?? '')?.[1]
  return prKey(repo, fixPr(a).prNumber)
}

export interface DeployTimelineInput {
  now: Date
  observations: readonly DeployObservationRow[]
  /** ci_jobs rows of the window (any workflow; the deploy filter is applied here). */
  ciJobs: ReadonlyArray<CiJobRow & { html_url?: string | null }>
  attempts: readonly TimelineAttemptRow[]
  reports: readonly TimelineReportRow[]
  trains: readonly TimelineTrainRow[]
  /** Newest reports that carried a version (app_version / sentry_release). */
  versionReports: readonly VersionReport[]
  repoUrl: string | null
  /** projects.no_live_site: the app has no live site, so nothing waits for a deploy. */
  noLiveSite?: boolean
}

export function buildDeployTimeline(input: DeployTimelineInput): DeployTimeline {
  const since = input.now.getTime() - DEPLOY_TIMELINE_DAYS * 86_400_000
  const inWindow = (iso: string | null | undefined) => !!iso && Date.parse(iso) >= since

  // 1. One row per deployed commit, at the first time it was seen.
  const ok = input.observations.filter((o) => isLiveObservation(o) && inWindow(o.observed_at)).sort((a, b) => a.observed_at.localeCompare(b.observed_at))
  const rows: DeployRow[] = []
  for (const o of ok) {
    const commit = o.observed_commit as string
    const same = rows.find((r) => r.ok && sameCommit(r.commit, commit))
    const workflow = o.source === 'workflow_run' ? (o.target_id ?? '').trim() || null : null
    if (same) {
      // Keep the longest form of the sha and any version or workflow name the other source recorded.
      if (commit.length > same.commit.length) same.commit = commit
      same.version ??= deployVersion(o.observed_version, commit)
      same.workflow ??= workflow
      continue
    }
    rows.push({ commit, at: o.observed_at, ok: true, version: deployVersion(o.observed_version, commit), workflow, runUrl: null, prNumber: null, prUrl: null, fixes: [], moreFixes: 0 })
  }

  // 2. Failed deploy runs whose commit never deployed.
  for (const f of failedDeployRunsFromJobs(input.ciJobs)) {
    if (!inWindow(f.completed_at)) continue
    if (rows.some((r) => r.ok && sameCommit(r.commit, f.head_sha))) continue
    if (rows.some((r) => !r.ok && sameCommit(r.commit, f.head_sha) && r.workflow === f.workflow_name)) continue
    rows.push({ commit: f.head_sha, at: f.completed_at, ok: false, version: null, workflow: f.workflow_name, runUrl: f.run_url, prNumber: null, prUrl: null, fixes: [], moreFixes: 0 })
  }

  // 3. The PR each deploy is the merge of: a fix that merged through it, else a release batch.
  const reports = new Map(input.reports.map((r) => [r.id, r]))
  const deployByPr = new Map<string, DeployRow>()
  for (const row of rows) {
    const viaFix = input.attempts.find((a) => a.merge_commit_sha && sameCommit(a.merge_commit_sha, row.commit))
    if (viaFix) {
      const pr = fixPr(viaFix)
      row.prNumber = pr.prNumber
      row.prUrl = pr.prUrl
    }
    const train = input.trains.find((t) => t.merge_sha && sameCommit(t.merge_sha, row.commit))
    if (!viaFix && train?.pr_number) row.prNumber = train.pr_number
    if (!row.ok) continue
    for (const key of [viaFix && fixPrKey(viaFix), train && prKey(train.repo, train.pr_number)]) if (key) deployByPr.set(key, row)
  }

  // 4. The fixes each deploy carried, and the fixes no deploy carried yet.
  const notLiveYet: TimelineFix[] = []
  const carry = (row: DeployRow, a: TimelineAttemptRow, reportId: string, at: string) => {
    seenReports.add(reportId)
    const report = reports.get(reportId)
    const fix: TimelineFix = { reportId, title: titleOf(report, reportId), ...(report?.status === 'verified' ? { state: 'confirmed', confirmedBy: confirmedBy(report) } : { state: 'live' }), ...fixPr(a), at }
    if (row.fixes.length < FIXES_PER_DEPLOY) row.fixes.push(fix)
    else row.moreFixes++
  }
  const seenReports = new Set<string>()
  // Newest attempt first: a report fixed twice shows once, on its newest fix.
  const attempts = [...input.attempts].sort((a, b) => (b.live_at ?? b.shipped_at ?? b.merged_at ?? '').localeCompare(a.live_at ?? a.shipped_at ?? a.merged_at ?? ''))
  for (const a of attempts) {
    if (!a.report_id || seenReports.has(a.report_id)) continue
    if (a.live_at && a.live_commit && inWindow(a.live_at)) {
      const row = rows.find((r) => r.ok && sameCommit(r.commit, a.live_commit as string))
      if (row) carry(row, a, a.report_id, a.live_at)
      continue
    }
    const merged = a.shipped_at ?? a.merged_at
    if (!a.live_at && inWindow(merged)) {
      const sha = a.merge_commit_sha
      const row = (sha && rows.find((r) => r.ok && sameCommit(r.commit, sha))) || deployByPr.get(fixPrKey(a) ?? '')
      if (row) {
        carry(row, a, a.report_id, row.at)
        continue
      }
      seenReports.add(a.report_id)
      notLiveYet.push({ reportId: a.report_id, title: titleOf(reports.get(a.report_id), a.report_id), state: 'merged', ...fixPr(a), at: merged })
    }
  }

  rows.sort((a, b) => b.at.localeCompare(a.at))
  const noLiveSite = input.noLiveSite === true
  return {
    live: liveDeployFrom(input.observations.filter((o) => isLiveObservation(o))),
    // Reports only: the version users' apps reported, labelled as such. A deploy is `live`.
    seenInApp: latestSeenVersion(null, input.versionReports),
    deploys: rows.slice(0, DEPLOY_TIMELINE_MAX),
    moreDeploys: Math.max(0, rows.length - DEPLOY_TIMELINE_MAX),
    notLiveYet: noLiveSite ? [] : notLiveYet,
    noLiveSite,
    merged: noLiveSite ? notLiveYet : [],
    repoUrl: repoWebUrl(input.repoUrl),
    windowDays: DEPLOY_TIMELINE_DAYS,
  }
}
