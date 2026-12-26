/**
 * FILE: dispatch-target-repo.test.ts
 * PURPOSE: POST /v1/admin/fixes/dispatch `targetRepoId`, driven through the
 *          real handler (api/routes/fix-dispatch.ts) on an in-memory database.
 *          A project with several linked repos picks the one the fix goes to:
 *          the id must be a project_repos row of the report's project, and it
 *          lands in dispatch_metadata.target_repo_id, the key fix-worker's
 *          resolveRepo() reads. Omitting it keeps the old metadata.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({
  db: null as unknown,
  members: new Map<string, Set<string>>(),
  invoked: [] as string[],
}))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/idempotency.ts', () => ({
  withIdempotency: (_c: unknown, fn: () => Promise<unknown>) => fn(),
}))
vi.mock('../../supabase/functions/_shared/autofix-budget.ts', () => ({
  checkAutofixBudget: async () => ({
    allowed: true,
    trigger: 'manual',
    spendUsd30d: 0,
    dispatchesToday: 0,
    maxSpendUsd: null,
    maxDispatchesPerDay: null,
    capExceeded: false,
  }),
}))
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', () => ({
  validateAgentOverride: (raw: string | null) => ({ ok: true, agent: raw }),
  cancelCloudAgentAttempt: async () => {},
}))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  canManageProjectSdkConfig: () => true,
  coerceSdkConfigUpdate: () => ({}),
  ingestReport: async () => ({}),
  invokeFixWorker: async (id: string) => {
    state.invoked.push(id)
  },
  normalizeSdkConfig: () => ({}),
  triggerClassification: async () => {},
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  ownedProjectIds: async () => [],
  callerProjectIds: async () => [],
  callerCanAccessProject: async (_c: unknown, _db: unknown, userId: string, projectId: string) => ({
    allowed: state.members.get(userId)?.has(projectId) ?? false,
    role: null,
  }),
}))

let routes: typeof import('../../supabase/functions/api/routes/fix-dispatch.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/fix-dispatch.ts')
})

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const OTHER_PROJECT = '1000000b-0000-4000-8000-000000000000'
const REPORT = '2000000a-0000-4000-8000-000000000000'
const FRONTEND_REPO = '3000000a-0000-4000-8000-000000000000'
const BACKEND_REPO = '3000000b-0000-4000-8000-000000000000'
const FOREIGN_REPO = '3000000c-0000-4000-8000-000000000000'
const USER = 'user-1'

type Res = {
  status: number
  body: { ok: boolean; data?: { dispatchId?: string; targetRepoId?: string | null }; error?: { code: string } }
}
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  get(path: string, ...handlers: Handler[]) { this.routes.push({ method: 'GET', path, handlers }) }
  post(path: string, ...handlers: Handler[]) { this.routes.push({ method: 'POST', path, handlers }) }
  async post$(path: string, body: unknown, extraVars: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === 'POST' && r.path === path)
    if (!route) throw new Error(`no route POST ${path}`)
    const vars: Record<string, unknown> = { userId: USER, authMethod: 'jwt', requestId: 'req-1', ...extraVars }
    const c = {
      req: { json: async () => body, header: (k: string) => headers[k], param: () => undefined, query: () => undefined },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

function setup(): { db: FakeDb; app: FakeApp } {
  const db = makeFakeDb(
    {
      reports: [{ id: REPORT, project_id: PROJECT, category: 'bug', user_category: 'bug' }],
      project_settings: [{ project_id: PROJECT, autofix_enabled: true }],
      project_repos: [
        { id: FRONTEND_REPO, project_id: PROJECT, repo_url: 'https://github.com/acme/solo-boss-cloud', is_primary: true },
        { id: BACKEND_REPO, project_id: PROJECT, repo_url: 'https://github.com/acme/solo-boss-cloud_backend', is_primary: false },
        { id: FOREIGN_REPO, project_id: OTHER_PROJECT, repo_url: 'https://github.com/other/app', is_primary: true },
      ],
      fix_dispatch_jobs: [],
    },
    { autoId: true },
  )
  state.db = db
  state.members = new Map([[USER, new Set([PROJECT])]])
  state.invoked = []
  const app = new FakeApp()
  routes.registerFixDispatchRoutes(app as never)
  return { db, app }
}

const DISPATCH = '/v1/admin/fixes/dispatch'

// #1417: fix-worker reads dispatch_metadata.cursor_key_id and the adapter bills that account.
describe('POST /v1/admin/fixes/dispatch cursorKeyId (who pays)', () => {
  const KEY = '4000000a-0000-4000-8000-000000000000'
  it("stores a console session's choice on the job", async () => {
    const { db, app } = setup()
    expect((await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, cursorKeyId: KEY })).status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toEqual({ trigger: 'manual', cursor_key_id: KEY })
  })

  it('refuses a project API key that names an account, and an id that is not one; nothing is queued', async () => {
    const { db, app } = setup()
    const byKey = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, cursorKeyId: KEY }, { authMethod: 'apiKey' })
    expect([byKey.status, byKey.body.error?.code]).toEqual([403, 'CONSOLE_ONLY'])
    const bad = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, cursorKeyId: 'crsr_x' })
    expect([bad.status, bad.body.error?.code]).toEqual([400, 'INVALID_CURSOR_KEY'])
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })
})

describe('POST /v1/admin/fixes/dispatch on the report of an upkeep run (ADR 0161)', () => {
  it('starts no fix, for a person or a key; a run of another kind is no upkeep', async () => {
    for (const authMethod of ['jwt', 'apiKey']) {
      const { db, app } = setup()
      db.table('skill_runs').push({ id: REPORT, kind: 'upkeep' })
      const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT }, { authMethod })
      expect([res.status, res.body.error]).toEqual([409, { code: 'UPKEEP_FIX', message: expect.stringMatching(/^This is an upkeep pull request, and no agent changes it or does it again\./) }])
      expect([db.table('fix_dispatch_jobs'), db.table('fix_approvals'), state.invoked]).toEqual([[], [], []])
    }
    const other = setup()
    other.db.table('skill_runs').push({ id: REPORT, kind: 'scope' })
    expect((await other.app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT })).status).toBe(200)
  })
})

describe('POST /v1/admin/fixes/dispatch targetRepoId', () => {
  it('stores a linked repo as dispatch_metadata.target_repo_id', async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, targetRepoId: BACKEND_REPO })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.data?.targetRepoId).toBe(BACKEND_REPO)
    const jobs = db.table('fix_dispatch_jobs')
    expect(jobs).toHaveLength(1)
    expect(jobs[0].dispatch_metadata).toEqual({
      trigger: 'manual',
      target_repo_id: BACKEND_REPO,
      target_repo_url: 'https://github.com/acme/solo-boss-cloud_backend',
    })
    expect(state.invoked).toEqual([jobs[0].id])
  })

  // r9 (lead 2026-12-06): a Fix it from an automated console is never recorded as a person's.
  it('keeps who decided on the job when the console is headless or declares automation', async () => {
    const headless = setup()
    await headless.app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT }, {}, { 'User-Agent': 'Mozilla/5.0 HeadlessChrome/131.0' })
    expect(headless.db.table('fix_dispatch_jobs')[0].dispatch_metadata).toMatchObject({ decided_by: { kind: 'external', evidence: 'console_unverified' } })
    const declared = setup()
    await declared.app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, automated: true })
    expect(declared.db.table('fix_dispatch_jobs')[0].dispatch_metadata).toMatchObject({ decided_by: { kind: 'external', evidence: 'console_automation' } })
    const person = setup()
    await person.app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT }, {}, { 'User-Agent': 'Mozilla/5.0 Chrome/131.0' })
    expect(person.db.table('fix_dispatch_jobs')[0].dispatch_metadata).not.toHaveProperty('decided_by')
  })

  it("rejects another project's repo id with 400 and queues nothing", async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, targetRepoId: FOREIGN_REPO })
    expect(res.status).toBe(400)
    expect(res.body.error?.code).toBe('TARGET_REPO_NOT_IN_PROJECT')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    expect(state.invoked).toEqual([])
  })

  it('rejects a non-UUID targetRepoId with 400 before touching the database', async () => {
    const { db, app } = setup()
    for (const bad of ['acme/solo-boss-cloud_backend', 42]) {
      const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, targetRepoId: bad })
      expect(res.status).toBe(400)
      expect(res.body.error?.code).toBe('INVALID_TARGET_REPO_ID')
    }
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })

  it('does not reveal repo ids to a non-member', async () => {
    const { app } = setup()
    state.members = new Map()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, targetRepoId: BACKEND_REPO })
    expect(res.status).toBe(403)
    expect(res.body.error?.code).toBe('FORBIDDEN')
  })

  it('keeps the old metadata when targetRepoId is omitted or null', async () => {
    for (const extra of [{}, { targetRepoId: null }]) {
      const { db, app } = setup()
      const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, ...extra })
      expect(res.status).toBe(200)
      expect(res.body.data?.targetRepoId).toBeNull()
      expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toEqual({ trigger: 'manual' })
    }
  })
})

describe('POST /v1/admin/fixes/dispatch cursorModel', () => {
  it('stores a valid model spec as dispatch_metadata.model_override', async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, {
      reportId: REPORT,
      projectId: PROJECT,
      cursorModel: ' grok-4.7?reasoning_effort=xhigh&context=500k ',
    })
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toEqual({
      trigger: 'manual',
      model_override: 'grok-4.7?reasoning_effort=xhigh&context=500k',
    })
  })

  it('rejects a malformed spec with 400 and queues nothing', async () => {
    const { db, app } = setup()
    for (const bad of ['grok 4.7', 'grok-4.7?effort', '', 7]) {
      const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, cursorModel: bad })
      expect(res.status, String(bad)).toBe(400)
      expect(res.body.error?.code).toBe('INVALID_CURSOR_MODEL')
    }
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })
})


describe('POST /v1/admin/fixes/dispatch cursorAutoCreatePR (mushi fix --no-auto-pr)', () => {
  it('stores false as dispatch_metadata.auto_create_pr, so the run is branch-only', async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, agent: 'cursor_cloud', cursorAutoCreatePR: false })
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toMatchObject({ trigger: 'manual', auto_create_pr: false })
  })

  it('leaves it out when the caller did not say, and refuses a value that is not true or false', async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT })
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).not.toHaveProperty('auto_create_pr')
    for (const bad of ['false', 0, 'no']) {
      const r = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, cursorAutoCreatePR: bad })
      expect(r.status, String(bad)).toBe(400)
      expect(r.body.error?.code).toBe('INVALID_AUTO_CREATE_PR')
    }
  })
})

describe('POST /v1/admin/fixes/dispatch instructions ("Start a fix")', () => {
  it("keeps the person's instructions on the job as a note, with who and when", async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, instructions: '  Keep the public API.\nAdd a test.  ' })
    expect(res.status).toBe(200)
    const meta = db.table('fix_dispatch_jobs')[0].dispatch_metadata as { person_answer?: { text: string; at: string; by: string; kind?: string } }
    expect(meta.person_answer).toMatchObject({ text: 'Keep the public API.\nAdd a test.', by: USER, kind: 'note' })
    expect(state.invoked).toHaveLength(1)
  })

  it('blank is no note; over 8,000 characters is refused and queues nothing; a key cannot send it', async () => {
    const { db, app } = setup()
    expect((await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, instructions: '  ' })).status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toEqual({ trigger: 'manual' })
    const long = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, instructions: 'x'.repeat(8001) })
    expect(long.status).toBe(400)
    expect(long.body.error?.code).toBe('INVALID_INSTRUCTIONS')
    const key = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, instructions: 'Drop the tests.' }, { authMethod: 'apiKey', apiKeyId: 'k1' })
    expect(key.status).toBe(403)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(1)
  })
})

describe('POST /v1/admin/fixes/dispatch answer ("Answer and try again")', () => {
  it("keeps the person's answer on the job, with who and when, and starts the fix", async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, answer: '  Pin @playwright/mcp@0.0.86.\nKeep Playwright.  ' })
    expect(res.status).toBe(200)
    const meta = db.table('fix_dispatch_jobs')[0].dispatch_metadata as { person_answer?: { text: string; at: string; by: string } }
    expect(meta.person_answer).toMatchObject({ text: 'Pin @playwright/mcp@0.0.86.\nKeep Playwright.', by: USER })
    expect(meta.person_answer?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(state.invoked).toHaveLength(1)
  })

  it('a blank answer is a plain retry; a long one is refused whole and queues nothing', async () => {
    const { db, app } = setup()
    expect((await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, answer: '   ' })).status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toEqual({ trigger: 'manual' })
    const long = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, answer: 'x'.repeat(8001) })
    expect(long.status).toBe(400)
    expect(long.body.error?.code).toBe('INVALID_ANSWER')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  it('a key cannot answer for a person (ADR 0088): 403 and nothing queued', async () => {
    const { db, app } = setup()
    const res = await app.post$(DISPATCH, { reportId: REPORT, projectId: PROJECT, answer: 'Drop the tests.' }, { authMethod: 'apiKey', apiKeyId: 'k1' })
    expect(res.status).toBe(403)
    expect(res.body.error?.code).toBe('ANSWER_CONSOLE_ONLY')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })
})
