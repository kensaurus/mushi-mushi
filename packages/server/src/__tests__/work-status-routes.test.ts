/**
 * FILE: work-status-routes.test.ts
 * PURPOSE: Worker visibility routes (ADR 0048 amendment 2026-10-28) through
 *          the real handlers on an in-memory database:
 *            - the heartbeat stores each run's stage and log lines, and
 *              answers `recheckAccount` only while a console request is newer
 *              than the machine's last account check;
 *            - GET /v1/admin/work/lanes carries the flags; GET …/stats counts
 *              the same ones for the sidebar badge;
 *            - "Stop this run" ends the claim (the next heartbeat reports it
 *              lost, so the machine stops the agent), only for the app's owner
 *              or an admin or the machine's owner, and is audited;
 *            - "Re-check the account" only for the machine's owner.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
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
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  callerProjectIds: async () => [],
  callerCanAccessProject: async () => ({ allowed: false, role: null }),
}))

let work: typeof import('../../supabase/functions/api/routes/work.ts')
beforeAll(async () => {
  work = await import('../../supabase/functions/api/routes/work.ts')
})

let NOW = new Date('2026-10-28T12:00:00Z')
const P1 = '1000000a-0000-4000-8000-000000000000'
const KEY = '9000000a-0000-4000-8000-000000000000'
const R1 = '20000001-0000-4000-8000-000000000000'
const CLAIM = '30000001-0000-4000-8000-000000000000'
const HOST_HASH = 'a'.repeat(64)

type Res = { status: number; body: { ok: boolean; data?: any; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handler: Handler }> = []
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handler: h[h.length - 1] }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handler: h[h.length - 1] }) }
  put(path: string, ...h: Handler[]) { this.routes.push({ method: 'PUT', path, handler: h[h.length - 1] }) }
  patch(path: string, ...h: Handler[]) { this.routes.push({ method: 'PATCH', path, handler: h[h.length - 1] }) }
  delete(path: string, ...h: Handler[]) { this.routes.push({ method: 'DELETE', path, handler: h[h.length - 1] }) }
  async call(method: string, path: string, opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string>; vars?: Record<string, unknown> } = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: 'u1', authMethod: 'apiKey', apiKeyScopes: ['worker:run'], apiKeyId: KEY, ...opts.vars }
    const c = {
      req: { json: async () => opts.body ?? {}, param: (k: string) => opts.params?.[k], header: () => undefined, query: (k: string) => opts.query?.[k] },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      header: () => {},
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handler(c)) as Res
  }
}

const console_ = (userId: string) => ({ vars: { userId, authMethod: 'jwt', apiKeyScopes: undefined } })

function setup(roles: Record<string, string> = { u1: 'member', u2: 'member', u3: 'admin' }) {
  const db: FakeDb = makeFakeDb(
    { projects: [{ id: P1, name: 'glot.it' }], reports: [{ id: R1, project_id: P1, status: 'classified', severity: 'high', summary: 'Total wrong', created_at: '2026-10-27T00:00:00Z' }] },
    { autoId: true, uniques: { work_queue: ['lane_id', 'report_id'], work_lanes: ['host_id', 'name'] }, partialUniques: { work_claims: { keys: ['report_id'], where: (r) => r.status === 'active' } } },
  )
  const app = new FakeApp()
  const audits: Array<{ action: string; resourceId?: string; metadata?: Record<string, unknown> }> = []
  let currentUser = 'u1'
  const statusAccess = async (c: unknown) => {
    currentUser = (c as { get: (k: string) => string }).get('userId')
    const role = roles[currentUser] ?? null
    return { allowed: role !== null, role: role as never }
  }
  work.registerWorkRoutes(app as never, {
    ...work.defaultWorkRouteDeps,
    getServiceClient: () => db as never,
    access: statusAccess,
    accessMany: accessManyFrom(statusAccess),
    projectIds: async () => [P1],
    claimRateLimit: async () => ({ allowed: true }),
    logAudit: (async (_db: unknown, _p: string, _u: string, action: string, _t: string, resourceId?: string, metadata?: Record<string, unknown>) => {
      audits.push({ action, resourceId, metadata })
    }) as never,
    now: () => NOW,
  })
  return { db, app, audits }
}

const hb = (runs: unknown[], claims: string[], checks: Record<string, unknown> = {}) => ({
  host: { hostId: HOST_HASH, hostname: 'alienware', platform: 'wsl2', version: '0.32.0' },
  status: { state: 'working', agents: runs.length, maxAgents: 4, load1: 37, cpus: 16, checks, slots: [] },
  lanes: [{ name: 'glot', projectId: P1, status: { state: 'working', runs: 3, inflight: runs } }],
  claims,
})

const stuckRun = { runId: CLAIM, kind: 'fix', reportId: R1, ageSec: 4 * 3600, stage: 'commit', stageSec: 4 * 3600 - 300, model: 'grok-4.7-xhigh-fast', log: ['commit: pnpm exec tsc --noEmit'] }

async function withStuckRun() {
  const s = setup()
  const first = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], []) })
  const laneId = first.body.data.lanes[0].id as string
  const hostId = s.db.table('work_hosts')[0]!.id as string
  s.db.table('work_claims').push({
    id: CLAIM, lane_id: laneId, host_id: hostId, project_id: P1, report_id: R1, kind: 'fix', status: 'active', from_queue: false,
    claimed_at: new Date(NOW.getTime() - 4 * 3600_000).toISOString(), lease_until: new Date(NOW.getTime() + 30 * 60_000).toISOString(),
    finished_at: null, outcome: null, failure_kind: null, detail: null, pr_url: null, auto_requeued: false,
  })
  const second = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([stuckRun], [CLAIM], { cursor: { result: 'timed_out', ageSec: 300, detail: 'timed out after 90 s', account: null } }) })
  expect(second.body.data.renewed).toEqual([CLAIM])
  return { ...s, laneId, hostId }
}

describe('the heartbeat keeps the run telemetry', () => {
  it('stores the stage and log lines of each run', async () => {
    const s = await withStuckRun()
    const status = s.db.table('work_lanes')[0]!.status as { runs: number; inflight: Array<Record<string, unknown>> }
    expect(status.runs).toBe(3)
    expect(status.inflight[0]).toMatchObject({ runId: CLAIM, stage: 'commit', log: ['commit: pnpm exec tsc --noEmit'] })
    expect((s.db.table('work_hosts')[0]!.status as Record<string, unknown>).checks).toMatchObject({ cursor: { result: 'timed_out' } })
  })
})

describe('GET /v1/admin/work/lanes and /stats carry the same flags', () => {
  it('flags the run stuck in the commit hook, with Stop', async () => {
    const s = await withStuckRun()
    const res = await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))
    expect(res.status).toBe(200)
    const flags = res.body.data.flags as Array<{ kind: string; title: string; stage: string; actions: Array<{ kind: string }> }>
    const stuck = flags.find((f) => f.kind === 'run_stuck')!
    expect(stuck.title).toBe('glot: a run has held an agent space for 4 h')
    expect(stuck.stage).toBe('commit')
    expect(stuck.actions[0]).toMatchObject({ kind: 'stop_run', claimId: CLAIM })
    expect(flags.map((f) => f.kind)).toEqual(expect.arrayContaining(['run_stuck', 'account_check', 'machine_busy']))
    const stats = await s.app.call('GET', '/v1/admin/work/stats', console_('u1'))
    // Since 2026-11-11 /stats also says whether the fix agents have credits and
    // whether the caller has a worker (the console's out-of-credits card and the
    // report page's "Send to my local worker" read them).
    expect(stats.body.data).toEqual({
      flags: flags.length,
      danger: flags.filter((f) => (f as { severity?: string }).severity === 'danger').length,
      top: (flags[0] as { title: string }).title,
      agentCredits: { out: false, since: null, refused: 0, backAt: null, backLabel: null },
      hasWorker: true,
    })
  })
})

describe('the end date of the key a machine runs on', () => {
  it('is on the machine, and in the same flag for the tab and the badge; other keys say nothing', async () => {
    const s = setup()
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], []) })
    const read = async () => (await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))).body.data
    s.db.table('project_api_keys').push({ id: KEY, owner_user_id: 'u1', scopes: ['worker:run'], is_active: true, is_org_scoped: true, created_at: '2026-09-01T00:00:00Z', expires_at: null })
    expect((await read()).hosts[0].keyExpiresAt).toBeNull()
    s.db.table('project_api_keys')[0]!.expires_at = '2026-10-31T00:00:00Z'
    const data = await read()
    expect(data.hosts[0].keyExpiresAt).toBe('2026-10-31T00:00:00Z')
    expect(data.flags.filter((f: { kind: string }) => f.kind === 'key_ending').map((f: { title: string }) => f.title)).toEqual(['The worker key of alienware ends on 31 October 2026, 00:00 UTC'])
    expect((await s.app.call('GET', '/v1/admin/work/stats', console_('u1'))).body.data.flags).toBe(data.flags.length)
  })
})

describe('POST /v1/admin/work/claims/:id/stop', () => {
  it('refuses a member who does not own the machine', async () => {
    const s = await withStuckRun()
    const res = await s.app.call('POST', '/v1/admin/work/claims/:id/stop', { params: { id: CLAIM }, ...console_('u2') })
    expect(res.status).toBe(403)
    expect(s.db.table('work_claims')[0]!.status).toBe('active')
  })

  it('an admin stops it: the claim ends, it is audited, and the next heartbeat tells the machine it lost the run', async () => {
    const s = await withStuckRun()
    const res = await s.app.call('POST', '/v1/admin/work/claims/:id/stop', { params: { id: CLAIM }, ...console_('u3') })
    expect(res.status).toBe(200)
    expect(s.db.table('work_claims')[0]).toMatchObject({ status: 'done', outcome: 'stopped', detail: 'Stopped from the console after 4 h (stage: commit).' })
    expect(s.audits).toEqual([expect.objectContaining({ action: 'fix_dispatch.cancelled', resourceId: CLAIM, metadata: expect.objectContaining({ source: 'worker_stop', stage: 'commit' }) })])
    NOW = new Date(NOW.getTime() + 60_000)
    const next = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([stuckRun], [CLAIM]) })
    expect(next.body.data.lost).toEqual([CLAIM])
    const again = await s.app.call('POST', '/v1/admin/work/claims/:id/stop', { params: { id: CLAIM }, ...console_('u3') })
    expect(again.status).toBe(409)
  })

  it('the machine\'s owner may stop it too', async () => {
    const s = await withStuckRun()
    const res = await s.app.call('POST', '/v1/admin/work/claims/:id/stop', { params: { id: CLAIM }, ...console_('u1') })
    expect(res.status).toBe(200)
  })
})

describe('POST /v1/admin/work/hosts/:id/recheck', () => {
  it('only the owner asks; the heartbeat answers recheckAccount until the machine checks again', async () => {
    const s = await withStuckRun()
    expect((await s.app.call('POST', '/v1/admin/work/hosts/:id/recheck', { params: { id: s.hostId }, ...console_('u3') })).status).toBe(404)
    const before = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], [], { cursor: { result: 'timed_out', ageSec: 300, detail: '', account: null } }) })
    expect(before.body.data.recheckAccount).toBe(false)
    const asked = await s.app.call('POST', '/v1/admin/work/hosts/:id/recheck', { params: { id: s.hostId }, ...console_('u1') })
    expect(asked.status).toBe(200)
    NOW = new Date(NOW.getTime() + 60_000)
    // The machine's last check is older than the request: check again.
    const pending = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], [], { cursor: { result: 'timed_out', ageSec: 400, detail: '', account: null } }) })
    expect(pending.body.data.recheckAccount).toBe(true)
    // It checked 20 s ago, after the request: done.
    const done = await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], [], { cursor: { result: 'expected', ageSec: 20, detail: '', account: null } }) })
    expect(done.body.data.recheckAccount).toBe(false)
  })
})

// ── "Switch account" (ADR 0048 amendment 2026-10-28) ────────────────────────

const LINK = 'https://cursor.com/loginDeepControl?challenge=abcDEF123_-xyz&uuid=1f95da85-6fc6-4e9c-8795-0ef1b7913f90&mode=login&redirectTarget=cli'
/** A heartbeat from a daemon that can switch (or an older one, can: undefined), with its switch report. */
const hbSwitch = (cursorLogin?: Record<string, unknown>, can: string[] | null = ['cursor_login']) => {
  const b = hb([], [], { cursor: { result: 'expected', ageSec: 30, detail: 'Logged in', account: 'w***@e***.com' } }) as Record<string, any>
  return { ...b, host: { ...b.host, ...(can ? { can } : {}) }, status: { ...b.status, ...(cursorLogin ? { cursorLogin } : {}) } }
}

async function withSwitchableHost(can: string[] | null = ['cursor_login']) {
  const s = setup()
  const first = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch(undefined, can) })
  expect(first.status).toBe(200)
  const hostId = s.db.table('work_hosts')[0]!.id as string
  return { ...s, hostId }
}

const switchTo = (s: { app: FakeApp; hostId: string }, account: unknown, who = 'u1', extra: Record<string, unknown> = {}) =>
  s.app.call('POST', '/v1/admin/work/hosts/:id/cursor-account', { params: { id: s.hostId }, body: { account, ...extra }, ...console_(who) })
const readSwitch = (s: { app: FakeApp; hostId: string }, who = 'u1') => s.app.call('GET', '/v1/admin/work/hosts/:id/cursor-login', { params: { id: s.hostId }, ...console_(who) })

describe('Switch the Cursor account from the console', () => {
  it('only the machine\'s owner, only from a console session, only with an e-mail address', async () => {
    const s = await withSwitchableHost()
    expect((await switchTo(s, 'dev@example.com', 'u3')).status).toBe(403) // an admin of the app, not the machine's owner
    expect((await switchTo(s, 'dev@example.com', 'u2')).status).toBe(403)
    const byKey = await s.app.call('POST', '/v1/admin/work/hosts/:id/cursor-account', { params: { id: s.hostId }, body: { account: 'dev@example.com' } })
    expect(byKey.status).toBe(403)
    expect(byKey.body.error!.code).toBe('CONSOLE_ONLY')
    for (const bad of ['', 'dev', 'a b@c.com', `${'x'.repeat(250)}@g.com`, 42]) expect((await switchTo(s, bad)).status).toBe(400)
    expect((await readSwitch(s, 'u3')).status).toBe(403)
    expect(s.db.table('work_hosts')[0]!.cursor_account ?? null).toBeNull()
  })

  it('a machine whose CLI cannot switch says to update it', async () => {
    const s = await withSwitchableHost(null)
    const res = await switchTo(s, 'dev@example.com')
    expect(res.status).toBe(409)
    expect(res.body.error!.code).toBe('CLI_TOO_OLD')
    // Console only: the dialog already shows the update command; the error names the docs, not a plain npm i -g.
    expect(res.body.error!.message).toMatch(/Update it there \(How to update a worker: https:\/\/kensaur\.us\/mushi-mushi\/docs\/sdks\/cli#updating-a-worker\)/)
    expect(res.body.error!.message).not.toMatch(/npm i -g/)
    expect((await readSwitch(s)).body.data.canSwitch).toBe(false)
  })

  it('the whole switch: request → the machine picks it up → link (owner only) → signed in; audited without the link', async () => {
    const s = await withSwitchableHost()
    const asked = await switchTo(s, 'Dev@Example.com')
    expect(asked.status).toBe(200)
    expect(asked.body.data.login).toMatchObject({ state: 'requested', account: 'dev@example.com' })
    expect(s.audits).toEqual([expect.objectContaining({ action: 'worker.cursor_account_switch', resourceId: s.hostId, metadata: expect.objectContaining({ account: 'd***@e***.com' }) })])

    const pick = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch() })
    expect(pick.body.data.cursorAccount).toBe('dev@example.com')
    const requestId = pick.body.data.cursorLogin.requestId as string
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/)

    await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch({ requestId, state: 'link_ready', url: LINK }) })
    const owner = await readSwitch(s)
    expect(owner.body.data.login).toMatchObject({ state: 'link_ready', url: LINK })
    // The link is nowhere else: not in the machine's status, the lanes read, the badge or the audit rows.
    expect(JSON.stringify(s.db.table('work_hosts')[0]!.status)).not.toContain('cursor.com')
    const lanes = await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))
    expect(JSON.stringify(lanes.body)).not.toContain('cursor.com/login')
    // 2026-12-05: masked for the owner too; the full address is only in the owner's switch read (above).
    expect(lanes.body.data.hosts[0]).toMatchObject({ cursorAccount: 'd***@e***.com', canSwitchAccount: true, cursorLogin: { state: 'link_ready', account: 'd***@e***.com' } })
    expect(JSON.stringify(lanes.body)).not.toContain('dev@example.com')
    const asAdmin = await s.app.call('GET', '/v1/admin/work/lanes', console_('u3'))
    expect(asAdmin.body.data.hosts[0].cursorAccount).toBe('d***@e***.com')
    const stats = await s.app.call('GET', '/v1/admin/work/stats', console_('u1'))
    expect(JSON.stringify(stats.body)).not.toContain('cursor.com')
    expect(JSON.stringify(s.audits)).not.toContain('cursor.com')

    const done = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch({ requestId, state: 'signed_in', detail: 'Signed in as dev@example.com.' }) })
    expect(done.body.data.cursorLogin).toBeNull()
    const after = await readSwitch(s)
    expect(after.body.data.login).toMatchObject({ state: 'signed_in', detail: 'Signed in as d***@e***.com.' })
    expect(after.body.data.login.url).toBeUndefined()
    expect(JSON.stringify(s.db.table('work_hosts')[0]!.cursor_login)).not.toContain('cursor.com')
  })

  it('one switch at a time: a second is refused until it ends, and Start again replaces it', async () => {
    const s = await withSwitchableHost()
    expect((await switchTo(s, 'dev@example.com')).status).toBe(200)
    const second = await switchTo(s, 'other@example.com')
    expect(second.status).toBe(409)
    expect(second.body.error!.code).toBe('IN_PROGRESS')
    const first = (s.db.table('work_hosts')[0]!.cursor_login as { requestId: string }).requestId
    const again = await switchTo(s, 'other@example.com', 'u1', { restart: true })
    expect(again.status).toBe(200)
    const next = (s.db.table('work_hosts')[0]!.cursor_login as { requestId: string }).requestId
    expect(next).not.toBe(first)
    // The machine's report about the replaced request changes nothing.
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch({ requestId: first, state: 'signed_in' }) })
    expect((await readSwitch(s)).body.data.login).toMatchObject({ state: 'requested', account: 'other@example.com' })
    expect(s.audits.at(-1)!.metadata).toMatchObject({ restarted: true })
  })

  it('an offline machine keeps the request until it checks in, and it expires after an hour', async () => {
    const s = await withSwitchableHost()
    NOW = new Date(NOW.getTime() + 10 * 60_000) // the machine missed its heartbeats
    const asked = await switchTo(s, 'dev@example.com')
    expect(asked.body.data.online).toBe(false)
    expect(asked.body.data.message).toMatch(/offline; it starts the switch when it checks in/)
    expect((await readSwitch(s)).body.data).toMatchObject({ online: false, login: { state: 'requested' } })
    NOW = new Date(NOW.getTime() + 61 * 60_000)
    const late = await readSwitch(s)
    expect(late.body.data.login).toMatchObject({ state: 'expired', detail: expect.stringMatching(/did not pick up the request within an hour/) })
    const beat = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch() })
    expect(beat.body.data.cursorLogin).toBeNull()
    // An expired switch can be started again without "restart".
    expect((await switchTo(s, 'dev@example.com')).status).toBe(200)
  })

  it('a wrong account or a failure ends the switch with why; a malformed report changes nothing', async () => {
    const s = await withSwitchableHost()
    await switchTo(s, 'dev@example.com')
    const requestId = (s.db.table('work_hosts')[0]!.cursor_login as { requestId: string }).requestId
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch({ requestId, state: 'link_ready', url: 'https://evil.example/login' }) })
    expect((await readSwitch(s)).body.data.login.state).toBe('requested')
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hbSwitch({ requestId, state: 'wrong_account', detail: 'Signed in as worker.account@example.com, not dev@example.com.' }) })
    expect((await readSwitch(s)).body.data.login).toMatchObject({ state: 'wrong_account', detail: 'Signed in as w***@e***.com, not d***@e***.com.' })
  })

  it('the account flag offers Switch account', async () => {
    const s = setup()
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], [], { cursor: { result: 'other_account', ageSec: 60, detail: 'Logged in as worker.account@example.com', account: 'd***@e***.com' } }) })
    const lanes = await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))
    const flag = (lanes.body.data.flags as Array<{ kind: string; actions: Array<{ kind: string }> }>).find((f) => f.kind === 'account_check')!
    expect(flag.actions.map((a) => a.kind)).toEqual(['switch_account', 'recheck_account', 'copy_command'])
  })

  it('stays quiet about another account while the machine is switching on purpose', async () => {
    const s = setup()
    const body = hb([], [], { cursor: { result: 'other_account', ageSec: 60, detail: 'Logged in as worker.account@example.com', account: 'd***@e***.com' } }) as Record<string, any>
    await s.app.call('POST', '/v1/worker/heartbeat', { body: { ...body, status: { ...body.status, state: 'switching-account' } } })
    const lanes = await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))
    expect((lanes.body.data.flags as Array<{ kind: string }>).some((f) => f.kind === 'account_check')).toBe(false)
  })
})

describe('Who pays on a worker with several Cursor accounts (ADR 0109)', () => {
  const ACCOUNTS = [
    { id: 'main', email: 'm***@e***.com', state: 'ready', first: 97.4, other: 40, total: null, resetAt: '2026-11-01T07:38:00Z', onDemand: { enabled: false, spentCents: 0 }, plan: 'Ultra', readAgeSec: 120, readError: null, running: 2 },
    { id: 'spare', email: 'spare@example.com', state: 'spent', first: 12, other: 3, total: null, resetAt: '2026-11-20T00:00:00Z', onDemand: null, plan: null, readAgeSec: 60, readError: null, running: 0, key: 'k-secret' },
  ]
  const hbAccounts = (accounts: unknown[] = ACCOUNTS) => {
    const b = hb([], []) as Record<string, any>
    return { ...b, status: { ...b.status, accounts } }
  }
  const routing = (o: Record<string, unknown> = {}) => ({ paused: false, allowUnmetered: false, accounts: [{ id: 'spare', priority: 1, enabled: true, capFirst: 95, capOther: 90 }, { id: 'main', priority: 2, enabled: false, capFirst: 98, capOther: 98 }], ...o })
  const put = (s: { app: FakeApp; hostId: string }, body: unknown, who = 'u1') => s.app.call('PUT', '/v1/admin/work/hosts/:id/accounts', { params: { id: s.hostId }, body, ...console_(who) })

  async function withAccounts(accounts: unknown[] = ACCOUNTS) {
    const s = setup()
    const first = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbAccounts(accounts) })
    expect(first.status).toBe(200)
    return { ...s, first, hostId: s.db.table('work_hosts')[0]!.id as string }
  }

  it('keeps each account meter, never a key or a full e-mail, and answers no settings until the owner sets some', async () => {
    const s = await withAccounts()
    const stored = (s.db.table('work_hosts')[0]!.status as { accounts: Array<Record<string, unknown>> }).accounts
    expect(stored.map((a) => [a.id, a.state, a.first, a.email])).toEqual([['main', 'ready', 97.4, 'm***@e***.com'], ['spare', 'spent', 12, null]])
    expect(JSON.stringify(stored)).not.toContain('k-secret')
    expect(s.first.body.data.accountRouting).toBeNull()
  })

  it('only the machine owner, from a console session, for accounts the machine reported', async () => {
    const s = await withAccounts()
    expect((await put(s, { routing: routing() }, 'u3')).status).toBe(403)
    const byKey = await s.app.call('PUT', '/v1/admin/work/hosts/:id/accounts', { params: { id: s.hostId }, body: { routing: routing() } })
    expect(byKey.body.error!.code).toBe('CONSOLE_ONLY')
    const typo = await put(s, { routing: routing({ accounts: [{ id: 'mian', priority: 1, enabled: true, capFirst: 95, capOther: 95 }] }) })
    expect(typo.status).toBe(400)
    expect(typo.body.error!.message).toMatch(/no Cursor account "mian"/)
    expect((await put(s, { routing: routing({ accounts: [{ id: 'main', priority: 1, enabled: true, capFirst: 101, capOther: 95 }] }) })).status).toBe(400)
    expect(s.db.table('work_hosts')[0]!.account_routing ?? null).toBeNull()
    expect(s.db.table('audit_logs')).toHaveLength(0)
  })

  it('a machine with no accounts listed says how to add them', async () => {
    const s = setup()
    await s.app.call('POST', '/v1/worker/heartbeat', { body: hb([], []) })
    const res = await put({ app: s.app, hostId: s.db.table('work_hosts')[0]!.id as string }, { routing: routing() })
    expect(res.status).toBe(409)
    expect(res.body.error!.message).toMatch(/cursorAccounts/)
  })

  it('saves the order, caps and stops with an audit row, and the machine gets them at its next heartbeat', async () => {
    const s = await withAccounts()
    const res = await put(s, { routing: routing(), reason: 'main is near its cap' })
    expect(res.status).toBe(200)
    expect(res.body.data.message).toMatch(/Runs already going finish on the account they started on/)
    const audit = s.db.table('audit_logs') as Array<Record<string, any>>
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ action: 'worker.account_routing_change', resource_id: s.hostId, project_id: P1, metadata: { stopped: ['main'], reason: 'main is near its cap', before: null } })
    const beat = await s.app.call('POST', '/v1/worker/heartbeat', { body: hbAccounts() })
    expect(beat.body.data.accountRouting).toEqual(routing())
    const lanes = await s.app.call('GET', '/v1/admin/work/lanes', console_('u1'))
    expect(lanes.body.data.hosts[0].accountRouting).toEqual(routing())
    expect(lanes.body.data.hosts[0].status.accounts).toHaveLength(2)
    // "Stop all": one switch for every account.
    expect((await put(s, { routing: routing({ paused: true }) })).status).toBe(200)
    expect((s.db.table('audit_logs') as Array<Record<string, any>>)[1]!.metadata).toMatchObject({ paused: true, before: routing() })
  })

  it("a spent account's refusal goes back to the front every time and is recorded with the account", async () => {
    const s = await withStuckRun()
    const spent = { outcome: 'failed', failureKind: 'infra', detail: 'failed (infra): the Cursor agent could not run (usage or sign-in): Increase limits', account: { id: 'main', spent: true } }
    const first = await s.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: CLAIM }, body: spent })
    expect(first.body.data.requeued).toBe(true)
    expect(s.db.table('work_claims').find((r) => r.id === CLAIM)).toMatchObject({ cursor_account_id: 'main', account_spent: true, auto_requeued: false })
    // A second spent refusal of the same report goes back too (the once-a-week limit is for the report's own failures).
    const C2 = '30000002-0000-4000-8000-000000000000'
    s.db.table('work_claims').push({ ...s.db.table('work_claims').find((r) => r.id === CLAIM)!, id: C2, status: 'active', outcome: null, finished_at: null, failure_kind: null, account_spent: false, cursor_account_id: null })
    const second = await s.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: C2 }, body: { ...spent, account: { id: 'spare', spent: true } } })
    expect(second.body.data.requeued).toBe(true)
    expect((await s.app.call('POST', '/v1/worker/claims/:id/done', { params: { id: C2 }, body: { outcome: 'pr_opened', prUrl: 'https://github.com/a/b/pull/1', account: { id: 'spare', spent: true } } })).status).toBe(400)
  })
})
