/**
 * FILE: audit-repo-choice.test.ts
 * PURPOSE: Which repo an audit reads (audit-pipelines.ts repoId, skill-audit-steps-db.ts auditRepo):
 *            - only a repo linked to THIS app may be named; another app's repo is the same 400 as an
 *              unknown id, and nothing is written;
 *            - left out, the primary repo, as before;
 *            - the run keeps the repo, the one commit all its steps read, and the linked repos it did
 *              not read, and the stored answer starts with them;
 *            - a verification reads the repo and commit of the audit it checks.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const mocks = vi.hoisted(() => ({ token: vi.fn(async (): Promise<string | null> => 'app-access') }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/model-router-db.ts', () => ({ pickRoleModel: vi.fn(), recordRouterDecision: vi.fn(), routerAccounts: vi.fn(async () => []) }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEvent: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/cursor-payer-db.ts', () => ({ resolveChosenCursorKey: vi.fn() }))
vi.mock('../../supabase/functions/_shared/cursor-keys.ts', () => ({ cursorKeyForNewWork: vi.fn(async () => null), markCursorKeyPaid: vi.fn(async () => {}) }))
vi.mock('../../supabase/functions/_shared/github.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), resolveProjectGithubToken: mocks.token }))

let stepsDb: typeof import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
let routes: typeof import('../../supabase/functions/api/routes/audit-pipelines.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  stepsDb = await import('../../supabase/functions/_shared/skill-audit-steps-db.ts')
  routes = await import('../../supabase/functions/api/routes/audit-pipelines.ts')
})

const APP = '1000000a-0000-4000-8000-0000000000c1'
const OTHER_APP = '1000000a-0000-4000-8000-0000000000c2'
const WEB_ID = '2000000a-0000-4000-8000-0000000000c1'
const API_ID = '2000000a-0000-4000-8000-0000000000c2'
const FOREIGN_ID = '2000000a-0000-4000-8000-0000000000c3'
const WEB = 'https://github.com/acme/web'
const API = 'https://github.com/acme/api'
const RUN = '4000000a-0000-4000-8000-0000000000c1'
const SHA = 'a'.repeat(40)
const OLD_SHA = 'b'.repeat(40)
const PAYER = '3000000a-0000-4000-8000-0000000000c1'
const PICK = { ok: true, spec: 'gemini-4-neon?reasoning_effort=high', modelId: 'gemini-4-neon', keyId: PAYER, pool: 'other' }

beforeEach(() => mocks.token.mockReset().mockResolvedValue('app-access'))

function seed(over: { runs?: Array<Record<string, unknown>>; steps?: Array<Record<string, unknown>>; repos?: Array<Record<string, unknown>> } = {}): FakeDb {
  return makeFakeDb({
    projects: [{ id: APP, owner_id: 'owner' }, { id: OTHER_APP, owner_id: 'someone-else' }],
    project_members: [],
    organization_members: [],
    project_repos: over.repos ?? [
      { id: API_ID, project_id: APP, repo_url: API, is_primary: false },
      { id: WEB_ID, project_id: APP, repo_url: WEB, is_primary: true },
      { id: FOREIGN_ID, project_id: OTHER_APP, repo_url: 'https://github.com/other/secret', is_primary: true },
    ],
    project_settings: [{ project_id: APP }],
    skill_sources: [{ id: 'src-c', project_id: 'curator', repo_slug: 'kensaurus/skills', ref: 'main', enabled: true }],
    agent_skills: [{ source_id: 'src-c', slug: 'audit-security', category: 'audit', is_active: true, body_md: '# Security' }, { source_id: 'src-c', slug: 'audit-ux-journeys', category: 'audit', is_active: true, body_md: '# UX' }],
    skill_pipeline_runs: over.runs ?? [],
    skill_pipeline_step_runs: over.steps ?? [],
    model_router_decisions: [{ id: 'decision-1', run_finished_at: null }],
    audit_logs: [],
  })
}

async function post(db: FakeDb, body: unknown) {
  type Handler = (c: unknown) => Promise<unknown>
  let handler: Handler | undefined
  const payer = vi.fn(async () => ({ ok: true as const, keyId: PAYER, apiKey: 'crsr' }))
  const kick = vi.fn()
  routes.registerAuditPipelineRoutes({ post: (_p: string, ...h: Handler[]) => { handler = h[h.length - 1] }, get: () => {} } as never, {
    getServiceClient: () => db as never,
    payer: payer as never,
    repo: stepsDb.auditRepo,
    rateLimit: (async () => ({ allowed: true, retryAfterSec: 0 })) as never,
    logAudit: (async () => {}) as never,
    kick,
  })
  const vars: Record<string, unknown> = { userId: 'owner', authMethod: 'jwt' }
  const c = { req: { param: () => APP, json: async () => body, header: () => undefined }, get: (k: string) => vars[k], set: () => {}, json: (b: unknown, status = 200) => ({ body: b, status }) }
  const res = (await handler!(c)) as { status: number; body: { data?: { run?: Record<string, unknown> }; error?: { code: string; message: string } } }
  return { res, payer, kick }
}

describe('POST audit-pipelines { repoId }', () => {
  it('reads the named linked repo, checks the payer against it, and returns what is not covered', async () => {
    const db = seed()
    const { res, payer } = await post(db, { skills: ['audit-security'], repoId: API_ID })
    expect(res.status).toBe(201)
    expect(payer).toHaveBeenCalledWith(db, APP, null, expect.objectContaining({ repoUrl: API }))
    expect(res.body.data?.run).toMatchObject({ audit_repo_url: API, audit_uncovered_repos: [WEB] })
  })

  it('left out, reads the primary repo and still names the others', async () => {
    const db = seed()
    const { res, payer } = await post(db, { skills: ['audit-security'] })
    expect(res.status).toBe(201)
    expect(payer).toHaveBeenCalledWith(db, APP, null, expect.objectContaining({ repoUrl: WEB }))
    expect(res.body.data?.run).toMatchObject({ audit_repo_url: WEB, audit_uncovered_repos: [API] })
  })

  it("answers a repo of another app exactly like an unknown id: 400, nothing written, nothing revealed", async () => {
    const answers = []
    for (const repoId of [FOREIGN_ID, '2000000a-0000-4000-8000-0000000000ff']) {
      const db = seed()
      const { res, payer, kick } = await post(db, { skills: ['audit-security'], repoId })
      expect(res.status).toBe(400)
      expect(res.body.error?.code).toBe('REPO_NOT_LINKED')
      expect(JSON.stringify(res.body)).not.toContain('secret')
      expect(payer).not.toHaveBeenCalled()
      expect(kick).not.toHaveBeenCalled()
      expect(db.table('skill_pipeline_runs')).toHaveLength(0)
      answers.push(res.body)
    }
    expect(answers[0]).toEqual(answers[1])
  })

  it('refuses a malformed id, and an id together with verifyRunId', async () => {
    expect((await post(seed(), { skills: ['audit-security'], repoId: 'web' })).res.status).toBe(400)
    const both = await post(seed(), { verifyRunId: RUN, repoId: API_ID })
    expect(both.res.status).toBe(400)
    expect(both.res.body.error?.message).toContain('same repo')
  })

  it('a verification reads the repo and commit of the audit it checks, not the primary repo', async () => {
    const runs = [{ id: RUN, project_id: APP, root_skill_slug: 'audit-security', audit_repo_url: API, audit_repo_sha: OLD_SHA }]
    const steps = [{ run_id: RUN, step_index: 0, model: 'claude-haiku-5-5', output: 'x', read_only: true }]
    const { res } = await post(seed({ runs, steps }), { verifyRunId: RUN })
    expect(res.status).toBe(201)
    expect(res.body.data?.run).toMatchObject({ audit_repo_url: API, audit_repo_sha: OLD_SHA, audit_uncovered_repos: [WEB] })
  })

  it('a verification of a repo that is no longer linked is a 409', async () => {
    const runs = [{ id: RUN, project_id: APP, root_skill_slug: 'audit-security', audit_repo_url: 'https://github.com/acme/gone', audit_repo_sha: OLD_SHA }]
    const steps = [{ run_id: RUN, step_index: 0, model: 'claude-haiku-5-5', output: 'x', read_only: true }]
    const { res } = await post(seed({ runs, steps }), { verifyRunId: RUN })
    expect(res.status).toBe(409)
  })
})

describe('what a run reads and keeps', () => {
  const run = (over: Record<string, unknown> = {}) => ({ id: RUN, project_id: APP, status: 'running', mode: 'cloud', context_packet: null, cursor_key_id: PAYER, created_by: 'owner', audit_repo_url: API, audit_uncovered_repos: [WEB], ...over })
  const step = (i: number, over: Record<string, unknown> = {}) => ({ id: `step-${i}`, run_id: RUN, step_index: i, skill_slug: i ? 'audit-ux-journeys' : 'audit-security', status: 'pending', read_only: true, agent_ref: null, agent_run_id: null, cursor_key_id: null, router_decision_id: null, started_at: null, ...over })
  const start = vi.fn(async () => ({ agentId: 'bc-a', runId: 'run-a', reused: false }))
  const headSha = vi.fn(async (): Promise<string | null> => SHA)
  const deps = (over: Record<string, unknown> = {}) => ({
    ...stepsDb.defaultAuditStepDeps,
    keyUsage: async () => ({ usage: null, caps: { first: 98, other: 98 } }),
    payer: async () => ({ ok: true, keyId: PAYER, apiKey: 'crsr' }),
    pick: async () => PICK,
    record: async () => null,
    markPaid: async () => {},
    keyFor: async () => 'crsr',
    start, headSha, ...over,
  }) as never
  beforeEach(() => { start.mockClear(); headSha.mockReset().mockResolvedValue(SHA) })

  it('starts the agent on the chosen repo at the commit it recorded, and tells it what it cannot see', async () => {
    const db = seed({ runs: [run()], steps: [step(0)] })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps() })
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ repoUrl: API, startingRef: SHA, prompt: expect.stringContaining('other repositories that you cannot see: acme/web') }))
    expect(db.table('skill_pipeline_runs')[0]).toMatchObject({ audit_repo_url: API, audit_repo_sha: SHA })
  })

  it('a later step reads the commit of the first one', async () => {
    const db = seed({ runs: [run({ audit_repo_sha: OLD_SHA })], steps: [step(0, { status: 'passed' }), step(1)] })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps() })
    expect(headSha).not.toHaveBeenCalled()
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ startingRef: OLD_SHA }))
  })

  it('a later step never records a commit the first step did not have', async () => {
    const db = seed({ runs: [run({ audit_repo_sha: null })], steps: [step(0, { status: 'passed' }), step(1)] })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps() })
    expect(headSha).not.toHaveBeenCalled()
    expect(db.table('skill_pipeline_runs')[0]!.audit_repo_sha ?? null).toBeNull()
  })

  it('fails, and starts nothing, when the chosen repo was unlinked meanwhile: never the primary instead', async () => {
    const db = seed({ runs: [run()], steps: [step(0)], repos: [{ id: WEB_ID, project_id: APP, repo_url: WEB, is_primary: true }] })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps() })
    expect(start).not.toHaveBeenCalled()
    expect(String(db.table('skill_pipeline_step_runs')[0]!.notes)).toContain('no longer linked')
  })

  const finish = async (over: Record<string, unknown>, result: string) => {
    const db = seed({ runs: [run(over)], steps: [step(0, { status: 'running', agent_ref: 'bc-a', agent_run_id: 'run-a', cursor_key_id: PAYER, router_decision_id: 'decision-1', started_at: new Date().toISOString() })] })
    await stepsDb.advanceAuditSteps(db as never, { deps: deps({ readRun: async () => ({ status: 'completed', raw: 'FINISHED', runId: 'run-a', result, durationMs: 1, prUrl: null }) }) })
    return { output: String(db.table('skill_pipeline_step_runs')[0]!.output), outcome: db.table('model_router_decisions')[0]!.audit_outcome }
  }

  it('the stored answer starts with the repo, the commit and the repos not covered', async () => {
    const { output, outcome } = await finish({ audit_repo_sha: SHA }, '```json\n{"findings":[]}\n```')
    expect(output.split('\n')[0]).toBe(`Read: acme/api at commit ${SHA}. Not covered: acme/web (also linked to this app).`)
    expect(output).toContain('{"findings":[]}')
    expect(outcome).toBe('empty')
  })

  it('says so when the commit is not known, stays within the column limit, and names nothing for a one-repo app', async () => {
    const { output } = await finish({ audit_repo_sha: null, audit_uncovered_repos: [] }, 'x'.repeat(70_000))
    expect(output.split('\n')[0]).toBe('Read: acme/api at its default branch (commit not recorded).')
    expect(output.length).toBe(60_000)
  })
})

describe('auditHeadSha', () => {
  const repo = { url: API, installationId: 7, uncovered: [] }
  it('reads the head of the default branch with the app\'s own access, never the platform token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(SHA)))
    expect(await stepsDb.auditHeadSha({} as never, APP, repo)).toBe(SHA)
    expect(mocks.token).toHaveBeenCalledWith({}, APP, 7, { allowEnvFallback: false })
    vi.unstubAllGlobals()
  })
  it('is null without access, on an error, or for anything that is not a commit', async () => {
    const fetchMock = vi.fn(async () => new Response('Not Found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await stepsDb.auditHeadSha({} as never, APP, repo)).toBeNull()
    fetchMock.mockResolvedValue(new Response('<html>'))
    expect(await stepsDb.auditHeadSha({} as never, APP, repo)).toBeNull()
    mocks.token.mockResolvedValue(null)
    fetchMock.mockClear()
    expect(await stepsDb.auditHeadSha({} as never, APP, repo)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
