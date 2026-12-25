/**
 * Automatic safety stops and kill switches (ADR 0092), the TypeScript side:
 * the verdict parser fails closed, every path that starts or merges work
 * asks, the LLM switch is read before any provider call, notifications go
 * out once, and only an owner or admin in the console can reset or switch.
 * The SQL rules themselves run on PGlite in
 * automatic-safety-stops.runtime.test.ts.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
const state = vi.hoisted(() => ({ db: null as unknown }))

// The check itself is setting-marks.test.ts; here it lets the save through (ADR 0144).
vi.mock('../../supabase/functions/_shared/setting-guard.ts', () => ({ askSettingGuard: async () => ({ proofId: null }), sendSettingMarks: async () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({ emitFirstFixDispatched: () => {} }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {} }))
vi.mock('../../supabase/functions/api/shared.ts', () => ({ callerCanAccessProject: async () => ({ allowed: false, role: null }) }))
vi.mock('../../supabase/functions/_shared/fix-merge.ts', () => ({
  mergeGithubPullRequest: vi.fn(async () => ({ merged: true, sha: 'm1' })),
}))

type Safety = typeof import('../../supabase/functions/_shared/safety-stops.ts')
type Dispatch = typeof import('../../supabase/functions/_shared/dispatch.ts')
type Merge = typeof import('../../supabase/functions/_shared/gated-merge.ts')
type Sweep = typeof import('../../supabase/functions/_shared/safety-sweep.ts')
type Routes = typeof import('../../supabase/functions/api/routes/safety.ts')
type Alerts = typeof import('../../supabase/functions/_shared/llm-budget-alerts.ts')
type Home = typeof import('../../supabase/functions/_shared/project-home.ts')
let safety: Safety
let dispatch: Dispatch
let merge: Merge
let sweep: Sweep
let routes: Routes
let alerts: Alerts
let home: Home

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  safety = await import('../../supabase/functions/_shared/safety-stops.ts')
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  merge = await import('../../supabase/functions/_shared/gated-merge.ts')
  sweep = await import('../../supabase/functions/_shared/safety-sweep.ts')
  routes = await import('../../supabase/functions/api/routes/safety.ts')
  alerts = await import('../../supabase/functions/_shared/llm-budget-alerts.ts')
  home = await import('../../supabase/functions/_shared/project-home.ts')
})

const P = '10000000-0000-4000-8000-000000000001'
const OTHER = '10000000-0000-4000-8000-000000000002'
const R1 = '20000000-0000-4000-8000-000000000001'
const STOP = { id: 's1', project_id: P, scope: 'project', message: '5 merged fixes broke something in the last 24 hours.', reset_at: null }

beforeEach(() => safety?.resetLlmSwitchCache())

describe('parseSafetyAnswer fails closed', () => {
  it('a read error, an empty answer or a malformed one is "not allowed"', () => {
    for (const [data, error] of [
      [null, { code: 'XX000', message: 'connection reset' }],
      [null, null],
      [{ allowed: 'yes' }, null],
      [{ allowed: false }, null],
    ] as const) {
      const v = safety.parseSafetyAnswer(data, error)
      expect(v).toMatchObject({ allowed: false, code: 'SAFETY_UNAVAILABLE' })
    }
  })

  it('only a database without the migration is let through, and named as such', () => {
    expect(safety.parseSafetyAnswer(null, { code: 'PGRST202', message: 'no function' })).toBe('not_deployed')
    expect(safety.parseSafetyAnswer({ allowed: true, tripped: [] }, null)).toEqual({ allowed: true, tripped: [] })
  })

  it('maps a trigger refusal from any insert to the stop and its reason', () => {
    expect(safety.safetyStopFromDbError({ message: 'safety_stop: Fixes are paused for this app.', hint: 'PROJECT_PAUSED' })).toEqual({ code: 'PROJECT_PAUSED', reason: 'Fixes are paused for this app.' })
    expect(safety.safetyStopFromDbError({ message: 'duplicate key' })).toBeNull()
  })

  it('a thrown client error is "not allowed", and new stops are handed to the notifier', async () => {
    const thrown = await safety.safetyCheck({ rpc: () => Promise.reject(new Error('fetch failed')) } as never, P, 'dispatch')
    expect(thrown).toMatchObject({ allowed: false, code: 'SAFETY_UNAVAILABLE' })
    const notify = vi.fn(async () => {})
    const tripped = [{ id: 's9', scope: 'project', cause: 'regressions', message: 'x' }]
    const v = await safety.safetyCheck({ rpc: async () => ({ data: { allowed: false, code: 'SAFETY_STOP', reason: 'x', tripped }, error: null }) } as never, P, 'dispatch', { notify })
    expect(v.allowed).toBe(false)
    await Promise.resolve()
    expect(notify).toHaveBeenCalledWith(expect.anything(), P, tripped)
  })
})

describe('the LLM kill switch', () => {
  it('the platform switch wins, a project switch names the app, no row is "on"', async () => {
    const db = makeFakeDb({ automation_switches: [{ project_id: null, llm_paused: true, reason: 'provider incident' }] })
    await expect(safety.assertLlmNotPaused(db as never, P)).rejects.toThrow(/every app by the Mushi Mushi operator: provider incident/)
    safety.resetLlmSwitchCache()
    const own = makeFakeDb({ automation_switches: [{ project_id: OTHER, llm_paused: true }, { project_id: P, llm_paused: true, reason: null }] })
    await expect(safety.assertLlmNotPaused(own as never, P)).rejects.toBeInstanceOf(safety.LlmPausedError)
    safety.resetLlmSwitchCache()
    const free = makeFakeDb({ automation_switches: [{ project_id: OTHER, llm_paused: true }] })
    await expect(safety.assertLlmNotPaused(free as never, P)).resolves.toBeUndefined()
  })

  it('an unreadable switch refuses the call; a missing table (before the migration) does not', async () => {
    const broken = makeFakeDb({}, { failRead: (t) => (t === 'automation_switches' ? 'timeout' : null) })
    await expect(safety.assertLlmNotPaused(broken as never, P)).rejects.toBeInstanceOf(safety.LlmSwitchUnavailableError)
    safety.resetLlmSwitchCache()
    const before = makeFakeDb({}, { failRead: (t) => (t === 'automation_switches' ? { code: '42P01', message: 'no table' } : null) })
    await expect(safety.assertLlmNotPaused(before as never, P)).resolves.toBeUndefined()
  })

  it('withLlmFailover never reaches the provider while AI calls are paused for the app', async () => {
    const failover = await import('../../supabase/functions/_shared/llm-failover.ts')
    const db = makeFakeDb({
      automation_switches: [{ project_id: P, llm_paused: true, reason: 'cost review' }],
      project_settings: [{ project_id: P, monthly_llm_budget_usd: null }],
    })
    let called = false
    const err = await failover.withLlmFailover(db as never, P, 'anthropic', async () => {
      called = true
      return 'x'
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(safety.LlmPausedError)
    expect(called).toBe(false)
    expect(failover.isStage1LlmUnavailable(err)).toBe(true)
  })
})

describe('dispatchFixForReport', () => {
  function db(extra: Record<string, Array<Record<string, unknown>>> = {}): FakeDb {
    const d = makeFakeDb({
      project_settings: [{ project_id: P, autofix_enabled: true }],
      reports: [{ id: R1, project_id: P, status: 'classified', category: 'bug', lane: 'bug' }],
      ...extra,
    }, { autoId: true })
    state.db = d
    return d
  }

  it('refuses while a stop is open, for a person too, and queues nothing', async () => {
    const d = db({ safety_stops: [STOP] })
    const r = await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'manual' })
    expect(r).toMatchObject({ ok: false, code: 'SAFETY_STOP' })
    expect(r.message).toContain('reset it in Health > Safety stops')
    expect(d.table('fix_dispatch_jobs')).toEqual([])
  })

  it('refuses while the dispatch switch is off; dispatches once it is back on', async () => {
    const d = db({ automation_switches: [{ project_id: P, dispatch_paused: true }] })
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'automatic' })).toMatchObject({ ok: false, code: 'PROJECT_PAUSED' })
    d.table('automation_switches')[0].dispatch_paused = false
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'automatic' })).toMatchObject({ ok: true })
    expect(d.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  it('refuses a drift finding whose saved removals wait for a person on Security; a confirmed plan goes', async () => {
    const d = db()
    Object.assign(d.table('reports')[0]!, { environment: { securityCheck: { ruleId: 'live_only', target: { kind: 'drift', name: 'objects' } } }, custom_metadata: { security_check: { remove: { objects: ['public.f'], reason: 'old plan', at: '2026-12-04', by: 'u' } } } })
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'manual' })).toMatchObject({ ok: false, code: 'DRIFT_CONFIRM_FIRST' })
    expect(d.table('fix_dispatch_jobs')).toEqual([])
    ;(d.table('reports')[0]!.custom_metadata as { security_check: { remove: Record<string, unknown> } }).security_check.remove.confirmed = true
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'manual' })).toMatchObject({ ok: true })
  })

  it('refuses while fixes are paused (Pause: Coding agents), so no job is queued only to be skipped', async () => {
    const d = db({ automation_switches: [{ project_id: P, dispatch_paused: false, fix_paused: true }] })
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'manual' })).toMatchObject({ ok: false, code: 'PROJECT_PAUSED' })
    expect(d.table('fix_dispatch_jobs')).toEqual([])
    d.table('automation_switches')[0].fix_paused = false
    expect(await dispatch.dispatchFixForReport({ projectId: P, reportId: R1, skipMembershipCheck: true, trigger: 'manual' })).toMatchObject({ ok: true })
  })
})

describe('gatedMergePullRequest and trains', () => {
  const input = (over: Record<string, unknown> = {}) => ({
    projectId: P,
    token: 't',
    ref: { owner: 'o', repo: 'r' },
    number: 7,
    pull: { headSha: 'h1', baseRepoId: 1, baseRepoFullName: 'o/r' },
    merge: { mergeMethod: 'squash' as const },
    override: false,
    overrideReason: null,
    confirmPendingReview: false,
    authMethod: 'apiKey',
    role: 'member',
    ...over,
  })

  it('an open stop refuses Mushi, an API key and an MCP client with 423 before GitHub is read', async () => {
    const db = makeFakeDb({ safety_stops: [STOP] })
    const service = await merge.gatedMergePullRequest(db as never, input({ caller: 'service', expectedHeadSha: 'h1', authMethod: 'service' }) as never)
    expect(service).toMatchObject({ ok: false, status: 423, code: 'SAFETY_STOP' })
    expect(await merge.gatedMergePullRequest(db as never, input() as never)).toMatchObject({ ok: false, status: 423 })
    expect(db.rpcCalls.map((c) => c.args.p_action)).toEqual(['merge_auto', 'merge_auto'])
  })

  it('a person in the console is held only by the merge switch', async () => {
    const db = makeFakeDb({ safety_stops: [STOP] })
    const person = await merge.gatedMergePullRequest(db as never, input({ authMethod: 'jwt', role: 'owner' }) as never)
    // Past the safety check: the next gate (the repo is not connected) answers.
    expect(person).toMatchObject({ ok: false, code: 'REPO_NOT_IN_PROJECT' })
    db.table('automation_switches').push({ project_id: P, merge_paused: true })
    expect(await merge.gatedMergePullRequest(db as never, input({ authMethod: 'jwt', role: 'owner' }) as never)).toMatchObject({ ok: false, status: 423, code: 'PROJECT_PAUSED' })
  })

  it('a release train is automatic: refused while a stop is open', async () => {
    const db = makeFakeDb({ safety_stops: [STOP] })
    const r = await merge.gatedTrainMerge(db as never, { projectId: P, token: 't', ref: { owner: 'o', repo: 'r' }, trainPr: 9, trainHeadSha: 'h', members: [] })
    expect(r).toMatchObject({ ok: false, code: 'SAFETY_STOP', refused: [] })
  })
})

describe('notifications', () => {
  const deps = () => ({
    email: vi.fn(async () => {}),
    slack: vi.fn(async () => {}),
    operator: vi.fn(async () => {}),
    ownerEmail: vi.fn(async () => 'owner@example.test'),
    consoleUrl: 'https://console.example.test',
  })

  it('sends each stop once, to email, Slack and the operator', async () => {
    const db = makeFakeDb({
      projects: [{ id: P, name: 'My app' }],
      project_settings: [{ project_id: P, alert_email: null, slack_channel_id: 'C1' }],
      safety_stops: [{ ...STOP, notified_at: null }],
    })
    const d = deps()
    expect(await sweep.notifySafetyStopsWith(db as never, P, [STOP], d)).toBe(1)
    expect(await sweep.notifySafetyStopsWith(db as never, P, [STOP], d)).toBe(0)
    expect(d.email).toHaveBeenCalledTimes(1)
    expect(d.email).toHaveBeenCalledWith('owner@example.test', 'Safety stop: Mushi Mushi paused automatic work for My app', expect.stringContaining('/health?view=safety&project='))
    expect(d.slack).toHaveBeenCalledWith(P, 'C1', expect.stringContaining('resets the stop with a reason'))
  })

  it('releases the claim when every channel fails, so the next sweep retries', async () => {
    const db = makeFakeDb({ projects: [{ id: P, name: 'x' }], project_settings: [{ project_id: P }], safety_stops: [{ ...STOP, notified_at: null }] })
    const d = { ...deps(), ownerEmail: vi.fn(async () => null), operator: vi.fn(async () => { throw new Error('down') }) }
    expect(await sweep.notifySafetyStopsWith(db as never, P, [STOP], d)).toBe(0)
    expect(db.table('safety_stops')[0].notified_at).toBeNull()
  })

  it('drift signals read as plain sentences', () => {
    expect(sweep.driftSentences([{ id: 'acceptance_drop', now: 0.33, before: 0.8 }, { id: 'unknown' }])).toEqual([
      'The AI reviewer approved 33% of fixes this week, down from 80%.',
    ])
  })
})

describe('the default monthly spend alert (no budget set)', () => {
  function fake(rows: unknown[]) {
    const updates: unknown[] = []
    const db = {
      updates,
      from(table: string) {
        const chain: Record<string, unknown> = {
          select: () => chain,
          is: () => chain,
          not: () => Promise.resolve({ data: rows, error: null }),
          eq: () => chain,
          maybeSingle: () => Promise.resolve({ data: { name: 'My app' }, error: null }),
          update: (v: unknown) => {
            updates.push({ table, v })
            return { eq: () => Promise.resolve({ error: null }) }
          },
        }
        return chain
      },
    }
    return db
  }
  const now = new Date('2026-12-02T00:00:00Z')
  const read = (spendUsd: number) => async () => ({ budgetUsd: null, spendUsd, over: false, resetsAt: '2027-01-01T00:00:00.000Z' }) as never

  it('alerts once a month at the line, says nothing was paused, and records the month', async () => {
    const db = fake([{ project_id: P, monthly_llm_alert_usd: 50, llm_budget_alert_state: null, slack_channel_id: null, alert_email: 'a@example.test' }])
    const deps = { email: vi.fn(async () => {}), slack: vi.fn(async () => {}), operator: vi.fn(async () => {}), ownerEmail: vi.fn(async () => null), readState: read(51) }
    expect(await alerts.runLlmSpendAlerts(db as never, deps, { now, consoleUrl: 'https://c' })).toEqual({ checked: 1, sent: 1, errors: 0 })
    expect(deps.email).toHaveBeenCalledWith('a@example.test', 'My app passed $50 of AI spend this month', expect.stringContaining('Nothing was paused'))
    expect(db.updates).toEqual([{ table: 'project_settings', v: { llm_budget_alert_state: { spend_alert_month: '2026-12' } } }])
  })

  it('stays quiet under the line and after this month\'s alert', async () => {
    const under = fake([{ project_id: P, monthly_llm_alert_usd: 50, llm_budget_alert_state: null, slack_channel_id: null, alert_email: 'a@example.test' }])
    const deps = { email: vi.fn(async () => {}), slack: vi.fn(async () => {}), operator: vi.fn(async () => {}), ownerEmail: vi.fn(async () => null), readState: read(10) }
    expect((await alerts.runLlmSpendAlerts(under as never, deps, { now, consoleUrl: 'https://c' })).sent).toBe(0)
    const done = fake([{ project_id: P, monthly_llm_alert_usd: 50, llm_budget_alert_state: { spend_alert_month: '2026-12' }, slack_channel_id: null, alert_email: 'a@example.test' }])
    expect((await alerts.runLlmSpendAlerts(done as never, { ...deps, readState: read(99) }, { now, consoleUrl: 'https://c' })).sent).toBe(0)
    expect(deps.email).not.toHaveBeenCalled()
  })
})

describe('console routes', () => {
  type Res = { status: number; body: { ok: boolean; data?: any; error?: { code: string; message: string } } }
  type Handler = (c: unknown) => Promise<unknown>
  function app(role: string | null, authMethod: string, operator = false, opts: { auditDown?: boolean } = {}) {
    const handlers: Record<string, Handler> = {}
    const add = (m: string) => (path: string, ...h: Handler[]) => {
      handlers[`${m} ${path}`] = h[h.length - 1]
    }
    const db = makeFakeDb(
      { safety_stops: [{ ...STOP, id: '30000000-0000-4000-8000-000000000001', cause: 'regressions' }], project_settings: [{ project_id: P, safety_regressions_max: 5 }] },
      { failWrite: (table) => (opts.auditDown && table === 'audit_logs' ? 'audit_logs is read-only' : null) },
    )
    const rpc = vi.spyOn(db, 'rpc')
    routes.registerSafetyRoutes({ get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH') } as never, {
      ...routes.defaultSafetyRouteDeps,
      getServiceClient: () => db as never,
      access: async () => ({ allowed: role !== null, role: role as never }),
      isOperator: () => operator,
      logAudit: (async () => {}) as never,
    })
    const call = async (key: string, opts: { params?: Record<string, string>; body?: unknown } = {}): Promise<Res> => {
      const vars: Record<string, unknown> = { userId: 'u1', authMethod }
      const c = {
        req: { param: (k: string) => opts.params?.[k], json: async () => opts.body ?? {}, header: () => undefined },
        get: (k: string) => vars[k],
        json: (b: unknown, status = 200) => ({ body: b, status }),
      }
      return (await handlers[key](c)) as Res
    }
    return { call, rpc, db }
  }
  const resetParams = { pid: P, id: '30000000-0000-4000-8000-000000000001' }

  it('only an owner or admin in a console session can reset, and only with a reason', async () => {
    for (const [role, auth] of [['member', 'jwt'], ['viewer', 'jwt'], ['owner', 'apiKey']] as const) {
      const a = app(role, auth)
      const r = await a.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: resetParams, body: { reason: 'looked at it, CI flake' } })
      expect(r.status).toBe(403)
      expect(a.rpc).not.toHaveBeenCalledWith('safety_reset', expect.anything())
    }
    const owner = app('owner', 'jwt')
    expect((await owner.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: resetParams, body: { reason: 'ok' } })).status).toBe(400)
    await owner.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: resetParams, body: { reason: 'CI runner fixed' } })
    expect(owner.rpc).toHaveBeenCalledWith('safety_reset', { p_stop: resetParams.id, p_actor: 'u1', p_reason: 'CI runner fixed' })
  })

  it('a reset, a switch change and a threshold change write their audit row first', async () => {
    const owner = app('owner', 'jwt')
    expect((await owner.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: resetParams, body: { reason: 'CI runner fixed' } })).body.ok).toBe(true)
    await owner.call('PUT /v1/admin/projects/:pid/safety/switches', { params: { pid: P }, body: { fix: true, dispatch: false, merge: false, llm: false, reason: 'pause fixes' } })
    await owner.call('PATCH /v1/admin/projects/:pid/safety/settings', { params: { pid: P }, body: { regressionsMax: 7 } })
    const rows = owner.db.table('audit_logs') as Array<{ action: string; actor_id: string; resource_id: string | null; metadata: Record<string, unknown> }>
    expect(rows.map((r) => r.action)).toEqual(['safety_stop.reset', 'safety_switch.changed', 'safety_settings.updated'])
    expect(rows[0]).toMatchObject({ actor_id: 'u1', resource_id: resetParams.id, metadata: { scope: 'project', cause: 'regressions', reason: 'CI runner fixed' } })
    expect(rows[2].metadata).toEqual({ safety_regressions_max: 7 })
  })

  it('nothing changes when the audit row cannot be written', async () => {
    const owner = app('owner', 'jwt', false, { auditDown: true })
    const reset = await owner.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: resetParams, body: { reason: 'CI runner fixed' } })
    expect(reset.status).toBe(503)
    expect(reset.body.error?.code).toBe('AUDIT_UNAVAILABLE')
    const sw = await owner.call('PUT /v1/admin/projects/:pid/safety/switches', { params: { pid: P }, body: { fix: true, dispatch: true, merge: true, llm: true, reason: 'pause it all' } })
    expect(sw.status).toBe(503)
    expect(owner.rpc).not.toHaveBeenCalled()
    const set = await owner.call('PATCH /v1/admin/projects/:pid/safety/settings', { params: { pid: P }, body: { regressionsMax: 9 } })
    expect(set.status).toBe(503)
    expect(owner.db.table('project_settings')).toEqual([{ project_id: P, safety_regressions_max: 5 }])
    expect(owner.db.table('safety_events')).toEqual([])
  })

  it('a stop from another app is not found', async () => {
    const admin = app('admin', 'jwt')
    const r = await admin.call('POST /v1/admin/projects/:pid/safety/stops/:id/reset', { params: { pid: OTHER, id: resetParams.id }, body: { reason: 'CI runner fixed' } })
    expect(r.status).toBe(404)
  })

  it('switches need every flag and a reason; the platform row needs the operator', async () => {
    const admin = app('admin', 'jwt')
    expect((await admin.call('PUT /v1/admin/projects/:pid/safety/switches', { params: { pid: P }, body: { fix: true, reason: 'pause it' } })).status).toBe(400)
    await admin.call('PUT /v1/admin/projects/:pid/safety/switches', { params: { pid: P }, body: { fix: true, dispatch: true, merge: false, llm: false, reason: 'pause it all' } })
    expect(admin.rpc).toHaveBeenCalledWith('safety_set_switches', expect.objectContaining({ p_project: P, p_fix: true, p_dispatch: true, p_reason: 'pause it all' }))
    expect((await admin.call('PUT /v1/admin/safety/platform', { body: { fix: true, dispatch: true, merge: true, llm: true, reason: 'incident' } })).status).toBe(403)
    const op = app(null, 'jwt', true)
    await op.call('PUT /v1/admin/safety/platform', { body: { fix: false, dispatch: false, merge: false, llm: true, reason: 'provider incident' } })
    expect(op.rpc).toHaveBeenCalledWith('safety_set_switches', expect.objectContaining({ p_project: null, p_llm: true }))
  })

  it('the load freeze is a platform switch: the operator sets it with a reason; left out, it is kept', async () => {
    const op = app(null, 'jwt', true)
    expect((await op.call('PUT /v1/admin/safety/platform', { body: { fix: false, dispatch: false, merge: false, llm: false, loadFreeze: 'yes', reason: 'memory outage' } })).status).toBe(400)
    await op.call('PUT /v1/admin/safety/platform', { body: { fix: false, dispatch: false, merge: false, llm: false, loadFreeze: true, reason: 'memory outage' } })
    expect(op.rpc).toHaveBeenLastCalledWith('safety_set_switches', expect.objectContaining({ p_project: null, p_load_freeze: true, p_reason: 'memory outage' }))
    await op.call('PUT /v1/admin/safety/platform', { body: { fix: true, dispatch: false, merge: false, llm: false, reason: 'pause the agents' } })
    // Not sent: the stored freeze stays as it is (the SQL default null keeps it).
    expect(op.rpc.mock.calls.at(-1)?.[1]).not.toHaveProperty('p_load_freeze')
    const owner = app('owner', 'jwt')
    const r = await owner.call('PUT /v1/admin/projects/:pid/safety/switches', { params: { pid: P }, body: { fix: false, dispatch: false, merge: false, llm: false, loadFreeze: true, reason: 'freeze it' } })
    expect(r.status).toBe(400)
    expect(owner.rpc).not.toHaveBeenCalled()
    expect((await app('admin', 'jwt').call('PUT /v1/admin/safety/platform', { body: { fix: false, dispatch: false, merge: false, llm: false, loadFreeze: true, reason: 'memory outage' } })).status).toBe(403)
  })

  it('the safety page reads the load freeze on its own: no platform row is "not frozen"', async () => {
    const owner = app('owner', 'jwt')
    const r = await owner.call('GET /v1/admin/projects/:pid/safety', { params: { pid: P } })
    expect(r.body.ok).toBe(true)
    expect(r.body.data.loadFreeze).toBe(false)
    owner.db.table('automation_switches').push({ project_id: null, load_frozen: true })
    expect((await owner.call('GET /v1/admin/projects/:pid/safety', { params: { pid: P } })).body.data.loadFreeze).toBe(true)
  })

  it('the widget switch (ADR 0122): owner or admin with a reason, audited first; the platform row needs the operator', async () => {
    for (const [role, auth] of [['member', 'jwt'], ['owner', 'apiKey']] as const) {
      const a = app(role, auth)
      expect((await a.call('PUT /v1/admin/projects/:pid/safety/widget', { params: { pid: P }, body: { paused: true, reason: 'bad web release' } })).status).toBe(403)
      expect(a.rpc).not.toHaveBeenCalled()
    }
    const owner = app('owner', 'jwt')
    expect((await owner.call('PUT /v1/admin/projects/:pid/safety/widget', { params: { pid: P }, body: { paused: true, reason: 'bad web release', versions: ['latest'] } })).status).toBe(400)
    await owner.call('PUT /v1/admin/projects/:pid/safety/widget', { params: { pid: P }, body: { paused: true, reason: 'bad web release', versions: ['1.42.0'] } })
    expect(owner.rpc).toHaveBeenCalledWith('safety_set_widget_switch', { p_project: P, p_actor: 'u1', p_paused: true, p_versions: ['1.42.0'], p_reason: 'bad web release' })
    const rows = owner.db.table('audit_logs') as Array<{ action: string; metadata: Record<string, unknown> }>
    expect(rows.map((r) => r.action)).toEqual(['safety_widget.changed'])
    const down = app('owner', 'jwt', false, { auditDown: true })
    expect((await down.call('PUT /v1/admin/projects/:pid/safety/widget', { params: { pid: P }, body: { paused: true, reason: 'bad web release' } })).status).toBe(503)
    expect(down.rpc).not.toHaveBeenCalled()
    expect((await app('admin', 'jwt').call('PUT /v1/admin/safety/platform/widget', { body: { paused: true, reason: 'bad web release' } })).status).toBe(403)
    const op = app(null, 'jwt', true)
    await op.call('PUT /v1/admin/safety/platform/widget', { body: { paused: true, reason: 'bad web release' } })
    expect(op.rpc).toHaveBeenCalledWith('safety_set_widget_switch', expect.objectContaining({ p_project: null, p_paused: true, p_versions: null }))
  })

  it('the release ring (ADR 0122): owner or admin with a reason, audited first; only 0 or 1', async () => {
    expect((await app('member', 'jwt').call('PUT /v1/admin/projects/:pid/safety/ring', { params: { pid: P }, body: { ring: 0, reason: 'early access' } })).status).toBe(403)
    const owner = app('owner', 'jwt')
    expect((await owner.call('PUT /v1/admin/projects/:pid/safety/ring', { params: { pid: P }, body: { ring: 2, reason: 'early access' } })).status).toBe(400)
    expect((await owner.call('PUT /v1/admin/projects/:pid/safety/ring', { params: { pid: P }, body: { ring: 0, reason: 'no' } })).status).toBe(400)
    expect((await owner.call('PUT /v1/admin/projects/:pid/safety/ring', { params: { pid: P }, body: { ring: 0, reason: 'early access' } })).body.ok).toBe(true)
    expect(owner.db.table('project_settings')).toEqual([expect.objectContaining({ project_id: P, release_ring: 0 })])
    expect((owner.db.table('audit_logs') as Array<{ action: string }>).map((r) => r.action)).toEqual(['release_ring.changed'])
    const down = app('owner', 'jwt', false, { auditDown: true })
    expect((await down.call('PUT /v1/admin/projects/:pid/safety/ring', { params: { pid: P }, body: { ring: 0, reason: 'early access' } })).status).toBe(503)
    expect(down.db.table('project_settings')).toEqual([{ project_id: P, safety_regressions_max: 5 }])
  })

  it("never lists an operators' feature on another account's app, not even with a row that says everyone", async () => {
    const a = app('owner', 'jwt')
    const names = async () => ((await a.call('GET /v1/admin/projects/:pid/safety', { params: { pid: P } })).body.data.ring.flags as Array<{ name: string }>).map((f) => f.name)
    expect(await names()).not.toContain('pairwise_screen_hold')
    a.db.table('release_flags').push({ name: 'pairwise_screen_hold', stage: 'everyone', reason: 'r', updated_at: 'd' })
    expect(await names()).not.toContain('pairwise_screen_hold')
  })

  it('a release flag override needs the operator, a known flag and a stage', async () => {
    expect((await app('owner', 'jwt').call('PUT /v1/admin/safety/flags/:name', { params: { name: 'pairwise_screen_hold' }, body: { stage: 'off', reason: 'judge outage' } })).status).toBe(403)
    const op = app(null, 'jwt', true)
    expect((await op.call('PUT /v1/admin/safety/flags/:name', { params: { name: 'nope' }, body: { stage: 'off', reason: 'judge outage' } })).status).toBe(404)
    expect((await op.call('PUT /v1/admin/safety/flags/:name', { params: { name: 'pairwise_screen_hold' }, body: { stage: 'half', reason: 'judge outage' } })).status).toBe(400)
    // It stays with the operators: a click can turn it off, never open it to everyone (ADR 0122, 2026-12-24).
    const open = await op.call('PUT /v1/admin/safety/flags/:name', { params: { name: 'pairwise_screen_hold' }, body: { stage: 'everyone', reason: 'judge outage' } })
    expect(open.status).toBe(400)
    expect(open.body.error?.message).toContain('stays with operators')
    expect(op.db.table('release_flags')).toEqual([])
    expect((await op.call('PUT /v1/admin/safety/flags/:name', { params: { name: 'pairwise_screen_hold' }, body: { stage: 'off', reason: 'judge outage' } })).body.ok).toBe(true)
    expect(op.db.table('release_flags')).toEqual([expect.objectContaining({ name: 'pairwise_screen_hold', stage: 'off', reason: 'judge outage', updated_by: 'u1' })])
  })

  it('thresholds stay inside the database bounds', () => {
    expect(routes.parseSafetySettings({ regressionsMax: 1 })).toEqual({ ok: false, message: 'regressionsMax must be a whole number from 2 to 100.' })
    expect(routes.parseSafetySettings({ windowHours: 12.5 }).ok).toBe(false)
    expect(routes.parseSafetySettings({ spendMultiplier: 2.5, monthlyAlertUsd: null })).toEqual({ ok: true, patch: { safety_spend_multiplier: 2.5, monthly_llm_alert_usd: null } })
    expect(routes.parseSafetySettings({})).toEqual({ ok: false, message: 'Nothing to change.' })
  })
})

describe('Needs you', () => {
  it('an open stop is the first row, with one action', () => {
    const items = home.buildNeedsYou({
      projectId: P,
      health: [],
      criticalWaiting: 3,
      pipeline: null,
      sdk: null,
      safetyStops: [{ id: 's1', scope: 'project', message: '5 merged fixes broke something.' }, { id: 's2', scope: 'cloud', message: 'x' }],
    })
    expect(items[0]).toMatchObject({ id: 'safety_stop', count: 2, action: { label: 'Review' } })
    expect(items[0].text).toBe('Safety stop: 5 merged fixes broke something. (1 more stop)')
  })
})

describe('every path that starts or merges work asks (source ratchet)', () => {
  // Behaviour is tested above and on PGlite; this keeps a refactor from
  // dropping the question on a path that has no route test of its own.
  const FN = resolve(__dirname, '../../supabase/functions')
  const SITES: Array<{ file: string; call: string; before: string }> = [
    // The fix worker asks before the health gate and before any model or git work.
    { file: 'fix-worker/fix-gates.ts', call: "safetyCheck(db, dispatch.project_id, 'fix'", before: '1c. Stop the line' },
    // …and the worker runs those gates before it records an attempt or starts an agent.
    { file: 'fix-worker/index.ts', call: 'await runFixGates(db, dispatch, log)', before: ".from('fix_attempts')" },
    { file: '_shared/dispatch.ts', call: "safetyCheck(db, input.projectId, 'dispatch'", before: ".from('fix_dispatch_jobs')" },
    { file: 'api/routes/fix-dispatch.ts', call: "safetyCheck(db, body.projectId, 'dispatch'", before: ".from('fix_dispatch_jobs')" },
    { file: 'api/routes/work.ts', call: "safetyCheck(db as never, projectId, 'lane'", before: '' },
    { file: '_shared/gated-merge.ts', call: "safetyCheck(db, input.projectId, person ? 'merge' : 'merge_auto')", before: 'mergeGithubPullRequest(input.token, ref' },
    { file: '_shared/gated-merge.ts', call: "safetyCheck(db, input.projectId, 'merge_auto')", before: 'mergeGithubPullRequest(input.token, input.ref' },
  ]
  for (const site of SITES) {
    it(`${site.file}: ${site.call.split('(')[0]}`, () => {
      const src = readFileSync(resolve(FN, site.file), 'utf8')
      const at = src.indexOf(site.call)
      expect(at, `missing: ${site.call}`).toBeGreaterThan(0)
      if (site.before) {
        const later = src.indexOf(site.before, at)
        expect(later, `${site.before} must come after the safety check`).toBeGreaterThan(at)
      }
    })
  }
})
