/**
 * FILE: sdk-upgrade-merge-gate.test.ts
 * PURPOSE: The SDK-upgrade merge goes through the one gated merge (ADR 0030,
 *          W1 of the final review of #534): a job whose PR is a held fix PR
 *          is refused and the job returns to "pr_opened"; an ordinary
 *          upgrade PR merges, pinned to its head.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000ee'
const USER = '2000000f-0000-4000-8000-0000000000ee'
const JOB = '4000000f-0000-4000-8000-0000000000ee'
const PR = 'https://github.com/acme/app/pull/42'

const mocks = vi.hoisted(() => ({ merge: vi.fn() }))
let db: FakeDb
let auditDown = false

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    // A console session: an SDK upgrade merges from the console only (ADR 0088).
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sdk-upgrade-runner.ts', () => ({ runSdkUpgradeJob: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    resolveProjectGithubToken: async () => 'gh-token',
    fetchPullRequest: async () => ({ number: 42, draft: false, state: 'open', merged: false, headSha: 'head42' }),
    // CI passed on the head and the PR bumps manifests only: the gates every merge gets (ADR 0088).
    readCommitChecks: async () => ({ runs: [{ name: 'test', status: 'completed', conclusion: 'success' }], statuses: [] }),
    fetchPullRequestFiles: async () => ({ files: [{ filename: 'package.json', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }], complete: true }),
  }
})
vi.mock('../../supabase/functions/_shared/fix-merge.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, mergeGithubPullRequest: (...a: unknown[]) => mocks.merge(...a) }
})
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, callerCanAccessProject: async () => ({ allowed: true, role: 'member' }) }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerSdkUpgradeRoutes } = await import('../../supabase/functions/api/routes/sdk-upgrade.ts')
  app = new Hono()
  registerSdkUpgradeRoutes(app as never)
})

beforeEach(() => {
  auditDown = false
  mocks.merge.mockReset().mockResolvedValue({ merged: true, alreadyMerged: false, sha: 'm42' })
})

function setup(reviews: Array<Record<string, unknown>>) {
  db = makeFakeDb({
    project_repos: [{ project_id: P, repo_url: 'https://github.com/acme/app', is_primary: true }],
    sdk_upgrade_jobs: [{ id: JOB, project_id: P, pr_url: PR, pr_state: 'open', commit_sha: 'c1', release_status: 'pr_opened' }],
    fix_attempts: [],
    fix_reviews: reviews,
  }, {
    failWrite: (table, op) => (auditDown && table === 'audit_logs' && op === 'insert' ? 'audit store unavailable' : null),
  })
}

const merge = async () => {
  const res = await app.request(`/v1/admin/projects/${P}/sdk-upgrade/${JOB}/merge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'squash' }),
  })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('POST /v1/admin/projects/:pid/sdk-upgrade/:id/merge — gated', () => {
  it('refuses a PR that a review holds, and leaves the job open', async () => {
    setup([{ id: 'rev', fix_attempt_id: 'fa-x', project_id: P, repo: 'acme/app', pr_number: 42, status: 'completed', verdict: 'hold', head_sha: 'head42', reviewed_at: '2026-10-21T00:00:00Z' }])
    const res = await merge()
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('REVIEW_HOLD')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(db.tables.sdk_upgrade_jobs[0]).toMatchObject({ release_status: 'pr_opened' })
  })

  it('merges an ordinary upgrade PR once CI passed, pinned to its head, after writing its audit row', async () => {
    setup([])
    const res = await merge()
    expect(res.status).toBe(200)
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    expect(mocks.merge.mock.calls[0][3]).toMatchObject({ sha: 'head42' })
    expect(db.tables.sdk_upgrade_jobs[0]).toMatchObject({ release_status: 'merged' })
    expect(db.tables.audit_logs).toEqual([
      // The route takes a console session only (jwtAuth, ADR 0088), so the row names the person.
      expect.objectContaining({ action: 'pull_request.merged', resource_id: JOB, actor_id: USER, actor_type: 'user', metadata: expect.objectContaining({ stage: 'requested' }) }),
    ])
  })

  it('does not merge when the audit row cannot be written (ADR 0090)', async () => {
    setup([])
    auditDown = true
    const res = await merge()
    expect(res.status).toBe(503)
    expect(res.json.error.code).toBe('AUDIT_UNAVAILABLE')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(db.tables.sdk_upgrade_jobs[0]).toMatchObject({ release_status: 'pr_opened' })
  })
})
