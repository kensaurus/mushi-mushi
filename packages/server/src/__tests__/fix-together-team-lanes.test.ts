/**
 * Fix selected together on the app's lanes (lead, on the owner's delegation, 2026-12-10): a team
 * member with no machine of their own sends a combined fix to a fix lane of the app on a
 * teammate's machine, as they may already queue single reports there (work.ts writableLane, one
 * rule: mayQueueOnAppLanes). Viewers and off-team guests change nothing (review r5); a lane of
 * another app is not found; the caller's own lane is still preferred.
 *
 * The access check is the real one (api/shared.ts callerCanAccessProject) over a seeded team, run
 * inside a changing request as jwtAuth does, so the guest rule is the production rule.
 */
import { Hono } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) noop[k] = () => {}
  noop.child = () => noop
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null, getUserClient: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn(), withSentry: (f: unknown) => f }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(), adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: vi.fn(async () => ({ allowed: true })) }))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ invokeFixWorker: vi.fn(async () => undefined) }))

const T = 'a0000000-0000-4000-8000-0000000000a1'
const P = 'b0000000-0000-4000-8000-000000000001'
const P2 = 'b0000000-0000-4000-8000-000000000002'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const MEMBER = 'c0000000-0000-4000-8000-000000000002'
const VIEWER = 'c0000000-0000-4000-8000-000000000003'
const TEAM_VIEWER = 'c0000000-0000-4000-8000-000000000004'
/** Not on the team; an admin row on the app: a guest changes nothing whatever the role (review r5). */
const GUEST_ADMIN = 'c0000000-0000-4000-8000-000000000005'
const R = (n: number) => `d0000000-0000-4000-8000-00000000000${n}`
const report = (n: number) => ({ id: R(n), project_id: P, status: 'classified', summary: `bug ${n}`, restricted_at: null })

type Row = Record<string, unknown>
const ownerHost = { id: 'h-owner', owner_user_id: OWNER, takes: ['fix_together'], revoked_at: null }
const ownerLane = { id: 'l-owner', name: 'glot-owner', project_id: P, host_id: 'h-owner', mode: 'fix', min_severity: null }

let registerFixTogetherRoutes: typeof import('../../supabase/functions/api/routes/fix-together.ts').registerFixTogetherRoutes
let callerCanAccessProject: typeof import('../../supabase/functions/api/shared.ts').callerCanAccessProject
let runForRequestMethod: typeof import('../../supabase/functions/_shared/request-write-scope.ts').runForRequestMethod

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined, toObject: () => ({}) } }
  ;({ registerFixTogetherRoutes } = await import('../../supabase/functions/api/routes/fix-together.ts'))
  ;({ callerCanAccessProject } = await import('../../supabase/functions/api/shared.ts'))
  ;({ runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts'))
})

function setup(lanes: { hosts: Row[]; lanes: Row[] }) {
  const now = '2026-12-10T00:00:00Z'
  const db: FakeDb = makeFakeDb(
    {
      organizations: [{ id: T, name: 'Acme', slug: 'acme', owner_id: OWNER, is_personal: false, plan_id: 'pro', created_at: now }],
      organization_members: [
        { organization_id: T, user_id: OWNER, role: 'owner', created_at: now },
        { organization_id: T, user_id: MEMBER, role: 'member', created_at: now },
        { organization_id: T, user_id: TEAM_VIEWER, role: 'viewer', created_at: now },
      ],
      projects: [
        { id: P, name: 'glot', slug: 'glot', owner_id: OWNER, organization_id: T, created_at: now },
        { id: P2, name: 'other', slug: 'other', owner_id: OWNER, organization_id: T, created_at: now },
      ],
      project_members: [
        { project_id: P, user_id: OWNER, role: 'owner' },
        { project_id: P, user_id: VIEWER, role: 'viewer', invited_by: OWNER },
        { project_id: P, user_id: GUEST_ADMIN, role: 'admin', invited_by: OWNER },
      ],
      project_settings: [{ project_id: P, autofix_enabled: true, github_repo_url: 'https://github.com/o/r' }],
      project_repos: [{ id: 'repo-1', project_id: P, repo_url: 'https://github.com/o/r', is_primary: true }],
      reports: [report(1), report(2)],
      fix_attempts: [],
      fix_dispatch_jobs: [],
      work_claims: [],
      work_queue: [],
      work_hosts: lanes.hosts,
      work_lanes: lanes.lanes,
    },
    { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'] } },
  )
  const audits: Array<{ actor: string; action: string; resourceId?: string; meta?: Row }> = []
  let caller = MEMBER
  const app = new Hono()
  registerFixTogetherRoutes(app as never, {
    getServiceClient: () => db as never,
    // As jwtAuth: the caller, and the request's changing scope (the guest rule reads it).
    jwtAuth: (async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
      c.set('userId', caller)
      c.set('authMethod', 'jwt')
      await runForRequestMethod(c.req.method, next)
    }) as never,
    callerCanAccessProject,
    logAudit: (async (_db: unknown, _p: string, actor: string, action: string, _t: string, resourceId?: string, meta?: Row) => {
      audits.push({ actor, action, resourceId, meta })
    }) as never,
    invokeFixWorker: async () => undefined,
    safety: async () => ({ allowed: true }),
    now: () => new Date('2026-12-10T10:00:00Z'),
    token: async () => null,
    closePull: async () => false,
    stopAgent: async () => undefined,
    comment: async () => false,
    chosenKey: (async () => ({ ok: false, message: 'unused' })) as never,
  })
  const post = async (as: string, body: Row) => {
    caller = as
    const res = await app.request(`/v1/admin/projects/${P}/fixes/together`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { status: res.status, body: (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } } }
  }
  /** Nothing queued, dispatched or audited. */
  const untouched = () => {
    expect(db.table('work_queue')).toEqual([])
    expect(db.table('fix_dispatch_jobs')).toEqual([])
    expect(audits).toEqual([])
  }
  return { db, audits, post, untouched }
}

describe('Fix selected together on the app lanes of a teammate', () => {
  it("sends a member's combined fix to the owner's lane when the member has no machine", async () => {
    const s = setup({ hosts: [ownerHost], lanes: [ownerLane] })
    const res = await s.post(MEMBER, { reportIds: [R(1), R(2)] })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ via: 'worker', lane: { id: 'l-owner', name: 'glot-owner', mine: false }, groups: [{ leadReportId: R(1), reportIds: [R(1), R(2)] }] })
    // The queue row names the member who sent it, as a Workers queue write does.
    expect(s.db.table('work_queue').map((q) => [q.lane_id, q.report_id, q.combined_report_ids, q.source, q.added_by])).toEqual([['l-owner', R(1), [R(2)], 'console', MEMBER]])
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
    expect(s.audits.map((a) => [a.actor, a.action, a.resourceId, a.meta?.lane, a.meta?.lane_mine])).toEqual([
      [MEMBER, 'fix.together_requested', R(1), 'glot-owner', false],
      [MEMBER, 'fix.together_requested', R(2), 'glot-owner', false],
    ])
  })

  it('takes the app lane the member picks by id', async () => {
    const s = setup({ hosts: [ownerHost], lanes: [ownerLane] })
    const res = await s.post(MEMBER, { reportIds: [R(1), R(2)], via: 'worker', laneId: 'l-owner' })
    expect(res.status).toBe(200)
    expect(res.body.data.lane).toEqual({ id: 'l-owner', name: 'glot-owner', mine: false })
  })

  it('refuses a viewer of the app and a viewer on the team, and changes nothing', async () => {
    for (const viewer of [VIEWER, TEAM_VIEWER]) {
      const s = setup({ hosts: [ownerHost], lanes: [ownerLane] })
      const res = await s.post(viewer, { reportIds: [R(1), R(2)], via: 'worker', laneId: 'l-owner' })
      expect([403, 404]).toContain(res.status)
      expect(res.body.ok).toBe(false)
      s.untouched()
    }
  })

  it('refuses an off-team guest, whatever their role on the app, and changes nothing', async () => {
    const s = setup({ hosts: [ownerHost], lanes: [ownerLane] })
    for (const body of [{ reportIds: [R(1), R(2)] }, { reportIds: [R(1), R(2)], via: 'worker', laneId: 'l-owner' }]) {
      const res = await s.post(GUEST_ADMIN, body)
      expect([403, 404]).toContain(res.status)
      expect(res.body.ok).toBe(false)
    }
    s.untouched()
  })

  it("answers 404 for a lane of another app, a captures-only lane and a revoked machine's lane", async () => {
    const s = setup({
      hosts: [ownerHost, { id: 'h-old', owner_user_id: OWNER, takes: ['fix_together'], revoked_at: '2026-12-01T00:00:00Z' }],
      lanes: [
        ownerLane,
        { id: 'l-p2', name: 'other-app', project_id: P2, host_id: 'h-owner', mode: 'fix', min_severity: null },
        { id: 'l-cap', name: 'captures', project_id: P, host_id: 'h-owner', mode: 'fix', min_severity: 'captures_only' },
        { id: 'l-old', name: 'old-machine', project_id: P, host_id: 'h-old', mode: 'fix', min_severity: null },
      ],
    })
    for (const laneId of ['l-p2', 'l-cap', 'l-old']) {
      const res = await s.post(MEMBER, { reportIds: [R(1), R(2)], via: 'worker', laneId })
      expect(res.status).toBe(404)
      expect(res.body.error?.code).toBe('NOT_FOUND')
    }
    s.untouched()
  })

  it("prefers the caller's own lane: the owner's for the owner, the member's for the member", async () => {
    const lanes = {
      hosts: [ownerHost, { id: 'h-member', owner_user_id: MEMBER, takes: ['fix_together'], revoked_at: null }],
      // The member's lane sorts first by name: the owner must still get their own.
      lanes: [ownerLane, { id: 'l-member', name: 'a-member', project_id: P, host_id: 'h-member', mode: 'fix', min_severity: null }],
    }
    const owner = await setup(lanes).post(OWNER, { reportIds: [R(1), R(2)] })
    expect(owner.body.data.lane).toEqual({ id: 'l-owner', name: 'glot-owner', mine: true })
    const member = await setup(lanes).post(MEMBER, { reportIds: [R(1), R(2)] })
    expect(member.body.data.lane).toEqual({ id: 'l-member', name: 'a-member', mine: true })
  })

  it("keeps a member with a lane of their own off a teammate's lane unless they pick it", async () => {
    // Their own machine fixes one report at a time: auto goes to the cloud, as before.
    const lanes = { hosts: [ownerHost, { id: 'h-member', owner_user_id: MEMBER, takes: [], revoked_at: null }], lanes: [ownerLane, { id: 'l-member', name: 'member-old', project_id: P, host_id: 'h-member', mode: 'fix', min_severity: null }] }
    const auto = await setup(lanes).post(MEMBER, { reportIds: [R(1), R(2)] })
    expect(auto.body.data.via).toBe('cloud')
    const picked = await setup(lanes).post(MEMBER, { reportIds: [R(1), R(2)], via: 'worker', laneId: 'l-owner' })
    expect(picked.body.data.lane).toEqual({ id: 'l-owner', name: 'glot-owner', mine: false })
  })

  it("names the update when the app's only lane fixes one report at a time", async () => {
    const s = setup({ hosts: [{ ...ownerHost, takes: [] }], lanes: [ownerLane] })
    expect((await s.post(MEMBER, { reportIds: [R(1), R(2)] })).body.data.via).toBe('cloud')
    const asked = await s.post(MEMBER, { reportIds: [R(1), R(2)], via: 'worker', laneId: 'l-owner' })
    expect(asked.status).toBe(409)
    expect(asked.body.error?.code).toBe('WORKER_TOO_OLD')
  })
})
