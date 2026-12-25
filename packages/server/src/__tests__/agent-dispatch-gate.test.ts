/**
 * An agent account (MUSHI_AGENT_USER_IDS) is never a person (ADR 0124): a fix it starts from the
 * console routes is stored as automatic and waits for the ask cap, the source floor and the owner's
 * reading time, before any job, queue row or closed pull request. A person's never is. Lead,
 * 2026-12-16: the routes stored both as 'manual', so the agent account skipped every brake.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PERSON = '00000000-0000-4000-8000-0000000000aa'
const AGENT = '00000000-0000-4000-8000-0000000000bb'
const state = vi.hoisted(() => ({ db: null as unknown, user: '', invoked: [] as string[], stop: null as string | null }))
const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
const asUser = vi.hoisted(() => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
  c.set('userId', state.user)
  c.set('authMethod', 'jwt')
  await next()
})

vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: asUser, apiKeyAuth: asUser, adminOrApiKey: () => asUser }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/idempotency.ts', () => ({ withIdempotency: (_c: unknown, fn: () => Promise<unknown>) => fn() }))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: async (_db: unknown, _p: string, action: string) => (state.stop === action ? { allowed: false, code: 'PROJECT_PAUSED', reason: 'Coding agents are paused for this app.', stopId: null, tripped: [] } : { allowed: true }), safetyStopFromDbError: () => null }))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ invokeFixWorker: async () => undefined }))
// The real check of the agent's name: only stopping a run at its vendor is replaced.
vi.mock('../../supabase/functions/_shared/cloud-agent-stop.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), cancelCloudAgentAttempt: async () => {} }))
vi.mock('../../supabase/functions/api/helpers.ts', () => ({
  canManageProjectSdkConfig: () => true,
  coerceSdkConfigUpdate: () => ({}),
  ingestReport: async () => ({}),
  invokeFixWorker: async (id: string) => void state.invoked.push(id),
  normalizeSdkConfig: () => ({}),
  triggerClassification: async () => {},
}))
vi.mock('../../supabase/functions/api/shared.ts', () => {
  const jsonError = (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status)
  return {
    jsonError,
    dbError: (c: never, e: { message?: string }) => jsonError(c, 'DB_ERROR', e?.message ?? 'db', 500),
    ownedProjectIds: async () => [],
    callerProjectIds: async () => [],
    callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
  }
})
vi.mock('../../supabase/functions/_shared/fix-close.ts', () => ({
  closePullRequest: async () => true,
  closeFixPullRequest: async (db: FakeDb, input: { fix: { id: string } }, close: () => Promise<boolean>) => {
    await close()
    await db.from('fix_attempts').update({ pr_state: 'closed' }).eq('id', input.fix.id)
    return { ok: true, message: 'Closed.' }
  },
}))

;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => (k === 'MUSHI_AGENT_USER_IDS' ? AGENT : undefined) } }
const { registerFixDispatchRoutes } = await import('../../supabase/functions/api/routes/fix-dispatch.ts')
const { registerFixTogetherRoutes } = await import('../../supabase/functions/api/routes/fix-together.ts')
const attention = await import('../../supabase/functions/_shared/attention-gate.ts')
const askCap = await import('../../supabase/functions/_shared/ask-cap-db.ts')
const rollout = await import('../../supabase/functions/_shared/rollout.ts')

const P = '10000000-0000-4000-8000-000000000001'
const R = (n: number) => `20000000-0000-4000-8000-00000000000${n}`
const FIX = '30000000-0000-4000-8000-000000000001'
const LANE = '50000000-0000-4000-8000-000000000001'
const WAIT = 'Waiting for your time: at least 28 hours of fixes already wait for you to read.'
let asked: Array<{ reportIds: string[]; reserve: boolean }> = []
let closed: number[] = []

function setup(opts: { user: string; wait?: string | null; source?: string; asksOpen?: number; seed?: Record<string, Array<Record<string, unknown>>> }) {
  state.user = opts.user
  state.invoked = []
  asked = []
  closed = []
  attention.setAttentionAsk(async (b) => {
    asked.push({ reportIds: b.reportIds, reserve: b.reserve })
    return opts.wait ?? null
  })
  const soon = new Date().toISOString()
  const db = makeFakeDb(
    {
      projects: [{ id: P, owner_id: PERSON }],
      project_settings: [{ project_id: P, autofix_enabled: true, release_ring: 0, github_repo_url: 'https://github.com/o/r' }],
      project_repos: [{ id: 'repo-1', project_id: P, repo_url: 'https://github.com/o/r', is_primary: true }],
      release_flags: [{ name: 'attention_budget', stage: 'ring0' }],
      owner_attention_budgets: [{ user_id: PERSON, weekly_minutes: 60 }],
      reports: [1, 2, 3].map((n) => ({ id: R(n), project_id: P, status: 'classified', category: 'bug', lane: 'bug', summary: `bug ${n}`, source: opts.source ?? 'ux_scorecard' })).concat(
        Array.from({ length: opts.asksOpen ?? 0 }, (_, i) => ({ id: `r-open-${i}`, project_id: P, status: 'fixing', category: 'bug', lane: 'bug', summary: 'open', source: 'ux_scorecard' })),
      ),
      fix_attempts: Array.from({ length: opts.asksOpen ?? 0 }, (_, i) => ({ id: `fa-open-${i}`, project_id: P, report_id: `r-open-${i}`, pr_url: `https://github.com/o/r/pull/${90 + i}`, pr_number: 90 + i, pr_state: 'open', merged_at: null, status: 'completed', created_at: soon })),
      fix_dispatch_jobs: [],
      fix_decisions: [],
      fix_change_requests: [],
      attention_waits: [],
      work_claims: [],
      work_queue: [],
      work_hosts: [],
      work_lanes: [],
      ...(opts.seed ?? {}),
    },
    { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'] } },
  )
  state.db = db
  const app = new Hono()
  registerFixDispatchRoutes(app as never)
  registerFixTogetherRoutes(app as never, {
    getServiceClient: () => db as never,
    jwtAuth: asUser as never,
    callerCanAccessProject: (async () => ({ allowed: true, role: 'owner' })) as never,
    logAudit: (async () => undefined) as never,
    invokeFixWorker: async (id) => void state.invoked.push(id),
    safety: async () => ({ allowed: true }),
    now: () => new Date(),
    token: async () => 'ghs_test',
    closePull: async (_t, _r, n) => (closed.push(n), true),
    stopAgent: async () => undefined,
    comment: async () => true,
    chosenKey: (async () => ({ ok: true, key: { key: 's', keyId: 'k', source: 'pool', label: 'Main' } })) as never,
  })
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { status: res.status, body: (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } } }
  }
  const triggers = () => db.table('fix_dispatch_jobs').map((j) => (j.dispatch_metadata as { trigger: string }).trigger)
  return { db, post, triggers }
}

beforeEach(() => {
  state.stop = null
  askCap.resetAskCountCache()
  rollout.resetRolloutCache()
})

const openFix = { id: FIX, project_id: P, report_id: R(1), agent: 'cursor_cloud', branch: 'b', commit_sha: 'abc', pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open', merged_at: null, repo_id: null, status: 'completed', combined_into: null, created_at: new Date().toISOString() }
const ROUTES = [
  { name: 'dispatch', path: '/v1/admin/fixes/dispatch', body: { reportId: R(1), projectId: P }, seed: {} },
  { name: 'together', path: `/v1/admin/projects/${P}/fixes/together`, body: { reportIds: [R(1), R(2), R(3)], via: 'cloud' }, seed: {} },
  { name: 'redo', path: `/v1/admin/projects/${P}/fixes/redo`, body: { fixId: FIX, answer: 'Keep the header.', via: 'cloud' }, seed: { fix_attempts: [openFix] } },
] as const

describe.each(ROUTES)('$name', ({ name, path, body, seed }) => {
  it("an agent account's fix is automatic, and asks the owner's reading time once", async () => {
    const s = setup({ user: AGENT, seed: seed as never })
    const res = await s.post(path, body)
    expect(res.body.error).toBeUndefined()
    expect(s.triggers()).toEqual(['automatic'])
    expect(asked).toHaveLength(1)
    expect(asked[0]!.reserve).toBe(true)
  })

  it('over the reading time it waits: no job, nothing sent, and an open pull request stays open', async () => {
    const s = setup({ user: AGENT, wait: WAIT, seed: seed as never })
    const res = await s.post(path, body)
    expect([res.status, res.body.error?.code]).toEqual([409, 'WAITING_FOR_TIME'])
    expect(res.body.error?.message).toContain(WAIT)
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
    expect(state.invoked).toEqual([])
    if (name === 'redo') {
      expect(closed).toEqual([])
      expect(s.db.table('fix_attempts')[0]).toMatchObject({ pr_state: 'open' })
      expect(res.body.error?.message).toContain('still open')
    }
  })

  it('a source whose fixes rarely ship is refused before the reading time is asked', async () => {
    const s = setup({ user: AGENT, source: 'sentry', seed: seed as never })
    const res = await s.post(path, body)
    expect([res.status, res.body.error?.code]).toEqual([409, 'READY_TO_DRAFT'])
    expect(asked).toEqual([])
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
  })

  it("a person's is manual and never waits", async () => {
    const s = setup({ user: PERSON, wait: WAIT, source: 'sentry', asksOpen: name === 'redo' ? 0 : 5, seed: name === 'redo' ? (seed as never) : {} })
    const res = await s.post(path, body)
    expect(res.body.error).toBeUndefined()
    expect(s.triggers()).toEqual(['manual'])
    expect(asked).toEqual([])
  })
})

// `api` checks an agent's name without the module that starts agents (BL-322): what holds a paid agent must not have moved with it.
describe('a paid agent asked for by name', () => {
  const ask = (agent: string) => ({ ...ROUTES[0].body, agent })
  const nothingStarted = (s: ReturnType<typeof setup>) => {
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
    expect(state.invoked).toEqual([])
  }

  it('starts through the queue, with the agent on the job', async () => {
    const s = setup({ user: PERSON })
    expect((await s.post(ROUTES[0].path, ask('cursor_cloud'))).body.error).toBeUndefined()
    expect(s.db.table('fix_dispatch_jobs')).toHaveLength(1)
    expect(s.db.table('fix_dispatch_jobs')[0]!.dispatch_metadata).toMatchObject({ agent_override: 'cursor_cloud' })
    expect(state.invoked).toHaveLength(1)
  })

  it('an agent that is not on the list is refused', async () => {
    const s = setup({ user: PERSON })
    const res = await s.post(ROUTES[0].path, ask('cursor_cloud_v9'))
    expect([res.status, res.body.error?.code]).toEqual([400, 'UNSUPPORTED_AGENT'])
    nothingStarted(s)
  })

  it.each(['dispatch', 'fix'])('the stop switch for "%s" holds it', async (action) => {
    const s = setup({ user: PERSON })
    state.stop = action
    const res = await s.post(ROUTES[0].path, ask('cursor_cloud'))
    expect(res.status).toBe(423)
    nothingStarted(s)
  })

  it('the reading time and the source floor hold it too', async () => {
    const late = setup({ user: AGENT, wait: WAIT })
    expect((await late.post(ROUTES[0].path, ask('cursor_cloud'))).body.error?.code).toBe('WAITING_FOR_TIME')
    nothingStarted(late)
    const floor = setup({ user: AGENT, source: 'sentry' })
    expect((await floor.post(ROUTES[0].path, ask('cursor_cloud'))).body.error?.code).toBe('READY_TO_DRAFT')
    nothingStarted(floor)
  })
})

describe('several reports in one pull request', () => {
  const together = ROUTES[1]
  it('are one ask: three reports fit where one place is left', async () => {
    const s = setup({ user: AGENT, asksOpen: 1 })
    expect((await s.post(together.path, together.body)).body.data.groups).toHaveLength(1)
    expect(asked).toEqual([{ reportIds: [R(1), R(2), R(3)], reserve: true }])
  })

  it('wait when the ask cap is full', async () => {
    const s = setup({ user: AGENT, asksOpen: 2 })
    const res = await s.post(together.path, together.body)
    expect(res.body.error?.code).toBe('READY_TO_DRAFT')
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
  })

  it("a worker lane is no way round: an agent account's batch waits there too", async () => {
    const s = setup({
      user: AGENT,
      wait: WAIT,
      seed: { work_hosts: [{ id: 'h1', owner_user_id: AGENT, takes: ['fix_together'], revoked_at: null }], work_lanes: [{ id: LANE, name: 'a', project_id: P, host_id: 'h1', mode: 'fix' }] },
    })
    const res = await s.post(together.path, { reportIds: [R(1), R(2)], via: 'worker' })
    expect(res.body.error?.code).toBe('WAITING_FOR_TIME')
    expect(s.db.table('work_queue')).toEqual([])
  })
})
