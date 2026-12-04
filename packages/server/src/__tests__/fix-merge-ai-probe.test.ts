/**
 * After an AI and agents fix merges (ADR 0101), Mushi re-scans the repo. An
 * endpoint probe finding (ADR 0107) is not re-scanned: a probe right after the
 * merge would hit the old deploy, so the console asks for a re-run once the
 * fix is live.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({ invokeAiScan: vi.fn() }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ fetchPullRequest: vi.fn(), markPullRequestReady: vi.fn(async () => ({ ok: true })), parseGithubRepoUrl: vi.fn(), updatePullRequestBranch: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/ai-scan/invoke.ts', () => ({ invokeAiScan: (...a: unknown[]) => mocks.invokeAiScan(...a) }))

import { finalizeFixMerge } from '../../supabase/functions/_shared/fix-merge.ts'

const ATTEMPT = { id: 'fa-1', project_id: 'proj-1', report_id: 'rep-1', agent: 'claude_code', branch: 'b', commit_sha: 'abc1234', pr_url: 'https://github.com/acme/app/pull/12', pr_number: 12, merged_at: null }

function db(patternKey: string) {
  return createFakeDb((q) => {
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: { id: 'rep-1', status: 'classified', reporter_token_hash: null, source: 'ai_scan', pattern_key: patternKey } }
    return { data: null }
  }).db
}

describe('after an AI fix merges', () => {
  it('re-scans the repo for a repo finding, and not for an endpoint probe finding', async () => {
    await finalizeFixMerge(db('ai_scan:mcp_unpinned:.mcp.json:a:x') as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12 })
    expect(mocks.invokeAiScan).toHaveBeenCalledWith('proj-1', 'fix_merged')
    mocks.invokeAiScan.mockClear()
    await finalizeFixMerge(db('ai_probe:probe_injection:api.example.com') as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12 })
    expect(mocks.invokeAiScan).not.toHaveBeenCalled()
  })
})
