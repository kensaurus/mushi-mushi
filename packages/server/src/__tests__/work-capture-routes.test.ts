/**
 * FILE: work-capture-routes.test.ts
 * PURPOSE: A local worker takes a Screens capture of a phone app (ADR 0079),
 *          through the real handlers of api/routes/work.ts on an in-memory
 *          database:
 *            - the heartbeat wakes the lanes whose app has a capture whose
 *              build is ready, only for a daemon that drives an emulator;
 *            - such a lane takes the capture before its own work, with a fresh
 *              download address of the APK, never cached; an older daemon or
 *              a capture still building is never handed out;
 *            - the worker can ask for a new address while it holds the claim;
 *            - the run says why a capture failed or its computer left, and an
 *              uploaded capture keeps what it synced;
 *            - `ran` ends a capture claim;
 *            - a website's signed-in pages (ADR 0110) go only to a daemon that
 *              takes them, with one test account made at the claim for the
 *              computer of the person who asked, never stored.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { CERTIFIED_KINDS } from './__stubs__/certified-strata.ts'
import { accessManyFrom } from './__stubs__/work-access.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ checkIngestQuota: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/report-classification.ts', () => ({ queueReportClassification: async () => {} }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerProjectIds: async () => [],
  callerCanAccessProject: async () => ({ allowed: false, role: null }),
}))

let work: typeof import('../../supabase/functions/api/routes/work.ts')
beforeAll(async () => {
  work = await import('../../supabase/functions/api/routes/work.ts')
})

const NOW = new Date('2026-12-01T10:00:00Z')
const GLOT = '1000000a-0000-4000-8000-000000000000'
const OWNER = '0f000000-0000-4000-8000-00000000000a'
const KEY = '9000000a-0000-4000-8000-000000000000'
const RUN = '20261201-095000-ab12'
const APK = 'https://pipelines.example.com/artifact.zip?sig=abc'

type Res = { status: number; headers: Record<string, string>; body: { ok: boolean; data?: any; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handler: Handler }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handler: h[h.length - 1] }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handler: h[h.length - 1] }) }
  put(path: string, ...h: Handler[]) { this.routes.push({ method: 'PUT', path, handler: h[h.length - 1] }) }
  patch(path: string, ...h: Handler[]) { this.routes.push({ method: 'PATCH', path, handler: h[h.length - 1] }) }
  delete(path: string, ...h: Handler[]) { this.routes.push({ method: 'DELETE', path, handler: h[h.length - 1] }) }
  async call(method: string, path: string, opts: { body?: unknown; params?: Record<string, string> } = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: OWNER, authMethod: 'apiKey', apiKeyScopes: ['worker:run'], apiKeyId: KEY }
    const headers: Record<string, string> = {}
    const c = {
      req: { json: async () => opts.body ?? {}, param: (k: string) => opts.params?.[k], header: () => undefined, query: () => undefined },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      header: (k: string, v: string) => { headers[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status, headers }),
    }
    return (await route.handler(c)) as Res
  }
}

const progress = (over: Record<string, unknown> = {}) => ({
  kind: 'worker_capture',
  pages: [{ key: '/', path: null, label: 'Launch screen' }, { key: '/learn', path: '/learn', label: 'Learn' }],
  appId: 'com.example.app',
  repo: 'acme/shop',
  hostname: 'k',
  githubRunId: 555,
  artifactId: 77,
  buildReadyAt: '2026-12-01T09:55:00Z',
  ...over,
})

const queued = (over: Record<string, unknown> = {}) => ({
  id: 'run1',
  project_id: GLOT,
  local_run_id: RUN,
  kind: 'scorecard',
  platform: 'android',
  status: 'queued',
  started_at: '2026-12-01T09:50:00Z',
  error: null,
  claim_id: null,
  current_progress: progress(),
  ...over,
})

function setup(
  seed: Record<string, Array<Record<string, unknown>>> = {},
  apkUrl: string | null = APK,
  fe?: ReturnType<typeof work.defaultWorkRouteDeps.freshEyes>,
  safety?: typeof work.defaultWorkRouteDeps.safety,
) {
  const db: FakeDb = makeFakeDb(
    { projects: [{ id: GLOT, name: 'glot.it' }], ux_runs: [], fix_outcome_strata: CERTIFIED_KINDS, ...seed },
    {
      autoId: true,
      uniques: { work_queue: ['lane_id', 'report_id'], work_lanes: ['host_id', 'name'] },
      partialUniques: { work_claims: { keys: ['ux_run_id'], where: (r) => r.status === 'active' && r.ux_run_id != null } },
      rpc: () => null,
    },
  )
  const apk = vi.fn(async () => apkUrl)
  const app = new FakeApp()
  work.registerWorkRoutes(app as never, {
    ...work.defaultWorkRouteDeps,
    getServiceClient: () => db as never,
    access: async () => ({ allowed: true, role: 'member' as never }),
    accessMany: accessManyFrom(async () => ({ allowed: true, role: 'member' as never })),
    projectIds: async () => [GLOT],
    claimRateLimit: async () => ({ allowed: true }),
    logAudit: (async () => {}) as never,
    freshEyes: () => fe ?? { mint: (async () => ({ ok: false })) as never, isOperator: () => false, hookAccount: (async () => ({ ok: false, message: 'x' })) as never },
    capture: { apkUrl: apk },
    ...(safety ? { safety } : {}),
    now: () => NOW,
  })
  return { db, app, apk }
}

async function register(app: FakeApp, takes?: string[]) {
  const res = await app.call('POST', '/v1/worker/heartbeat', {
    body: { host: { hostId: 'a'.repeat(64), hostname: 'k', platform: 'windows', version: '0.44.0', ...(takes ? { takes } : {}) }, status: {}, lanes: [{ name: 'glot', projectId: GLOT, status: {}, initial: { mode: 'fix' } }], claims: [] },
  })
  expect(res.status).toBe(200)
  return { laneId: (res.body.data.lanes as Array<{ id: string }>)[0]!.id, answer: res.body.data }
}

async function claimed() {
  const s = setup({ ux_runs: [queued()] })
  const { laneId } = await register(s.app, ['screens_capture'])
  const res = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
  return { ...s, laneId, res, claimId: res.body.data.claim.id as string }
}

describe('heartbeat', () => {
  it('wakes the lane when its app has a ready capture, only for a daemon that drives an emulator', async () => {
    const s = setup({ ux_runs: [queued()] })
    const { laneId, answer } = await register(s.app, ['screens_capture'])
    expect(s.db.tables.work_hosts![0]!.takes).toEqual(['screens_capture'])
    expect(answer.wake).toEqual([laneId])
    expect((await register(setup({ ux_runs: [queued()] }).app)).answer.wake).toEqual([])
    // Still building: nothing to take yet.
    expect((await register(setup({ ux_runs: [queued({ current_progress: progress({ artifactId: null }) })] }).app, ['screens_capture'])).answer.wake).toEqual([])
  })
})

// A capture-only machine (2026-12-04): Android re-captures from a host with no sandbox ("sandbox": "off").
// Its lanes carry a lane safety stop, so they take captures and never code work.
describe('a lane under a safety stop', () => {
  const stopped = async () => ({ allowed: false as const, reason: 'Lane stopped by its owner (capture only).', code: 'SAFETY_STOP' })

  it('still takes a queued capture, then gets no code work and says why', async () => {
    const s = setup({ ux_runs: [queued()] }, APK, undefined, stopped as never)
    const { laneId } = await register(s.app, ['screens_capture'])
    const first = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(first.body.data.claim).toMatchObject({ kind: 'capture' })
    await s.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: first.body.data.claim.id }, body: { outcome: 'failed', failureKind: 'infra', detail: 'test' } })

    const next = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(next.body.data).toMatchObject({ claim: null, safety: 'SAFETY_STOP' })
    expect(s.db.tables.work_claims!.map((c) => c.kind)).toEqual(['capture'])
  })
})

describe('a lane whose app has a finding only a person may clean (NO_AGENT_RULES)', () => {
  it('still takes a queued capture, then gets no code work and says why', async () => {
    const s = setup({
      ux_runs: [queued()],
      reports: [{ id: 'f1', project_id: GLOT, source: 'ai_scan', pattern_key: 'ai_scan:skill_packed_code:.claude/skills/x/run.mjs:packed code', status: 'classified' }],
    })
    const { laneId } = await register(s.app, ['screens_capture'])
    s.db.tables.work_hosts![0]!.status = { sandbox: { state: 'bwrap' } }
    const first = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(first.body.data.claim).toMatchObject({ kind: 'capture' })
    s.db.tables.work_claims![0]!.status = 'done'
    const next = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(next.body.data).toMatchObject({ claim: null, reason: expect.stringContaining('no agent may open the repo') })
  })
})

describe('claim', () => {
  it('takes the ready capture before its own work, with a fresh APK address, never cached', async () => {
    const { db, res, apk } = await claimed()
    expect(res.body.data.claim).toMatchObject({ kind: 'capture', model: null, capture: { runId: RUN, platform: 'android', appId: 'com.example.app', apkUrl: APK, pages: [{ key: '/' }, { key: '/learn' }] } })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'running', claim_id: res.body.data.claim.id, detail: 'Phone app capture on k' })
    expect(db.tables.work_claims![0]).toMatchObject({ kind: 'capture', ux_run_id: 'run1', report_id: null, status: 'active' })
    expect(apk).toHaveBeenCalledTimes(1)
  })

  it('an older daemon, or a capture still building, is never handed out', async () => {
    const old = setup({ ux_runs: [queued()] })
    const a = await register(old.app, ['fresh_eyes'])
    expect((await old.app.call('POST', '/v1/worker/claim', { body: { laneId: a.laneId } })).body.data.claim).toBeNull()
    const building = setup({ ux_runs: [queued({ current_progress: progress({ artifactId: null, appId: null }) })] })
    const b = await register(building.app, ['screens_capture'])
    expect((await building.app.call('POST', '/v1/worker/claim', { body: { laneId: b.laneId } })).body.data.claim).toBeNull()
    expect(building.db.tables.ux_runs![0]!.status).toBe('queued')
  })

  it('fails the capture with a plain reason when GitHub will not hand over the build', async () => {
    const s = setup({ ux_runs: [queued()] }, null)
    const { laneId } = await register(s.app, ['screens_capture'])
    const res = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(res.body.data.claim).toBeNull()
    expect(s.db.tables.ux_runs![0]).toMatchObject({ status: 'failed' })
    expect(String(s.db.tables.ux_runs![0]!.error)).toContain('GitHub did not hand over')
    expect(s.db.tables.work_claims![0]).toMatchObject({ status: 'done', outcome: 'failed' })
  })

  it('hands a fresh address to the worker that holds the claim, and to no one after it ends', async () => {
    const { app, claimId } = await claimed()
    const again = await app.call('POST', '/v1/worker/claims/:id/apk', { params: { id: claimId } })
    expect(again.body.data).toEqual({ apkUrl: APK })
    expect(again.headers['Cache-Control']).toBe('no-store')
    await app.call('POST', '/v1/worker/claims/:id/done', { params: { id: claimId }, body: { outcome: 'failed', failureKind: 'infra', detail: 'adb: no emulator' } })
    expect((await app.call('POST', '/v1/worker/claims/:id/apk', { params: { id: claimId } })).status).toBe(409)
  })
})

describe('the end of a capture', () => {
  it('a failed capture says why; an uploaded one keeps what it synced', async () => {
    const a = await claimed()
    await a.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: a.claimId }, body: { outcome: 'failed', failureKind: 'infra', detail: 'The emulator did not boot in 5 minutes.' } })
    expect(a.db.tables.ux_runs![0]).toMatchObject({ status: 'failed', error: 'The emulator did not boot in 5 minutes.' })

    const b = await claimed()
    b.db.tables.ux_runs![0]!.status = 'done'
    const done = await b.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: b.claimId }, body: { outcome: 'ran', detail: '2 screens taken and scored' } })
    expect(done.status).toBe(200)
    expect(b.db.tables.ux_runs![0]).toMatchObject({ status: 'done', error: null })
  })

  it('a lease that runs out fails the capture with a plain reason', async () => {
    const { db, app, laneId } = await claimed()
    db.tables.work_claims![0]!.lease_until = '2026-12-01T09:00:00Z'
    await app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(db.tables.work_claims![0]).toMatchObject({ status: 'expired', outcome: 'lease_expired' })
    expect(db.tables.ux_runs![0]!.status).toBe('failed')
    expect(String(db.tables.ux_runs![0]!.error)).toContain('stopped answering')
  })
})

// ── A website's signed-in pages (ADR 0110) ──────────────────────────────────

const PASSWORD = 'pw-only-in-the-claim-answer'
const webProgress = () => ({
  kind: 'worker_capture',
  platform: 'web',
  pages: [{ key: '/', path: null, label: 'Start page' }, { key: '/settings', path: '/settings', label: 'Settings' }],
  appId: null,
  repo: null,
  url: 'https://app.example.com/',
  viewport: { width: 1440, height: 900 },
  hostname: 'k',
  githubRunId: null,
  artifactId: null,
  buildReadyAt: null,
  known: 2,
})
const webQueued = (over: Record<string, unknown> = {}) =>
  queued({ platform: 'web', current_progress: webProgress(), account_granted_by: OWNER, account_grant_until: '2026-12-01T11:00:00Z', ...over })
const minting = () => {
  const mint = vi.fn(async () => ({ ok: true, account: { email: 'visitor-1@test.example', password: PASSWORD, name: 'Visitor', userId: 'u-1' } }))
  return { mint, fe: { mint: mint as never, isOperator: () => true, hookAccount: (async () => ({ ok: false, message: 'x' })) as never } }
}
const accountsOn = { project_settings: [{ project_id: GLOT, fresh_eyes_accounts: 'mushi' }] }

describe('signed-in pages of a website', () => {
  it('wakes the lane only for a daemon whose mushi-ux takes signed-in pages', async () => {
    const yes = await register(setup({ ux_runs: [webQueued()] }).app, ['screens_web'])
    expect(yes.answer.wake).toEqual([yes.laneId])
    expect((await register(setup({ ux_runs: [webQueued()] }).app, ['screens_capture'])).answer.wake).toEqual([])
  })

  it('hands the pages and one test account to the computer of the person who asked, once, and stores no password', async () => {
    const { mint, fe } = minting()
    const s = setup({ ux_runs: [webQueued()], ...accountsOn }, APK, fe)
    const { laneId } = await register(s.app, ['screens_web'])
    const res = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(res.body.data.claim).toMatchObject({
      kind: 'capture',
      capture: { runId: RUN, platform: 'web', url: 'https://app.example.com/', viewport: { width: 1440, height: 900 }, pages: [{ key: '/', path: '/' }, { key: '/settings', path: '/settings' }], account: { email: 'visitor-1@test.example', password: PASSWORD } },
    })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(mint).toHaveBeenCalledTimes(1)
    expect(s.db.tables.ux_runs![0]).toMatchObject({ status: 'running', detail: 'Signed-in pages on k', account_granted_by: null, account_grant_until: null, has_account: true })
    expect(JSON.stringify(s.db.tables)).not.toContain(PASSWORD)
    // The grant was spent: no second account for this run.
    expect(s.apk).not.toHaveBeenCalled()
  })

  it('never hands a website check to a daemon that cannot take it', async () => {
    for (const takes of [undefined, ['fresh_eyes'], ['screens_capture']]) {
      const s = setup({ ux_runs: [webQueued()], ...accountsOn })
      const { laneId } = await register(s.app, takes)
      expect((await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })).body.data.claim).toBeNull()
      expect(s.db.tables.ux_runs![0]!.status).toBe('queued')
    }
  })

  it('review r8: a web capture with no sign-in asked for records has_account false, never leaves it unknown', async () => {
    const s = setup({ ux_runs: [webQueued({ account_granted_by: null, account_grant_until: null })] })
    const { laneId } = await register(s.app, ['screens_web'])
    const res = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(res.body.data.claim.capture).toMatchObject({ platform: 'web', account: null })
    expect(s.db.tables.ux_runs![0]!.has_account).toBe(false)
  })

  it("takes the pages signed out, and says why, when the grant is not this computer owner's", async () => {
    const { mint, fe } = minting()
    const s = setup({ ux_runs: [webQueued({ account_granted_by: '0f000000-0000-4000-8000-0000000000bb' })], ...accountsOn }, APK, fe)
    const { laneId } = await register(s.app, ['screens_web'])
    const res = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(res.body.data.claim.capture).toMatchObject({ platform: 'web', account: null })
    expect(mint).not.toHaveBeenCalled()
    expect(String(s.db.tables.ux_runs![0]!.detail)).toContain('taken signed out')
    expect(s.db.tables.ux_runs![0]!.has_account).toBe(false)
  })
})

// Takes "Captures only" (2026-12-04): a machine that drives an emulator with no sandbox
// takes captures on that lane and never code work, with no app-wide pause.
describe('a lane that takes captures only', () => {
  it('takes a queued capture, then no code work, and says why', async () => {
    const s = setup({ ux_runs: [queued()], reports: [{ id: '00000000-0000-0000-0000-000000000091', project_id: GLOT, status: 'classified', severity: 'critical', lane: 'bug', confidence: 0.9, created_at: '2026-12-04T00:00:00Z' }] })
    const { laneId } = await register(s.app, ['screens_capture'])
    s.db.tables.work_lanes!.find((l) => l.id === laneId)!.min_severity = 'captures_only'
    const first = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(first.body.data.claim).toMatchObject({ kind: 'capture' })
    await s.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: first.body.data.claim.id }, body: { outcome: 'failed', failureKind: 'infra', detail: 'test' } })

    const next = await s.app.call('POST', '/v1/worker/claim', { body: { laneId } })
    expect(next.body.data.claim).toBeNull()
    expect(next.body.data.reason).toMatch(/captures and first-time user tests only/)
    expect(s.db.tables.work_claims!.map((c) => c.kind)).toEqual(['capture'])
  })
})
