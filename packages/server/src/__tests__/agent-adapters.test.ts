/**
 * FILE: agent-adapters.test.ts
 * PURPOSE: Contract tests for `_shared/agent-adapters.ts` — the cloud
 *          coding-agent interface (cursor_cloud / github_cloud_agent /
 *          anthropic_managed stub), the dispatch allow-list that replaced
 *          fix-dispatch.ts's silent null, the shared prompt/branch
 *          conventions, and `applyCloudAgentOutcome`, the single completion
 *          path shared by cursor-webhook, agent-status-poll and the GitHub
 *          indexer (idempotent on pr_url IS NULL).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createFakeDb, findQueries, eqValue, hasFilter } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  notifyTeamFixEvent: vi.fn(async () => undefined),
  dispatchPluginEventDetached: vi.fn(async () => undefined),
  resolveLinkedSentryIssues: vi.fn(async (..._args: unknown[]) => ({ resolved: [] as string[], failed: [] as unknown[] })),
  resolveLlmKey: vi.fn(async (): Promise<unknown> => null),
  resolveLlmKeys: vi.fn(async (): Promise<unknown[]> => []),
  resolveProjectGithubToken: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
  installationIdForRepo: vi.fn(async (..._args: unknown[]): Promise<number | null> => null),
  fetchPullRequestFiles: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
}))

import { FIX_AGENT_CONTRACT } from '../../supabase/functions/_shared/fix-agent-contract.ts'
import { PLAIN_WRITING_RULES } from '../../supabase/functions/_shared/plain-writing.ts'
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => ({}) }))
vi.mock('../../supabase/functions/_shared/byok.ts', () => ({
  resolveLlmKey: (...args: unknown[]) => mocks.resolveLlmKey(...(args as [])),
  resolveLlmKeys: (...args: unknown[]) => mocks.resolveLlmKeys(...(args as [])),
}))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  parseGithubRepoUrl: (url: string | null | undefined) => {
    const m = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i.exec(url ?? '')
    return m ? { owner: m[1], repo: m[2] } : null
  },
  resolveProjectGithubToken: (...args: unknown[]) => mocks.resolveProjectGithubToken(...args),
  prNumberFromUrl: (url: string) => Number(url.split('/pull/')[1]?.split('/')[0]) || null,
  installationIdForRepo: (...args: unknown[]) => mocks.installationIdForRepo(...args),
  fetchPullRequestFiles: (...args: unknown[]) => mocks.fetchPullRequestFiles(...args),
  fetchPullRequestCommits: async () => null,
}))
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({
  generateCursorCloudBranchName: (reportId: string, category?: string | null) =>
    `${category === 'other' ? 'chore' : 'bugfix'}/MUSHI-${reportId}-cursor-cloud`,
  validateFixBranchName: () => undefined,
}))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({
  notifyTeamFixEvent: (...args: unknown[]) => mocks.notifyTeamFixEvent(...(args as [])),
}))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({
  resolveLinkedSentryIssues: (...args: unknown[]) => mocks.resolveLinkedSentryIssues(...args),
  // Other verdicts reach Sentry through agent-verdict.ts; no token here, so they stop at "no credentials".
  loadSentryCredentials: async () => null,
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({
  dispatchPluginEventDetached: (...args: unknown[]) => mocks.dispatchPluginEventDetached(...(args as [])),
}))

import {
  ALLOWED_AGENT_OVERRIDES,
  applyCloudAgentOutcome,
  buildCloudAgentPrompt,
  cancelCloudAgentAttempt,
  cloudAgentBranchName,
  getCloudAgentAdapter,
  inspectCloudAgentPr,
  isDispatchableCloudAgent,
  parseCloudAgentBranchRef,
  pinnedCursorKeyIdFromDispatch,
  pollResultToOutcome,
  cursorKeyForNewWork,
  cursorKeyForRun,
  cursorKeyRestUntil,
  onlyOtherPoolSpent,
  discloseCloudPr,
  cursorPayerOfError,
  resolveCursorApiKey,
  resolveCursorApiKeyWithSource,
  stopCursorAgentLatestRun,
  findContinuedPr,
  takeOverPrFromSameReport,
  validateAgentOverride,
} from '../../supabase/functions/_shared/agent-adapters.ts'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { isSpendDownPinnedKeyUnavailable, spendDownDispatchMetadata } from '../../supabase/functions/_shared/spend-down.ts'
import { decidePrGate } from '../../supabase/functions/_shared/fix-review-db.ts'
import { cursorAutoCreatePrForDispatch, deterministicCursorAgentId } from '../../supabase/functions/_shared/cursor-cloud.ts'

const REPORT = '0f7f2b1a-1111-4222-8333-444455556666'
const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const TARGET = { attemptId: 'fa-1', projectId: PROJECT, reportId: REPORT, agent: 'cursor_cloud' }

beforeEach(() => {
  mocks.notifyTeamFixEvent.mockClear()
  mocks.dispatchPluginEventDetached.mockClear()
  mocks.resolveLinkedSentryIssues.mockClear()
  mocks.resolveLlmKey.mockReset()
  mocks.resolveLlmKey.mockResolvedValue(null)
  mocks.resolveProjectGithubToken.mockReset()
  mocks.resolveProjectGithubToken.mockResolvedValue(null)
  mocks.fetchPullRequestFiles.mockReset()
  mocks.fetchPullRequestFiles.mockResolvedValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('validateAgentOverride (fix-dispatch allow-list)', () => {
  it('accepts the cloud agents and keeps auto as "project default"', () => {
    expect(validateAgentOverride('cursor_cloud')).toEqual({ ok: true, agent: 'cursor_cloud' })
    expect(validateAgentOverride('github_cloud_agent')).toEqual({ ok: true, agent: 'github_cloud_agent' })
    expect(validateAgentOverride('auto')).toEqual({ ok: true, agent: 'auto' })
    expect(validateAgentOverride(undefined)).toEqual({ ok: true, agent: null })
    expect(validateAgentOverride(null)).toEqual({ ok: true, agent: null })
    expect(validateAgentOverride('')).toEqual({ ok: true, agent: null })
  })

  it('rejects unknown agents with a 400-shaped UNSUPPORTED_AGENT instead of silently nulling', () => {
    const res = validateAgentOverride('copilot_magic')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.code).toBe('UNSUPPORTED_AGENT')
      expect(res.message).toContain('copilot_magic')
      expect(res.message).toContain('cursor_cloud')
    }
    expect(validateAgentOverride(42).ok).toBe(false)
  })

  it('fix-dispatch.ts routes through the shared validator and answers 400 UNSUPPORTED_AGENT', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/fix-dispatch.ts'), 'utf-8')
    expect(src).toContain('validateAgentOverride(')
    expect(src).toContain("code: agentValidation.code")
    expect(src).not.toMatch(/const ALLOWED_AGENTS = \[/)
    expect(ALLOWED_AGENT_OVERRIDES).toContain('cursor_cloud')
    expect(ALLOWED_AGENT_OVERRIDES).toContain('github_cloud_agent')
  })

  it('fix-worker SUPPORTED_AGENTS lists both cloud agents and branches to dispatchToCloudAgent', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf-8')
    const block = src.slice(src.indexOf('const SUPPORTED_AGENTS = new Set('), src.indexOf(']);', src.indexOf('const SUPPORTED_AGENTS')))
    expect(block).toContain("'cursor_cloud'")
    expect(block).toContain("'github_cloud_agent'")
    expect(src).toContain('isDispatchableCloudAgent(requestedAgent)')
    expect(src).toContain("'fix.requested'")
    expect(isDispatchableCloudAgent('cursor_cloud')).toBe(true)
    expect(isDispatchableCloudAgent('anthropic_managed')).toBe(false)
  })
})

describe('prompt + branch conventions', () => {
  it('buildCloudAgentPrompt appends the draft-PR / branch / base-ref instructions', () => {
    const prompt = buildCloudAgentPrompt('## Bug Report\nx', {
      reportId: REPORT,
      repoOwner: 'o',
      repoName: 'r',
      baseRef: 'develop',
      branchName: `bugfix/MUSHI-${REPORT}-cursor-cloud`,
      kind: 'cursor_cloud',
    })
    expect(prompt.startsWith('## Bug Report')).toBe(true)
    expect(prompt).toContain('as a DRAFT')
    expect(prompt).toContain(`bugfix/MUSHI-${REPORT}-cursor-cloud`)
    expect(prompt).toContain('`develop`')
    expect(prompt).toContain(`MUSHI-${REPORT}`)
    expect(prompt).toContain('Never merge')
    // A run with no PR states its verdict on the first line (cloud-agent-no-pr.ts reads it).
    expect(prompt).toContain('`Mushi verdict: <verdict>`')
    for (const v of ['already_fixed', 'wrong_repo', 'not_actionable', 'needs_human']) expect(prompt).toContain(`\`${v}\``)
  })

  // Plan Q4 (2026-12-02): the shared fix-agent contract, once.
  it('a cloud agent gets the contract, and not the LLM path\'s "structured fix plan" task', () => {
    const base = '## Bug Report\nx\n\n## Relevant Code\ncode\n\n## Your Task\nOutput a structured fix plan. If you are not confident, set needsHumanReview=true.'
    const prompt = buildCloudAgentPrompt(base, { reportId: REPORT, repoOwner: 'o', repoName: 'r', baseRef: 'main', branchName: 'b', kind: 'cursor_cloud' })
    expect(prompt).toContain(FIX_AGENT_CONTRACT)
    expect(prompt).toContain('## Relevant Code\ncode')
    expect(prompt).not.toMatch(/structured fix plan|needsHumanReview/)
  })

  // ADR 0084: the cloud agent's prompt ends with the shared writing rules, once.
  it('a cloud agent prompt carries the writing rules once, before the contract; the verdict format is last', () => {
    const prompt = buildCloudAgentPrompt('## Bug Report\nx', { reportId: REPORT, repoOwner: 'o', repoName: 'r', baseRef: 'main', branchName: 'b', kind: 'cursor_cloud' })
    expect(prompt.split(PLAIN_WRITING_RULES)).toHaveLength(2)
    expect(prompt.indexOf(PLAIN_WRITING_RULES)).toBeLessThan(prompt.indexOf(FIX_AGENT_CONTRACT))
    expect(prompt.endsWith(`${FIX_AGENT_CONTRACT}\n\nMushi Mushi reads the verdict line to decide whether to run an agent on this report again. Leave it out if none fits.`)).toBe(true)
  })

  it('never asks for a speculative NEEDS_INVESTIGATION PR (cloud prompt and fix-worker prompt)', () => {
    const prompt = buildCloudAgentPrompt('x', {
      reportId: REPORT,
      repoOwner: 'o',
      repoName: 'r',
      baseRef: 'main',
      branchName: 'b',
      kind: 'github_cloud_agent',
    })
    expect(prompt).not.toMatch(/still open the draft PR/i)
    expect(prompt).not.toMatch(/with a `NEEDS_INVESTIGATION\.md`/)
    expect(prompt).toContain('do NOT open a pull request')
    const worker = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf-8')
    expect(worker).not.toMatch(/NEEDS_INVESTIGATION\.md[^\n]*acceptable/)
    expect(worker).not.toMatch(/or a TODO comment that references/)
  })

  it('cloudAgentBranchName keeps the Cursor helper prefix and swaps the suffix per backend', () => {
    expect(cloudAgentBranchName('cursor_cloud', REPORT, 'bug')).toBe(`bugfix/MUSHI-${REPORT}-cursor-cloud`)
    expect(cloudAgentBranchName('github_cloud_agent', REPORT, 'other')).toBe(`chore/MUSHI-${REPORT}-github-agent`)
  })

  it('parseCloudAgentBranchRef recovers report id + kind from a head ref (indexer fallback)', () => {
    expect(parseCloudAgentBranchRef(`bugfix/MUSHI-${REPORT}-cursor-cloud`)).toEqual({ reportId: REPORT, kind: 'cursor_cloud' })
    expect(parseCloudAgentBranchRef(`chore/MUSHI-${REPORT.toUpperCase()}-github-agent`)).toEqual({
      reportId: REPORT,
      kind: 'github_cloud_agent',
    })
    expect(parseCloudAgentBranchRef('copilot/fix-login-crash')).toBeNull()
    expect(parseCloudAgentBranchRef(null)).toBeNull()
  })
})

describe('pollResultToOutcome', () => {
  it('maps vendor poll results onto outcomes', () => {
    expect(pollResultToOutcome({ status: 'working' })).toBeNull()
    expect(pollResultToOutcome({ status: 'completed', prUrl: 'https://github.com/o/r/pull/1', branch: 'b' })).toEqual({
      kind: 'pr_opened',
      prUrl: 'https://github.com/o/r/pull/1',
      branch: 'b',
      summary: null,
      agentFinished: true,
    })
    expect(pollResultToOutcome({ status: 'completed' })).toEqual({ kind: 'completed_no_pr', summary: null })
    expect(pollResultToOutcome({ status: 'failed', error: 'x' })).toEqual({ kind: 'failed', error: 'x' })
    expect(pollResultToOutcome({ status: 'cancelled' })).toMatchObject({ kind: 'failed' })
  })
})

describe('applyCloudAgentOutcome', () => {
  it('pr_opened: writes pr_url guarded on pr_url IS NULL, mirrors the report, closes the job, notifies once', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, TARGET, {
      kind: 'pr_opened',
      prUrl: 'https://github.com/o/r/pull/12',
      branch: 'bugfix/MUSHI-x-cursor-cloud',
      summary: 'Fixed the null guard',
      agentFinished: true,
    })
    expect(res).toEqual({ applied: true })

    const attemptUpdate = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(attemptUpdate.payload).toMatchObject({
      status: 'completed',
      pr_url: 'https://github.com/o/r/pull/12',
      pr_state: 'open',
      branch: 'bugfix/MUSHI-x-cursor-cloud',
      branch_name: 'bugfix/MUSHI-x-cursor-cloud',
    })
    expect(eqValue(attemptUpdate, 'id')).toBe('fa-1')
    expect(attemptUpdate.filters).toContainEqual({ method: 'is', args: ['pr_url', null] })

    const jobUpdate = findQueries(queries, 'fix_dispatch_jobs', 'update')[0]
    expect(jobUpdate.payload).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/12' })
    expect(eqValue(jobUpdate, 'fix_attempt_id')).toBe('fa-1')

    const reportUpdate = findQueries(queries, 'reports', 'update')[0]
    expect(reportUpdate.payload).toMatchObject({
      fix_pr_url: 'https://github.com/o/r/pull/12',
      fix_branch: 'bugfix/MUSHI-x-cursor-cloud',
      status: 'fixing',
      processing_error: null,
    })
    expect(eqValue(reportUpdate, 'id')).toBe(REPORT)

    const fixEvent = findQueries(queries, 'fix_events', 'insert')[0]
    expect(fixEvent.payload).toMatchObject({ kind: 'pr_opened', dedupe_key: 'cloud-pr:fa-1' })

    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledTimes(1)
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledWith(
      db,
      PROJECT,
      REPORT,
      'fix_pr_opened',
      expect.objectContaining({ prUrl: 'https://github.com/o/r/pull/12' }),
    )
    expect(mocks.dispatchPluginEventDetached).toHaveBeenCalledWith(
      db,
      PROJECT,
      'fix.proposed',
      expect.objectContaining({ fix: expect.objectContaining({ id: 'fa-1', prUrl: 'https://github.com/o/r/pull/12' }) }),
    )
  })

  it('pr_opened is idempotent: a second writer sees zero updated rows and does not notify', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [] }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true })
    expect(res).toEqual({ applied: false, reason: 'already_has_pr' })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')).toHaveLength(0)
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('pr_opened skips (and logs) when uq_fix_attempts_pr_url says another attempt owns the PR', async () => {
    const { db } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') {
        return { error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_fix_attempts_pr_url"' } }
      }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true })
    expect(res).toEqual({ applied: false, reason: 'pr_url_conflict' })
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('failed: closes attempt + job, stamps the report, notifies fix_failed + plugin fix.failed', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'failed', error: 'Cursor run ERROR' })
    expect(res).toEqual({ applied: true })
    const attemptUpdate = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(attemptUpdate.payload).toMatchObject({ status: 'failed', error: 'Cursor run ERROR', failure_category: 'cursor_api_error' })
    expect(hasFilter(attemptUpdate, 'in', 'status')).toBe(true)
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'failed' })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({
      processing_error: expect.stringContaining('autofix_blocked: Cursor run ERROR'),
    })
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_failed', expect.objectContaining({ error: 'Cursor run ERROR' }))
    expect(mocks.dispatchPluginEventDetached).toHaveBeenCalledWith(db, PROJECT, 'fix.failed', expect.anything())
  })

  it('completed_no_pr: job goes to completed_no_pr, filed as unknown rather than an API error', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, { ...TARGET, agent: 'github_cloud_agent' }, { kind: 'completed_no_pr' })
    expect(res).toEqual({ applied: true })
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ failure_category: 'unknown' })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'completed_no_pr' })
  })

  it('completed_no_pr with an "already fixed" summary: own category, skipped job, no retry bait', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const summary = 'This crash is already fixed on `main`. I did not open a pull request.'
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary })
    expect(res).toEqual({ applied: true })
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({
      status: 'failed',
      failure_category: 'already_fixed',
      error: 'Agent found nothing to change: This crash is already fixed on main.',
      summary,
    })
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'skipped' })
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ label: 'Agent found nothing to change' })
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_failed', expect.objectContaining({ failureCategory: 'already_fixed' }))
  })

  // ADR 0082: the 2026-10-24 case was nine site-watch reports; the site
  // watch's own clean re-check is the proof that still closes them.
  it('an "already fixed" verdict resolves a site-watch report whose page loads cleanly again (2026-10-24)', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      if (q.table === 'reports' && q.op === 'select') return { data: { id: REPORT, source: 'site_watch', created_at: '2026-10-24T00:00:00Z' } }
      if (q.table === 'site_watch_pages' && q.op === 'select') return { data: [{ resolved_at: '2026-10-24T06:00:00Z' }] }
      if (q.table === 'reports' && q.op === 'update' && (q.payload as { status?: string })?.status === 'resolved') return { data: [{ id: REPORT }] }
      return { data: null, count: 0 }
    })
    await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Mushi verdict: already_fixed. The page renders on the live site.' })
    const resolved = findQueries(queries, 'reports', 'update').find((q) => (q.payload as { status?: string }).status === 'resolved')
    expect(resolved).toBeTruthy()
    expect(hasFilter(resolved!, 'in', 'status')).toBe(true)
    expect(findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)).toContain('Resolved: already fixed, and confirmed')
    // The linked Sentry issue leaves Sentry's unresolved list too (2026-10-30).
    expect(mocks.resolveLinkedSentryIssues).toHaveBeenCalledWith(db, expect.objectContaining({ projectId: PROJECT, reportId: REPORT, prUrl: null }))
  })

  it('an "already fixed" verdict with nothing to confirm it leaves the report open and Sentry unresolved (ADR 0082)', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      if (q.table === 'reports' && q.op === 'select') return { data: { id: REPORT, source: 'sdk', created_at: '2026-10-24T00:00:00Z' } }
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: REPORT }] }
      return { data: null, count: 0 }
    })
    await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Mushi verdict: already_fixed. I could not reproduce it.' })
    expect(findQueries(queries, 'reports', 'update').some((q) => (q.payload as { status?: string }).status === 'resolved')).toBe(false)
    expect(findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)).toContain('Says already fixed, waiting to confirm')
    expect(mocks.resolveLinkedSentryIssues).not.toHaveBeenCalled()
  })

  it('an "already fixed" verdict leaves the report open while another attempt or PR is live', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 1 }
      return { data: null }
    })
    await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Mushi verdict: already_fixed. Nothing to change.' })
    expect(findQueries(queries, 'reports', 'update').some((q) => (q.payload as { status?: string }).status === 'resolved')).toBe(false)
    expect(mocks.resolveLinkedSentryIssues).not.toHaveBeenCalled()
  })

  it('a needs_human verdict reaches the linked Sentry issue path (ADR 0076): with no token, the attempt says so', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      if (q.table === 'report_external_issues' && q.op === 'select') return { data: [{ id: 'l1', external_id: '4501', archived_at: null, sentry_project_slug: 'x' }] }
      return { data: null }
    })
    await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Mushi verdict: needs_human. Needs a product decision.' })
    const labels = findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)
    expect(labels).toContain('Agent says this needs a person')
    expect(labels).toContain('Verdict not sent to Sentry')
  })

  it('completed_no_pr with notes but no verdict is unknown, not cursor_api_error (2026-10-21)', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    await applyCloudAgentOutcome(db, TARGET, {
      kind: 'completed_no_pr',
      summary: "I couldn't find which query timed out, so I didn't open a pull request. A guessed index would not fix this report.",
    })
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({
      failure_category: 'unknown',
      error: "Cloud agent finished without opening a pull request. Its notes: I couldn't find which query timed out, so I didn't open a pull request.",
    })
  })

  it('completed_no_pr with a "not in this repository" summary is wrong_repo', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    await applyCloudAgentOutcome(db, TARGET, {
      kind: 'completed_no_pr',
      summary: 'The payout fee check is not in this repository, so I did not open a pull request.',
    })
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ failure_category: 'wrong_repo' })
  })

  it('pr_opened with a notes-only PR: attempt needs investigation, report NOT moved to fixing', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const inspectPr = vi.fn(async () => ({
      kind: 'read' as const,
      complete: true,
      files: [{ filename: 'NEEDS_INVESTIGATION.md', status: 'added', additions: 30, deletions: 0, patch: '+# Notes' }],
    }))
    const res = await applyCloudAgentOutcome(
      db,
      TARGET,
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', branch: 'b', agentFinished: true },
      { inspectPr },
    )
    expect(res).toEqual({ applied: true, needsInvestigation: true })
    expect(inspectPr).toHaveBeenCalledWith(db, PROJECT, 'https://github.com/o/r/pull/12')

    const attemptUpdate = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(attemptUpdate.payload).toMatchObject({
      status: 'failed',
      pr_url: 'https://github.com/o/r/pull/12',
      failure_category: 'validation_rejected',
      review_passed: false,
      files_changed: ['NEEDS_INVESTIGATION.md'],
    })
    expect(String((attemptUpdate.payload as { error: string }).error)).toMatch(/^needs_investigation: /)
    expect(attemptUpdate.filters).toContainEqual({ method: 'is', args: ['pr_url', null] })

    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({
      status: 'completed_no_pr',
      pr_url: 'https://github.com/o/r/pull/12',
    })
    const reportUpdate = findQueries(queries, 'reports', 'update')[0]
    expect(reportUpdate.payload).not.toHaveProperty('status')
    expect(reportUpdate.payload).not.toHaveProperty('fix_pr_url')
    expect((reportUpdate.payload as { processing_error: string }).processing_error).toContain('needs_investigation')

    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ kind: 'failed', dedupe_key: 'cloud-final:fa-1' })
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_failed', expect.objectContaining({ failureCategory: 'validation_rejected' }))
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_pr_opened', expect.anything())
    expect(mocks.dispatchPluginEventDetached).toHaveBeenCalledWith(db, PROJECT, 'fix.failed', expect.anything())
  })

  it('pr_opened with a notes-only PR keeps the race guard: a second writer is a no-op', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      TARGET,
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [{ filename: 'NOTES.md', status: 'added', additions: 1, deletions: 0, patch: '+x' }],
        }),
      },
    )
    expect(res).toEqual({ applied: false, reason: 'already_has_pr' })
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('pr_opened with a real code change moves the report to fixing and records the check', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      TARGET,
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12' },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [
            { filename: 'NOTES.md', status: 'added', additions: 3, deletions: 0, patch: '+x' },
            { filename: 'src/login.ts', status: 'modified', additions: 2, deletions: 1, patch: '-a\n+if (!user) return\n+b' },
          ],
        }),
      },
    )
    expect(res).toEqual({ applied: true })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'fixing' })
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({
      kind: 'pr_opened',
      payload: expect.objectContaining({ contentCheck: 'code_change' }),
    })
  })

  it('pr_opened from a finished agent with unreadable files trusts the PR but records that it went unchecked', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      TARGET,
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
      { inspectPr: async () => ({ kind: 'unread', reason: 'no GitHub token is stored for this project' }) },
    )
    expect(res).toEqual({ applied: true })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'fixing' })
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({
      payload: expect.objectContaining({ contentCheck: 'not_checked: no GitHub token is stored for this project' }),
    })
  })

  it('pr_opened while the agent still works, on a PR whose files cannot be read: attached and left open, never claimed as a fix', async () => {
    for (const reason of ['GitHub 502 Bad Gateway', 'GitHub 403 rate limit exceeded', 'no GitHub token is stored for this project']) {
      mocks.notifyTeamFixEvent.mockClear()
      mocks.dispatchPluginEventDetached.mockClear()
      const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
      const res = await applyCloudAgentOutcome(
        db,
        { ...TARGET, agent: 'github_cloud_agent' },
        { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', branch: 'copilot/fix-1' },
        { inspectPr: async () => ({ kind: 'unread', reason }) },
      )
      expect(res).toEqual({ applied: true, awaitingChanges: true })
      const attach = findQueries(queries, 'fix_attempts', 'update')
      expect(attach).toHaveLength(1)
      expect(attach[0].payload).not.toHaveProperty('status')
      expect(attach[0].payload).not.toHaveProperty('completed_at')
      expect(attach[0].filters).toContainEqual({ method: 'is', args: ['pr_url', null] })
      expect(hasFilter(attach[0], 'in', 'status')).toBe(true)
      expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
      expect(findQueries(queries, 'fix_dispatch_jobs', 'update')).toHaveLength(0)
      expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({
        kind: 'pr_opened',
        status: 'pending',
        detail: expect.stringContaining(reason),
      })
      expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
      expect(mocks.dispatchPluginEventDetached).not.toHaveBeenCalled()
    }
  })

  it('a PR first seen unreadable is judged on its files once the agent finishes: notes only ⇒ needs investigation', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent', pendingPrUrl: 'https://github.com/o/r/pull/12' },
      { kind: 'completed_no_pr', summary: 'done' },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [{ filename: 'NEEDS_INVESTIGATION.md', status: 'added', additions: 5, deletions: 0, patch: '+# not found' }],
        }),
      },
    )
    expect(res).toEqual({ applied: true, needsInvestigation: true })
    expect(findQueries(queries, 'reports', 'update')[0].payload).not.toHaveProperty('status')
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_pr_opened', expect.anything())
  })

  it('pr_opened while the agent still works, on a PR with no files yet: PR attached, attempt left open, report untouched, nobody notified', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent' },
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', branch: 'copilot/fix-1' },
      { inspectPr: async () => ({ kind: 'read', complete: true, files: [] }) },
    )
    expect(res).toEqual({ applied: true, awaitingChanges: true })
    const attach = findQueries(queries, 'fix_attempts', 'update')
    expect(attach).toHaveLength(1)
    expect(attach[0].payload).toEqual({ pr_url: 'https://github.com/o/r/pull/12', pr_number: 12, pr_state: 'open', branch: 'copilot/fix-1', branch_name: 'copilot/fix-1' })
    expect(attach[0].payload).not.toHaveProperty('status')
    expect(attach[0].filters).toContainEqual({ method: 'is', args: ['pr_url', null] })
    expect(hasFilter(attach[0], 'in', 'status')).toBe(true)
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')).toHaveLength(0)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({
      kind: 'pr_opened',
      status: 'pending',
      dedupe_key: 'cloud-pr-pending:fa-1',
    })
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
    expect(mocks.dispatchPluginEventDetached).not.toHaveBeenCalled()
  })

  it('pr_opened while the agent still works, on a notes-only PR so far: also waits instead of judging early', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent' },
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12' },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [{ filename: 'PLAN.md', status: 'added', additions: 4, deletions: 0, patch: '+- [ ] look at login' }],
        }),
      },
    )
    expect(res).toEqual({ applied: true, awaitingChanges: true })
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('the finished agent with code: the pending attempt is claimed on its own PR, the report moves to fixing, the team hears once', async () => {
    const updates: string[] = []
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') {
        // First writer (pr_url IS NULL) loses: the PR was attached while the agent worked.
        const pending = hasFilter(q, 'eq', 'pr_url')
        updates.push(pending ? 'pending' : 'first')
        return { data: pending ? [{ id: 'fa-1' }] : [] }
      }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent', pendingPrUrl: 'https://github.com/o/r/pull/12' },
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [{ filename: 'src/login.ts', status: 'modified', additions: 1, deletions: 1, patch: '-a\n+if (!user) return' }],
        }),
      },
    )
    expect(res).toEqual({ applied: true })
    expect(updates).toEqual(['first', 'pending'])
    const claim = findQueries(queries, 'fix_attempts', 'update')[1]
    expect(claim.payload).toMatchObject({ status: 'completed', pr_url: 'https://github.com/o/r/pull/12' })
    // The indexer owns pr_state (a Copilot PR is a draft): the claim must not reset it.
    expect(claim.payload).not.toHaveProperty('pr_state')
    expect(eqValue(claim, 'pr_url')).toBe('https://github.com/o/r/pull/12')
    expect(claim.filters).toContainEqual({ method: 'in', args: ['pr_state', ['open', 'draft']] })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'fixing' })
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledTimes(1)
    expect(mocks.notifyTeamFixEvent).toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_pr_opened', expect.anything())
  })

  it('the finished agent whose PR still changes nothing, or only notes: needs investigation, report never moves', async () => {
    for (const files of [
      [],
      [{ filename: 'NEEDS_INVESTIGATION.md', status: 'added', additions: 9, deletions: 0, patch: '+# checked' }],
    ]) {
      mocks.notifyTeamFixEvent.mockClear()
      const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
      const res = await applyCloudAgentOutcome(
        db,
        { ...TARGET, agent: 'github_cloud_agent' },
        { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
        { inspectPr: async () => ({ kind: 'read', complete: true, files }) },
      )
      expect(res).toEqual({ applied: true, needsInvestigation: true })
      expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ status: 'failed', failure_category: 'validation_rejected' })
      const reportUpdate = findQueries(queries, 'reports', 'update')[0]
      expect(reportUpdate.payload).not.toHaveProperty('status')
      expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalledWith(db, PROJECT, REPORT, 'fix_pr_opened', expect.anything())
    }
  })

  it('"finished without a PR" on an attempt holding a pending PR judges that PR instead of dropping it', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    const inspectPr = vi.fn(async () => ({ kind: 'read' as const, complete: true, files: [] }))
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent', pendingPrUrl: 'https://github.com/o/r/pull/12' },
      { kind: 'completed_no_pr', summary: 'done' },
      { inspectPr },
    )
    expect(inspectPr).toHaveBeenCalledWith(db, PROJECT, 'https://github.com/o/r/pull/12')
    expect(res).toEqual({ applied: true, needsInvestigation: true })
    expect(String((findQueries(queries, 'fix_attempts', 'update')[0].payload as { error: string }).error))
      .toContain('changes no files')
  })

  it('the finished agent whose PR was closed meanwhile: the attempt is closed so the report can be re-dispatched', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') {
        return { data: hasFilter(q, 'eq', 'pr_state') ? [{ id: 'fa-1' }] : [] }
      }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(
      db,
      { ...TARGET, agent: 'github_cloud_agent' },
      { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
      {
        inspectPr: async () => ({
          kind: 'read',
          complete: true,
          files: [{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+fix()' }],
        }),
      },
    )
    expect(res).toEqual({ applied: true })
    const close = findQueries(queries, 'fix_attempts', 'update').find((q) => hasFilter(q, 'eq', 'pr_state'))!
    expect(close.payload).toMatchObject({ status: 'failed' })
    expect(eqValue(close, 'pr_state')).toBe('closed')
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ kind: 'failed', dedupe_key: 'cloud-final:fa-1' })
  })

  it('a throwing inspector is treated as unread, never as a failed outcome', async () => {
    const working = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    expect(
      await applyCloudAgentOutcome(
        working.db,
        TARGET,
        { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12' },
        { inspectPr: async () => { throw new Error('boom') } },
      ),
    ).toEqual({ applied: true, awaitingChanges: true })
    expect(findQueries(working.queries, 'reports', 'update')).toHaveLength(0)

    const finished = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [{ id: 'fa-1' }] } : { data: null }))
    expect(
      await applyCloudAgentOutcome(
        finished.db,
        TARGET,
        { kind: 'pr_opened', prUrl: 'https://github.com/o/r/pull/12', agentFinished: true },
        { inspectPr: async () => { throw new Error('boom') } },
      ),
    ).toEqual({ applied: true })
  })

  it('failed on an attempt that is no longer open is a no-op', async () => {
    const { db } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'update' ? { data: [] } : { data: null }))
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'failed', error: 'late' })
    expect(res).toEqual({ applied: false, reason: 'not_open' })
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })
})

describe('inspectCloudAgentPr', () => {
  it('reads the files with the token of the App installation bound to that repo', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    mocks.installationIdForRepo.mockResolvedValueOnce(4242)
    mocks.resolveProjectGithubToken.mockResolvedValue('ghs_x')
    mocks.fetchPullRequestFiles.mockResolvedValue({
      files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+x' }],
      complete: true,
    })
    const res = await inspectCloudAgentPr(db, PROJECT, 'https://github.com/acme/web/pull/7')
    expect(res).toEqual({
      kind: 'read',
      complete: true,
      files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+x' }],
    })
    expect(mocks.installationIdForRepo).toHaveBeenCalledWith(db, PROJECT, 'acme/web')
    expect(mocks.resolveProjectGithubToken).toHaveBeenCalledWith(db, PROJECT, 4242)
    expect(mocks.fetchPullRequestFiles).toHaveBeenCalledWith('ghs_x', { owner: 'acme', repo: 'web' }, 7)
  })

  it('reports why it could not read instead of guessing', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await inspectCloudAgentPr(db, PROJECT, 'https://gitlab.com/a/b/-/merge_requests/1')).toMatchObject({ kind: 'unread' })
    mocks.resolveProjectGithubToken.mockResolvedValue(null)
    expect(await inspectCloudAgentPr(db, PROJECT, 'https://github.com/a/b/pull/1')).toEqual({
      kind: 'unread',
      reason: 'no GitHub token is stored for this project',
    })
    mocks.resolveProjectGithubToken.mockResolvedValue('t')
    mocks.fetchPullRequestFiles.mockRejectedValue(new Error('pull files fetch 502'))
    expect(await inspectCloudAgentPr(db, PROJECT, 'https://github.com/a/b/pull/1')).toEqual({
      kind: 'unread',
      reason: 'pull files fetch 502',
    })
  })
})

describe('resolveCursorApiKey', () => {
  it('prefers the BYOK pool, then project_settings.cursor_api_key_ref, then the env key', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await resolveCursorApiKey(db, PROJECT)).toBe('crsr_pool')

    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_env', source: 'env', hint: 'env' })
    const { db: db2 } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-cursor' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_project' }
      return { data: null }
    })
    expect(await resolveCursorApiKey(db2, PROJECT)).toBe('crsr_project')

    const { db: db3 } = createFakeDb(() => ({ data: null }))
    expect(await resolveCursorApiKey(db3, PROJECT)).toBe('crsr_env')
  })

  it("ADR 0023: the app's legacy key beats an organization's shared key, which beats env", async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_shared', source: 'byok', hint: 'shrd', shared: true })
    const { db } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-cursor' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_project' }
      return { data: null }
    })
    expect(await resolveCursorApiKey(db, PROJECT)).toBe('crsr_project')

    const { db: noLegacy } = createFakeDb(() => ({ data: null }))
    expect(await resolveCursorApiKey(noLegacy, PROJECT)).toBe('crsr_shared')
  })
})

describe('branch-only Cursor runs (mushi fix --no-auto-pr, cursor_auto_create_pr)', () => {
  const ctx = { reportId: REPORT, repoOwner: 'o', repoName: 'r', baseRef: 'main', branchName: `bugfix/MUSHI-${REPORT}-cursor-cloud`, kind: 'cursor_cloud' as const }

  it('the prompt asks for a pushed branch and no pull request', () => {
    const prompt = buildCloudAgentPrompt('## Bug Report\nx', { ...ctx, autoCreatePR: false })
    expect(prompt).toContain('Do not open a pull request')
    expect(prompt).not.toContain('Open the pull request as a DRAFT')
    expect(prompt).toContain(`Push your commits to \`bugfix/MUSHI-${REPORT}-cursor-cloud\``)
    expect(prompt).toContain(`Mushi report: ${REPORT}`)
    const reuse = buildCloudAgentPrompt('## Bug Report\nx', { ...ctx, autoCreatePR: false, existingPr: { number: 7, url: 'https://github.com/o/r/pull/7', branch: 'fix/old' } })
    expect(reuse).not.toContain('Rewrite its description')
    expect(reuse).toContain('Do not open a pull request and do not edit #7')
    // Default: the draft PR, as before.
    expect(buildCloudAgentPrompt('## Bug Report\nx', ctx)).toContain('Open the pull request as a DRAFT')
  })

  it('the request wins over the app setting; other agents always open a PR', () => {
    expect(cursorAutoCreatePrForDispatch('cursor_cloud', { auto_create_pr: false }, true)).toBe(false)
    expect(cursorAutoCreatePrForDispatch('cursor_cloud', { auto_create_pr: true }, false)).toBe(true)
    expect(cursorAutoCreatePrForDispatch('cursor_cloud', {}, false)).toBe(false)
    expect(cursorAutoCreatePrForDispatch('cursor_cloud', {}, null)).toBe(true)
    expect(cursorAutoCreatePrForDispatch('cursor_cloud', null, undefined)).toBe(true)
    expect(cursorAutoCreatePrForDispatch('github_cloud_agent', { auto_create_pr: false }, false)).toBe(true)
  })

  it('dispatch tells Cursor autoCreatePR false and marks the attempt branch-only', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool', keyId: 'app-1' })
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ agent: { id: 'bc-1', url: 'https://cursor.com/agents/bc-1' }, run: { id: 'run-1', status: 'CREATING' } }), { status: 201 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    const res = await getCloudAgentAdapter('cursor_cloud').dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it', autoCreatePR: false,
    })
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as Record<string, unknown>
    expect(body.autoCreatePR).toBe(false)
    expect(res.ref).toMatchObject({ auto_create_pr: false })
  })

  it('a branch-only run that finishes without a PR is done, not failed, and notifies no failure', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: { external_agent_ref: { auto_create_pr: false } } }
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Fixed the null check.', branch: 'bugfix/x' })
    expect(res).toEqual({ applied: true })
    const close = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(close.payload).toMatchObject({ status: 'completed_no_pr', branch: 'bugfix/x' })
    expect(close.payload).not.toHaveProperty('failure_category')
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'completed_no_pr' })
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ kind: 'branch', status: 'ok' })
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it('fix-worker reads the app setting and hands the choice to the prompt and the adapter', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf-8')
    expect(src).toContain('cursor_auto_create_pr')
    expect(src).toContain('const autoCreatePR = cursorAutoCreatePrForDispatch(requestedAgent, dispatchMeta, settings?.cursor_auto_create_pr);')
    // The prompt context, the plan step's writer inputs (ADR 0140) and the writer's start.
    expect(src.match(/^\s+autoCreatePR,$/gm)?.length).toBe(3)
    const start = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/cloud-writer-start.ts'), 'utf-8')
    expect(start).toContain('    autoCreatePR: input.autoCreatePR,')
  })
})

// ADR 0111 amendment 2026-12-30: "Fix selected together" gives each bug its own run on one branch.
describe('one bug\'s run of a combined fix', () => {
  const start = async (seed: string) => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool', keyId: 'app-1' })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ agent: { id: 'bc-1' }, run: { id: 'run-1', status: 'CREATING' } }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    const res = await getCloudAgentAdapter('cursor_cloud').dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'bugfix/shared', prompt: 'fix it', autoCreatePR: false, onBranch: { seed },
    })
    return { res, body: JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as Record<string, unknown> }
  }

  it('starts on the shared branch, pushes to it, opens no pull request, and has an agent of its own', async () => {
    const one = await start('d-1:bug:1')
    const two = await start('d-1:bug:2')
    expect(one.body).toMatchObject({ workOnCurrentBranch: true, autoCreatePR: false, repos: [{ url: 'https://github.com/o/r', startingRef: 'bugfix/shared' }] })
    expect(one.body.agentId).toBe(await deterministicCursorAgentId('d-1:bug:1'))
    expect(two.body.agentId).not.toBe(one.body.agentId)
    // Not a branch-only fix: "no commit" must never read as done.
    expect(one.res.ref).not.toHaveProperty('auto_create_pr')
  })

  it('its prompt keeps the commits already there and leaves the pull request to Mushi Mushi', () => {
    const ctx = { reportId: REPORT, repoOwner: 'o', repoName: 'r', baseRef: 'main', branchName: 'bugfix/shared', kind: 'cursor_cloud' as const }
    const first = buildCloudAgentPrompt('## Bug Report\nx', { ...ctx, sharedBranch: { n: 1, of: 3 } })
    const second = buildCloudAgentPrompt('## Bug Report\nx', { ...ctx, sharedBranch: { n: 2, of: 3 } })
    for (const p of [first, second]) {
      expect(p).toContain('Do not open a pull request')
      expect(p).not.toContain('as a DRAFT')
      expect(p).toContain(FIX_AGENT_CONTRACT)
    }
    expect(second).toContain('yours is run 2. The commits already on it fix the other bugs: keep them')
    expect(first).not.toContain('The commits already on it')
  })

  it('no other path closes the fix while the runs go on; a failure still can, and so can its own last step', async () => {
    const run = async (status: string, outcome: Parameters<typeof applyCloudAgentOutcome>[2]) => {
      const { db, queries } = createFakeDb((q) => {
        if (q.table === 'fix_attempts' && q.op === 'select') return { data: { fix_plan: { status } } }
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
        return { data: null }
      })
      const res = await applyCloudAgentOutcome(db, TARGET, outcome)
      return { res, writes: findQueries(queries, 'fix_attempts', 'update').length }
    }
    const pr = { kind: 'pr_opened' as const, prUrl: 'https://github.com/o/r/pull/12', agentFinished: true }
    expect(await run('per_bug', pr)).toEqual({ res: { applied: false, reason: 'per_bug_running' }, writes: 0 })
    expect(await run('per_bug', { kind: 'completed_no_pr' })).toEqual({ res: { applied: false, reason: 'per_bug_running' }, writes: 0 })
    expect((await run('per_bug', { kind: 'failed', error: 'x' })).res).toEqual({ applied: true })
    expect((await run('per_bug_done', pr)).res).toEqual({ applied: true })
  })
})

describe('a refused Integrations key falls through to the pool (2026-12-02)', () => {
  /** The app has an Integrations key and the organization a shared pool key. */
  function appWithLegacyAndShared() {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_shared', source: 'byok', hint: 'shrd', keyId: 'shared-1', shared: true, label: 'Team key' })
    mocks.resolveLlmKeys.mockResolvedValue([{ key: 'crsr_shared', source: 'byok', hint: 'shrd', keyId: 'shared-1', shared: true, label: 'Team key' }])
    return createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-old' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_old' }
      return { data: null }
    })
  }
  const input = (db: unknown) => ({
    db: db as never, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
    repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it',
  })
  const created = () => new Response(JSON.stringify({ agent: { id: 'bc-1', url: 'https://cursor.com/agents/bc-1' }, run: { id: 'run-1', status: 'CREATING' } }), { status: 201 })

  it('dispatch goes again at once on the pool key, and the attempt records that key', async () => {
    const { db } = appWithLegacyAndShared()
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return init.headers.Authorization === 'Bearer crsr_old'
        ? new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid API key' } }), { status: 401 })
        : created()
    }))
    const result = await getCloudAgentAdapter('cursor_cloud').dispatch(input(db))
    expect(seen).toEqual(['Bearer crsr_old', 'Bearer crsr_shared'])
    expect(result.ref).toMatchObject({ key_id: 'shared-1', key_source: 'pool', legacy_key_refused: true })
  })

  it('a working Integrations key still pays before the shared pool, and the attempt says so', async () => {
    const { db } = appWithLegacyAndShared()
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return created()
    }))
    const result = await getCloudAgentAdapter('cursor_cloud').dispatch(input(db))
    expect(seen).toEqual(['Bearer crsr_old'])
    expect(result.ref).toMatchObject({ key_id: null, key_source: 'legacy' })
    expect(result.ref).not.toHaveProperty('legacy_key_refused')
  })

  it("an app's own pool key stays first: the Integrations key is never sent", async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_app', source: 'byok', hint: 'app1', keyId: 'app-1', shared: false })
    const { db } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-old' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_old' }
      return { data: null }
    })
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return created()
    }))
    const result = await getCloudAgentAdapter('cursor_cloud').dispatch(input(db))
    expect(seen).toEqual(['Bearer crsr_app'])
    expect(result.ref).toMatchObject({ key_id: 'app-1', key_source: 'pool' })
  })

  it('with no pool key to fall back on, the refusal is the error', async () => {
    mocks.resolveLlmKey.mockResolvedValue(null)
    const { db } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-old' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_old' }
      return { data: null }
    })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid API key' } }), { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(getCloudAgentAdapter('cursor_cloud').dispatch(input(db))).rejects.toThrow(/Cursor API 401/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a failed dispatch names the key Cursor answered for, so the failed attempt records who paid', async () => {
    // Integrations key refused, the pool key then refused for usage, nothing left to try.
    const { db } = appWithLegacyAndShared()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) =>
      init.headers.Authorization === 'Bearer crsr_old'
        ? new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid API key' } }), { status: 401 })
        : new Response(JSON.stringify({ error: { code: 'usage_limit_exceeded', message: 'On-demand usage is required.' } }), { status: 400 }),
    ))
    const err = await getCloudAgentAdapter('cursor_cloud').dispatch(input(db)).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(cursorPayerOfError(err)).toEqual({ key_id: 'shared-1', key_source: 'pool', legacy_key_refused: true })

    // Integrations key refused and no pool key: the refused key is named.
    mocks.resolveLlmKey.mockResolvedValue(null)
    const { db: alone } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { cursor_api_key_ref: 'vault://sec-old' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_old' }
      return { data: null }
    })
    const legacyErr = await getCloudAgentAdapter('cursor_cloud').dispatch(input(alone)).then(() => null, (e: unknown) => e)
    expect(cursorPayerOfError(legacyErr)).toEqual({ key_id: null, key_source: 'legacy' })
    expect(cursorPayerOfError(new Error('not from Cursor'))).toBeNull()
  })

  // #1417: a person chose "This app's Cursor connection". Cursor refuses it: the fix stops; the pool is never billed.
  it('a chosen Integrations key that Cursor refuses stops the fix, and nobody else pays', async () => {
    const { db } = appWithLegacyAndShared()
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return init.headers.Authorization === 'Bearer crsr_old'
        ? new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid API key' } }), { status: 401 })
        : created()
    }))
    const err = await getCloudAgentAdapter('cursor_cloud').dispatch({ ...input(db), chosenCursorKeyId: 'integrations' }).then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe("The Cursor run did not start: This app's Cursor connection was refused by Cursor. No other account was billed. Press Retry and choose who pays.")
    expect(seen).toEqual(['Bearer crsr_old'])
    expect(cursorPayerOfError(err)).toMatchObject({ key_id: null, key_source: 'legacy', key_chosen: true })
    vi.stubGlobal('fetch', vi.fn(async () => created()))
    expect((await getCloudAgentAdapter('cursor_cloud').dispatch({ ...input(db), chosenCursorKeyId: 'integrations' })).ref).toMatchObject({ key_id: null, key_source: 'legacy', key_chosen: true })
  })

  it('fix-worker stores the payer on a failed attempt and on the dispatch', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf-8')
    expect(src).toContain('const cloudPayer = cursorPayerOfError(err);')
    expect(src).toContain("...(cloudPayer ? { external_agent_ref: { kind: 'cursor_cloud', ...cloudPayer } } : {}),")
    // The dispatch's pointer is written by the shared writer start (fix-worker and the plan step).
    expect(readFileSync(resolve(__dirname, '../../supabase/functions/_shared/cloud-writer-start.ts'), 'utf-8')).toContain('keySource: result.ref.key_source')
    expect(src).toContain('await startCloudWriter(db, {')
  })

  it('a run is read back with its own key: never the Integrations key once Cursor refused it, or for a pool or server run', async () => {
    const { db } = appWithLegacyAndShared()
    // Started on the Integrations key, or recorded before keys were: that key.
    expect(await cursorKeyForRun(db, PROJECT, { key_id: null, key_source: 'legacy' })).toBe('crsr_old')
    expect(await cursorKeyForRun(db, PROJECT, null)).toBe('crsr_old')
    // The Integrations key was refused and the run went on the pool; its row is gone since.
    expect(await cursorKeyForRun(db, PROJECT, { key_id: 'deleted-row', key_source: 'pool', legacy_key_refused: true })).toBe('crsr_shared')
    expect(await cursorKeyForRun(db, PROJECT, { key_id: null, key_source: 'env', legacy_key_refused: true })).toBe('crsr_shared')
    expect(await cursorKeyForRun(db, PROJECT, { key_id: null, key_source: 'pool' })).toBe('crsr_shared')
  })

  it('resolveCursorApiKeyWithSource({ skipLegacy }) leaves the Integrations key out', async () => {
    const { db } = appWithLegacyAndShared()
    expect(await resolveCursorApiKeyWithSource(db, PROJECT)).toMatchObject({ source: 'legacy', keyId: null })
    expect(await resolveCursorApiKeyWithSource(db, PROJECT, { skipLegacy: true })).toMatchObject({ source: 'pool', keyId: 'shared-1', label: 'Team key' })
  })
})

// One agent run per bug (ADR 0111, 2026-12-30): between two runs the stored run has already ended.
describe('Stop on a combined fix between two of its runs', () => {
  it('cancels the fix although Cursor says the run is over, so no next agent starts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'run_not_cancellable', message: 'done' } }), { status: 409 })))
    const { db, queries } = createFakeDb((q) => (q.op === 'select' && q.table === 'fix_attempts' ? { data: { external_agent_ref: { key_source: 'env' }, fix_plan: { status: 'per_bug', rev: 4 } } } : { data: null }))
    const out = await cancelCloudAgentAttempt(db, { attemptId: 'a1', projectId: PROJECT, kind: 'cursor_cloud', externalAgentId: 'bc-1', externalRunId: 'run_1' })
    expect(out.vendorCancelled).toBe(false)
    expect(queries.find((q) => q.op === 'update' && q.table === 'fix_attempts')?.payload).toMatchObject({ status: 'cancelled' })
  })
})

describe('stopCursorAgentLatestRun (skill pipeline Cancel, console QA #24)', () => {
  it('cancels the agent’s latest run', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        expect(url).toBe('https://api.cursor.com/v1/agents/bc-1/runs/run_7/cancel')
        return new Response(JSON.stringify({ id: 'run_7' }), { status: 200 })
      }
      return new Response(JSON.stringify({ id: 'bc-1', latestRunId: 'run_7' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await stopCursorAgentLatestRun(db, PROJECT, 'bc-1')).toBe('stopped')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reads a 409 as already finished, and says when there is no key', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ error: { code: 'run_not_cancellable', message: 'done' } }), { status: 409 })
        : new Response(JSON.stringify({ id: 'bc-1', latestRunId: 'run_7' }), { status: 200 }),
    ))
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await stopCursorAgentLatestRun(db, PROJECT, 'bc-1')).toBe('already_finished')

    mocks.resolveLlmKey.mockResolvedValue(null)
    expect(await stopCursorAgentLatestRun(db, PROJECT, 'bc-1')).toBe('no_key')
  })

  it('reports a failure it could not explain', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })))
    const { db } = createFakeDb(() => ({ data: null }))
    expect(await stopCursorAgentLatestRun(db, PROJECT, 'bc-1')).toBe('failed')
  })
})

describe('cursor_cloud adapter', () => {
  it('dispatch POSTs /v1/agents with a deterministic bc- agentId and returns agent/run ids', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    const expectedAgentId = await deterministicCursorAgentId('dispatch-1')
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('https://api.cursor.com/v1/agents')
      return new Response(
        JSON.stringify({
          agent: { id: expectedAgentId, status: 'ACTIVE', url: 'https://cursor.com/agents/1' },
          run: { id: 'run_1', agentId: expectedAgentId, status: 'CREATING', git: { branches: [] } },
        }),
        { status: 201 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    const adapter = getCloudAgentAdapter('cursor_cloud')
    const res = await adapter.dispatch({
      db,
      projectId: PROJECT,
      reportId: REPORT,
      dispatchId: 'dispatch-1',
      attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r',
      baseRef: 'main',
      prompt: 'fix it',
      branchName: `bugfix/MUSHI-${REPORT}-cursor-cloud`,
    })
    expect(res).toMatchObject({ externalAgentId: expectedAgentId, externalRunId: 'run_1', statusUrl: 'https://cursor.com/agents/1' })
    const init = fetchMock.mock.calls[0][1] as RequestInit
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body.agentId).toBe(expectedAgentId)
    expect(body.autoCreatePR).toBe(true)
    expect(body.repos).toEqual([{ url: 'https://github.com/o/r', startingRef: 'main' }])
    // Cursor v1 rejects envVars next to a client agentId; the ids ride in the prompt.
    expect(body).not.toHaveProperty('envVars')
    expect(String((body.prompt as { text?: string } | string | undefined) && JSON.stringify(body.prompt))).toMatch(/Mushi Mushi ids for this fix: project /)
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer crsr_pool')
  })

  it('dispatch recovers the existing agent on 409 agent_id_conflict (retry-safe)', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    const expectedAgentId = await deterministicCursorAgentId('dispatch-1')
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response(JSON.stringify({ error: { code: 'agent_id_conflict', message: 'exists' } }), { status: 409 })
      }
      expect(url).toBe(`https://api.cursor.com/v1/agents/${expectedAgentId}`)
      return new Response(JSON.stringify({ id: expectedAgentId, latestRunId: 'run_existing', url: 'https://cursor.com/agents/1' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    const res = await getCloudAgentAdapter('cursor_cloud').dispatch({
      db,
      projectId: PROJECT,
      reportId: REPORT,
      dispatchId: 'dispatch-1',
      attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r',
      baseRef: 'main',
      prompt: 'fix it',
    })
    expect(res).toMatchObject({ externalAgentId: expectedAgentId, externalRunId: 'run_existing', ref: { reused: true } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('dispatch fails with an actionable error when no Cursor key is configured', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    await expect(
      getCloudAgentAdapter('cursor_cloud').dispatch({
        db,
        projectId: PROJECT,
        reportId: REPORT,
        dispatchId: 'd',
        attemptId: 'fa',
        repoUrl: 'https://github.com/o/r',
        baseRef: 'main',
        prompt: 'p',
      }),
    ).rejects.toThrow(/Cursor API key not configured/)
  })

  it('poll maps FINISHED + prUrl to completed and learns the run id for v0 agents', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_pool', source: 'byok', hint: 'pool' })
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/runs/run_9')) {
        return new Response(
          JSON.stringify({
            id: 'run_9',
            agentId: 'bc-1',
            status: 'FINISHED',
            result: 'done',
            git: { branches: [{ repoUrl: 'github.com/o/r', branch: 'b', prUrl: 'https://github.com/o/r/pull/3' }] },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ id: 'bc-1', latestRunId: 'run_9' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb(() => ({ data: null }))
    const res = await getCloudAgentAdapter('cursor_cloud').poll({
      db,
      projectId: PROJECT,
      attempt: { id: 'fa-1', project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', status: 'running', pr_url: null, cursor_agent_id: 'bc-1', cursor_run_id: null },
    })
    expect(res).toMatchObject({ status: 'completed', prUrl: 'https://github.com/o/r/pull/3', branch: 'b', summary: 'done', ref: { cursor_run_id: 'run_9' } })
  })
})

describe('github_cloud_agent adapter', () => {
  it('dispatch resolves the user token from the vault ref and POSTs the Agent Tasks endpoint', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.github.com/agents/repos/o/r/tasks')
      expect((init?.headers as Record<string, string>)['X-GitHub-Api-Version']).toBe('2026-03-10')
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer github_pat_user')
      return new Response(JSON.stringify({ id: 'task_1', state: 'queued', html_url: 'https://github.com/o/r/agents/1' }), { status: 201 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { github_user_token_ref: 'vault://sec-gh-user' } }
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'github_pat_user' }
      return { data: null }
    })
    const res = await getCloudAgentAdapter('github_cloud_agent').dispatch({
      db,
      projectId: PROJECT,
      reportId: REPORT,
      dispatchId: 'd-1',
      attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r',
      baseRef: 'main',
      prompt: 'fix it',
    })
    expect(res).toMatchObject({ externalAgentId: 'task_1', statusUrl: 'https://github.com/o/r/agents/1', ref: { owner: 'o', repo: 'r' } })
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>
    expect(body).toEqual({ prompt: 'fix it', create_pull_request: true, base_ref: 'main' })
  })

  it('dispatch fails with the installation-token warning when no user token exists', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    await expect(
      getCloudAgentAdapter('github_cloud_agent').dispatch({
        db,
        projectId: PROJECT,
        reportId: REPORT,
        dispatchId: 'd-1',
        attemptId: 'fa-1',
        repoUrl: 'https://github.com/o/r',
        baseRef: 'main',
        prompt: 'fix it',
      }),
    ).rejects.toThrow(/user-to-server token/)
  })

  it('poll reads head_ref + PR artifact from the task', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'task_1',
          state: 'completed',
          artifacts: [{ provider: 'github', type: 'pull_request', data: { html_url: 'https://github.com/o/r/pull/5' } }],
          sessions: [{ id: 's', head_ref: 'copilot/fix-it' }],
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { db } = createFakeDb((q) => {
      if (q.table === 'project_settings') return { data: { github_user_token_ref: 'github_pat_raw' } }
      return { data: null }
    })
    const res = await getCloudAgentAdapter('github_cloud_agent').poll({
      db,
      projectId: PROJECT,
      attempt: {
        id: 'fa-1',
        project_id: PROJECT,
        report_id: REPORT,
        agent: 'github_cloud_agent',
        status: 'running',
        pr_url: null,
        github_task_id: 'task_1',
        external_agent_ref: { owner: 'o', repo: 'r' },
      },
    })
    expect(res).toMatchObject({ status: 'completed', prUrl: 'https://github.com/o/r/pull/5', branch: 'copilot/fix-it' })
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://api.github.com/agents/repos/o/r/tasks/task_1')
  })
})

describe('anthropic_managed adapter (interface only)', () => {
  it('throws not_implemented on dispatch and poll', async () => {
    const { db } = createFakeDb(() => ({ data: null }))
    const adapter = getCloudAgentAdapter('anthropic_managed')
    await expect(
      adapter.dispatch({ db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd', attemptId: 'a', repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'p' }),
    ).rejects.toThrow(/not_implemented/)
    await expect(
      adapter.poll({ db, projectId: PROJECT, attempt: { id: 'a', project_id: PROJECT, report_id: REPORT, agent: 'anthropic_managed', status: 'running', pr_url: null } }),
    ).rejects.toMatchObject({ code: 'not_implemented' })
    expect(() => getCloudAgentAdapter('nope')).toThrow(/Unknown cloud agent kind/)
  })
})

describe('cursorKeyForNewWork: a used-up key hands new agents to the next (2026-10-24)', () => {
  it('keeps the first key while it is not used up, else takes the next one in pool order', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_a', keyId: 'ayako', shared: false })
    mocks.resolveLlmKeys.mockResolvedValue([
      { source: 'byok', key: 'crsr_a', keyId: 'ayako' },
      { source: 'byok', key: 'crsr_s', keyId: 'spare' },
    ])
    const fresh = createFakeDb(() => ({ data: [] }))
    expect(await cursorKeyForNewWork(fresh.db, PROJECT)).toMatchObject({ keyId: 'ayako' })
    const used = createFakeDb((q) => (q.table === 'byok_keys' ? { data: [{ id: 'ayako' }] } : { data: null }))
    expect(await cursorKeyForNewWork(used.db, PROJECT)).toMatchObject({ keyId: 'spare', key: 'crsr_s' })
  })
})

describe('Cursor usage limit: detect it and swap keys (2026-10-24)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a dispatch refused for the usage limit marks the key and goes out on the next key at once', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_a', keyId: 'ayako', shared: false })
    mocks.resolveLlmKeys.mockResolvedValue([
      { source: 'byok', key: 'crsr_a', keyId: 'ayako' },
      { source: 'byok', key: 'crsr_s', keyId: 'spare' },
    ])
    const used = new Set<string>()
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'byok_keys' && q.op === 'update') {
        used.add(String(eqValue(q, 'id')))
        return { data: null }
      }
      if (q.table === 'byok_keys' && q.op === 'select') return { data: [...used].map((id) => ({ id })) }
      return { data: null }
    })
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      const auth = init.headers.Authorization
      seen.push(auth)
      if (auth === 'Bearer crsr_a') {
        return new Response(JSON.stringify({ error: { code: 'usage_limit_exceeded', message: 'On-demand usage is required.' } }), { status: 400 })
      }
      return new Response(JSON.stringify({ agent: { id: 'bc-1', url: 'https://cursor.com/agents/bc-1' }, run: { id: 'run-1', status: 'CREATING' } }), { status: 201 })
    }))
    const result = await getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1', repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it',
    })
    expect(seen).toEqual(['Bearer crsr_a', 'Bearer crsr_s'])
    expect(result.externalAgentId).toBe('bc-1')
    expect(result.ref).toMatchObject({ key_id: 'spare' })
    const mark = findQueries(queries, 'byok_keys', 'update')[0]
    expect(eqValue(mark, 'id')).toBe('ayako')
    expect((mark.payload as { exhausted_until?: string }).exhausted_until).toBeTruthy()
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('fixes nobody chose an account for take turns on two healthy accounts, and skip one in error', async () => {
    const pool = [
      { source: 'byok', key: 'crsr_a', keyId: 'a', label: 'One' },
      { source: 'byok', key: 'crsr_b', keyId: 'b', label: 'Two' },
    ]
    mocks.resolveLlmKey.mockResolvedValue({ ...pool[0], shared: false })
    mocks.resolveLlmKeys.mockResolvedValue(pool)
    const paid: Record<string, string | null> = { a: null, b: null }
    let spent: string[] = []
    const { db } = createFakeDb((q) => {
      if (q.table !== 'byok_keys') return { data: null }
      if (q.op === 'update') {
        const stamp = (q.payload as { last_used_at?: string }).last_used_at
        // The clock may not move between two stamps in a test: keep them in order.
        if (stamp) paid[String(eqValue(q, 'id'))] = new Date(Date.parse(stamp) + runs.length * 1000).toISOString()
        return { data: null }
      }
      if (q.columns?.includes('priority')) return { data: ['a', 'b'].map((id) => ({ id, project_id: PROJECT, priority: 100, last_used_at: paid[id] })) }
      return { data: spent.map((id) => ({ id })) }
    })
    const runs: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      runs.push(init.headers.Authorization)
      return new Response(JSON.stringify({ agent: { id: 'bc-1', url: 'https://cursor.com/agents/bc-1' }, run: { id: 'run-1', status: 'CREATING' } }), { status: 201 })
    }))
    const fix = () => getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1', repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it',
    })
    for (let i = 0; i < 4; i++) await fix()
    expect(runs).toEqual(['Bearer crsr_a', 'Bearer crsr_b', 'Bearer crsr_a', 'Bearer crsr_b'])
    spent = ['a']
    await fix()
    await fix()
    expect(runs.slice(4)).toEqual(['Bearer crsr_b', 'Bearer crsr_b'])
  })

  // mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
  it('a chosen account is the one Cursor bills; when it runs out the fix stops and nobody else pays', async () => {
    const spare = {
      id: 'spare', provider_slug: 'cursor', project_id: null, organization_id: 'org-1', status: 'active', test_status: 'ok',
      cooldown_until: null, vault_secret_id: 'vault-spare', exhausted_until: null, label: 'Second account',
    }
    // Left alone, Mushi would pick the first account.
    const first = { ...spare, id: 'first', vault_secret_id: 'vault-first', label: 'First account' }
    mocks.resolveLlmKey.mockResolvedValue({ key: 'crsr_first', source: 'byok', hint: 'frst', keyId: 'first', label: 'First account' })
    mocks.resolveLlmKeys.mockResolvedValue([{ key: 'crsr_first', source: 'byok', hint: 'frst', keyId: 'first', label: 'First account' }])
    const { db } = createFakeDb((q) => {
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_spare' }
      if (q.table === 'projects') return { data: { organization_id: 'org-1' } }
      if (q.table === 'organization_members') return { data: [] }
      if (q.table === 'byok_keys' && q.op === 'select') return { data: eqValue(q, 'id') === 'spare' ? spare : eqValue(q, 'id') === 'first' ? first : [first, spare] }
      return { data: null }
    })
    const seen: string[] = []
    let spent = false
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      if (spent) return new Response(JSON.stringify({ error: { code: 'usage_limit_exceeded', message: 'On-demand usage is required.' } }), { status: 400 })
      return new Response(JSON.stringify({ agent: { id: 'bc-spare', url: 'https://cursor.com/agents/bc-spare' }, run: { id: 'run-spare', status: 'CREATING' } }), { status: 201 })
    }))
    const fix = (chosen: { chosenCursorKeyId?: string } = { chosenCursorKeyId: 'spare' }) => getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it', ...chosen,
    })
    await fix({})
    expect(seen.splice(0)).toEqual(['Bearer crsr_first'])
    mocks.resolveLlmKey.mockClear()
    mocks.resolveLlmKeys.mockClear()
    expect((await fix()).ref).toMatchObject({ key_id: 'spare', key_label: 'Second account', key_chosen: true })
    spent = true
    const err = await fix().then(() => null, (e: unknown) => e as Error)
    expect(err?.message).toBe('The Cursor run did not start: Second account is out of usage. No other account was billed. Press Retry and choose who pays.')
    expect(cursorPayerOfError(err)).toMatchObject({ key_id: 'spare', key_chosen: true })
    expect(seen).toEqual(['Bearer crsr_spare', 'Bearer crsr_spare'])
    // The pool is never asked for another key.
    expect(mocks.resolveLlmKey).not.toHaveBeenCalled()
    expect(mocks.resolveLlmKeys).not.toHaveBeenCalled()
    mocks.resolveLlmKeys.mockResolvedValue([])
  })

  it('spend-down metadata names its key, and only a non-empty string pins the dispatch', () => {
    const key = { id: 'spare', spend_down_model: null as string | null }
    const meta = spendDownDispatchMetadata(key)
    expect(meta.spend_down_key_id).toBe(key.id)
    expect(pinnedCursorKeyIdFromDispatch(meta)).toBe(key.id)
    expect(pinnedCursorKeyIdFromDispatch({ ...meta, spend_down_model: 'grok' })).toBe('spare')
    expect(pinnedCursorKeyIdFromDispatch({})).toBeUndefined()
    expect(pinnedCursorKeyIdFromDispatch({ spend_down_key_id: '' })).toBeUndefined()
    expect(pinnedCursorKeyIdFromDispatch({ spend_down_key_id: 4 })).toBeUndefined()
    expect(pinnedCursorKeyIdFromDispatch(null)).toBeUndefined()
  })

  it('a spend-down dispatch uses the pinned key, not the pool\'s quota-held first key', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_ayako', keyId: 'ayako', shared: false })
    mocks.resolveLlmKeys.mockResolvedValue([
      { source: 'byok', key: 'crsr_ayako', keyId: 'ayako' },
      { source: 'byok', key: 'crsr_spare', keyId: 'spare' },
    ])
    const spare = {
      id: 'spare', provider_slug: 'cursor', project_id: null, organization_id: 'org-1', status: 'active',
      vault_secret_id: 'vault-spare', exhausted_until: null,
    }
    const { db, queries } = createFakeDb((q) => {
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_spare' }
      if (q.table === 'projects') return { data: { organization_id: 'org-1' } }
      if (q.table === 'organization_members') return { data: [] }
      if (q.table === 'byok_keys' && q.op === 'select' && eqValue(q, 'id') === 'spare') return { data: spare }
      return { data: null }
    })
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return new Response(JSON.stringify({ agent: { id: 'bc-spare', url: 'https://cursor.com/agents/bc-spare' }, run: { id: 'run-spare', status: 'CREATING' } }), { status: 201 })
    }))
    const pinnedCursorKeyId = pinnedCursorKeyIdFromDispatch(spendDownDispatchMetadata({ id: 'spare', spend_down_model: null }))
    const input = {
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it', pinnedCursorKeyId,
    }
    const result = await getCloudAgentAdapter('cursor_cloud')!.dispatch(input)
    expect(seen).toEqual(['Bearer crsr_spare'])
    expect(result.ref).toMatchObject({ key_id: 'spare' })
    expect(mocks.resolveLlmKey).not.toHaveBeenCalled()
    expect(findQueries(queries, 'byok_keys', 'select').some((q) => eqValue(q, 'id') === 'spare')).toBe(true)

    const foreign = { ...spare, organization_id: 'org-other' }
    const { db: otherDb } = createFakeDb((q) => {
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_spare' }
      if (q.table === 'projects') return { data: { organization_id: 'org-1' } }
      if (q.table === 'organization_members') return { data: [] }
      if (q.table === 'byok_keys' && q.op === 'select' && eqValue(q, 'id') === 'spare') return { data: foreign }
      return { data: null }
    })
    const refused = await getCloudAgentAdapter('cursor_cloud')!.dispatch({ ...input, db: otherDb }).then(
      () => null,
      (err: unknown) => err,
    )
    expect(refused).toBeInstanceOf(Error)
    const refusedMessage = (refused as Error).message
    expect(refusedMessage).toMatch(/not usable/)
    expect(isSpendDownPinnedKeyUnavailable(refusedMessage)).toBe(true)
    expect(mocks.resolveLlmKey).not.toHaveBeenCalled()
  })

  it('a pinned spend-down key that hits the usage limit is marked used up and not swapped for the pool\'s first key', async () => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_ayako', keyId: 'ayako', shared: false })
    const spare = {
      id: 'spare', provider_slug: 'cursor', project_id: null, organization_id: 'org-1', status: 'active',
      vault_secret_id: 'vault-spare', exhausted_until: null,
    }
    const { db, queries } = createFakeDb((q) => {
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_spare' }
      if (q.table === 'projects') return { data: { organization_id: 'org-1' } }
      if (q.table === 'organization_members') return { data: [] }
      if (q.table === 'byok_keys' && q.op === 'select' && eqValue(q, 'id') === 'spare') return { data: spare }
      return { data: null }
    })
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return new Response(JSON.stringify({ error: { code: 'usage_limit_exceeded', message: 'On-demand usage is required.' } }), { status: 400 })
    }))
    await expect(getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it', pinnedCursorKeyId: 'spare',
    })).rejects.toThrow(/usage_limit_exceeded/)
    expect(seen).toEqual(['Bearer crsr_spare'])
    expect(mocks.resolveLlmKey).not.toHaveBeenCalled()
    const mark = findQueries(queries, 'byok_keys', 'update')[0]
    expect(eqValue(mark, 'id')).toBe('spare')
    expect((mark.payload as { exhausted_until?: string }).exhausted_until).toBeTruthy()
  })

  it('a pinned key that is already used up throws before Cursor, with the message the next tick retries', async () => {
    const spare = {
      id: 'spare', provider_slug: 'cursor', project_id: null, organization_id: 'org-1', status: 'active',
      vault_secret_id: 'vault-spare', exhausted_until: '2999-01-01T00:00:00Z',
    }
    const { db } = createFakeDb((q) => {
      if (q.op === 'rpc' && q.table === 'vault_get_secret') return { data: 'crsr_spare' }
      if (q.table === 'projects') return { data: { organization_id: 'org-1' } }
      if (q.table === 'organization_members') return { data: [] }
      if (q.table === 'byok_keys' && q.op === 'select' && eqValue(q, 'id') === 'spare') return { data: spare }
      return { data: null }
    })
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization)
      return new Response(JSON.stringify({ agent: { id: 'bc' }, run: { id: 'run', status: 'CREATING' } }), { status: 201 })
    }))
    const err = await getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db, projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1',
      repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it',
      pinnedCursorKeyId: pinnedCursorKeyIdFromDispatch(spendDownDispatchMetadata({ id: 'spare', spend_down_model: null })),
    }).then(() => null, (e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(isSpendDownPinnedKeyUnavailable((err as Error).message)).toBe(true)
    expect(seen).toEqual([])
    expect(mocks.resolveLlmKey).not.toHaveBeenCalled()
  })

  it('a run that fails on the usage limit marks the key that started it', async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: { external_agent_ref: { key_id: 'hirose' } } }
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
    await applyCloudAgentOutcome(db, TARGET, { kind: 'failed', error: "Cursor run ERROR: You've hit your usage limit for this plan." })
    const mark = findQueries(queries, 'byok_keys', 'update')[0]
    expect(eqValue(mark, 'id')).toBe('hirose')
  })
})


describe('cursorKeyRestUntil: a spent plan rests until it renews (2026-10-31)', () => {
  const now = Date.parse('2026-10-31T03:00:00Z')
  const sixHours = new Date(now + 6 * 3_600_000).toISOString()
  const renews = '2026-11-19T23:59:59Z'

  it('a first refusal rests 6 hours, even with a renewal date', () => {
    expect(cursorKeyRestUntil(now, null, renews).toISOString()).toBe(sixHours)
    expect(cursorKeyRestUntil(now, '2026-10-20T00:00:00Z', renews).toISOString()).toBe(sixHours)
  })

  it('refused again within a day of the last rest: rests until the renewal date', () => {
    expect(cursorKeyRestUntil(now, '2026-10-31T02:37:40Z', renews).toISOString()).toBe('2026-11-19T23:59:59.000Z')
  })

  it('without a usable renewal date it stays at 6 hours', () => {
    expect(cursorKeyRestUntil(now, '2026-10-31T02:37:40Z', null).toISOString()).toBe(sixHours)
    expect(cursorKeyRestUntil(now, '2026-10-31T02:37:40Z', '2026-10-31T05:00:00Z').toISOString()).toBe(sixHours)
    expect(cursorKeyRestUntil(now, '2026-10-31T02:37:40Z', 'not a date').toISOString()).toBe(sixHours)
  })
})

describe('one PR per bug for cloud agents (ADR 0075 §6)', () => {
  const PR = 'https://github.com/o/r/pull/7'

  it('a retry is told to push to the open PR of its bug, not to open another', () => {
    const prompt = buildCloudAgentPrompt('## Bug Report', {
      reportId: REPORT,
      repoOwner: 'o',
      repoName: 'r',
      baseRef: 'main',
      branchName: 'mushi/fix-0f7f2b',
      kind: 'cursor_cloud',
      existingPr: { number: 7, url: PR, branch: 'mushi/fix-0f7f2b' },
    })
    expect(prompt).toContain('already has an open draft pull request: #7')
    expect(prompt).toContain('Do not open a second pull request for this bug')
    expect(prompt).toContain('Keep #7 a DRAFT')
    expect(prompt).toContain(`MUSHI-${REPORT}`)
    expect(prompt).not.toContain('Open the pull request as a DRAFT')
  })

  it('moves the PR from an older attempt of the same report to the retry', async () => {
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'old', project_id: 'p1', report_id: REPORT, pr_url: PR },
        { id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null },
      ],
      fix_merge_queue: [{ fix_attempt_id: 'old', state: 'queued' }],
    })
    await takeOverPrFromSameReport(db as never, { attemptId: 'new', projectId: 'p1', reportId: REPORT, agent: 'cursor_cloud' }, PR)
    const old = db.table('fix_attempts').find((r) => r.id === 'old')
    expect(old).toMatchObject({ pr_url: null, superseded_by: 'new' })
    expect(db.table('fix_merge_queue')[0]).toMatchObject({ state: 'removed' })
  })

  it("the PR's hold moves with it: it still blocks, and the retry's review can clear it", async () => {
    const hold = { id: 'rv', fix_attempt_id: 'old', repo: 'o/r', pr_number: 7, status: 'skipped', skip_reason: 'round_cap', verdict: 'hold', head_sha: 'aaa' }
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'old', project_id: 'p1', report_id: REPORT, pr_url: PR },
        { id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null },
      ],
      fix_merge_queue: [],
      fix_reviews: [hold],
    })
    await takeOverPrFromSameReport(db as never, { attemptId: 'new', projectId: 'p1', reportId: REPORT, agent: 'cursor_cloud' }, PR)
    const [review] = db.table('fix_reviews')
    expect(review).toMatchObject({ fix_attempt_id: 'new', status: 'queued', verdict: 'hold', skip_reason: null })
    const gate = (row: unknown) =>
      decidePrGate({ rows: [row as never], attemptIds: ['new'], error: null }, 'bbb', { override: false, overrideReason: null, confirmPendingReview: false, authMethod: 'jwt', role: 'owner' })
    expect(gate(review)).toMatchObject({ ok: false, code: 'REVIEW_HOLD' })
    expect(gate({ ...review, status: 'completed', verdict: 'merge', head_sha: 'bbb' })).toMatchObject({ ok: true })
  })

  it("another project's review still holds the merge, without its words", () => {
    const row = {
      id: 'r1', fix_attempt_id: 'theirs', status: 'completed', verdict: 'hold', head_sha: 'bbb',
      summary: 'their summary', findings: [{ title: 'their finding' }], fixes_report: 'their report', risk: 'high',
      scope_creep: 'their scope', needs_human_decision: 'their question', comment_url: 'https://example.com/theirs', skip_reason: null as string | null, members: [{ report_id: 'their-report', outcome: 'x', note: 'their note' }],
    }
    const gate = (attemptIds: string[]) =>
      decidePrGate({ rows: [row as never], attemptIds, error: null }, 'bbb', { override: false, overrideReason: null, confirmPendingReview: false, authMethod: 'jwt', role: 'owner' })
    const other = gate(['mine'])
    expect(other).toMatchObject({ ok: false, code: 'REVIEW_HOLD', review: { state: 'hold', verdict: 'hold', headSha: 'bbb', fixAttemptId: null } })
    expect(JSON.stringify(other)).not.toMatch(/their/)
    row.skip_reason = 'round_cap'
    row.status = 'skipped'
    expect(gate(['mine'])).toMatchObject({ review: { skipReason: 'round_cap' } })
    expect(gate(['theirs'])).toMatchObject({ review: { fixAttemptId: 'theirs', summary: 'their summary' } })
  })

  it('never moves the PR back to an older attempt', async () => {
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'newer', project_id: 'p1', report_id: REPORT, pr_url: PR, created_at: '2026-11-30T10:00:00Z' },
        { id: 'older', project_id: 'p1', report_id: REPORT, pr_url: null, created_at: '2026-11-29T10:00:00Z' },
      ],
    })
    await takeOverPrFromSameReport(db as never, { attemptId: 'older', projectId: 'p1', reportId: REPORT, agent: 'cursor_cloud' }, PR)
    expect(db.table('fix_attempts').find((r) => r.id === 'newer')).toMatchObject({ pr_url: PR })
  })

  it("never takes another report's PR", async () => {
    const db = makeFakeDb({
      fix_attempts: [
        { id: 'other', project_id: 'p1', report_id: 'another-report', pr_url: PR },
        { id: 'new', project_id: 'p1', report_id: REPORT, pr_url: null },
      ],
    })
    await takeOverPrFromSameReport(db as never, { attemptId: 'new', projectId: 'p1', reportId: REPORT, agent: 'cursor_cloud' }, PR)
    expect(db.table('fix_attempts').find((r) => r.id === 'other')).toMatchObject({ pr_url: PR })
  })
})

// 2026-12-17..20: three of three retries pushed their fix to the bug's open PR and were filed as failed.
describe('a retry that pushed to its open PR', () => {
  const PR = 'https://github.com/o/r/pull/7'
  const BRANCH = 'cursor/mushi-mushi-fix-0f7f2b1a-6a1b'
  const REF = { branch_name: BRANCH, dispatched_at: '2026-12-19T20:18:15.284Z' }
  const openPr = { id: 'old', pr_url: PR, pr_state: 'draft', merged_at: null, branch_name: BRANCH }
  const attemptDb = (ref: Record<string, unknown>) =>
    createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: { external_agent_ref: ref } }
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: [{ id: 'fa-1' }] }
      return { data: null }
    })
  const find = (commits: Array<{ committedAt: string; parentCount: number }> | null, ref: Record<string, unknown> = REF, pr: Record<string, unknown> = openPr) =>
    findContinuedPr(attemptDb(ref).db, TARGET, { loadPrs: async () => [pr as never], loadCommits: async () => commits })
  const fixCommit = { committedAt: '2026-12-19T20:22:49Z', parentCount: 1 }

  it('finds the PR when it gained a commit since the dispatch', async () => {
    expect(await find([{ committedAt: '2026-12-19T08:10:41Z', parentCount: 1 }, fixCommit])).toEqual({ kind: 'pushed', prUrl: PR, branch: BRANCH })
  })

  it('a merge from main, an older commit or an unreadable PR is not a result', async () => {
    expect(await find([{ committedAt: '2026-12-19T20:19:36Z', parentCount: 2 }])).toEqual({ kind: 'none' })
    expect(await find([{ committedAt: '2026-12-19T08:10:41Z', parentCount: 1 }])).toEqual({ kind: 'none' })
    expect(await find(null)).toEqual({ kind: 'none' })
  })

  it('never claims a closed PR, a PR on another branch, or the PR of a branch-only run', async () => {
    expect(await find([fixCommit], REF, { ...openPr, pr_state: 'closed' })).toEqual({ kind: 'none' })
    expect(await find([fixCommit], { ...REF, branch_name: 'mushi/fix-0f7f2b' })).toEqual({ kind: 'none' })
    expect(await find([fixCommit], { ...REF, auto_create_pr: false })).toEqual({ kind: 'none' })
  })

  it('a GitHub error is unread, not "none"', async () => {
    const res = await findContinuedPr(attemptDb(REF).db, TARGET, {
      loadPrs: async () => [openPr as never],
      loadCommits: async () => { throw new Error('pull commits fetch 502') },
    })
    expect(res).toEqual({ kind: 'unread', reason: 'pull commits fetch 502' })
  })

  it('closes the retry as done and leaves the PR and its review with the attempt that opened it', async () => {
    const { db, queries } = attemptDb(REF)
    const takeOverPr = vi.fn(async () => {})
    const res = await applyCloudAgentOutcome(
      db,
      TARGET,
      { kind: 'completed_no_pr', summary: 'Web sign-in now returns to the tool.', branch: 'cursor/never-pushed-2c4e' },
      { continuedPr: async () => ({ kind: 'pushed', prUrl: PR, branch: BRANCH }), takeOverPr },
    )
    expect(res).toEqual({ applied: true })
    expect(takeOverPr).not.toHaveBeenCalled()
    const close = findQueries(queries, 'fix_attempts', 'update')[0]
    expect(close.payload).toMatchObject({ status: 'completed_no_pr', branch_name: BRANCH })
    expect(close.payload).not.toHaveProperty('failure_category')
    expect(close.payload).not.toHaveProperty('pr_url')
    expect(findQueries(queries, 'fix_dispatch_jobs', 'update')[0].payload).toMatchObject({ status: 'completed', pr_url: PR })
    expect(findQueries(queries, 'reports', 'update')[0].payload).toEqual({ processing_error: null })
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ status: 'ok', label: 'Agent pushed to pull request #7, which was already open', detail: PR })
    expect(findQueries(queries, 'fix_reviews')).toHaveLength(0)
    expect(mocks.notifyTeamFixEvent).not.toHaveBeenCalled()
  })

  it("the agent's own verdict wins over a commit on the PR", async () => {
    const { db, queries } = attemptDb(REF)
    const continuedPr = vi.fn(async () => ({ kind: 'pushed' as const, prUrl: PR, branch: BRANCH }))
    await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'Mushi verdict: needs_human. Needs a product decision.' }, { continuedPr })
    expect(continuedPr).not.toHaveBeenCalled()
    expect(findQueries(queries, 'fix_attempts', 'update')[0].payload).toMatchObject({ failure_category: 'needs_human' })
  })

  it('leaves the attempt open when GitHub did not answer, so the next tick asks again', async () => {
    const { db, queries } = attemptDb(REF)
    const res = await applyCloudAgentOutcome(db, TARGET, { kind: 'completed_no_pr', summary: 'x' }, { continuedPr: async () => ({ kind: 'unread', reason: '502' }) })
    expect(res).toEqual({ applied: false, reason: 'pr_unread' })
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(0)
  })
})

// EU AI Act Art. 50: a PR a cloud agent opened in its vendor's name is marked AI-generated.
describe('discloseCloudPr', () => {
  const PR_URL = 'https://github.com/acme/shop/pull/42'
  const db = () => makeFakeDb({ project_repos: [{ project_id: 'p1', repo_url: 'https://github.com/acme/shop', github_app_installation_id: 7 }] })

  function fakeGithub(body: string | null) {
    const calls: Array<{ url: string; method: string; body: unknown }> = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
      if ((init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ body }), { status: 200 })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    return { calls, fetchImpl }
  }

  afterEach(() => mocks.resolveProjectGithubToken.mockReset().mockResolvedValue(null))

  it('adds the label and puts the line first in the description', async () => {
    mocks.installationIdForRepo.mockResolvedValueOnce(7)
    mocks.resolveProjectGithubToken.mockResolvedValue('tok')
    const gh = fakeGithub('Fixes the cart total.')
    await discloseCloudPr(db() as never, { projectId: 'p1' }, PR_URL, gh.fetchImpl)
    expect(mocks.resolveProjectGithubToken).toHaveBeenCalledWith(expect.anything(), 'p1', 7)
    expect(gh.calls[0]).toEqual({ url: 'https://api.github.com/repos/acme/shop/issues/42/labels', method: 'POST', body: { labels: ['ai-generated'] } })
    const patch = gh.calls.find((c) => c.method === 'PATCH')
    expect(patch?.url).toBe('https://api.github.com/repos/acme/shop/pulls/42')
    expect((patch?.body as { body: string }).body).toMatch(/^> \*\*AI-generated\.\*\* .*\n\nFixes the cart total\.$/s)
  })

  it('names the Cursor account that paid on a private repository only', async () => {
    const bodyFor = async (isPrivate: boolean | undefined) => {
      mocks.resolveProjectGithubToken.mockResolvedValue('tok')
      const patched: string[] = []
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') patched.push((JSON.parse(String(init.body)) as { body: string }).body)
        return new Response(JSON.stringify({ body: 'Fixes the cart total.', ...(isPrivate === undefined ? {} : { base: { repo: { private: isPrivate } } }) }), { status: 200 })
      }) as unknown as typeof fetch
      const world = makeFakeDb({
        project_repos: [{ project_id: 'p1', repo_url: 'https://github.com/acme/shop', github_app_installation_id: 7 }],
        fix_attempts: [{ id: 'fa', external_agent_ref: { key_id: 'k', key_label: 'Second account' } }],
      })
      await discloseCloudPr(world as never, { projectId: 'p1', attemptId: 'fa' }, PR_URL, fetchImpl)
      return patched[0]
    }
    expect(await bodyFor(true)).toContain('Cursor account that paid: `Second account`')
    expect(await bodyFor(false)).not.toContain('Second account')
    expect(await bodyFor(undefined)).not.toContain('Second account')
  })

  it('leaves a description that already says it alone', async () => {
    mocks.resolveProjectGithubToken.mockResolvedValue('tok')
    const gh = fakeGithub('> **AI-generated.** An AI coding agent wrote this change for Mushi Mushi.\n\nx')
    await discloseCloudPr(db() as never, { projectId: 'p1' }, PR_URL, gh.fetchImpl)
    expect(gh.calls.map((c) => c.method)).toEqual(['POST', 'GET'])
  })

  it('does nothing without a token or a PR URL', async () => {
    const gh = fakeGithub('x')
    await discloseCloudPr(db() as never, { projectId: 'p1' }, PR_URL, gh.fetchImpl)
    mocks.resolveProjectGithubToken.mockResolvedValue('tok')
    await discloseCloudPr(db() as never, { projectId: 'p1' }, 'https://example.com/not-a-pr', gh.fetchImpl)
    expect(gh.calls).toEqual([])
  })
})

describe('cursorKeyForNewWork: "Take turns between these accounts" (ADR 0109, 2026-12-07)', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 7, h)).toISOString()
  const full = { at: new Date(Date.now() - 60_000).toISOString(), first: 99, other: 99, total: null, resetAt: null, onDemand: null, firstModels: null, plan: null }
  const metered = { ...full, first: 10, other: 10 }
  // The app's own unmetered account, its organization's, and one nobody ticked.
  const rows = (o: Record<string, Record<string, unknown>> = {}) => [
    { id: 'app', priority: 50, project_id: PROJECT, organization_id: null, last_used_at: at(1), usage_reading: null, ...o.app },
    { id: 'org', priority: 100, project_id: null, organization_id: 'org-1', last_used_at: at(2), usage_reading: metered, ...o.org },
    { id: 'other', priority: 1, project_id: null, organization_id: 'org-1', last_used_at: null, usage_reading: metered },
  ]
  const world = (ids: string[] | null, keys = rows(), exhausted: string[] = [], settingsError: unknown = null) =>
    createFakeDb((q) => {
      if (q.table === 'project_settings') return settingsError && (q.columns ?? '').includes('cursor_turn_key_ids') ? { data: null, error: settingsError } as never : { data: { cursor_turn_key_ids: ids } }
      if (q.table !== 'byok_keys' || q.op !== 'select') return { data: null }
      return (q.columns ?? '').includes('usage_reading') ? { data: keys } : { data: exhausted.map((id) => ({ id })) }
    }).db
  beforeEach(() => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_app', keyId: 'app', shared: false })
    mocks.resolveLlmKeys.mockResolvedValue(['app', 'org', 'other'].map((id) => ({ source: 'byok', key: `crsr_${id}`, keyId: id })))
  })

  it('off: the usual order. On: the ticked account that paid longest ago, across tiers, metered or not', async () => {
    expect(await cursorKeyForNewWork(world(null), PROJECT)).toMatchObject({ keyId: 'other' })
    const on = ['app', 'org']
    expect(await cursorKeyForNewWork(world(on), PROJECT)).toMatchObject({ keyId: 'app', key: 'crsr_app' })
    expect(await cursorKeyForNewWork(world(on, rows({ app: { last_used_at: at(3) } })), PROJECT)).toMatchObject({ keyId: 'org', key: 'crsr_org' })
  })

  it('skips a ticked account that is used up or at its cap, and never bills one nobody ticked', async () => {
    const on = ['app', 'org']
    expect(await cursorKeyForNewWork(world(on, rows(), ['app']), PROJECT)).toMatchObject({ keyId: 'org' })
    expect(await cursorKeyForNewWork(world(on, rows({ app: { last_used_at: at(3) }, org: { usage_reading: full } })), PROJECT)).toMatchObject({ keyId: 'app' })
    expect(await cursorKeyForNewWork(world(on, rows({ org: { usage_reading: full } }), ['app']), PROJECT)).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Cursor must not be called') }))
    await expect(getCloudAgentAdapter('cursor_cloud')!.dispatch({
      db: world(on, rows({ org: { usage_reading: full } }), ['app']), projectId: PROJECT, reportId: REPORT, dispatchId: 'd-1', attemptId: 'fa-1', repoUrl: 'https://github.com/o/r', baseRef: 'main', prompt: 'fix it',
    })).rejects.toThrow(/^The Cursor run did not start: none of the accounts that take turns/)
  })

  it('an unreadable setting stops the pick; before the migration it counts as off', async () => {
    await expect(cursorKeyForNewWork(world(null, rows(), [], { code: '57014', message: 'timeout' }), PROJECT)).rejects.toThrow(/take turns/)
    expect(await cursorKeyForNewWork(world(null, rows(), [], { code: '42703', message: 'no column' }), PROJECT)).toMatchObject({ keyId: 'other' })
  })
})

describe('cursorKeyForNewWork: keys ordered by what each account still has (ADR 0109)', () => {
  const reading = (o: Record<string, unknown>) => ({ at: new Date(Date.now() - 60_000).toISOString(), first: 40, other: 40, total: null, resetAt: new Date(Date.now() + 10 * 86_400_000).toISOString(), onDemand: { enabled: false, spentCents: 0 }, firstModels: null, plan: null, ...o })
  function poolDb(rows: Array<{ id: string; priority: number; usage_reading: unknown }>, exhausted: string[] = []) {
    return createFakeDb((q) => {
      if (q.table !== 'byok_keys' || q.op !== 'select') return { data: null }
      if ((q.columns ?? '').includes('usage_reading')) return { data: rows.map((r) => ({ ...r, project_id: PROJECT, organization_id: null })) }
      return { data: exhausted.map((id) => ({ id })) }
    })
  }
  beforeEach(() => {
    mocks.resolveLlmKey.mockResolvedValue({ source: 'byok', key: 'crsr_a', keyId: 'ayako', shared: false })
    mocks.resolveLlmKeys.mockResolvedValue([
      { source: 'byok', key: 'crsr_a', keyId: 'ayako' },
      { source: 'byok', key: 'crsr_s', keyId: 'spare' },
    ])
  })

  it('at the same priority, the account that resets first pays; a set priority wins', async () => {
    const soon = new Date(Date.now() + 86_400_000).toISOString()
    const same = poolDb([{ id: 'ayako', priority: 1, usage_reading: reading({}) }, { id: 'spare', priority: 1, usage_reading: reading({ resetAt: soon }) }])
    expect(await cursorKeyForNewWork(same.db, PROJECT)).toMatchObject({ keyId: 'spare', key: 'crsr_s' })
    const ordered = poolDb([{ id: 'ayako', priority: 1, usage_reading: reading({}) }, { id: 'spare', priority: 2, usage_reading: reading({ resetAt: soon }) }])
    expect(await cursorKeyForNewWork(ordered.db, PROJECT)).toMatchObject({ keyId: 'ayako' })
  })

  it('a key whose account is at its cap is skipped, and is never the last resort', async () => {
    const full = reading({ first: 99, other: 99 })
    const one = poolDb([{ id: 'ayako', priority: 1, usage_reading: full }, { id: 'spare', priority: 2, usage_reading: null }])
    expect(await cursorKeyForNewWork(one.db, PROJECT)).toMatchObject({ keyId: 'spare' })
    const both = poolDb([{ id: 'ayako', priority: 1, usage_reading: full }, { id: 'spare', priority: 2, usage_reading: full }])
    expect(await cursorKeyForNewWork(both.db, PROJECT)).toBeNull()
  })
})

describe('cancelling a fix still in its plan step (ADR 0140)', () => {
  it("stops the planner's run with the key that started it, and cancels the attempt", async () => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: { fix_plan: { status: 'running', agent_id: 'bc-plan', run_id: 'run-plan', key_id: 'kenji' } } }
      if (q.table === 'byok_keys') return { data: { vault_secret_id: 'sec-1', provider_slug: 'cursor' } }
      return { data: null }
    })
    ;(db as unknown as { rpc: unknown }).rpc = async () => ({ data: 'crsr_kenji', error: null })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"id":"run-plan"}', { status: 200 }))
    const out = await cancelCloudAgentAttempt(db, { attemptId: 'a1', projectId: 'p1', kind: 'cursor_cloud', externalAgentId: null, externalRunId: null })
    expect(out.vendorCancelled).toBe(true)
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/v1/agents/bc-plan/runs/run-plan/cancel')
    expect(findQueries(queries, 'fix_attempts', 'update')[0]!.payload).toMatchObject({ status: 'cancelled' })
    fetchSpy.mockRestore()
  })

  it('reads no planner before the migration and still cancels', async () => {
    const { db, queries } = createFakeDb((q) => (q.table === 'fix_attempts' && q.op === 'select' ? { error: { code: '42703', message: 'column fix_attempts.fix_plan does not exist' } } : { data: null }))
    const out = await cancelCloudAgentAttempt(db, { attemptId: 'a1', projectId: 'p1', kind: 'cursor_cloud' })
    expect(out.vendorCancelled).toBe(false)
    expect(findQueries(queries, 'fix_attempts', 'update')).toHaveLength(1)
  })
})

describe('onlyOtherPoolSpent: a full other pool does not lock the Cursor pool (2026-12-19)', () => {
  const caps = { first: 97, other: 98 }
  const usage = (first: number | null, other: number | null) => ({ at: '2026-12-19T07:08:02Z', first, other, total: null, resetAt: '2026-12-19T07:24:42Z', onDemand: null, firstModels: ['composer-2', 'grok-4.7', 'grok-4.7-xhigh'], plan: null }) as never
  it('marks only the other pool when Claude is refused and the Cursor pool has room', () => {
    expect(onlyOtherPoolSpent('claude-sonnet-5-5?context=1m', usage(83.4, 100), caps)).toBe(true)
    expect(onlyOtherPoolSpent('gpt-6.1-terra', usage(83.4, 100), caps)).toBe(true)
  })
  it('rests the whole key when a Cursor-pool model is refused, or the Cursor pool is at its cap or unread', () => {
    expect(onlyOtherPoolSpent('grok-4.7?reasoning_effort=xhigh', usage(83.4, 100), caps)).toBe(false)
    expect(onlyOtherPoolSpent('auto', usage(83.4, 100), caps)).toBe(false)
    expect(onlyOtherPoolSpent('claude-sonnet-5-5', usage(97.2, 100), caps)).toBe(false)
    expect(onlyOtherPoolSpent('claude-sonnet-5-5', usage(null, 100), caps)).toBe(false)
    expect(onlyOtherPoolSpent('claude-sonnet-5-5', null, caps)).toBe(false)
    expect(onlyOtherPoolSpent(null, usage(83.4, 100), caps)).toBe(false)
  })
})
