/**
 * FILE: agent-status-poll.test.ts
 * PURPOSE: The cloud-agent poller: candidate selection window (2 min … 24 h,
 *          open, 20 per tick, including attempts holding a PR the agent
 *          opened while still working), working / completed / failed
 *          transitions through the REAL applyCloudAgentOutcome, branch
 *          learning while still working, the 24 h give-up, and vendor
 *          errors leaving the row for the next tick.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFakeDb, findQueries, hasFilter, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  logWarn: vi.fn(),
  logError: vi.fn(),
  notifyTeamFixEvent: vi.fn(async () => undefined),
  dispatchPluginEventDetached: vi.fn(async () => undefined),
  resolveProjectGithubToken: vi.fn(async (): Promise<string | null> => null),
  fetchPullRequestFiles: vi.fn(async (): Promise<unknown> => null),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: mocks.logWarn, error: mocks.logError, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_n: string, h: unknown) => h }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({ resolveLlmKey: async () => null }))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  parseGithubRepoUrl: () => null,
  // Default no token: the PR content check reports "not checked" and the PR
  // is trusted. Tests that judge a PR give it a token and files.
  installationIdForRepo: async () => null,
  resolveProjectGithubToken: (...args: unknown[]) => mocks.resolveProjectGithubToken(...(args as [])),
  prNumberFromUrl: (url: string) => Number(url.split('/pull/')[1]?.split('/')[0]) || null,
  fetchPullRequestFiles: (...args: unknown[]) => mocks.fetchPullRequestFiles(...(args as [])),
}))
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({
  generateCursorCloudBranchName: (id: string) => `bugfix/MUSHI-${id}-cursor-cloud`,
  validateFixBranchName: () => undefined,
}))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({
  notifyTeamFixEvent: (...args: unknown[]) => mocks.notifyTeamFixEvent(...(args as [])),
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEventDetached: (...args: unknown[]) => mocks.dispatchPluginEventDetached(...(args as [])),
}))

import { POLL_BATCH, POLL_MAX_AGE_MS, POLL_MIN_AGE_MS, runAgentStatusPoll } from '../../supabase/functions/agent-status-poll/index.ts'
import type { CloudAgentAdapter, CloudPollResult } from '../../supabase/functions/_shared/agent-adapters.ts'

const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const REPORT = '0f7f2b1a-1111-4222-8333-444455556666'
const NOW = new Date('2026-09-12T12:00:00Z')

function attempt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fa-1',
    project_id: PROJECT,
    report_id: REPORT,
    agent: 'cursor_cloud',
    status: 'running',
    pr_url: null,
    branch_name: null,
    cursor_agent_id: 'bc-1',
    cursor_run_id: 'run_1',
    external_agent_ref: { kind: 'cursor_cloud' },
    started_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
    ...overrides,
  }
}

function pollDb(open: unknown[], stale: unknown[] = []) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select') {
      // The stale scan has lt(started_at) only; the open scan adds gte(started_at).
      return { data: hasFilter(q, 'gte', 'started_at') ? open : stale }
    }
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
    return { data: null }
  })
}

function fakeAdapter(poll: () => Promise<CloudPollResult>): CloudAgentAdapter {
  return { kind: 'cursor_cloud', dispatch: vi.fn(), poll }
}

beforeEach(() => {
  mocks.notifyTeamFixEvent.mockClear()
  mocks.dispatchPluginEventDetached.mockClear()
  mocks.resolveProjectGithubToken.mockReset()
  mocks.resolveProjectGithubToken.mockResolvedValue(null)
  mocks.fetchPullRequestFiles.mockReset()
  mocks.fetchPullRequestFiles.mockResolvedValue(null)
  mocks.logWarn.mockClear()
  mocks.logError.mockClear()
})

describe('runAgentStatusPoll — open-attempt scan failure', () => {
  const failingScan = (error: { message: string; code: string | null }) =>
    createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select' && hasFilter(q, 'gte', 'started_at')) return { data: null, error }
      return { data: [] }
    })
  const adapterFor = () => fakeAdapter(async () => ({ status: 'working' }))

  it('a pooler outage is a warn, not a Sentry error (MUSHI-MUSHI-SERVER-22)', async () => {
    const { db } = failingScan({
      message: 'upstream connect error or disconnect/reset before headers. transport failure reason: delayed connect error: 111',
      code: null,
    })
    await runAgentStatusPoll(db, { now: NOW, adapterFor })
    expect(mocks.logError).not.toHaveBeenCalled()
    expect(mocks.logWarn).toHaveBeenCalledWith('open attempt scan failed', expect.objectContaining({ transient: true }))
  })

  it('any other scan failure is still an error', async () => {
    const { db } = failingScan({ message: 'column fix_attempts.foo does not exist', code: '42703' })
    await runAgentStatusPoll(db, { now: NOW, adapterFor })
    expect(mocks.logError).toHaveBeenCalledWith('open attempt scan failed', expect.anything())
  })
})

describe('runAgentStatusPoll — selection', () => {
  it('scans open cloud attempts inside the 2 min … 24 h window, oldest first, 20 per tick, PR or not', async () => {
    const { db, queries } = pollDb([])
    await runAgentStatusPoll(db, { now: NOW, adapterFor: () => fakeAdapter(async () => ({ status: 'working' })) })
    const all = findQueries(queries, 'fix_attempts', 'select')
    // The plan-step scan (ADR 0140) and the one-run-per-bug scan (ADR 0111) run first; each reads only its own attempts.
    expect(all).toHaveLength(4)
    const stepScans = all.filter((q) => hasFilter(q, 'eq', 'fix_plan->>status'))
    expect(stepScans.map((q) => q.filters.find((f) => f.args[0] === 'fix_plan->>status')!.args[1]).sort()).toEqual(['per_bug', 'running'])
    const planScan = stepScans.find((q) => q.filters.some((f) => f.args[1] === 'running'))!
    expect(planScan.filters).toContainEqual({ method: 'eq', args: ['fix_plan->>status', 'running'] })
    expect(planScan.filters).toContainEqual({ method: 'eq', args: ['agent', 'cursor_cloud'] })
    const scans = all.filter((q) => !stepScans.includes(q))
    expect(scans).toHaveLength(2)
    const open = scans.find((q) => hasFilter(q, 'gte', 'started_at'))!
    expect(open.filters).toContainEqual({ method: 'in', args: ['agent', ['cursor_cloud', 'github_cloud_agent']] })
    // An open attempt with a pr_url is one whose PR arrived while the agent
    // worked; it must still be polled so its PR gets judged when it finishes.
    expect(hasFilter(open, 'is', 'pr_url')).toBe(false)
    expect(hasFilter(scans.find((q) => !hasFilter(q, 'gte', 'started_at'))!, 'is', 'pr_url')).toBe(false)
    expect(open.filters).toContainEqual({ method: 'lt', args: ['started_at', new Date(NOW.getTime() - POLL_MIN_AGE_MS).toISOString()] })
    expect(open.filters).toContainEqual({ method: 'gte', args: ['started_at', new Date(NOW.getTime() - POLL_MAX_AGE_MS).toISOString()] })
    expect(open.filters).toContainEqual({ method: 'limit', args: [POLL_BATCH] })
    expect(POLL_BATCH).toBe(20)
  })
})

describe('runAgentStatusPoll — transitions', () => {
  it('working: no outcome, but a learned branch is persisted for the indexer', async () => {
    const { db, queries } = pollDb([attempt()])
    const summary = await runAgentStatusPoll(db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'working', branch: 'copilot/learned', ref: { runStatus: 'RUNNING' } })),
    })
    expect(summary).toMatchObject({ scanned: 1, working: 1, prOpened: 0, failed: 0, errors: 0 })
    const learned = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(learned.payload).toMatchObject({ branch_name: 'copilot/learned', external_agent_ref: expect.objectContaining({ runStatus: 'RUNNING', last_poll_status: 'working' }) })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')).toHaveLength(0)
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('completed + prUrl: PR written (guarded on pr_url IS NULL), job completed, team notified once', async () => {
    const { db, queries } = pollDb([attempt()])
    const summary = await runAgentStatusPoll(db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'completed', prUrl: 'https://github.com/o/r/pull/7', branch: 'b', summary: 'done' })),
    })
    expect(summary).toMatchObject({ scanned: 1, prOpened: 1, working: 0 })
    const prWrite = findQueries(queries, 'fix_attempts', 'update').find((q) => (q.payload as { pr_url?: string }).pr_url)!
    expect(prWrite.payload).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7', pr_state: 'open' })
    expect(prWrite.filters).toContainEqual({ method: 'is', args: ['pr_url', null] })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/7' })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ fix_pr_url: 'https://github.com/o/r/pull/7', status: 'fixing' })
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledTimes(1)
    expect(mocks.notifyTeamFixEvent.mock.calls[0][3]).toBe('fix_pr_opened')
    // ADR 0030: the accepted PR is queued for the AI review, once per attempt.
    const queued = findQueries(queries, 'fix_reviews', 'upsert')
    expect(queued).toHaveLength(1)
    expect(queued[0].payload).toMatchObject({ fix_attempt_id: 'fa-1', status: 'queued', pr_url: 'https://github.com/o/r/pull/7', repo: 'o/r', pr_number: 7 })
  })

  it('stores a vendor PR URL in one spelling, and does not attach one that is not a GitHub PR (ADR 0030)', async () => {
    const slash = pollDb([attempt()])
    await runAgentStatusPoll(slash.db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'completed', prUrl: 'https://github.com/O/R/pull/7/?x=1' })),
    })
    const prWrite = findQueries(slash.queries, 'fix_attempts', 'update').find((q) => (q.payload as { pr_url?: string }).pr_url)!
    expect(prWrite.payload).toMatchObject({ pr_url: 'https://github.com/o/r/pull/7', pr_number: 7 })

    const bad = pollDb([attempt()])
    const summary = await runAgentStatusPoll(bad.db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'completed', prUrl: 'https://evil.example/o/r/pull/7' })),
    })
    expect(summary.prOpened).toBe(0)
    expect(findQueries(bad.queries, 'fix_attempts', 'update').some((q) => (q.payload as { pr_url?: string }).pr_url)).toBe(false)
    expect(findQueries(bad.queries, 'fix_reviews')).toHaveLength(0)
  })

  it('a PR that only adds notes, or a run that ends without a PR, queues no review', async () => {
    const noPr = pollDb([attempt()])
    await runAgentStatusPoll(noPr.db, { now: NOW, adapterFor: () => fakeAdapter(async () => ({ status: 'completed' })) })
    expect(findQueries(noPr.queries, 'fix_reviews')).toHaveLength(0)

    mocks.resolveProjectGithubToken.mockResolvedValue('ghs_x')
    mocks.fetchPullRequestFiles.mockResolvedValue({
      files: [{ filename: 'NEEDS_INVESTIGATION.md', status: 'added', additions: 5, deletions: 0, patch: '+notes' }],
      complete: true,
    })
    const notes = pollDb([attempt()])
    await runAgentStatusPoll(notes.db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'completed', prUrl: 'https://github.com/o/r/pull/7' })),
    })
    expect(findQueries(notes.queries, 'fix_reviews')).toHaveLength(0)
  })

  it('failed: attempt + job failed, team notified fix_failed', async () => {
    const { db, queries } = pollDb([attempt()])
    const summary = await runAgentStatusPoll(db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'failed', error: 'Cursor run ERROR' })),
    })
    expect(summary).toMatchObject({ failed: 1 })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'failed' })
    expect(mocks.notifyTeamFixEvent.mock.calls[0][3]).toBe('fix_failed')
  })

  it('completed without a PR: job → completed_no_pr', async () => {
    const { db, queries } = pollDb([attempt()])
    const summary = await runAgentStatusPoll(db, { now: NOW, adapterFor: () => fakeAdapter(async () => ({ status: 'completed' })) })
    expect(summary).toMatchObject({ completedNoPr: 1 })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'completed_no_pr' })
  })

  it('a pending PR (attached while the agent worked) is judged when the agent finishes: no files means needs investigation', async () => {
    mocks.resolveProjectGithubToken.mockResolvedValue('ghs_x')
    mocks.fetchPullRequestFiles.mockResolvedValue({ files: [], complete: true })
    const { db, queries } = pollDb([attempt({ agent: 'github_cloud_agent', pr_url: 'https://github.com/o/r/pull/7' })])
    const summary = await runAgentStatusPoll(db, { now: NOW, adapterFor: () => fakeAdapter(async () => ({ status: 'completed' })) })
    expect(summary).toMatchObject({ scanned: 1, needsInvestigation: 1, completedNoPr: 0, prOpened: 0 })
    expect(mocks.fetchPullRequestFiles).toHaveBeenCalledWith('ghs_x', { owner: 'o', repo: 'r' }, 7)
    const verdict = findQueries(queries, 'fix_attempts', 'update').find((q) => (q.payload as { status?: string }).status === 'failed')!
    expect(String((verdict.payload as { error: string }).error)).toMatch(/^needs_investigation: /)
    expect(findQueries(queries, 'reports', 'update')[0].payload).not.toHaveProperty('status')
    expect(mocks.notifyTeamFixEvent.mock.calls.map((c) => c[3])).toEqual(['fix_failed'])
  })

  it('a pending PR that now carries code moves the report to fixing once the agent finishes', async () => {
    mocks.resolveProjectGithubToken.mockResolvedValue('ghs_x')
    mocks.fetchPullRequestFiles.mockResolvedValue({
      files: [{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '-a\n+b' }],
      complete: true,
    })
    const { db, queries } = pollDb([attempt({ agent: 'github_cloud_agent', pr_url: 'https://github.com/o/r/pull/7' })])
    const summary = await runAgentStatusPoll(db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => ({ status: 'completed', prUrl: 'https://github.com/o/r/pull/7' })),
    })
    expect(summary).toMatchObject({ prOpened: 1, needsInvestigation: 0 })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'fixing' })
    expect(mocks.notifyTeamFixEvent.mock.calls.map((c) => c[3])).toEqual(['fix_pr_opened'])
  })

  it('vendor error leaves the row for the next tick (errors counted, nothing written)', async () => {
    const { db, queries } = pollDb([attempt()])
    const summary = await runAgentStatusPoll(db, {
      now: NOW,
      adapterFor: () => fakeAdapter(async () => {
        throw new Error('Cursor API 503 unavailable')
      }),
    })
    expect(summary).toMatchObject({ scanned: 1, errors: 1, working: 0, failed: 0 })
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(0)
  })

  it('gives up on attempts older than 24 h so the report can be re-dispatched', async () => {
    const stale = attempt({ id: 'fa-old', started_at: new Date(NOW.getTime() - 30 * 3_600_000).toISOString() })
    const { db, queries } = pollDb([], [stale])
    const summary = await runAgentStatusPoll(db, { now: NOW, adapterFor: () => fakeAdapter(async () => ({ status: 'working' })) })
    expect(summary).toMatchObject({ expired: 1, scanned: 0 })
    const closed = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(closed.payload).toMatchObject({ status: 'failed', error: expect.stringContaining('24 h') })
  })
})
