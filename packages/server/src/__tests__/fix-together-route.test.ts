/**
 * POST /v1/admin/projects/:id/fixes/together (ADR 0111): several findings,
 * one pull request, on the person's own worker lane or on Mushi's cloud fix.
 * The answer is the console's result panel: what went in, what was skipped
 * and why, the split. One audit row per report.
 */
import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(), adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/safety-stops.ts', () => ({ safetyCheck: vi.fn(async () => ({ allowed: true })) }))
vi.mock('../../supabase/functions/_shared/dispatch.ts', () => ({ invokeFixWorker: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerCanAccessProject: async () => ({ allowed: true, role: 'owner' }),
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
}))

import { registerFixTogetherRoutes, type FixTogetherDeps } from '../../supabase/functions/api/routes/fix-together.ts'

const P = '10000000-0000-4000-8000-000000000001'
const U = 'u-1'
const R = (n: number) => `20000000-0000-4000-8000-00000000000${n}`
const report = (n: number, over: Record<string, unknown> = {}) => ({ id: R(n), project_id: P, status: 'classified', summary: `bug ${n}`, ...over })

function setup(seed: Record<string, Array<Record<string, unknown>>>, opts: { autofix?: boolean; safety?: FixTogetherDeps['safety']; chosenKey?: FixTogetherDeps['chosenKey'] } = {}) {
  const db = makeFakeDb(
    {
      project_settings: [{ project_id: P, autofix_enabled: opts.autofix ?? true, github_repo_url: 'https://github.com/o/r' }],
      project_repos: [{ id: 'repo-1', project_id: P, repo_url: 'https://github.com/o/r', is_primary: true }],
      fix_attempts: [],
      fix_dispatch_jobs: [],
      work_claims: [],
      work_queue: [],
      work_hosts: [],
      work_lanes: [],
      ...seed,
    },
    { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'] } },
  )
  const audits: Array<{ action: string; resourceId?: string; meta?: Record<string, unknown> }> = []
  const invoked: string[] = []
  const deps: FixTogetherDeps = {
    getServiceClient: () => db as never,
    jwtAuth: (async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set('userId', U)
      await next()
    }) as never,
    callerCanAccessProject: (async () => ({ allowed: true, role: 'owner' })) as never,
    logAudit: (async (_db: unknown, _p: string, _u: string, action: string, _t: string, resourceId?: string, meta?: Record<string, unknown>) => {
      audits.push({ action, resourceId, meta })
    }) as never,
    invokeFixWorker: async (id) => {
      invoked.push(id)
    },
    safety: opts.safety ?? (async () => ({ allowed: true })),
    now: () => new Date('2026-12-04T10:00:00Z'),
    token: async () => null,
    closePull: async () => false,
    comment: async () => false,
    chosenKey: opts.chosenKey ?? ((async () => ({ ok: false, message: 'unused' })) as never),
  }
  const app = new Hono()
  registerFixTogetherRoutes(app as never, deps)
  const post = async (body: unknown) => {
    const res = await app.request(`/v1/admin/projects/${P}/fixes/together`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
    return { status: res.status, body: (await res.json()) as { ok: boolean; data?: any; error?: { code: string; message: string } } }
  }
  return { db, audits, invoked, post }
}

describe('POST /v1/admin/projects/:id/fixes/together', () => {
  it('"Pause: Coding agents" refuses a cloud fix with the reason and queues nothing; a worker lane still takes it', async () => {
    const paused: FixTogetherDeps['safety'] = async (_db, _p, gate) => (gate === 'fix' ? { allowed: false, code: 'SAFETY_STOP', reason: 'Coding agents are paused for this app.' } : { allowed: true })
    const cloud = setup({ reports: [report(1), report(2)] }, { safety: paused })
    const refused = await cloud.post({ reportIds: [R(1), R(2)] })
    expect(refused.status).toBe(423)
    expect(refused.body.error).toEqual({ code: 'SAFETY_STOP', message: 'Coding agents are paused for this app.' })
    expect(cloud.db.table('fix_dispatch_jobs')).toEqual([])
    expect(cloud.invoked).toEqual([])
    const worker = setup(
      {
        reports: [report(1), report(2)],
        work_hosts: [{ id: 'h1', owner_user_id: U, takes: ['fix_together'], revoked_at: null }],
        work_lanes: [{ id: 'l1', name: 'glot-a', project_id: P, host_id: 'h1', mode: 'fix' }],
      },
      { safety: paused },
    )
    const queued = await worker.post({ reportIds: [R(1), R(2)] })
    expect(queued.status).toBe(200)
    expect(queued.body.data.via).toBe('worker')
  })

  it('starts one cloud fix for the eligible reports and says why the others stayed out', async () => {
    const s = setup({
      reports: [report(1), report(2), report(3, { status: 'fixed' }), report(4)],
      fix_attempts: [{ id: 'fa4', report_id: R(4), project_id: P, status: 'completed', pr_url: 'https://github.com/o/r/pull/41', pr_number: 41, pr_state: 'draft', merged_at: null, created_at: '2026-12-01T00:00:00Z' }],
    })
    const res = await s.post({ reportIds: [R(1), R(2), R(3), R(4)] })
    expect(res.status).toBe(200)
    expect(res.body.data.via).toBe('cloud')
    expect(res.body.data.groups).toEqual([{ leadReportId: R(1), reportIds: [R(1), R(2)], dispatchId: expect.any(String) }])
    expect(res.body.data.skipped).toEqual([
      { reportId: R(3), code: 'closed', reason: 'Already closed (fixed).' },
      { reportId: R(4), code: 'already_fixing', reason: 'Already being fixed in PR #41.' },
    ])
    const job = s.db.table('fix_dispatch_jobs')[0]!
    expect(job).toMatchObject({ report_id: R(1), status: 'queued', dispatch_metadata: { trigger: 'manual', together: { report_ids: [R(1), R(2)] } } })
    expect(s.invoked).toEqual([job.id])
    expect(s.audits.map((a) => [a.action, a.resourceId])).toEqual([['fix.together_requested', R(1)], ['fix.together_requested', R(2)]])
  })

  // 2026-12-15: a combined fix ignored the Cursor account the person chose and the pool's hourly key paid.
  it('a cloud combined fix is paid by the Cursor account the person chose, checked first', async () => {
    const asked: unknown[] = []
    const KEY = '30000000-0000-4000-8000-000000000001'
    const s = setup({ reports: [report(1), report(2)] }, {
      chosenKey: (async (_db: unknown, _p: string, id: string, o: unknown) => {
        asked.push([id, o])
        return { ok: true }
      }) as never,
    })
    const res = await s.post({ reportIds: [R(1), R(2)], cursorKeyId: KEY })
    expect(res.status).toBe(200)
    expect(asked).toEqual([[KEY, expect.objectContaining({ repoUrl: 'https://github.com/o/r', viewerId: U })]])
    expect(s.db.table('fix_dispatch_jobs')[0]).toMatchObject({ dispatch_metadata: { cursor_key_id: KEY } })
    expect(res.body.data.agent).toBe('cursor_cloud')
  })

  it('refuses a combined fix the chosen account cannot pay for, and starts nothing', async () => {
    const s = setup({ reports: [report(1), report(2)] }, { chosenKey: (async () => ({ ok: false, message: 'This account cannot reach the repository.' })) as never })
    const res = await s.post({ reportIds: [R(1), R(2)], cursorKeyId: '30000000-0000-4000-8000-000000000001' })
    expect(res.status).toBe(409)
    expect(res.body.error?.code).toBe('ACCOUNT_CANNOT_PAY')
    expect(s.db.table('fix_dispatch_jobs')).toEqual([])
    expect(s.invoked).toEqual([])
  })

  it('leaves out a drift finding whose saved removals wait for a person on Security, with the reason', async () => {
    const s = setup({ reports: [report(1), report(2), report(3, { environment: { securityCheck: { ruleId: 'live_only', target: { kind: 'drift', name: 'objects' } } }, custom_metadata: { security_check: { remove: { objects: ['public.f'], reason: 'old plan', at: '2026-12-04', by: 'u' } } } })] })
    const res = await s.post({ reportIds: [R(1), R(2), R(3)] })
    expect(res.status).toBe(200)
    expect(res.body.data.groups).toEqual([{ leadReportId: R(1), reportIds: [R(1), R(2)], dispatchId: expect.any(String) }])
    expect(res.body.data.skipped).toEqual([{ reportId: R(3), code: 'confirm_first', reason: 'Confirm these removals on the page "Is it safe to ship?" first: tick the objects to remove there and press Fix it. Waiting: public.f.' }])
    expect(JSON.stringify(s.db.table('fix_dispatch_jobs'))).not.toContain(R(3))
  })

  it('leaves out the report of an upkeep run, in the cloud and on a worker', async () => {
    const lanes = {
      work_hosts: [{ id: 'h1', owner_user_id: U, takes: ['fix_together'], revoked_at: null }],
      work_lanes: [{ id: 'l1', name: 'glot-a', project_id: P, host_id: 'h1', mode: 'fix' }],
    }
    for (const more of [{}, lanes]) {
      const s = setup({ reports: [report(1), report(2), report(3)], skill_runs: [{ id: R(3), kind: 'upkeep' }], ...more })
      const res = await s.post({ reportIds: [R(1), R(2), R(3)] })
      expect(res.body.data.groups).toMatchObject([{ reportIds: [R(1), R(2)] }])
      expect(res.body.data.skipped).toEqual([{ reportId: R(3), code: 'not_fixable', reason: expect.stringMatching(/^This is an upkeep pull request, and no agent/) }])
      expect(JSON.stringify([s.db.table('fix_dispatch_jobs'), s.db.table('work_queue')])).not.toContain(R(3))
    }
  })

  it('treats a report inside another combined cloud fix as already being fixed', async () => {
    const s = setup({
      reports: [report(1), report(2), report(3)],
      fix_dispatch_jobs: [{ id: 'j0', project_id: P, report_id: R(9), status: 'running', dispatch_metadata: { together: { report_ids: [R(9), R(3)] } } }],
    })
    const res = await s.post({ reportIds: [R(1), R(2), R(3)] })
    expect(res.body.data.skipped).toEqual([{ reportId: R(3), code: 'already_fixing', reason: 'A fix is already running for it.' }])
  })

  it("queues one combined fix on the person's lane whose machine takes it", async () => {
    const s = setup({
      reports: [report(1), report(2), report(3)],
      work_hosts: [{ id: 'h1', owner_user_id: U, takes: ['fix_together'], revoked_at: null }],
      work_lanes: [{ id: 'l1', name: 'glot-a', project_id: P, host_id: 'h1', mode: 'fix' }],
    })
    const res = await s.post({ reportIds: [R(1), R(2), R(3)] })
    expect(res.body.data).toMatchObject({ via: 'worker', lane: { id: 'l1', name: 'glot-a' }, groups: [{ leadReportId: R(1), reportIds: [R(1), R(2), R(3)] }] })
    expect(s.db.table('work_queue').map((q) => [q.lane_id, q.report_id, q.combined_report_ids])).toEqual([['l1', R(1), [R(2), R(3)]]])
    expect(s.db.table('fix_dispatch_jobs')).toHaveLength(0)
  })

  it('never picks a "Captures only" lane: it fixes no code', async () => {
    const s = setup({
      reports: [report(1), report(2)],
      work_hosts: [{ id: 'h1', owner_user_id: U, takes: ['fix_together'], revoked_at: null }],
      work_lanes: [{ id: 'l1', name: 'cap-glot', project_id: P, host_id: 'h1', mode: 'fix', min_severity: 'captures_only' }],
    })
    expect((await s.post({ reportIds: [R(1), R(2)] })).body.data.via).toBe('cloud')
    const asked = await s.post({ reportIds: [R(1), R(2)], via: 'worker', laneId: 'l1' })
    expect(asked.status).toBe(404)
    expect(s.db.table('work_queue')).toHaveLength(0)
  })

  it('says how to update a worker that fixes one report at a time', async () => {
    const s = setup({
      reports: [report(1), report(2)],
      work_hosts: [{ id: 'h1', owner_user_id: U, takes: ['screens_web'], revoked_at: null }],
      work_lanes: [{ id: 'l1', name: 'glot-a', project_id: P, host_id: 'h1', mode: 'fix' }],
    })
    // Auto: the old worker is passed over for the cloud.
    expect((await s.post({ reportIds: [R(1), R(2)] })).body.data.via).toBe('cloud')
    const asked = await s.post({ reportIds: [R(1), R(2)], via: 'worker', laneId: 'l1' })
    expect(asked.status).toBe(409)
    expect(asked.body.error).toMatchObject({ code: 'WORKER_TOO_OLD' })
    expect(asked.body.error?.message).toMatch(/glot-a runs a Mushi Mushi CLI that fixes one report at a time/)
  })

  it('splits into the fewest pull requests and says so', async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7].map((n) => R(n))
    const s = setup({ reports: [1, 2, 3, 4, 5, 6, 7].map((n) => report(n)) })
    const res = await s.post({ reportIds: ids })
    expect(res.body.data.groups.map((g: { reportIds: string[] }) => g.reportIds.length)).toEqual([4, 3])
    expect(res.body.data.splitReason).toMatch(/^7 reports make 2 pull requests/)
    expect(s.db.table('fix_dispatch_jobs')).toHaveLength(2)
  })

  it('refuses fewer than two findings, and a cloud fix on a diagnose-only app', async () => {
    expect((await setup({ reports: [report(1)] }).post({ reportIds: [R(1)] })).status).toBe(400)
    const off = await setup({ reports: [report(1), report(2)] }, { autofix: false }).post({ reportIds: [R(1), R(2)] })
    expect(off.body.error?.code).toBe('AUTOFIX_DISABLED')
  })
})
