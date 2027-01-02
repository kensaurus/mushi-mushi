/**
 * FILE: deploy-timeline.test.ts
 * PURPOSE: The Releases page's deploy timeline (_shared/deploy-timeline.ts): what is live, what went
 *          out in each deploy, and did it work. Lead's walk of the mushi-mushi console, 2026-12-10:
 *          /releases said "Your app is at 0.1.787" (a bug report five days old) and listed three
 *          seven-month-old test release notes while batch PRs #1452 and #1455 had shipped.
 */
import { describe, expect, it } from 'vitest'
import { buildDeployTimeline, repoWebUrl, type DeployTimelineInput } from '../../supabase/functions/_shared/deploy-timeline.ts'
import { failedDeployRunsFromJobs } from '../../supabase/functions/_shared/fix-live.ts'

const NOW = new Date('2026-12-10T06:00:00Z')
const A = 'c1db7ee506aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const B = '13856c5dced551d7e34428c88a8189b814414136'
const C = 'cb26cc3738bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const BAD = 'dddddddddd0000000000000000000000000000dd'

const obs = (commit: string, at: string, source = 'github_deployment', extra: Record<string, unknown> = {}) => ({
  observed_at: at,
  observed_commit: commit,
  observed_version: source === 'github_deployment' ? commit.slice(0, 7) : null,
  source,
  environment: 'production',
  ok: true,
  target_id: source === 'workflow_run' ? 'Deploy Admin Console' : 'production',
  ...extra,
})

const job = (sha: string, at: string, conclusion: string, extra: Record<string, unknown> = {}) => ({
  project_id: 'p',
  run_id: 77,
  run_attempt: 1,
  workflow_name: 'Deploy Admin Console',
  job_name: 'deploy',
  event: 'push',
  head_branch: 'master',
  head_sha: sha,
  status: 'completed',
  conclusion,
  completed_at: at,
  html_url: 'https://github.com/acme/app/actions/runs/77/job/901',
  ...extra,
})

const attempt = (id: string, report: string, extra: Record<string, unknown> = {}) => ({
  id,
  report_id: report,
  pr_number: null,
  pr_url: null,
  merged_at: null,
  shipped_at: null,
  live_at: null,
  live_commit: null,
  merge_commit_sha: null,
  merged_via_pr_number: null,
  merged_via_pr_url: null,
  ...extra,
})

function input(over: Partial<DeployTimelineInput> = {}): DeployTimelineInput {
  return {
    now: NOW,
    observations: [],
    ciJobs: [],
    attempts: [],
    reports: [],
    trains: [],
    versionReports: [],
    repoUrl: 'https://github.com/acme/app.git',
    ...over,
  }
}

describe('buildDeployTimeline', () => {
  it('one row per deployed commit: a GitHub deployment and a deploy run of one commit are one deploy', () => {
    const t = buildDeployTimeline(input({
      observations: [
        obs(B, '2026-12-10T01:27:04Z'),
        obs(B, '2026-12-10T01:26:18Z', 'workflow_run'),
        obs(B, '2026-12-10T01:40:00Z'),
        obs(A, '2026-12-09T13:56:56Z'),
      ],
    }))
    expect(t.deploys.map((d) => [d.commit, d.at, d.ok, d.workflow])).toEqual([
      [B, '2026-12-10T01:26:18Z', true, 'Deploy Admin Console'],
      [A, '2026-12-09T13:56:56Z', true, null],
    ])
    // The short sha a GitHub deployment records is not a version.
    expect(t.deploys[0]!.version).toBeNull()
    // What is live says the time its row says: the first sighting, not the 01:40 re-check.
    expect(t.live).toMatchObject({ commit: B, version: null, at: '2026-12-10T01:26:18Z' })
  })

  it('what is live is the newest deploy, even one older than the window', () => {
    const t = buildDeployTimeline(input({ observations: [obs(A, '2026-10-01T00:00:00Z')] }))
    expect(t.deploys).toEqual([])
    expect(t.live).toMatchObject({ commit: A, at: '2026-10-01T00:00:00Z' })
  })

  it('a version seen in a bug report is "seen in the app", never what is live', () => {
    const t = buildDeployTimeline(input({
      observations: [obs(B, '2026-12-10T01:27:04Z')],
      versionReports: [{ created_at: '2026-12-05T00:00:00Z', app_version: '0.1.787' }],
    }))
    expect(t.live?.commit).toBe(B)
    expect(t.seenInApp).toEqual({ version: '0.1.787', at: '2026-12-05T00:00:00Z', seenIn: 'report' })
  })

  it('lists the fixes each deploy carried, Live or Confirmed, with the PR they merged through', () => {
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-09T13:56:56Z'), obs(C, '2026-12-09T11:12:12Z')],
      attempts: [
        attempt('f1', 'r1', { shipped_at: '2026-12-09T13:53:39Z', live_at: '2026-12-09T13:56:56Z', live_commit: A, merge_commit_sha: A, merged_via_pr_number: 1455, merged_via_pr_url: 'https://github.com/acme/app/pull/1455' }),
        attempt('f2', 'r2', { shipped_at: '2026-12-09T11:10:00Z', live_at: '2026-12-09T11:12:12Z', live_commit: C.slice(0, 10), merged_via_pr_number: 1452 }),
      ],
      reports: [
        { id: 'r1', title: 'Badge overlaps the menu', status: 'fixed' },
        { id: 'r2', title: null, summary: 'Export button does nothing', status: 'verified', resolution_kind: 'signal', resolution_at: '2026-12-15T00:00:00Z' },
      ],
    }))
    const [newest, older] = t.deploys
    expect(newest).toMatchObject({ commit: A, prNumber: 1455, prUrl: 'https://github.com/acme/app/pull/1455' })
    expect(newest!.fixes).toEqual([{ reportId: 'r1', title: 'Badge overlaps the menu', state: 'live', prNumber: 1455, prUrl: 'https://github.com/acme/app/pull/1455', at: '2026-12-09T13:56:56Z' }])
    // Matched by an abbreviated sha; Confirmed at E4 (reports.status verified, ADR 0139).
    expect(older!.fixes).toMatchObject([{ reportId: 'r2', title: 'Export button does nothing', state: 'confirmed', confirmedBy: 'signal', prNumber: 1452 }])
    // Its merge commit was not stored, so the deploy itself names no PR: the fix still does.
    expect(older!.prNumber).toBeNull()
  })

  it('a fix that merged or shipped with no deploy since is "not live yet", by shipped_at too', () => {
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-09T13:56:56Z')],
      attempts: [
        // A batch PR shipped it: its own PR closed, merged_at null (F23).
        attempt('f3', 'r3', { shipped_at: '2026-12-10T02:00:00Z', merged_via_pr_number: 1458 }),
        attempt('f4', 'r4', { merged_at: '2026-12-10T03:00:00Z', pr_number: 1460 }),
        attempt('f5', 'r5', { merged_at: '2026-10-01T00:00:00Z' }),
      ],
      reports: [{ id: 'r3', title: 'Lost draft', status: 'fixed' }],
    }))
    expect(t.notLiveYet.map((f) => [f.reportId, f.state, f.prNumber])).toEqual([
      ['r4', 'merged', 1460],
      ['r3', 'merged', 1458],
    ])
    expect(t.notLiveYet[1]!.title).toBe('Lost draft')
    expect(t.notLiveYet[0]!.title).toBe('Report r4')
  })

  it('a merged fix whose merge commit is a listed deploy is on that deploy, never also under "not live yet"', () => {
    // The deploy is recorded first; fix-live writes live_at on its next tick (2026-12-24).
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-10T04:22:26Z')],
      attempts: [attempt('a1', 'r1', { shipped_at: '2026-12-10T04:20:00Z', merge_commit_sha: A, pr_number: 12, pr_url: 'https://github.com/acme/app/pull/12' })],
      reports: [{ id: 'r1', title: 'Save fails', status: 'fixed' }],
    }))
    expect(t.notLiveYet).toEqual([])
    expect(t.deploys[0].fixes).toEqual([
      { reportId: 'r1', title: 'Save fails', state: 'live', prNumber: 12, prUrl: 'https://github.com/acme/app/pull/12', at: '2026-12-10T04:22:26Z' },
    ])
  })

  it('a merged fix with no merge commit yet is on the deploy of the batch PR it landed through', () => {
    const via = { shipped_at: '2026-12-10T04:20:00Z', pr_number: 12, pr_url: 'https://github.com/acme/app/pull/12', merged_via_pr_number: 40, merged_via_pr_url: 'https://github.com/acme/app/pull/40' }
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-10T04:22:26Z')],
      attempts: [attempt('a1', 'r1', via)],
      trains: [{ pr_number: 40, merge_sha: A, repo: 'acme/app' }],
    }))
    expect(t.notLiveYet).toEqual([])
    expect(t.deploys[0].fixes.map((f) => [f.reportId, f.prNumber])).toEqual([['r1', 40]])
  })

  it('only the commit or the PR proves it: a later deploy, a failed one or the same number in another repo does not', () => {
    const fix = { shipped_at: '2026-12-10T04:20:00Z', pr_number: 40, pr_url: 'https://github.com/acme/api/pull/40' }
    const later = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-10T04:22:26Z')],
      attempts: [attempt('a1', 'r1', { ...fix, merge_commit_sha: B })],
    }))
    expect(later.notLiveYet.map((f) => f.reportId)).toEqual(['r1'])
    const failed = buildDeployTimeline(input({ ciJobs: [job(BAD, '2026-12-10T04:25:00Z', 'failure')], attempts: [attempt('a1', 'r1', { ...fix, merge_commit_sha: BAD })] }))
    expect(failed.notLiveYet.map((f) => f.reportId)).toEqual(['r1'])
    for (const repo of ['acme/app', null]) {
      const other = buildDeployTimeline(input({ observations: [obs(A, '2026-12-10T04:22:26Z')], attempts: [attempt('a1', 'r1', fix)], trains: [{ pr_number: 40, merge_sha: A, repo }] }))
      expect(other.notLiveYet.map((f) => f.reportId)).toEqual(['r1'])
      expect(other.deploys[0].fixes).toEqual([])
    }
  })

  it('a report fixed twice shows once, on its newest fix', () => {
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-09T13:56:56Z'), obs(C, '2026-12-08T00:00:00Z')],
      attempts: [
        attempt('old', 'r1', { merged_at: '2026-12-07T00:00:00Z', live_at: '2026-12-08T00:00:00Z', live_commit: C }),
        attempt('new', 'r1', { merged_at: '2026-12-09T13:00:00Z', live_at: '2026-12-09T13:56:56Z', live_commit: A }),
      ],
    }))
    expect(t.deploys.flatMap((d) => d.fixes.map((f) => [d.commit, f.reportId]))).toEqual([[A, 'r1']])
  })

  it('a failed deploy run is a failed row; one whose commit later deployed is not', () => {
    const t = buildDeployTimeline(input({
      observations: [obs(A, '2026-12-09T14:30:00Z')],
      ciJobs: [
        job(BAD, '2026-12-09T15:00:00Z', 'failure', { run_id: 80, html_url: 'https://github.com/acme/app/actions/runs/80/job/905' }),
        // Failed, then a rerun of the same commit deployed: the deploy worked in the end.
        job(A, '2026-12-09T14:00:00Z', 'failure', { run_id: 79 }),
      ],
    }))
    expect(t.deploys.map((d) => [d.commit, d.ok, d.runUrl])).toEqual([
      [BAD, false, 'https://github.com/acme/app/actions/runs/80'],
      [A, true, null],
    ])
    // What is live stays the last deploy that worked.
    expect(t.live?.commit).toBe(A)
  })

  it('a release batch names the PR of the deploy that is its merge commit', () => {
    const t = buildDeployTimeline(input({ observations: [obs(B, '2026-12-10T01:27:04Z')], trains: [{ pr_number: 1458, merge_sha: B }] }))
    expect(t.deploys[0]).toMatchObject({ prNumber: 1458 })
  })

  it('caps the rows and counts the rest', () => {
    const many = Array.from({ length: 45 }, (_, i) => obs(`${String(i).padStart(2, '0')}aaaaaaaa${'0'.repeat(30)}`, new Date(NOW.getTime() - (i + 1) * 3_600_000).toISOString()))
    const t = buildDeployTimeline(input({ observations: many }))
    expect(t.deploys).toHaveLength(40)
    expect(t.moreDeploys).toBe(5)
  })

  it('an app that records no deploys says so: no rows, nothing live', () => {
    const t = buildDeployTimeline(input())
    expect(t).toMatchObject({ live: null, deploys: [], notLiveYet: [], moreDeploys: 0, windowDays: 30, noLiveSite: false, merged: [] })
  })

  // Home's rule (buildStations noLiveSite, J7): lazycow-studio had 5 merged fixes this list would have
  // called "not live yet" forever, beside Home's "Fixes merged (no live site)".
  it('an app with no live site lists its merged fixes as done, never as not live yet', () => {
    const t = buildDeployTimeline(input({ noLiveSite: true, attempts: [attempt('f3', 'r3', { shipped_at: '2026-12-09T00:00:00Z', merged_via_pr_number: 12 })] }))
    expect(t.notLiveYet).toEqual([])
    expect(t.noLiveSite).toBe(true)
    expect(t.merged).toMatchObject([{ reportId: 'r3', state: 'merged', prNumber: 12 }])
  })
})

describe('failedDeployRunsFromJobs', () => {
  it('only app deploy runs on the default branch that failed; never docs, a branch or a cancel', () => {
    const runs = failedDeployRunsFromJobs([
      job(BAD, '2026-12-09T15:00:00Z', 'failure'),
      job(BAD, '2026-12-09T15:00:00Z', 'failure', { run_id: 81, workflow_name: 'Deploy Docs Site' }),
      job(BAD, '2026-12-09T15:00:00Z', 'failure', { run_id: 82, head_branch: 'feat/x' }),
      job(BAD, '2026-12-09T15:00:00Z', 'cancelled', { run_id: 83 }),
      job(BAD, '2026-12-09T15:00:00Z', 'success', { run_id: 84 }),
      job(BAD, '2026-12-09T15:00:00Z', 'timed_out', { run_id: 85, html_url: null }),
    ])
    expect(runs.map((r) => [r.run_id, r.run_url])).toEqual([
      ['77', 'https://github.com/acme/app/actions/runs/77'],
      ['85', null],
    ])
  })

  it("a failed deploy on the repo's own default branch counts too", () => {
    const on = (on_default_branch: boolean) => failedDeployRunsFromJobs([job(BAD, '2026-12-09T15:00:00Z', 'failure', { head_branch: 'trunk', on_default_branch })]).length
    expect([on(true), on(false)]).toEqual([1, 0])
  })
})

describe('repoWebUrl', () => {
  it('normalises the stored repo URL for commit links', () => {
    expect(repoWebUrl('https://github.com/acme/app.git')).toBe('https://github.com/acme/app')
    expect(repoWebUrl('git@github.com:acme/app.git')).toBe('https://github.com/acme/app')
    expect(repoWebUrl('https://gitlab.com/acme/app')).toBeNull()
    expect(repoWebUrl(null)).toBeNull()
  })
})
