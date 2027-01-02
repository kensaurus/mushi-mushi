// ============================================================
// release-deploys.ts — What is live, what went out in it, did it work
//
//   GET /v1/admin/releases/deploys — the deploy timeline for the active project (mcp:read)
//
// Reads only what Mushi Mushi already stored (deploy_observations, ci_jobs, fix_attempts,
// release_trains, reports): no GitHub call on page load. The shape is built by
// _shared/deploy-timeline.ts. Served by api-loop with the other release routes; registered before
// releases.ts so "deploys" is never read as a release id.
// ============================================================

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { dbError, resolveOwnedProject } from '../shared.ts'
import { buildDeployTimeline, DEPLOY_TIMELINE_DAYS, type DeployObservationRow, type TimelineAttemptRow, type TimelineReportRow, type TimelineTrainRow } from '../../_shared/deploy-timeline.ts'
import type { CiJobRow } from '../../_shared/fix-live.ts'
import { markDefaultBranch } from '../../_shared/release-branch.ts'
import { VERSION_REPORT_COLUMNS, type VersionReport } from '../../_shared/seen-version.ts'
import { isBugFix } from '../../_shared/upkeep-link.ts'

const OBSERVATION_COLUMNS = 'observed_at, observed_commit, observed_version, source, environment, ok, target_id'
const ATTEMPT_COLUMNS = 'id, agent, report_id, pr_number, pr_url, merged_at, shipped_at, live_at, live_commit, merge_commit_sha, merged_via_pr_number, merged_via_pr_url'
const CI_JOB_COLUMNS = 'project_id, repo, run_id, run_attempt, workflow_name, job_name, event, head_branch, head_sha, status, conclusion, completed_at, html_url'
/** Report ids per `in` filter: keeps the request URL short. */
const ID_CHUNK = 150

type Db = ReturnType<typeof getServiceClient>
type Read<T> = { data: T[] | null; error: { message?: string } | null }

async function readReports(db: Db, ids: string[]): Promise<Read<TimelineReportRow>> {
  const out: TimelineReportRow[] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = (await db.from('reports').select('id, title, summary, status, verified_at, resolution_kind:custom_metadata->resolution->>kind, resolution_at:custom_metadata->resolution->>at').in('id', ids.slice(i, i + ID_CHUNK))) as Read<TimelineReportRow>
    if (error) return { data: null, error }
    out.push(...(data ?? []))
  }
  return { data: out, error: null }
}

export function registerReleaseDeploysRoutes(app: Hono<{ Variables: Variables }>) {
  const readAuth = adminOrApiKey({ scope: 'mcp:read' })

  app.get('/v1/admin/releases/deploys', readAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const resolved = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: null }),
    })
    if ('response' in resolved) return resolved.response
    const pid = resolved.project.id as string
    const now = new Date()
    const since = new Date(now.getTime() - DEPLOY_TIMELINE_DAYS * 86_400_000).toISOString()

    const [observations, newestLive, attempts, ciJobs, trains, versionReports, repo, site] = await Promise.all([
      db.from('deploy_observations').select(OBSERVATION_COLUMNS).eq('project_id', pid).gte('observed_at', since).order('observed_at', { ascending: false }).limit(1000),
      // What is live may be older than the window: the newest deploy that worked, whenever it ran.
      db.from('deploy_observations').select(OBSERVATION_COLUMNS).eq('project_id', pid).eq('ok', true).not('observed_commit', 'is', null).order('observed_at', { ascending: false }).limit(5),
      db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('project_id', pid).or(`live_at.gte.${since},shipped_at.gte.${since},merged_at.gte.${since}`).limit(1000),
      // Only failed jobs: deploys that worked are already observations (fix-live.ts mirrors them).
      db.from('ci_jobs').select(CI_JOB_COLUMNS).eq('project_id', pid).gte('gh_created_at', since).ilike('workflow_name', '%deploy%').in('conclusion', ['failure', 'timed_out', 'startup_failure']).limit(500),
      db.from('release_trains').select('pr_number, merge_sha, repo').eq('project_id', pid).gte('created_at', since).not('merge_sha', 'is', null).limit(200),
      db.from('reports').select(VERSION_REPORT_COLUMNS).eq('project_id', pid).or('app_version.not.is.null,sentry_release.not.is.null').order('created_at', { ascending: false }).limit(20),
      db.from('project_repos').select('repo_url').eq('project_id', pid).order('is_primary', { ascending: false }).order('created_at', { ascending: true }).limit(1).maybeSingle(),
      // Home's rule (buildStations noLiveSite): an app with no live site never deploys.
      db.from('projects').select('no_live_site').eq('id', pid).maybeSingle(),
    ])
    if (observations.error) return dbError(c, observations.error)
    if (attempts.error) return dbError(c, attempts.error)

    const attemptRows = ((attempts.data ?? []) as Array<TimelineAttemptRow & { agent?: string | null }>).filter(isBugFix)
    const reportIds = [...new Set(attemptRows.map((a) => a.report_id).filter((x): x is string => !!x))]
    const reports = await readReports(db, reportIds)
    if (reports.error) return dbError(c, reports.error)

    const runs = await markDefaultBranch(db, (ciJobs.error ? [] : ciJobs.data ?? []) as Array<CiJobRow & { repo: string; html_url?: string | null }>)

    // A read the page can do without is named, never shown as "nothing there".
    const unread: string[] = []
    if (ciJobs.error || runs.error) unread.push('failed deploy runs')
    if (trains.error) unread.push('release batches')
    if (versionReports.error) unread.push('versions seen in the app')
    if (site.error) unread.push('whether the app has a live site')

    const timeline = buildDeployTimeline({
      now,
      observations: [...((observations.data ?? []) as DeployObservationRow[]), ...((newestLive.error ? [] : newestLive.data ?? []) as DeployObservationRow[])],
      ciJobs: runs.rows,
      attempts: attemptRows,
      reports: reports.data ?? [],
      trains: (trains.error ? [] : trains.data ?? []) as TimelineTrainRow[],
      versionReports: (versionReports.error ? [] : versionReports.data ?? []) as VersionReport[],
      repoUrl: repo.error ? null : ((repo.data as { repo_url?: string | null } | null)?.repo_url ?? null),
      noLiveSite: !site.error && (site.data as { no_live_site?: boolean | null } | null)?.no_live_site === true,
    })
    return c.json({ ok: true, data: { ...timeline, projectId: pid, unread } })
  })
}
