/**
 * FILE: packages/server/src/__tests__/fix-merged-at.test.ts
 * PURPOSE: fix_attempts.merged_at is GitHub's merge time, not the moment
 *          Mushi noticed the merge (completeness gap #10 review).
 *
 *          report-deploy-live places each deploy_drift run before or after
 *          merged_at. Without the GitHub App, ci-sync notices a merge minutes
 *          later, so a noticed-at stamp would file a collector run taken
 *          inside that lag as "before the merge" and call a live fix not live.
 *          Every path that has GitHub's `merged_at` passes it through.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  updatePullRequestBranch: vi.fn(),
  fetchPullRequest: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  fetchPullRequest: (...args: unknown[]) => mocks.fetchPullRequest(...args),
  markPullRequestReady: vi.fn(async () => ({ ok: true })),
  parseGithubRepoUrl: vi.fn(),
  updatePullRequestBranch: (...args: unknown[]) => mocks.updatePullRequestBranch(...args),
}))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))

import { finalizeFixMerge, mergeGithubPullRequest, resolveMergedAt } from '../../supabase/functions/_shared/fix-merge.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const read = (rel: string) => readFileSync(resolve(FUNCTIONS, rel), 'utf8')

const ATTEMPT = {
  id: 'fa-1',
  project_id: 'proj-1',
  report_id: 'rep-1',
  agent: 'claude_code',
  branch: 'bugfix/x',
  commit_sha: 'abc1234',
  pr_url: 'https://github.com/acme/app/pull/12',
  pr_number: 12,
  merged_at: null,
}

function scripted() {
  return createFakeDb((q) => {
    if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
    if (q.table === 'reports' && q.op === 'select') return { data: { id: ATTEMPT.report_id, status: 'fixed', reporter_token_hash: null } }
    return { data: null }
  })
}

function mergedAtWritten(queries: ReturnType<typeof scripted>['queries']): unknown {
  const update = findQueries(queries, 'fix_attempts', 'update').find((q) => (q.payload as { merged_at?: unknown }).merged_at !== undefined)
  return (update?.payload as { merged_at?: unknown } | undefined)?.merged_at
}

describe('resolveMergedAt', () => {
  const NOW = new Date('2026-10-03T12:00:00Z')

  it('keeps GitHub\'s merge time when it is a real past time', () => {
    expect(resolveMergedAt('2026-10-03T11:47:12Z', NOW)).toBe('2026-10-03T11:47:12.000Z')
  })

  it('falls back to now for a missing, unparseable or future time', () => {
    expect(resolveMergedAt(null, NOW)).toBe(NOW.toISOString())
    expect(resolveMergedAt(undefined, NOW)).toBe(NOW.toISOString())
    expect(resolveMergedAt('not a date', NOW)).toBe(NOW.toISOString())
    expect(resolveMergedAt('2026-10-03T12:30:00Z', NOW)).toBe(NOW.toISOString())
  })
})

describe('finalizeFixMerge', () => {
  it('stores GitHub\'s merged_at, not the time Mushi noticed the merge', async () => {
    const { db, queries } = scripted()
    await finalizeFixMerge(db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12, mergedAt: '2026-10-03T03:20:00Z' })
    expect(mergedAtWritten(queries)).toBe('2026-10-03T03:20:00.000Z')
  })

  it('stores the current time when the caller has no GitHub merge time', async () => {
    const before = Date.now()
    const { db, queries } = scripted()
    await finalizeFixMerge(db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12 })
    const written = Date.parse(String(mergedAtWritten(queries)))
    expect(written).toBeGreaterThanOrEqual(before)
    expect(written).toBeLessThanOrEqual(Date.now())
  })

  // 2026-12-06: three reports were closed with fixed_at and nothing that said how or by which PR.
  it('a close says how and by which PR: the release that shipped it, or the fix PR itself', async () => {
    const open = () =>
      createFakeDb((q) => {
        if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
        if (q.table === 'reports' && q.op === 'select') return { data: { id: ATTEMPT.report_id, status: 'fixing', reporter_token_hash: null } }
        return { data: null }
      })
    const closeOf = (queries: ReturnType<typeof open>['queries']) =>
      findQueries(queries, 'reports', 'update').map((q) => q.payload as Record<string, unknown>).find((p) => p.status === 'fixed')
    const viaRelease = open()
    await finalizeFixMerge(viaRelease.db as never, ATTEMPT, {
      prUrl: ATTEMPT.pr_url,
      prNumber: 12,
      shippedVia: { number: 40, url: 'https://github.com/acme/app/pull/40', evidence: 'commit' },
    })
    expect(closeOf(viaRelease.queries)).toMatchObject({ closed_via: 'automatic', fix_pr_url: 'https://github.com/acme/app/pull/40', fix_branch: 'bugfix/x' })
    const byPerson = open()
    await finalizeFixMerge(byPerson.db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12, actorUserId: 'user-1' })
    expect(closeOf(byPerson.queries)).toMatchObject({ closed_via: 'person', fix_pr_url: ATTEMPT.pr_url })
  })
})

// 2026-12-07: held fix #1414 shipped inside batch #1418 and its timeline said a plain "Shipped in #1418" (fold-holds.ts).
// 2026-12-10 (D22): only a person's "fine" from the console, on the shipped head, counts as deciding.
describe('a fix shipped inside a batch past a hold', () => {
  type Decision = Record<string, unknown> | null
  const fine = { fix_attempt_id: ATTEMPT.id, outcome: 'fine', evidence: 'person_verified', head_sha: ATTEMPT.commit_sha, decided_at: '2026-12-10T00:00:00Z' }
  const ship = async (verdict: string | null, decision: Decision) => {
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'fix_attempts' && q.op === 'update') return { data: { id: ATTEMPT.id } }
      if (q.table === 'reports' && q.op === 'select') return { data: { id: ATTEMPT.report_id, status: 'fixing', reporter_token_hash: null } }
      if (q.table === 'fix_reviews') return { data: verdict ? { verdict } : null }
      if (q.table === 'fix_hold_decisions' && q.op === 'select') return { data: decision }
      // The ADR 0124 record is never read as a hold decision (a GitHub login may be an agent with the owner's token).
      if (q.table === 'fix_decisions' && q.op === 'select') return { data: { fix_attempt_id: ATTEMPT.id, decided_by_kind: 'person', actor_evidence: 'github_login' } }
      return { data: null }
    })
    await finalizeFixMerge(db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12, shippedVia: { number: 40, url: 'https://github.com/acme/app/pull/40', evidence: 'confirmed' } })
    return findQueries(queries, 'fix_events', 'insert').map((q) => q.payload as Record<string, unknown>).find((p) => p.dedupe_key === `release_ship:${ATTEMPT.id}`)
  }

  it('says it shipped past the hold with no person deciding', async () => {
    expect(await ship('hold', null)).toMatchObject({
      status: 'pending',
      label: "Shipped in #40 past the AI review's hold: no person decided",
      payload: { merged_via_pr_number: 40, past_review: 'hold', person_decided: false },
    })
  })

  it('a GitHub login, a fold agent, an older commit or an automated console is no person deciding', async () => {
    // The old rule counted any decided_by_kind 'person' row (a GitHub login may be an agent with the owner's token).
    expect(await ship('hold', null)).toMatchObject({ status: 'pending' })
    expect(await ship('hold', { ...fine, head_sha: 'older00' })).toMatchObject({ status: 'pending' })
    expect(await ship('fix_first', { ...fine, evidence: 'console_automation' })).toMatchObject({ status: 'pending' })
  })

  it('says so when a person said it needs a fix', async () => {
    expect(await ship('hold', { ...fine, outcome: 'needs_fix' })).toMatchObject({
      status: 'pending',
      label: 'Shipped in #40 though a person said it needs a fix',
      payload: { past_review: 'hold', person_said: 'needs_fix' },
    })
  })

  it('is ok when the review said merge, or a person cleared the hold on this head', async () => {
    expect(await ship('merge', null)).toMatchObject({ status: 'ok', label: 'Shipped in #40' })
    expect(await ship('fix_first', fine)).toMatchObject({ status: 'ok', label: 'Shipped in #40; a person decided the AI review\'s "fix first"' })
    expect(await ship(null, null)).toMatchObject({ status: 'ok', label: 'Shipped in #40' })
  })
})

describe('mergeGithubPullRequest', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    mocks.fetchPullRequest.mockReset()
    mocks.updatePullRequestBranch.mockReset()
  })

  it('returns GitHub\'s merge time for a PR that was already merged', async () => {
    mocks.fetchPullRequest.mockResolvedValue({ number: 12, draft: false, state: 'closed', merged: true, mergedAt: '2026-10-02T22:10:00Z' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Pull Request has already been merged' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(out).toMatchObject({ merged: true, alreadyMerged: true, mergedAt: '2026-10-02T22:10:00Z' })
  })

  // GitHub also says "not mergeable" for conflicts and failing required
  // checks. Reading that as merged marked the report Fixed and billed a
  // fixes_succeeded for a PR that never landed.
  it('does not report a conflicting or blocked PR as merged', async () => {
    mocks.fetchPullRequest.mockResolvedValue({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Pull Request is not mergeable' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(out).toMatchObject({ merged: false, alreadyMerged: false, message: 'Pull Request is not mergeable' })
  })

  it('trusts the PR state when GitHub says "not mergeable" for a PR that did merge', async () => {
    mocks.fetchPullRequest
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'closed', merged: true, mergedAt: '2026-10-02T22:10:00Z' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Pull Request is not mergeable' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(out).toMatchObject({ merged: true, alreadyMerged: true, mergedAt: '2026-10-02T22:10:00Z' })
  })

  // ADR 0030: the merge pins the commit the review gate saw.
  it('sends the checked head SHA, and reports a PR that moved since as headMoved', async () => {
    mocks.fetchPullRequest.mockResolvedValue({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ message: 'Head branch was modified. Review and try the merge again.' }), { status: 409 }))
    vi.stubGlobal('fetch', fetchSpy)
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12, { sha: 'abc123' })
    expect(JSON.parse(String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ sha: 'abc123' })
    expect(out).toMatchObject({ merged: false, alreadyMerged: false, headMoved: true })
  })

  // A repo that requires up-to-date branches refuses a behind PR with "N of N
  // required status checks are expected" (the console showed it raw).
  it('updates a behind branch and says why the merge waits', async () => {
    mocks.fetchPullRequest
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null, mergeableState: 'behind', headSha: 'h1' })
    mocks.updatePullRequestBranch.mockResolvedValue(true)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '3 of 3 required status checks are expected.' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(mocks.updatePullRequestBranch).toHaveBeenCalledWith('tok', { owner: 'acme', repo: 'app' }, 12, 'h1')
    expect(out).toMatchObject({ merged: false, alreadyMerged: false, behind: true })
    expect(out.message).toContain('Mushi updated it')
  })

  it('says to update on GitHub when a behind branch cannot be updated', async () => {
    mocks.fetchPullRequest
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null, mergeableState: 'behind', headSha: 'h1' })
    mocks.updatePullRequestBranch.mockResolvedValue(false)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '3 of 3 required status checks are expected.' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(out).toMatchObject({ merged: false, behind: true })
    expect(out.message).toContain('Update the branch on GitHub')
  })

  it('falls back to GitHub\'s message only when the PR cannot be re-read', async () => {
    mocks.fetchPullRequest
      .mockResolvedValueOnce({ number: 12, draft: false, state: 'open', merged: false, mergedAt: null })
      .mockRejectedValueOnce(new Error('pull fetch 502'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Pull Request is not mergeable' }), { status: 405 })))
    const out = await mergeGithubPullRequest('tok', { owner: 'acme', repo: 'app' }, 12)
    expect(out).toMatchObject({ merged: false, alreadyMerged: false })
  })
})

describe('every merge-detection path passes GitHub\'s merge time', () => {
  it('fetchPullRequest reads merged_at from the GitHub pull', () => {
    expect(read('_shared/github.ts')).toMatch(/mergedAt: body\.merged_at \?\? null,/)
  })

  it('ci-sync passes the polled PR\'s merged_at', () => {
    expect(read('_shared/ci-attempt-sync.ts')).toMatch(/finalizeFixMerge\(db, attempt, \{[\s\S]{0,200}?mergedAt: pr\.mergedAt \?\? null,/)
  })

  it('the pull_request webhook passes the payload\'s merged_at', () => {
    expect(read('webhooks-github-indexer/index.ts')).toMatch(/finalizeFixMerge\(db, attempt, \{[\s\S]{0,200}?mergedAt: payload\.pull_request\?\.merged_at \?\? null,/)
  })

  it('the console merge keeps GitHub\'s time for a PR that was already merged', () => {
    // The merge route's work moved to fix-merge-run.ts (shared with approvals, ADR 0088).
    expect(read('api/routes/fix-merge-run.ts')).toMatch(/mergedAt: mergeResult\.alreadyMerged \? mergeResult\.mergedAt \?\? null : null,/)
  })
})

describe('fixes_succeeded usage event source', () => {
  function sourceRecorded(queries: ReturnType<typeof scripted>['queries']): unknown {
    const insert = findQueries(queries, 'usage_events', 'insert')[0]
    return (insert?.payload as { metadata?: { source?: unknown } } | undefined)?.metadata?.source
  }

  it('records the path that saw the merge instead of always console_merge', async () => {
    for (const [meta, expected] of [
      [{ source: 'github_webhook' as const }, 'github_webhook'],
      [{ actorUserId: 'u-1' }, 'console_merge'],
      [{}, 'system'],
    ] as const) {
      const { db, queries } = scripted()
      await finalizeFixMerge(db as never, ATTEMPT, { prUrl: ATTEMPT.pr_url, prNumber: 12, ...meta })
      expect(sourceRecorded(queries)).toBe(expected)
    }
  })

  it('ci-sync and the pull_request webhook name themselves', () => {
    expect(read('_shared/ci-attempt-sync.ts')).toMatch(/finalizeFixMerge\(db, attempt, \{[\s\S]{0,240}?source: 'ci_sync',/)
    expect(read('webhooks-github-indexer/index.ts')).toMatch(/finalizeFixMerge\(db, attempt, \{[\s\S]{0,240}?source: 'github_webhook',/)
  })
})
