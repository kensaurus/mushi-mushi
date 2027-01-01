/**
 * FILE: pipeline-view.test.ts
 * PURPOSE: The console's pipeline picture (/pipeline): each open item lands in
 *          one stage and one plain-English group, its age is the time it
 *          entered that stage (never `updated_at`), a PR's own red CI wins
 *          over "waiting for the next train", a test machine stop is not a
 *          code failure, and `skipped` is not green.
 */
import { describe, expect, it } from 'vitest'
import {
  ageBuckets,
  localInfraGroup,
  MAX_ITEMS_PER_GROUP,
  buildDispatchers,
  buildPipeline,
  dispatcherGroup,
  intakeGroup,
  summarizeIntake,
  withDispatcherGroup,
  failedChecksFromDetail,
  queueDetailKind,
  summarizeTrains,
  type AttemptRow,
  type PipelineInput,
  type QueueRow,
  type ReviewRow,
} from '../../supabase/functions/_shared/pipeline-view.ts'
import type { CiJobForRepair } from '../../supabase/functions/_shared/review-followup.ts'
import type { ReportHistory } from '../../supabase/functions/_shared/stuck-causes.ts'
import { checkNameList } from '../../supabase/functions/_shared/merge-queue.ts'

const NOW = new Date('2026-10-26T12:00:00Z')
const P = '00000000-0000-4000-8000-000000000001'

const attempt = (over: Partial<AttemptRow> = {}): AttemptRow => ({
  id: 'f1',
  project_id: P,
  report_id: 'r1',
  status: 'completed',
  agent: 'cursor_cloud',
  pr_url: 'https://github.com/Kensaurus/Glot.it/pull/12',
  pr_number: 12,
  pr_state: 'open',
  commit_sha: 'h1',
  check_run_conclusion: 'success',
  error: null,
  summary: 'Fix the badge',
  created_at: '2026-10-24T00:00:00Z',
  completed_at: '2026-10-24T00:30:00Z',
  merged_at: null,
  ...over,
})

const review = (over: Partial<ReviewRow> = {}): ReviewRow => ({
  fix_attempt_id: 'f1',
  status: 'completed',
  verdict: 'merge',
  summary: 'Looks right.',
  findings: [],
  error: null,
  completed_at: '2026-10-24T01:00:00Z',
  created_at: '2026-10-24T00:40:00Z',
  ...over,
})

const queue = (over: Partial<QueueRow> = {}): QueueRow => ({
  id: 'q1',
  fix_attempt_id: 'f1',
  project_id: P,
  repo: 'kensaurus/glot.it',
  pr_number: 12,
  state: 'queued',
  detail: 'Approved; waits for the next release train.',
  queued_at: '2026-10-24T02:00:00Z',
  agent_started_at: null,
  conflict_agents: 0,
  ...over,
})

const job = (over: Partial<CiJobForRepair> = {}): CiJobForRepair => ({
  job_id: 1,
  job_name: 'Build & Test',
  workflow_name: 'CI',
  run_id: 10,
  run_attempt: 1,
  repo: 'kensaurus/glot.it',
  status: 'completed',
  conclusion: 'success',
  ci_kind: 'code_failure',
  infra: false,
  gh_created_at: '2026-10-24T00:10:00Z',
  steps: [],
  ...over,
})

function run(over: Partial<PipelineInput> = {}) {
  return buildPipeline({
    now: NOW,
    reports: [],
    attempts: [attempt()],
    reviews: [review()],
    queue: [],
    followups: [],
    ciJobs: new Map([['h1', [job()]]]),
    deploys: [],
    ...over,
  })
}

function group(stages: ReturnType<typeof run>, id: string) {
  for (const s of stages) for (const g of s.groups) if (g.id === id) return { stage: s, group: g }
  return null
}

describe('buildPipeline', () => {
  it('a queued PR whose own CI is red is a CI problem, not "waiting for the next train"', () => {
    const red = job({ conclusion: 'failure', job_name: 'Lint & Build' })
    const stages = run({ queue: [queue()], ciJobs: new Map([['h1', [red]]]) })
    const hit = group(stages, 'ci_red_queued')
    expect(hit?.stage.id).toBe('ci')
    expect(hit?.group.tone).toBe('stuck')
    expect(hit?.group.label).toBe('1 PR: their own tests fail, yet they wait to merge with others')
    expect(hit?.group.items[0].failingChecks).toEqual(['Lint & Build'])
    expect(hit?.group.actions).toContain('ci_repair')
    expect(group(stages, 'next_train')).toBeNull()
  })

  it('reads the latest attempt of each job: a re-run that passed is green', () => {
    const first = job({ conclusion: 'failure', run_attempt: 1 })
    const rerun = job({ conclusion: 'success', run_attempt: 2, gh_created_at: '2026-10-24T03:00:00Z' })
    const stages = run({ queue: [queue()], ciJobs: new Map([['h1', [first, rerun]]]) })
    expect(group(stages, 'next_train')?.stage.id).toBe('train')
    expect(group(stages, 'ci_red_queued')).toBeNull()
  })

  it('a test machine stop is not a code failure: re-run, never CI repair', () => {
    const stopped = job({ conclusion: 'failure', infra: true, ci_kind: 'infra' })
    const hit = group(run({ ciJobs: new Map([['h1', [stopped]]]) }), 'ci_infra')
    expect(hit?.group.actions).toEqual(['rerun_ci'])
  })

  it('a review skipped for want of a Claude key is a stuck review with the way to AI keys, never a reviewed PR', () => {
    const stages = run({ reviews: [review({ status: 'skipped', verdict: null, skip_reason: 'no_anthropic_key' })] })
    const hit = group(stages, 'review_no_key')
    expect(hit?.stage.id).toBe('review')
    expect(hit?.group).toMatchObject({ tone: 'stuck', label: '1 PR: not reviewed: no working Claude key in Settings, AI keys', actions: ['re_review'], settings: { to: '/settings?tab=byok' } })
    // Review switched off on purpose is not this warning.
    expect(group(run({ reviews: [review({ status: 'skipped', verdict: null, skip_reason: 'review_off' })] }), 'review_no_key')).toBeNull()
  })

  it('a review that could not start in a repo a person must clean first is stuck, never a reviewed PR', () => {
    const hit = group(run({ reviews: [review({ status: 'skipped', verdict: null, skip_reason: 'repo_needs_a_person' })] }), 'review_no_agent')
    expect(hit?.stage.id).toBe('review')
    expect(hit?.group).toMatchObject({ tone: 'stuck', label: '1 PR: not reviewed: no agent may open this repo now ("Is it safe to ship?", AI and agents)', actions: ['re_review'] })
  })

  it('a review that could not start while the app is paused is stuck too, and points at the AI keys', () => {
    const hit = group(run({ reviews: [review({ status: 'skipped', verdict: null, skip_reason: 'agents_paused' })] }), 'review_paused')
    expect(hit?.group).toMatchObject({ tone: 'stuck', actions: ['re_review'], settings: { to: '/settings?tab=byok' } })
  })

  it('a review held at the round cap waits for a person, never counts as reviewed', () => {
    const stages = run({ reviews: [review({ status: 'skipped', verdict: null, skip_reason: 'round_cap' })] })
    const hit = group(stages, 'review_capped')
    expect(hit?.stage.id).toBe('review')
    expect(hit?.group).toMatchObject({ tone: 'stuck', label: '1 PR: automatic reviews used up; the newest commits wait for you to press Re-run', actions: ['re_review', 'close'] })
    expect(group(stages, 'review_no_key')).toBeNull()
  })

  it('a PR that fixes several reports is one PR with its own review, not one reviewed and the rest "never reviewed"', () => {
    const siblings = ['f1', 'f2', 'f3'].map((id, i) => attempt({ id, report_id: `r${i + 1}` }))
    const held = run({ attempts: siblings, reviews: [review({ fix_attempt_id: 'f2', verdict: 'hold' })] })
    expect(group(held, 'review_slow')).toBeNull()
    expect(group(held, 'hold')?.group).toMatchObject({ count: 1, label: '1 PR: the review says do not merge; you decide' })
    // Actions go to the attempt that holds the review.
    expect(group(held, 'hold')?.group.items.map((i) => i.id)).toEqual(['f2'])
    // Its place in the merge queue is the PR's too, whichever attempt was queued.
    const queued = run({ attempts: siblings, reviews: [review({ fix_attempt_id: 'f2' })], queue: [queue({ fix_attempt_id: 'f3' })] })
    expect(group(queued, 'not_queued')).toBeNull()
    expect(group(queued, 'next_train')?.group.count).toBe(1)
    // Two different PRs stay two.
    const other = attempt({ id: 'f9', report_id: 'r9', pr_number: 13, pr_url: 'https://github.com/Kensaurus/Glot.it/pull/13' })
    expect(group(run({ attempts: [siblings[0], other], reviews: [] }), 'review_slow')?.group.count).toBe(2)
  })

  it('skipped is not green', () => {
    const stages = run({ attempts: [attempt({ check_run_conclusion: 'skipped' })], ciJobs: new Map() })
    expect(group(stages, 'ci_never_ran')?.stage.id).toBe('ci')
    expect(group(stages, 'not_queued')).toBeNull()
  })

  it('a draft whose CI never ran is stuck at the PR stage, with Mark ready', () => {
    const stages = run({ attempts: [attempt({ pr_state: 'draft', check_run_conclusion: null })], ciJobs: new Map() })
    const hit = group(stages, 'draft_no_ci')
    expect(hit?.stage.id).toBe('pr')
    expect(hit?.group.label).toBe('1 draft: CI never ran')
    expect(hit?.group.actions).toContain('mark_ready')
  })

  it('a reviewed draft with a red check summary is a draft, never "CI is red" with CI repair', () => {
    // Host gates fail a draft on purpose; ci_jobs not collected yet.
    const stages = run({ attempts: [attempt({ pr_state: 'draft', check_run_conclusion: 'failure' })], ciJobs: new Map() })
    expect(group(stages, 'draft_no_ci')?.group.actions).toEqual(['mark_ready', 'close'])
    expect(group(stages, 'ci_red')).toBeNull()
    // A held draft stays a review decision.
    expect(group(run({ attempts: [attempt({ pr_state: 'draft' })], reviews: [review({ verdict: 'hold' })] }), 'hold')).not.toBeNull()
    // An unreviewed draft waits for the review first.
    expect(group(run({ attempts: [attempt({ pr_state: 'draft' })], reviews: [] }), 'review_slow')).not.toBeNull()
  })

  it('each item carries its latest fix event', () => {
    const events = [
      { fix_attempt_id: 'f1', at: '2026-10-25T00:00:00Z', label: 'Older' },
      { fix_attempt_id: 'f1', at: '2026-10-26T00:00:00Z', label: 'Merge queue: waiting for CI' },
    ]
    const item = group(run({ queue: [queue()], events }), 'next_train')!.group.items[0]
    expect(item).toMatchObject({ lastEventAt: '2026-10-26T00:00:00Z', lastEventLabel: 'Merge queue: waiting for CI' })
  })

  it('time in stage comes from when it entered the stage, not updated_at', () => {
    const stages = run({ queue: [queue({ queued_at: '2026-10-24T02:00:00Z' })] })
    const train = stages.find((s) => s.id === 'train')!
    expect(train.oldestAt).toBe('2026-10-24T02:00:00Z')
  })

  it('a conflict row untouched past the agent timeout is stuck, and capped rows offer no new agent', () => {
    const q = queue({ state: 'resolving', agent_started_at: '2026-10-24T05:00:00Z', conflict_agents: 2, detail: 'Conflicts with the base branch; a Cursor agent merges it in.' })
    const hit = group(run({ queue: [q] }), 'conflict_capped')
    expect(hit?.group.tone).toBe('stuck')
    expect(hit?.group.items[0].since).toBe('2026-10-24T05:00:00Z')
    expect(hit?.group.actions).not.toContain('conflict_agent')
    expect(hit?.group.actions).toContain('update_branch')

    const fresh = queue({ state: 'resolving', agent_started_at: '2026-10-24T05:00:00Z', conflict_agents: 1 })
    expect(group(run({ queue: [fresh] }), 'conflict_stuck')?.group.actions).toContain('conflict_agent')
  })

  it('a merge conflict with follow-ups off waits on a conflicts lane, not a person', () => {
    const q = queue({ state: 'resolving', agent_started_at: '2026-10-26T11:00:00Z', detail: 'Merge conflict. Review changes are off, so no agent may push to the branch.' })
    const lanes = [{ project_id: P, online: true, paused: false, drain: false, stop_at: null, mode: 'conflicts', model: null }]
    const stages = run({ queue: [q], lanes })
    expect(group(stages, 'conflict_off')).toBeNull()
    const hit = group(stages, 'conflict_running')
    expect(hit?.group.tone).toBe('moving')
    expect(hit?.group.label).toBe('1 PR: a conflict agent is merging the base in')
    expect(stages.find((s) => s.id === 'train')!.stuck).toBe(0)
  })

  it('a merge conflict with follow-ups off still asks a person when no conflicts lane serves the app', () => {
    const q = queue({ state: 'resolving', agent_started_at: '2026-10-26T11:00:00Z', detail: 'Merge conflict. Review changes are off, so no agent may push to the branch.' })
    const hit = group(run({ queue: [q] }), 'conflict_off')
    expect(hit?.group.tone).toBe('stuck')
    expect(hit?.group.label).toBe('1 PR: merge conflict, and agents may not make review changes: resolve it on GitHub')
    const offline = [{ project_id: P, online: false, paused: false, drain: false, stop_at: null, mode: 'conflicts', model: null }]
    expect(group(run({ queue: [q], lanes: offline }), 'conflict_off')).not.toBeNull()
    const fixLane = [{ project_id: P, online: true, paused: false, drain: false, stop_at: null, mode: 'fix', model: null }]
    expect(group(run({ queue: [q], lanes: fixLane }), 'conflict_off')?.group.label).toBe('1 PR: merge conflict, and agents may not make review changes: resolve it on GitHub')
  })

  it('the follow-ups link on a red-CI group shows only where follow-ups are off', () => {
    const red = new Map([['h1', [job({ conclusion: 'failure' })]]])
    expect(group(run({ ciJobs: red }), 'ci_red')?.group.settings).not.toBeNull()
    expect(group(run({ ciJobs: red, followupsOn: new Set([P]) }), 'ci_red')?.group.settings).toBeNull()
  })

  it('a held row says follow-ups are off and links the exact setting', () => {
    const q = queue({ state: 'blocked', detail: 'Merge conflict. Review changes are off, so no agent may push to the branch.' })
    const hit = group(run({ queue: [q] }), 'held_followups_off')
    expect(hit?.group.settings?.to).toBe('/settings?tab=byok#review-followups')
  })

  it('Opus hold and fix first sit at the review stage, with the findings as evidence', () => {
    const findings = [{ issue: 'Fixes one of three cases.', severity: 'major' }]
    const hold = group(run({ reviews: [review({ verdict: 'hold', findings })] }), 'hold')
    expect(hold?.stage.id).toBe('review')
    expect(hold?.group.items[0].review?.findings).toEqual(['major: Fixes one of three cases.'])

    const working = run({ reviews: [review({ verdict: 'fix_first' })], followups: [{ fix_attempt_id: 'f1', status: 'running', kind: 'findings' }] })
    expect(group(working, 'fix_first_working')?.group.tone).toBe('moving')
    // Scope creep as the only objection (scope-decision.ts): a person decides, and no follow-up is offered.
    const note = 'It also changes b.ts, which the report did not ask for. Merge it, or ask for changes.'
    const scoped = run({ reviews: [review({ verdict: 'fix_first', needs_human_decision: note })] })
    const decide = group(scoped, 'person_decides')
    expect(decide?.group.actions).toEqual(['re_review', 'close'])
    expect(group(scoped, 'fix_first')).toBeNull()
    expect(decide?.group.items[0]?.review?.verdict).toBe('person_decides')
    expect(group(run({ reviews: [review({ verdict: 'fix_first' })] }), 'fix_first')?.group.tone).toBe('stuck')
  })

  it('an unreviewed PR becomes stuck after two hours', () => {
    const stages = run({ reviews: [] })
    expect(group(stages, 'review_slow')?.group.actions).toEqual(['re_review'])
  })

  // Report 7426815e: "Re-run review" seconds ago read "not finished after 2 hours, oldest 6 d".
  it('a re-requested review is aged from the request, not from the first review', () => {
    const rerun = review({ status: 'queued', created_at: '2026-10-20T00:00:00Z', queued_at: '2026-10-26T11:59:00Z' })
    const stages = run({ reviews: [rerun] })
    expect(group(stages, 'review_slow')).toBeNull()
    const hit = group(stages, 'review_running')
    expect(hit?.group.label).toBe('1 PR: the AI review is running')
    expect(hit?.group.items[0].since).toBe('2026-10-26T11:59:00Z')
    // A request left unanswered for over two hours is stuck.
    const old = run({ reviews: [review({ status: 'queued', created_at: '2026-10-20T00:00:00Z', queued_at: '2026-10-26T09:00:00Z' })] })
    expect(group(old, 'review_slow')?.group.label).toBe('1 PR: review not finished after 2 hours')
  })

  it('green and approved but not queued is stuck, with Queue to merge', () => {
    expect(group(run(), 'not_queued')?.group.actions).toContain('queue_merge')
  })

  it('reports: not triaged after an hour, and triaged with no fix', () => {
    const reports = [
      { id: 'r9', project_id: P, status: 'new', title: 'Crash', summary: null, description: null, created_at: '2026-10-26T09:00:00Z', processing_error: null },
      { id: 'r8', project_id: P, status: 'classified', title: null, summary: 'Button clipped', description: null, created_at: '2026-10-26T11:00:00Z', processing_error: null },
      { id: 'r1', project_id: P, status: 'classified', title: 'Has a PR', summary: null, description: null, created_at: '2026-10-20T00:00:00Z', processing_error: null },
    ]
    const stages = run({ reports })
    expect(group(stages, 'triage_slow')?.group.items.map((i) => i.id)).toEqual(['r9'])
    expect(group(stages, 'no_fix')?.group.items.map((i) => i.id)).toEqual(['r8'])
    // r1 has an open PR: it is not "waiting for a fix".
    expect(group(stages, 'no_fix_old')).toBeNull()
  })

  it('reports read only for a fix title never wait for a fix (live walk 2026-12-01: Pipeline 114 waiting, Bugs 107 open)', () => {
    const open = { id: 'open', project_id: P, status: 'classified', title: 'Open bug', summary: null, description: null, created_at: '2026-10-26T11:00:00Z', processing_error: null }
    // A machine guess or test report behind an old fix attempt, still classified.
    const guess = { ...open, id: 'guess', title: 'Guess' }
    const stages = run({ reports: [open], titleReports: [guess] })
    expect(stages.find((s) => s.id === 'triaged')?.count).toBe(1)
    expect(group(stages, 'no_fix')?.group.items.map((i) => i.id)).toEqual(['open'])
  })

  it('every open status past diagnosis waits for a fix, not only classified (live walk 2026-12-01: 35 vs 105)', () => {
    const r = (id: string, status: string) => ({ id, project_id: P, status, title: id, summary: null, description: null, created_at: '2026-10-26T11:00:00Z', processing_error: null })
    const stages = run({ reports: [r('c', 'classified'), r('t', 'triaged'), r('g', 'grouped'), r('o', 'reopened'), r('s', 'submitted')] })
    expect(group(stages, 'no_fix')?.group.items.map((i) => i.id).sort()).toEqual(['c', 'g', 'o', 't'])
    expect(stages.find((s) => s.id === 'triaged')?.count).toBe(4)
    // A legacy `submitted` row is still being diagnosed: the Reported stage.
    expect(stages.find((s) => s.id === 'reported')?.count).toBe(1)
  })

  it('merged fixes count as deployed only when a deploy was seen after the merge', () => {
    const merged = attempt({ pr_state: 'merged', merged_at: '2026-10-25T00:00:00Z' })
    const none = run({ attempts: [merged] })
    expect(group(none, 'merged_no_deploys')?.group.label).toBe('1 fix: merged, but this app records no deploys')
    const seen = run({ attempts: [merged], deploys: [{ project_id: P, observed_version: '1.2.0', ok: true, observed_at: '2026-10-25T02:00:00Z' }] })
    expect(group(seen, 'deployed')?.stage.id).toBe('deployed')
    const before = run({ attempts: [merged], deploys: [{ project_id: P, observed_version: '1.1.0', ok: true, observed_at: '2026-10-20T00:00:00Z' }] })
    expect(group(before, 'not_deployed')?.group.tone).toBe('stuck')
    // Proven live (fix-live.ts: a deploy containing the merge commit) is Deployed with no deploy row read.
    const proven = run({ attempts: [{ ...merged, live_at: '2026-10-25T00:02:00Z' }] })
    expect(group(proven, 'deployed')?.stage.id).toBe('deployed')
  })

  describe('a merged fix not seen live says why, and where to go next (9f64a77b)', () => {
    const P2 = 'p-other'
    const old = '2026-10-24T00:00:00Z'
    const merged = (over: Partial<ReturnType<typeof attempt>> = {}) => attempt({ pr_state: 'merged', merged_at: old, ...over })
    const deploy = (observed_at: string, over: Record<string, unknown> = {}) => ({ project_id: P, observed_version: null, observed_commit: 'abcdef1234567', source: 'workflow_run', environment: 'production', ok: true, observed_at, ...over })
    const ids = (stages: ReturnType<typeof run>) => stages.flatMap((s) => s.groups.map((g) => g.id))

    it('no deploy recorded: a done group with the setup link, and no "stuck"', () => {
      const g = group(run({ attempts: [merged()] }), 'merged_no_deploys')!
      expect(g.stage.id).toBe('merged')
      expect(g.group.tone).toBe('done')
      expect(g.group.settings).toMatchObject({ label: 'Set up deploys under "What it is built from"', to: `/recipe?project=${P}` })
      expect(g.group.settings?.hint).toContain('"deploy" in its name')
    })

    it('no deploy since the merge: says when the last one ran', () => {
      const g = group(run({ attempts: [merged()], deploys: [deploy('2026-10-20T00:00:00Z')] }), 'not_deployed')!.group
      expect(g.label).toBe('1 fix: merged over a day ago, no deploy seen since')
      expect(g.items[0].queueDetail).toBe('Last deploy seen: 20 Oct (abcdef1). Merged: 24 Oct.')
      expect(g.settings?.to).toBe(`/recipe?project=${P}`)
    })

    it('a later deploy that names its commit is no proof: it is not Deployed, and the link opens the fix', () => {
      const stages = run({ attempts: [merged({ report_id: 'r9' })], deploys: [deploy('2026-10-24T05:00:00Z')] })
      expect(ids(stages)).not.toContain('deployed')
      const g = group(stages, 'not_confirmed_live')!
      expect(g.stage.id).toBe('merged')
      expect(g.group.tone).toBe('stuck')
      expect(g.group.label).toBe('1 fix: merged over a day ago, and no later deploy is confirmed to contain it')
      expect(g.group.settings).toEqual({ label: 'Open the fix', to: `/reports/r9?project=${P}` })
      const two = run({ attempts: [merged({ report_id: 'r9' }), merged({ id: 'a2', report_id: 'r8', project_id: P2, pr_url: 'https://github.com/kensaurus/yen-yen/pull/9' })], deploys: [deploy('2026-10-24T05:00:00Z'), deploy('2026-10-24T05:00:00Z', { project_id: P2 })] })
      expect(group(two, 'not_confirmed_live')?.group.settings).toEqual({ label: 'Open "What went live"', to: '/releases' })
    })

    it('an app with only preview or failed deploys records deploys: it says that none of them counts', () => {
      const stages = run({ attempts: [merged()], deploys: [deploy('2026-10-24T05:00:00Z', { environment: 'preview', observed_commit: null }), deploy('2026-10-24T06:00:00Z', { ok: false, observed_commit: null })] })
      expect(ids(stages)).toEqual(['merged_no_production_deploy'])
      const g = group(stages, 'merged_no_production_deploy')!.group
      expect(g).toMatchObject({ tone: 'done', label: '1 fix: merged, and no production deploy that worked has been seen' })
      expect(g.settings).toMatchObject({ label: 'Set up deploys under "What it is built from"', to: `/recipe?project=${P}` })
    })

    it('a report that is confirmed or closed by hand says it plainly; Fixed, which the merge itself sets, still warns', () => {
      const report = (status: string) => ({ id: 'r9', project_id: P, status, title: 'A bug', summary: null, description: null, created_at: old, processing_error: null })
      const at = (status: string) => run({ attempts: [merged({ report_id: 'r9' })], titleReports: [report(status)], deploys: [deploy('2026-10-24T05:00:00Z')] })
      for (const status of ['verified', 'resolved', 'dismissed']) {
        expect(ids(at(status)), status).toEqual(['closed_not_confirmed_live'])
        expect(group(at(status), 'closed_not_confirmed_live')?.group).toMatchObject({ tone: 'done', label: '1 fix: merged, and no later deploy is confirmed to contain it', settings: { label: 'Open the fix' } })
      }
      for (const status of ['fixed', 'reopened']) expect(ids(at(status)), status).toEqual(['not_confirmed_live'])
    })

    it('each app gets its own reason, never the first one read', () => {
      const stages = run({ attempts: [merged(), merged({ id: 'a2', project_id: P2, pr_url: 'https://github.com/kensaurus/yen-yen/pull/9' })], deploys: [deploy('2026-10-20T00:00:00Z')] })
      expect(group(stages, 'not_deployed')?.group.items.map((i) => i.projectId)).toEqual([P])
      expect(group(stages, 'merged_no_deploys')?.group.items.map((i) => i.projectId)).toEqual([P2])
    })

    it('in the first day it only waits; an app with no live site is done; an unread app claims nothing', () => {
      const today = merged({ merged_at: new Date(NOW.getTime() - 3_600_000).toISOString() })
      expect(group(run({ attempts: [today], deploys: [deploy('2026-10-20T00:00:00Z')] }), 'merged')?.group).toMatchObject({ tone: 'done', label: '1 fix: merged, not seen live yet', settings: null })
      expect(group(run({ attempts: [merged()], noLiveSite: new Set([P]) }), 'merged_no_site')?.group).toMatchObject({ tone: 'done', settings: null })
      expect(ids(run({ attempts: [merged()], deploysUnread: new Set([P]) }))).toEqual(['merged'])
    })
  })

  // Report f5575c9e: "43 agent failed" counted attempts, and dismissed and
  // fixed reports with them; a dismissed report even read "retry".
  it('"agent failed" counts each report once, from its newest attempt, and never a resolved report', () => {
    const failed = (id: string, reportId: string, createdAt: string) =>
      attempt({ id, report_id: reportId, status: 'failed', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: createdAt, completed_at: createdAt })
    const report = (id: string, status: string) => ({ id, project_id: P, status, title: id, summary: null, description: null, created_at: '2026-10-20T00:00:00Z', processing_error: null })
    const stages = run({
      attempts: [
        failed('a1', 'r-open', '2026-10-24T00:00:00Z'),
        failed('a2', 'r-open', '2026-10-25T00:00:00Z'),
        failed('a3', 'r-dismissed', '2026-10-25T00:00:00Z'),
        failed('a4', 'r-fixed', '2026-10-25T00:00:00Z'),
      ],
      reviews: [],
      reports: [report('r-open', 'fixing'), report('r-dismissed', 'dismissed'), report('r-fixed', 'fixed')],
    })
    const g = group(stages, 'agent_failed')?.group
    expect(g?.count).toBe(1)
    expect(g?.items.map((i) => i.id)).toEqual(['a2'])
    expect(g?.label).toBe('1 report: the agent failed, no PR opened')
  })

  it('"agent failed" splits by why, and every part can close the report', () => {
    const failed = (id: string, category: string | null) =>
      attempt({ id, report_id: `r-${id}`, status: 'failed', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: '2026-10-25T00:00:00Z', completed_at: '2026-10-25T00:00:00Z', failure_category: category })
    const stages = run({
      attempts: [failed('a1', 'needs_human'), failed('a2', 'already_fixed'), failed('a3', 'not_actionable'), failed('a4', 'sandbox_error'), failed('a5', null)],
      reviews: [],
      actionFacts: { cloud: new Map(), prior: new Map(), roundHeads: new Map(), rerunRefused: new Set() },
    })
    expect(group(stages, 'agent_failed_person')?.group.label).toBe('1 report: the agent says a person must do it, no PR opened')
    expect(group(stages, 'agent_failed_nothing')?.group.label).toBe('1 report: the agent found nothing to change in the code')
    expect(group(stages, 'agent_said_fixed')?.group.label).toBe('1 report: the agent says the bug is already fixed in the code')
    expect(group(stages, 'agent_said_fixed')?.group.actions).toEqual(['mark_fixed', 'dismiss'])
    expect(group(stages, 'agent_failed')?.group.count).toBe(2)
    for (const id of ['agent_failed_person', 'agent_failed_nothing', 'agent_failed']) {
      const g = group(stages, id)!.group
      expect(g.actions).toEqual(['dismiss'])
      expect(g.items.every((i) => Object.keys(i.blocked).length === 0)).toBe(true)
    }
  })

  // J8b: a fix run that ended without a PR is failed, not stuck work ("1 stuck... all stuck" on Home).
  it('a failed fix run is its own tone, counted as failed and never as stuck; a stalled run is still stuck', () => {
    const failed = attempt({ id: 'a1', report_id: 'r-a1', status: 'failed', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: '2026-10-25T00:00:00Z', completed_at: '2026-10-25T00:00:00Z', failure_category: 'needs_human' })
    const stalled = attempt({ id: 'a2', report_id: 'r-a2', status: 'running', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: '2026-10-20T00:00:00Z', completed_at: null })
    const stages = run({ attempts: [failed, stalled], reviews: [], actionFacts: { cloud: new Map(), prior: new Map(), roundHeads: new Map(), rerunRefused: new Set() } })
    expect(group(stages, 'agent_failed_person')?.group.tone).toBe('failed')
    expect(group(stages, 'agent_slow')?.group.tone).toBe('stuck')
    const pr = stages.find((s) => s.id === 'pr')!
    expect(pr.failed).toBe(1)
    expect(pr.stuck).toBe(1)
  })

  it('an agent verdict stays listed past 7 days while its report is open; an agent error does not', () => {
    const old = (id: string, category: string | null, report_id: string) =>
      attempt({ id, report_id, status: 'failed', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: '2026-10-01T00:00:00Z', completed_at: '2026-10-01T00:00:00Z', failure_category: category })
    const report = (id: string, status: string) => ({ id, project_id: P, status, title: id, summary: null, description: null, created_at: '2026-09-30T00:00:00Z', processing_error: null })
    const stages = run({
      // r-closed is not loaded: the route reads open reports only.
      attempts: [old('a1', 'already_fixed', 'r-open'), old('a2', 'sandbox_error', 'r-open2'), old('a3', 'not_actionable', 'r-closed')],
      reviews: [],
      reports: [report('r-open', 'classified'), report('r-open2', 'classified')],
      actionFacts: { cloud: new Map(), prior: new Map(), roundHeads: new Map(), rerunRefused: new Set() },
    })
    expect(group(stages, 'agent_said_fixed')?.group.items.map((i) => i.id)).toEqual(['a1'])
    expect(group(stages, 'agent_failed')).toBeNull()
    expect(group(stages, 'agent_failed_nothing')).toBeNull()
  })

  it('blocked: without the read facts nothing is blocked; with them, known refusals are named', () => {
    const red = new Map([['h1', [job({ conclusion: 'failure' })]]])
    expect(group(run({ ciJobs: red }), 'ci_red')?.group.items[0].blocked).toEqual({})
    const facts = {
      cloud: new Map([[P, { ready: false, enabled: false, why: 'Review changes are off for this team' }]]),
      prior: new Map(),
      roundHeads: new Map([['f1', ['old-1', 'old-2']]]),
      rerunRefused: new Set([P]),
    }
    const item = group(run({ ciJobs: red, reviews: [review({ head_sha: 'h1' })], actionFacts: facts }), 'ci_red')!.group.items[0]
    expect(item.blocked.ci_repair).toBe(
      'Review changes are off for this team, and the apps on your own computer cannot take it: Both rounds of review changes were used on this pull request; a person decides what happens next.',
    )
    expect(item.blocked.rerun_ci).toMatch(/give it Actions: Read and write/)
    expect(item.blocked.update_branch).toBeUndefined()
    expect(item.blocked.close).toBeUndefined()
    // Cloud follow-ups ready: the cloud trigger's own reason.
    const cloudFacts = { ...facts, cloud: new Map([[P, { ready: true, enabled: true, why: null }]]), rerunRefused: new Set<string>() }
    const prior = new Map([['f1', [{ head_sha_before: 'h1', status: 'completed', cursor_agent_id: 'bc-1' }]]])
    const again = group(run({ ciJobs: red, reviews: [review({ head_sha: 'h1' })], actionFacts: { ...cloudFacts, prior } }), 'ci_red')!.group.items[0]
    expect(again.blocked.ci_repair).toBe('Not queued. This commit already had review changes.')
    expect(again.blocked.rerun_ci).toBeUndefined()
  })

  it('stage totals: count and stuck add up over groups', () => {
    const stages = run({
      attempts: [attempt(), attempt({ id: 'f2', commit_sha: 'h2', pr_number: 13, pr_url: 'https://github.com/Kensaurus/Glot.it/pull/13' })],
      reviews: [review(), review({ fix_attempt_id: 'f2', verdict: 'hold' })],
      queue: [queue()],
    })
    const review_ = stages.find((s) => s.id === 'review')!
    expect(review_.count).toBe(1)
    expect(review_.stuck).toBe(1)
    const train = stages.find((s) => s.id === 'train')!
    expect(train.count).toBe(1)
    expect(train.stuck).toBe(0)
  })
})

describe('helpers', () => {
  it('queueDetailKind reads the worker sentences', () => {
    expect(queueDetailKind('Its release train failed CI; it goes in a later one while Mushi Mushi finds the cause.')).toBe('train_failed')
    expect(queueDetailKind('Approved; waits for the next release train.')).toBe('next_train')
    expect(queueDetailKind(null)).toBe('next_train')
    expect(queueDetailKind('CI failed: Quality Gate, Build & Typecheck.')).toBe('ci_failed')
    expect(queueDetailKind('Something new')).toBe('other')
  })

  it('failedChecksFromDetail keeps a check name with commas whole (report 7426815e)', () => {
    // Quoted lists (checkNameList, since 2026-10-27).
    expect(failedChecksFromDetail('Members failed CI: "Lint, typecheck, build, doctor", "pgTAP RLS suite".')).toEqual(['Lint, typecheck, build, doctor', 'pgTAP RLS suite'])
    expect(failedChecksFromDetail('CI failed: "Checks (security, conventions, coverage)". A CI-repair agent may fix it (review changes); the queue looks again after each push.')).toEqual([
      'Checks (security, conventions, coverage)',
    ])
    expect(failedChecksFromDetail('CI fails on its own commit ("Lint, typecheck, build, doctor"). With review follow-ups on, a CI-repair agent fixes it.')).toEqual(['Lint, typecheck, build, doctor'])
    // Older rows, written bare.
    expect(failedChecksFromDetail('CI failed: gate, Checks (security, conventions, coverage).')).toEqual(['gate', 'Checks (security, conventions, coverage)'])
    expect(failedChecksFromDetail('Members failed CI: pgTAP RLS suite, Lint, typecheck, build, doctor.')).toEqual(['pgTAP RLS suite', 'Lint, typecheck, build, doctor'])
    expect(failedChecksFromDetail('CI failed: Build & Test.')).toEqual(['Build & Test'])
    expect(failedChecksFromDetail('Merged 3 fixes.')).toEqual([])
  })

  it('checkNameList writes what failedChecksFromDetail reads back', () => {
    const names = ['Lint, typecheck, build, doctor', 'Checks (security, conventions, coverage)', 'say "hi"']
    expect(failedChecksFromDetail(`Members failed CI: ${checkNameList(names)}.`)).toEqual(['Lint, typecheck, build, doctor', 'Checks (security, conventions, coverage)', "say 'hi'"])
  })

  it('summarizeTrains tallies failures per repo, newest first', () => {
    const t = (id: string, state: string, at: string, detail: string | null = null) => ({ id, project_id: P, repo: 'k/a', pr_number: 1, state, members: [{}, {}], attempt: 1, detail, created_at: at, merged_at: null })
    const [s] = summarizeTrains([
      t('1', 'failed', '2026-10-25T00:00:00Z', 'CI failed: Build & Test.'),
      t('2', 'failed', '2026-10-25T06:00:00Z', 'CI failed: Build & Test, Lint.'),
      t('3', 'merged', '2026-10-25T12:00:00Z'),
      t('4', 'testing', '2026-10-26T00:00:00Z'),
    ])
    expect(s).toMatchObject({ repo: 'k/a', merged: 1, failed: 2, active: 1 })
    expect(s.topFailures[0]).toEqual({ check: 'Build & Test', count: 2 })
    expect(s.trains.map((x) => x.id)).toEqual(['4', '3', '2', '1'])
    expect(s.trains[0].members).toBe(2)
  })
})

describe('who opens fixes', () => {
  const ORG = 'org-1'
  const projects = [
    { id: P, name: 'lets-talk', organization_id: ORG, owner_id: 'u-owner' },
    { id: 'p2', name: 'glot.it', organization_id: ORG, owner_id: 'u-owner' },
    { id: 'p3', name: 'quiet', organization_id: null, owner_id: 'u-x' },
  ]
  const base = {
    now: NOW,
    projects,
    orgOwners: new Map([[ORG, new Set(['u-owner'])]]),
    autofixOn: new Set([P, 'p2']),
    cursorKeys: [{ project_id: null, organization_id: null, owner_user_id: 'u-owner', status: 'disabled', spend_down_enabled: false, exhausted_until: null }],
    jobs: [] as Array<{ project_id: string; created_at: string }>,
    attempts: [
      { project_id: P, agent: 'mcp', status: 'running', created_at: '2026-10-26T09:00:00Z' },
      { project_id: P, agent: 'cursor_cloud', status: 'completed', created_at: '2026-10-24T01:00:00Z' },
    ],
  }

  it('auto-fix on with only a disabled universal key: no agent key, 0 dispatches, local lane still runs', () => {
    const [lets, glot, quiet] = buildDispatchers(base)
    // A local run started a fix in the last 2 days: fixes are being opened, so no
    // problem, as the openers line and the pace row say (live walk 2026-12-01).
    expect(lets).toMatchObject({
      opener: 'both',
      server: { agentKeys: 0, offKeys: 1, dispatches48h: 0, lastAt: '2026-10-24T01:00:00Z' },
      local: { runs24h: 1, running: 1, lastAt: '2026-10-26T09:00:00Z' },
      problem: null,
    })
    expect(glot.opener).toBe('nobody')
    expect(glot.problem).toBe('Automatic fixes are stopped. A key without a name is turned off.')
    expect(glot.server.offKeyList).toEqual([{ label: null, issue: 'turned_off' }])
    // Auto-fix off and a key that does not serve it: no problem to report.
    expect(quiet).toMatchObject({ autofixOn: false, opener: 'nobody', problem: null, server: { agentKeys: 0, offKeys: 0 } })
  })

  it('an active spend-down key that dispatched recently is healthy; one that did not is flagged', () => {
    const live = { ...base, cursorKeys: [{ ...base.cursorKeys[0], status: 'active', spend_down_enabled: true }] }
    expect(buildDispatchers({ ...live, jobs: [{ project_id: P, created_at: '2026-10-26T10:00:00Z' }] })[0]).toMatchObject({ problem: null, server: { agentKeys: 1, dispatches24h: 1 } })
    // Live walk 2026-12-01: a key, no server dispatch, one local run. Home said "auto-fix
    // starts no fixes" while Pipeline said "1 of 1 apps started a fix in 24 h".
    expect(buildDispatchers(live)[0].problem).toBeNull()
    expect(buildDispatchers(live)[1].problem).toBe('Auto-fix has a Cursor key but started no fix in the last 2 days')
    expect(buildDispatchers({ ...live, attempts: [] })[0].problem).toBe('Auto-fix has a Cursor key but started no fix in the last 2 days')
    // A key Cursor refused for usage is not usable until it is back.
    const tired = { ...live, cursorKeys: [{ ...live.cursorKeys[0], exhausted_until: '2026-10-26T18:00:00Z' }] }
    expect(buildDispatchers(tired)[0].server.agentKeys).toBe(0)
  })

  it('becomes a red group first in the Fix PR stage, linking the spend-down switch', () => {
    const quietBase = { ...base, attempts: base.attempts.map((a) => ({ ...a, created_at: '2026-10-20T00:00:00Z' })) }
    const group = dispatcherGroup(buildDispatchers(quietBase), NOW)!
    expect(group).toMatchObject({ id: 'autofix_no_agent', tone: 'stuck', count: 2, settings: { to: '/credits#cursor-fix-bugs' } })
    expect(group.label).toBe('2 apps: auto-fix is on but has no Cursor key to start fixes; no fix started in the last 2 days')
    const started = (n: number) => dispatcherGroup([{ ...buildDispatchers(quietBase)[0], server: { ...buildDispatchers(quietBase)[0].server, dispatches48h: n } }], NOW)!.label
    expect(started(1)).toBe('1 app: auto-fix is on but has no Cursor key to start fixes; 1 fix started in the last 2 days')
    expect(started(3)).toMatch(/; 3 fixes started in the last 2 days$/)
    expect(dispatcherGroup(buildDispatchers(base), NOW)!.items.map((i) => i.id)).toEqual(['p2'])
    expect(group.items.find((i) => i.id === P)?.queueDetail).toBe('The apps on your own computer opened 0 in 24h (1 running).')
    expect(group.items.find((i) => i.id === 'p2')).toMatchObject({
      lastError: 'Automatic fixes are stopped. A key without a name is turned off.',
      repairs: ['A key without a name: turn it back on, or add a new Cursor key.'],
    })
    const stages = withDispatcherGroup(run(), group)
    const pr = stages.find((s) => s.id === 'pr')!
    expect(pr.groups[0].id).toBe('autofix_no_agent')
    expect(pr.stuck).toBe(2)
    expect(dispatcherGroup([], NOW)).toBeNull()
  })
})

describe('intake rejects', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    project_id: P,
    day: '2026-10-26',
    stage: 'submission',
    reason: 'fingerprintHash:invalid_string',
    sdk_package: '@mushi-mushi/react-native',
    count: 3,
    last_at: '2026-10-26T09:00:00Z',
    ...over,
  })

  it('nothing ever counted is "not recorded" (null), never 0', () => {
    expect(summarizeIntake([], [P], null, NOW)).toBeNull()
  })

  it('sums the last 7 days per app by reason; an app with no rows reads 0 since counting began', () => {
    const rows = [
      row(),
      row({ day: '2026-10-25', count: 1, stage: 'body' }),
      row({ reason: 'category:invalid_enum_value', count: 2, sdk_package: '@mushi-mushi/web' }),
      row({ day: '2026-10-10', count: 50 }),
    ]
    const s = summarizeIntake(rows, [P, 'p2'], '2026-10-25', NOW)!
    expect(s.since).toBe('2026-10-25')
    expect(s.apps[0]).toEqual({
      projectId: P,
      rejected: 6,
      byReason: [
        { reason: 'fingerprintHash:invalid_string', count: 4 },
        { reason: 'category:invalid_enum_value', count: 2 },
      ],
      sdkPackages: ['@mushi-mushi/react-native', '@mushi-mushi/web'],
      lastAt: '2026-10-26T09:00:00Z',
    })
    expect(s.apps[1]).toMatchObject({ projectId: 'p2', rejected: 0, byReason: [], lastAt: null })
    // Counting older than a week: the window is the last 7 days.
    expect(summarizeIntake(rows, [P], '2026-09-01', NOW)!.since).toBe('2026-10-20')
  })

  it('leaves out requests without an SDK name: a developer trying the API lost no report', () => {
    const tried = row({ reason: 'description:too_small', count: 9, sdk_package: '', last_at: '2026-10-26T11:00:00Z' })
    const only = summarizeIntake([tried], [P], '2026-10-26', NOW)!
    expect(only.apps[0]).toEqual({ projectId: P, rejected: 0, byReason: [], sdkPackages: [], lastAt: null })
    expect(intakeGroup(only, new Map())).toBeNull()
    const g = intakeGroup(summarizeIntake([row(), tried], [P], '2026-10-26', NOW), new Map([[P, 'yen-yen']]))!
    expect(g.label).toBe('The server refused 3 reports in 7 days')
    expect(g.items[0]).toMatchObject({ lastError: 'fingerprintHash:invalid_string ×3', lastEventAt: '2026-10-26T09:00:00Z' })
  })

  it('becomes a red group first in the Reported stage, linking SDK health', () => {
    const s = summarizeIntake([row()], [P, 'p2'], '2026-10-26', NOW)
    const g = intakeGroup(s, new Map([[P, 'yen-yen']]))!
    expect(g).toMatchObject({ id: 'intake_rejected', stage: 'reported', tone: 'stuck', count: 3, settings: { to: '/connect#connect-sdk-health' } })
    expect(g.label).toBe('The server refused 3 reports in 7 days')
    expect(g.items).toHaveLength(1)
    expect(g.items[0]).toMatchObject({ title: 'yen-yen: 3 reports rejected', lastError: 'fingerprintHash:invalid_string ×3', queueDetail: 'Sent by @mushi-mushi/react-native.' })
    const reported = withDispatcherGroup(run(), g).find((x) => x.id === 'reported')!
    expect(reported).toMatchObject({ count: 3, stuck: 3 })
    expect(intakeGroup(summarizeIntake([], [P], '2026-10-26', NOW), new Map())).toBeNull()
  })
})

describe('the merge queue detail texts of 2026-10-26', () => {
  it('reads own-CI-red, base-red, conflict-needs-you and draft details', () => {
    expect(queueDetailKind('CI fails on its own commit (Build & Test, Lint). With review follow-ups on, a CI-repair agent fixes it.')).toBe('own_ci_red')
    expect(queueDetailKind('main is red too (gate); it rides a release train once main passes.')).toBe('base_red')
    expect(queueDetailKind('Merge conflict needs you: the agent could not resolve it.')).toBe('conflict_person')
    expect(queueDetailKind('The conflict agent did not push within 90 minutes. Resolve it on GitHub.')).toBe('conflict_person')
    expect(queueDetailKind('Merge conflict: a Cursor agent is merging the base branch into the PR.')).toBe('other')
    expect(queueDetailKind('Merge conflict. Review changes are off, so no agent may push to the branch.')).toBe('followups_off')
    expect(queueDetailKind('A draft runs no CI. Mushi Mushi marks one draft ready per tick.')).toBe('draft')
    expect(failedChecksFromDetail('CI fails on its own commit (Build & Test, Lint). With review follow-ups on…')).toEqual(['Build & Test', 'Lint'])
    expect(failedChecksFromDetail('Members failed CI: gate, check.')).toEqual(['gate', 'check'])
  })

  it('an old stored draft text and a new draft text give the same kind', () => {
    const oldText = 'A draft runs no CI. Mushi Mushi marks one draft ready per tick; it rides a release train once its CI is green.'
    const newText = 'Still a draft. Mushi Mushi marks one draft ready per round; it rides a release train once its CI is green.'
    expect(queueDetailKind(oldText)).toBe(queueDetailKind(newText))
    expect(queueDetailKind(newText)).toBe('draft')
  })

  it('a PR waiting on a red base branch is its own group, not "their own CI is red"', () => {
    const red = new Map([['h1', [job({ conclusion: 'failure' })]]])
    const stages = run({ queue: [queue({ detail: 'main is red too (gate); it rides a release train once main passes.' })], ciJobs: red })
    expect(group(stages, 'base_red')?.group.label).toBe('1 PR: waiting for the base branch to pass CI')
    expect(group(stages, 'ci_red_queued')).toBeNull()
  })

  it('a held conflict no agent will take says a person resolves it on GitHub', () => {
    const q = queue({ state: 'blocked', detail: 'Merge conflict needs you: the agent pushed nothing.' })
    expect(group(run({ queue: [q] }), 'held_conflict_person')?.group.label).toBe('1 PR: held: merge conflict, needs a person: resolve on GitHub')
  })

  it('fix-first groups offer Send to follow-up, and the follow-ups link explains the key and the local lanes', () => {
    const g = group(run({ reviews: [review({ verdict: 'fix_first' })] }), 'fix_first')!.group
    expect(g.actions[0]).toBe('followup')
    expect(g.settings?.hint).toContain('the workers on your computer take review changes')
  })
})

describe('age buckets for the console age bar (2026-11-18)', () => {
  const DAY = 86_400_000
  const at = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString()

  it('buckets time in stage as 0–3 d, 3–7 d, 7–30 d, 30 d+, with half-open edges', () => {
    expect(ageBuckets([at(0), at(2.9), at(3), at(6.9), at(7), at(29.9), at(30), at(400)], NOW)).toEqual([2, 2, 2, 2])
    expect(ageBuckets([], NOW)).toEqual([0, 0, 0, 0])
  })

  it('counts an unreadable time as an item, so the bar still adds up', () => {
    expect(ageBuckets(['not a date', at(10)], NOW)).toEqual([1, 0, 1, 0])
  })

  it('counts every item of a group, not only the listed ones', () => {
    const reports = Array.from({ length: 150 }, (_, i) => ({
      id: `r${i}`,
      project_id: P,
      status: 'classified',
      title: `Bug ${i}`,
      summary: null,
      description: null,
      created_at: at(i < 50 ? 1 : i < 100 ? 10 : 60),
      processing_error: null,
    }))
    const stages = run({ reports, attempts: [], reviews: [] })
    const groups = stages.flatMap((s) => s.groups).filter((g) => g.stage === 'triaged')
    expect(groups.length).toBeGreaterThan(0)
    const total = groups.reduce((n, g) => n + g.count, 0)
    expect(total).toBe(150)
    for (const g of groups) {
      expect(g.ages, g.id).toBeDefined()
      expect(g.ages!.reduce((a, b) => a + b, 0), g.id).toBe(g.count)
      expect(g.items.length).toBeLessThanOrEqual(MAX_ITEMS_PER_GROUP)
    }
    const sum = groups.reduce<number[]>((acc, g) => acc.map((n, i) => n + g.ages![i]!), [0, 0, 0, 0])
    expect(sum[3]).toBeGreaterThan(0)
    expect(sum[0] + sum[1] + sum[2] + sum[3]).toBe(150)
  })

  it('the triaged backlog ("Waiting for a fix") buckets all of its reports by the created_at the stage card reads', () => {
    // Preview of #1166: the stage card said "765 waiting over 3 days, oldest 58 d" while the bar was empty.
    const report = (id: string, days: number) => ({ id, project_id: P, status: 'classified', title: id, summary: null, description: null, created_at: at(days), processing_error: null })
    const reports = [
      ...Array.from({ length: 20 }, (_, i) => report(`fresh${i}`, 1)), // under 3 days: moving, not the backlog
      ...Array.from({ length: 30 }, (_, i) => report(`wk${i}`, 5)),
      ...Array.from({ length: 70 }, (_, i) => report(`mo${i}`, 20)),
      ...Array.from({ length: 65 }, (_, i) => report(`old${i}`, 58 - i * 0.1)),
    ]
    const stages = run({ reports, attempts: [], reviews: [] })
    const triaged = stages.find((s) => s.id === 'triaged')!
    const backlog = group(stages, 'no_fix_old')!.group
    expect(backlog.tone).toBe('stuck')
    expect(backlog.count).toBe(165)
    expect(triaged.stuck).toBe(165)
    // The same timestamp as "oldest 58 d" and "over 3 days": created_at, bucketed before the list is cut.
    expect(backlog.oldestAt).toBe(at(58))
    expect(triaged.oldestAt).toBe(at(58))
    expect(backlog.items.length).toBe(MAX_ITEMS_PER_GROUP)
    expect(backlog.ages).toEqual([0, 30, 70, 65])
    expect(backlog.ages!.reduce((a, b) => a + b, 0)).toBe(triaged.stuck)
    // The fresh ones stay in their own moving group, out of the stuck count.
    const fresh = group(stages, 'no_fix')!.group
    expect(fresh.tone).toBe('moving')
    expect(fresh.ages).toEqual([20, 0, 0, 0])
  })

  it('the local worker group buckets against the read time it is given', () => {
    const claims = [
      { id: 'c1', project_id: P, report_id: 'r1', lane_id: 'l1', outcome: 'infra', detail: null, claimed_at: at(1), finished_at: at(1) },
      { id: 'c2', project_id: P, report_id: 'r2', lane_id: 'l1', outcome: 'infra', detail: null, claimed_at: at(8), finished_at: at(8) },
    ]
    const g = localInfraGroup(claims as never, new Map(), new Map(), NOW)!
    expect(g.ages).toEqual([1, 0, 1, 0])
  })
})

// Live walk 2026-12-01: "Stuck 506" was almost all one group, "diagnosed over 3 days ago, no fix
// started", with no button, while 180 of those reports had had three fix PRs each.
describe('waiting reports by cause', () => {
  const rep = (id: string, status = 'triaged') => ({ id, project_id: P, status, title: id, summary: null, description: null, created_at: '2026-09-20T00:00:00Z', processing_error: null })
  const newest = (over: Partial<ReportHistory['newest']> = {}): ReportHistory['newest'] => ({
    id: 'a',
    status: 'completed',
    pr_url: 'https://github.com/acme/app/pull/9',
    pr_state: 'closed',
    merged_at: null,
    failure_category: null,
    error: null,
    created_at: '2026-10-01T00:00:00Z',
    completed_at: '2026-10-01T01:00:00Z',
    ...over,
  })

  it('splits the backlog by why, ages each from its last fix run, and offers Expire', () => {
    const history = new Map<string, ReportHistory>([
      ['parked', { prs: 3, newest: newest() }],
      ['closed', { prs: 1, newest: newest() }],
      ['hook', { prs: 0, newest: newest({ status: 'failed', pr_url: null, pr_state: null, error: 'mushi work: git commit failed: hook steps failed: readme-counts, lint. 2 counts drifted' }) }],
      ['usage', { prs: 0, newest: newest({ status: 'failed', pr_url: null, pr_state: null, error: "ActionRequiredError: Increase limits for faster responses You're out of usage." }) }],
    ])
    const stages = run({ reports: ['parked', 'closed', 'hook', 'usage', 'never'].map((id) => rep(id)), history, attempts: [], reviews: [] })
    const parked = group(stages, 'parked_after_tries')!.group
    // The per-report budget is 2 fixes since review r3 P1-2; a report parked under the old cap of 3 had more.
    expect(parked.label).toBe('1 report: Mushi Mushi tried 2 or more fixes, closed each one and stopped')
    expect(parked.actions).toEqual(['expire', 'dismiss'])
    expect(parked.oldestAt).toBe('2026-10-01T01:00:00Z')
    expect(parked.items[0]).toMatchObject({ prUrl: 'https://github.com/acme/app/pull/9', prNumber: 9, repo: 'acme/app' })
    expect(group(stages, 'pr_closed_no_retry')?.group.count).toBe(1)
    const hook = group(stages, 'stopped_repo_check')!.group
    expect(hook.items[0]!.failingChecks).toEqual(['readme-counts', 'lint'])
    expect(group(stages, 'stopped_agent_usage')?.group.count).toBe(1)
    expect(group(stages, 'no_fix_old')?.group.items.map((i) => i.id)).toEqual(['never'])
    // Every waiting report is counted once.
    expect(stages.find((s) => s.id === 'triaged')!.stuck).toBe(5)
  })

  it('an idea is listed for a yes or no, never as a fix that is late, and has no Expire', () => {
    const history = new Map<string, ReportHistory>([['tried', { prs: 3, newest: newest() }]])
    const stages = run({ reports: [{ ...rep('new'), user_category: 'feature' }, { ...rep('tried'), user_intent: 'Feature request' }], history, attempts: [], reviews: [] })
    const ideas = group(stages, 'idea_undecided')!.group
    expect(ideas.items.map((i) => i.id).sort()).toEqual(['new', 'tried'])
    expect(ideas.actions).toEqual(['dismiss'])
    expect(group(stages, 'no_fix_old')).toBeNull()
    expect(group(stages, 'parked_after_tries')).toBeNull()
  })

  it('an agent answer older than the verdict window joins the same group as a recent one', () => {
    const history = new Map<string, ReportHistory>([['old', { prs: 0, newest: newest({ status: 'failed', pr_url: null, pr_state: null, failure_category: 'already_fixed' }) }]])
    const stages = run({ reports: [rep('old', 'classified')], history, attempts: [], reviews: [] })
    const g = group(stages, 'agent_said_fixed')!.group
    expect(g.items.map((i) => i.reportId)).toEqual(['old'])
    expect(g.actions).toEqual(['mark_fixed', 'dismiss'])
    expect(group(stages, 'no_fix_old')).toBeNull()
  })

  // One group had two tones: the group took the tone of whichever list was read first, so the same
  // bug counted as stuck in one app and as failed in another (console walk 2027-01-01).
  it('an agent answer is failed, never stuck, whichever list it comes from, and every stage adds up', () => {
    const answer = { status: 'failed', pr_url: null, pr_state: null, failure_category: 'needs_human' }
    const recent = attempt({ ...answer, id: 'a1', report_id: 'recent', pr_number: null, commit_sha: null, created_at: '2026-10-25T00:00:00Z', completed_at: '2026-10-25T00:00:00Z' })
    const history = new Map<string, ReportHistory>([
      ['old', { prs: 0, newest: newest(answer) }],
      ['recent', { prs: 0, newest: newest(answer) }],
      ['closed', { prs: 1, newest: newest() }],
    ])
    const waiting = run({ reports: [rep('old'), rep('closed')], history, attempts: [], reviews: [] })
    const both = run({ reports: [rep('old'), rep('recent'), rep('closed')], history, attempts: [recent], reviews: [] })
    expect(group(waiting, 'agent_failed_person')!.group).toMatchObject({ tone: 'failed', count: 1 })
    expect(group(both, 'agent_failed_person')!.group).toMatchObject({ tone: 'failed', count: 2 })
    for (const s of [...waiting, ...both]) {
      const sum = (tone?: string) => s.groups.filter((g) => !tone || g.tone === tone).reduce((n, g) => n + g.count, 0)
      expect([s.count, s.stuck, s.failed]).toEqual([sum(), sum('stuck'), sum('failed')])
    }
    expect(both.find((s) => s.id === 'pr')).toMatchObject({ count: 2, stuck: 0, failed: 2 })
  })

  it('a report already in an "agent could not fix" group is not counted again as waiting (glot.it: 15 twice)', () => {
    const failed = attempt({ id: 'a1', report_id: 'r1', status: 'failed', pr_url: null, pr_number: null, pr_state: null, commit_sha: null, created_at: '2026-10-25T00:00:00Z', completed_at: '2026-10-25T00:00:00Z', failure_category: 'needs_human' })
    const stages = run({ reports: [rep('r1', 'classified')], attempts: [failed], reviews: [] })
    expect(group(stages, 'agent_failed_person')?.group.count).toBe(1)
    expect(group(stages, 'no_fix_old')).toBeNull()
    // Counted once: as a failed fix run (J8b), not stuck, and not again as waiting.
    expect(stages.reduce((n, s) => n + s.stuck + (s.failed ?? 0), 0)).toBe(1)
    expect(stages.reduce((n, s) => n + s.stuck, 0)).toBe(0)
  })

  it('open revert PRs Mushi opened are their own stuck group, one item per PR, with Close them', () => {
    const rv = (id: string, url: string, created: string) => ({ id, project_id: P, fix_attempt_id: `f-${id}`, revert_pr_url: url, created_at: created, report_id: `r-${id}`, fix_title: 'Streak banner shows too much', fix_pr_number: 7 })
    const stages = run({ attempts: [], reviews: [], reverts: [rv('a', 'https://github.com/acme/app/pull/910', '2026-11-07T00:00:00Z'), rv('b', 'https://github.com/acme/app/pull/918', '2026-11-08T00:00:00Z')] })
    const g = group(stages, 'revert_open')!
    expect(g.stage.id).toBe('merged')
    expect(g.group.label).toBe('2 PRs: Mushi Mushi opened a revert and nobody acted')
    expect(g.group.actions).toEqual(['close_revert'])
    expect(g.group.oldestAt).toBe('2026-11-07T00:00:00Z')
    expect(g.group.items[0]).toMatchObject({ id: 'a', title: 'Revert: Streak banner shows too much', prNumber: 910, repo: 'acme/app', reportId: 'r-a' })
  })

  it('a revert Mushi held for a person is a stuck group with the reason on each row and Keep the fix', () => {
    const held = { id: 'h1', project_id: P, fix_attempt_id: 'f-h1', created_at: '2026-12-05T02:00:00Z', detail: 'CI failed (deps-alerts). Not reverted: this is a security fix. It raises a dependency’s version floor (next 16.4.1 → 16.4.5).', report_id: 'r-h1', fix_title: 'Raise the framework floor', fix_pr_number: 666, fix_pr_url: 'https://github.com/acme/app/pull/666' }
    const stages = run({ attempts: [], reviews: [], heldReverts: [held] })
    const g = group(stages, 'revert_held')!
    expect(g.stage.id).toBe('merged')
    expect(g.group.tone).toBe('stuck')
    expect(g.group.label).toBe('1 PR: Mushi Mushi held a revert: a person decides')
    expect(g.group.actions).toEqual(['keep_fix'])
    expect(g.group.items[0]).toMatchObject({ id: 'h1', title: 'Raise the framework floor', prNumber: 666, repo: 'acme/app', reportId: 'r-h1', lastError: expect.stringMatching(/security fix/) })
    // Listed and stuck, not counted: the stage says which of its stuck it does not count (lead's walk 2026-12-10).
    expect(g.stage).toMatchObject({ count: 0, stuck: 1, stuckApart: 1 })
  })

  it("a report an end user wrote cannot be set aside from here, and its row says why", () => {
    const old = { id: 'r1', project_id: P, status: 'triaged', title: 'Broken', summary: null, description: null, created_at: '2026-01-01T00:00:00Z', processing_error: null }
    const stages = run({ reports: [{ ...old, reporter_kind: 'end_user' }, { ...old, id: 'r2', reporter_kind: 'machine' }], attempts: [], reviews: [] })
    const g = group(stages, 'no_fix_old')!.group
    expect(g.actions).toContain('expire')
    expect(Object.fromEntries(g.items.map((i) => [i.id, i.blocked]))).toEqual({ r1: { expire: 'A person wrote this: answer it, or close it with a reason.' }, r2: {} })
  })

  it('reports set aside by an expiry are listed as done with Undo, never as stuck', () => {
    const stages = run({ attempts: [], reviews: [], expired: [{ id: 'x1', project_id: P, title: 'Old bug', summary: null, expired: { at: '2026-10-26T01:00:00Z', from_status: 'triaged', cause: 'parked', by: 'auto' } }] })
    const g = group(stages, 'expired')!.group
    expect(g.tone).toBe('done')
    expect(g.actions).toEqual(['unexpire'])
    expect(g.items[0]!.lastError).toBe('Set aside on its own.')
    expect(stages.reduce((n, s) => n + s.stuck, 0)).toBe(0)
    expect(stages.find((s) => s.id === 'triaged')!.count).toBe(0)
  })
})

describe('a fix that shipped inside a batch PR counts as merged (F23, ADR 0119)', () => {
  it('counts the attempt by shipped_at, though its own PR closed and merged_at is null', () => {
    const shipped = attempt({ id: 'f-batch', pr_state: 'closed', merged_at: null, shipped_at: '2026-10-25T10:00:00Z' })
    const own = attempt({ id: 'f-own', report_id: 'r2', pr_state: 'merged', merged_at: '2026-10-25T09:00:00Z', shipped_at: '2026-10-25T09:00:00Z' })
    const stages = run({ attempts: [shipped, own], reviews: [] })
    expect(stages.find((s) => s.id === 'merged')!.count).toBe(2)
  })

  it('merged upkeep is no fix, and nobody has to do anything about it', () => {
    const stages = run({ attempts: [attempt({ agent: 'upkeep', pr_state: 'merged', merged_at: '2026-10-25T09:00:00Z', shipped_at: '2026-10-25T09:00:00Z' })], reviews: [] })
    expect(stages.reduce((n, s) => n + s.count, 0)).toBe(0)
  })

  it('a held revert does not change how many fixes merged: Keep the fix leaves the count alone', () => {
    const shipped = attempt({ id: 'f-batch', pr_state: 'closed', merged_at: null, shipped_at: '2026-10-25T10:00:00Z' })
    const held = { id: 'h1', project_id: P, fix_attempt_id: 'f-batch', created_at: '2026-10-25T12:00:00Z', detail: 'Not reverted.', report_id: 'r1', fix_title: 'Fix the badge', fix_pr_number: 12, fix_pr_url: 'https://github.com/Kensaurus/Glot.it/pull/12' }
    const before = run({ attempts: [shipped], reviews: [], heldReverts: [held] })
    const after = run({ attempts: [shipped], reviews: [] })
    const merged = (stages: ReturnType<typeof run>) => stages.find((s) => s.id === 'merged')!
    // The stage tile and the pace line both read this count: the held revert is listed and stuck, not a second merge.
    expect(merged(before).count).toBe(1)
    expect(merged(before).stuck).toBe(1)
    expect(merged(before).groups.map((g) => g.id)).toContain('revert_held')
    expect(merged(after).count).toBe(1)
  })
})
