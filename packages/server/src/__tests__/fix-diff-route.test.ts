/**
 * FILE: fix-diff-route.test.ts
 * PURPOSE: GET /v1/admin/fixes/:id/diff (ADR 0132) hands repo contents to the
 *          caller, so it serves only a PR in one of the app's connected repos
 *          (C1, ADR 0088), never through the platform token, and only to a
 *          member of the app. Also: a console view under a headless user agent
 *          is stored as automation, never as a person's read.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const P = '1000000f-0000-4000-8000-0000000000cc'
const FIX = '3000000f-0000-4000-8000-0000000000cc'

const mocks = vi.hoisted(() => ({
  token: vi.fn(),
  files: vi.fn(),
  allowed: { value: true },
}))

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'user-1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  userCanAccessProject: async () => ({ allowed: mocks.allowed.value }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  installationIdForAttempt: async () => null,
  resolveProjectGithubToken: (...a: unknown[]) => mocks.token(...a),
  fetchPullRequestFiles: (...a: unknown[]) => mocks.files(...a),
}))

let app: Hono
beforeAll(async () => {
  const { registerFixAttentionRoutes } = await import('../../supabase/functions/api/routes/fix-attention.ts')
  app = new Hono()
  registerFixAttentionRoutes(app as never)
})

function seed(prUrl: string) {
  db = makeFakeDb({
    fix_attempts: [{ id: FIX, project_id: P, pr_url: prUrl, commit_sha: 'h1', repo_id: null, combined_into: null }],
    project_repos: [{ project_id: P, repo_url: 'https://github.com/acme/app', is_primary: true }],
    project_settings: [{ project_id: P }],
  })
}

beforeEach(() => {
  mocks.allowed.value = true
  mocks.token.mockReset().mockResolvedValue('gh-token')
  mocks.files.mockReset().mockResolvedValue({ files: [{ filename: 'src/auth/a.ts', status: 'modified', additions: 1, deletions: 0, patch: '+x' }], complete: true })
  seed('https://github.com/acme/app/pull/7')
})

describe('GET /v1/admin/fixes/:id/diff', () => {
  it('returns the files of a PR in a connected repo, read without the platform token', async () => {
    const res = await app.request(`/v1/admin/fixes/${FIX}/diff`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { files: Array<{ filename: string; patch: string }>; complete: boolean } }
    expect(body.data.files[0]).toMatchObject({ filename: 'src/auth/a.ts', patch: '+x' })
    expect(body.data.complete).toBe(true)
    expect(mocks.token.mock.calls[0]![3]).toMatchObject({ allowEnvFallback: false })
  })

  it("refuses a PR outside the app's repositories and never reads GitHub", async () => {
    seed('https://github.com/someone-else/private/pull/3')
    const res = await app.request(`/v1/admin/fixes/${FIX}/diff`)
    expect(res.status).toBe(403)
    expect(mocks.files).not.toHaveBeenCalled()
  })

  it('says GitHub is not connected when no project token exists', async () => {
    mocks.token.mockResolvedValue(null)
    const res = await app.request(`/v1/admin/fixes/${FIX}/diff`)
    expect(res.status).toBe(409)
    expect(mocks.files).not.toHaveBeenCalled()
  })

  it('answers not found to a non-member', async () => {
    mocks.allowed.value = false
    const res = await app.request(`/v1/admin/fixes/${FIX}/diff`)
    expect(res.status).toBe(404)
  })
})

describe('POST /v1/admin/fixes/:id/attention', () => {
  const post = (body: Record<string, unknown>) =>
    app.request(`/v1/admin/fixes/${FIX}/attention`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

  it("stores a headless browser's view as automation, a plain one as a person", async () => {
    await post({ viewId: 'viewaaaaaaaa', dwellMs: 120_000, automationSignals: { webdriver: false, headless: true } })
    await post({ viewId: 'viewbbbbbbbb', dwellMs: 120_000 })
    const rows = db.tables.fix_attention_events ?? []
    expect(rows.find((r) => r.external_id === 'view:viewaaaaaaaa')).toMatchObject({ actor_kind: 'automation' })
    expect(rows.find((r) => r.external_id === 'view:viewbbbbbbbb')).toMatchObject({ actor_kind: 'person', dwell_bucket: 'lt5m', head_sha: 'h1' })
  })

  it('a read (a minute or more) frees the queue row the gate blocked; a glance does not', async () => {
    const blocked = { id: 'q1', fix_attempt_id: FIX, state: 'blocked', detail: 'Open the diff and read it before merging this change: it touches sign-in. A review on GitHub counts too.' }
    db = makeFakeDb({ fix_attempts: [{ id: FIX, project_id: P, commit_sha: 'h1', combined_into: null }], fix_merge_queue: [{ ...blocked }] })
    await post({ viewId: 'viewdddddddd', dwellMs: 20_000 })
    expect(db.table('fix_merge_queue')[0]!.state).toBe('blocked')
    await post({ viewId: 'vieweeeeeeee', dwellMs: 75_000 })
    expect(db.table('fix_merge_queue')[0]!.state).toBe('queued')
  })

  it("records a combined fix member's view against the lead's head (ADR 0111)", async () => {
    db = makeFakeDb({
      fix_attempts: [
        { id: FIX, project_id: P, pr_url: null, commit_sha: null, combined_into: '3000000f-0000-4000-8000-0000000000dd' },
        { id: '3000000f-0000-4000-8000-0000000000dd', project_id: P, commit_sha: 'lead-head' },
      ],
    })
    await post({ viewId: 'viewcccccccc', dwellMs: 90_000 })
    expect((db.tables.fix_attention_events ?? [])[0]).toMatchObject({ fix_attempt_id: FIX, head_sha: 'lead-head' })
  })
})
