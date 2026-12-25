/**
 * FILE: local-followups-code-refusal.test.ts
 * PURPOSE: A review follow-up runs a coding agent on the repo, so it follows the one rule for code
 *          work (codeWorkRefusal): never on a "Captures only" lane, never on a machine that reports no
 *          known sandbox state (2026-12-05: worker k's cap-hhtp lane, Takes "Captures only", started a
 *          follow-up on a Mushi PR). Release 5 (back-compat): an explicit "sandbox": "off" may run code
 *          again, and the rule is per machine: a CLI names its machine and lane, and a key whose call
 *          names none may when any live machine may. Through the real local-followups handlers on an
 *          in-memory database:
 *            - GET …/local-followups offers such a worker nothing;
 *            - POST …/local-followup refuses its claim (409) and records nothing;
 *            - a sandboxed worker with a code lane for the app, a person, and a key with no worker
 *              machine are offered and allowed the follow-up as before.
 *          Server side of screens-rescore's CLI gate (the daemon reads the heartbeat's capturesOnly).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { codeWorkRefusal, hostFollowupRefusal, workerFollowupRefusal } from '../../supabase/functions/_shared/work-lanes.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
    c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  callerCanAccessProject: async () => ({ allowed: true, role: 'member' }),
  parseUuidParam: (c: { req: { param: (k: string) => string } }) => ({ ok: true, value: c.req.param('id') }),
}))
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  installationIdForAttempt: async () => null,
  resolveProjectGithubToken: async () => 'gh-token',
  fetchPullRequestDetails: async () => ({ state: 'open', merged: false, headSha: 'a'.repeat(40), headRef: 'mushi/fix-1', headRepoId: 7, baseRepoId: 7 }),
  fetchPullRequestFiles: async () => ({ files: [], complete: true }),
}))

let routes: typeof import('../../supabase/functions/api/routes/local-followups.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/local-followups.ts')
})

const P = '1000000a-0000-4000-8000-000000000000'
const OTHER_APP = '1000000b-0000-4000-8000-000000000000'
const F = '3000000a-0000-4000-8000-000000000000'
const HEAD = 'a'.repeat(40)
const KEY = 'key-k'
const HOST = '5000000a-0000-4000-8000-000000000000'
const HOST2 = '5000000b-0000-4000-8000-000000000000'
const SANDBOXED = { sandbox: { state: 'bwrap' } }
const SANDBOX_OFF = { sandbox: { state: 'off' } }
const SANDBOX_NONE = { sandbox: { state: 'none' } }
/** What each machine's worker sends as its id (work_hosts.host_id), never work_hosts.id. */
const HASH = 'a'.repeat(64)
const HASH2 = 'b'.repeat(64)
/** Lane ids as the server stores them (uuids), for calls that name a lane. */
const L1 = '7000000a-0000-4000-8000-000000000000'
const L2 = '7000000b-0000-4000-8000-000000000000'
const L3 = '7000000c-0000-4000-8000-000000000000'

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  apiKeyId: string | undefined
  /** How the caller signed in: a person (default) or a key with these scopes. */
  auth: { authMethod?: string; apiKeyScopes?: string[] } = {}
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  async call(method: string, path: string, params: Record<string, string>, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: 'u1', apiKeyId: this.apiKeyId, ...this.auth }
    const c = {
      req: { json: async () => opts.body ?? {}, param: (k: string) => params[k], header: () => undefined, query: (k: string) => opts.query?.[k] },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

let db: FakeDb
let app: FakeApp

/** The machine (and lane) a release-5 CLI names: query on the list, body on the claim. */
type Who = { hostId?: string; laneId?: string }
const list = (who?: Who) => app.call('GET', '/v1/admin/projects/:id/local-followups', { id: P }, who ? { query: who as Record<string, string> } : {})
const claim = (who?: Who) => app.call('POST', '/v1/admin/fixes/:id/local-followup', { id: F }, who ? { body: who } : {})
const offered = async (who?: Who) => ((await list(who)).body.data as { fixes: unknown[] }).fixes.length
const REFUSALS = ['LANE_MODE', 'SANDBOX_REQUIRED']

function seed(hosts: Array<Record<string, unknown>>, lanes: Array<Record<string, unknown>>) {
  db = makeFakeDb({
    projects: [{ id: P, name: 'hhtp' }],
    fix_attempts: [
      {
        id: F,
        project_id: P,
        report_id: 'r1',
        agent: 'mcp',
        pr_url: 'https://github.com/acme/app/pull/428',
        pr_number: 428,
        pr_state: 'open',
        merged_at: null,
        repo_id: null,
        commit_sha: HEAD,
        ci_infra: null,
        created_at: new Date().toISOString(),
      },
    ],
    fix_reviews: [{ fix_attempt_id: F, status: 'completed', verdict: 'fix_first', head_sha: HEAD, findings: [{ severity: 'major', file: 'src/a.ts', line: 3, issue: 'Badge clips', suggested_fix: 'wrap it' }] }],
    ci_jobs: [],
    fix_review_followups: [],
    fix_events: [],
    reports: [{ id: 'r1', summary: 'Badge clipped', component: 'HUD' }],
    work_hosts: hosts,
    work_lanes: lanes,
  })
  state.db = db
  app = new FakeApp()
  app.apiKeyId = KEY
  routes.registerLocalFollowupRoutes(app as never)
}

const host = (id: string, status: unknown, extra: Record<string, unknown> = {}) => ({ id, host_id: id === HOST2 ? HASH2 : HASH, api_key_id: KEY, hostname: 'k', status, revoked_at: null, ...extra })
const lane = (id: string, hostId: string, minSeverity: string | null, projectId = P) => ({ id, host_id: hostId, project_id: projectId, min_severity: minSeverity })

beforeEach(() => seed([host(HOST, SANDBOXED)], [lane('l1', HOST, null), lane('l2', HOST, 'captures_only', OTHER_APP)]))

describe('a finding only a person may clean (NO_AGENT_RULES)', () => {
  const finding = (projectId: string) => ({ id: 'f1', project_id: projectId, source: 'ai_scan', pattern_key: 'ai_scan:skill_packed_code:.claude/skills/x/run.mjs:packed code', status: 'classified' })

  it('offers no follow-up and refuses its claim with the reason; nothing is recorded', async () => {
    db.table('reports').push(finding(P))
    expect(await offered()).toBe(0)
    const res = await claim()
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'REPO_NEEDS_A_PERSON', message: expect.stringContaining('no agent may open the repo') } } })
    expect(db.table('fix_events')).toEqual([])
    db.table('reports').find((r) => r.id === 'f1')!.status = 'verified'
    expect(await offered()).toBe(1)
    expect((await claim()).body.error?.code).not.toBe('REPO_NEEDS_A_PERSON')
  })

  it("another app's finding changes nothing", async () => {
    db.table('reports').push(finding(OTHER_APP))
    expect(await offered()).toBe(1)
    expect((await claim()).body.error?.code).not.toBe('REPO_NEEDS_A_PERSON')
  })

  it('a finding that cannot be read: asks again later, starts nothing', async () => {
    db.table('reports').push(finding(P))
    db.options.failRead = (table) => (table === 'ai_scan_settings' ? 'connection reset' : null)
    expect((await list()).status).toBe(503)
    expect((await claim()).status).toBe(503)
    expect(db.table('fix_events')).toEqual([])
  })
})

describe('a paused app or an open safety stop', () => {
  // A lane whose claim is refused asks again within seconds, so the list must not offer the round.
  it.each([
    ['a paused app', 'automation_switches', { project_id: P, fix_paused: true }],
    ['an open safety stop', 'safety_stops', { id: 'stop-1', project_id: P, scope: 'project', reset_at: null, message: 'Stopped.' }],
  ])('%s: the round is not offered, and is again once it is lifted; the list opens no stop itself', async (_name, table, row) => {
    db.table(table).push(row)
    expect(await offered()).toBe(0)
    expect((await claim()).status).toBe(409)
    db.table(table).pop()
    db.rpcCalls.length = 0
    expect(await offered()).toBe(1)
    expect(db.rpcCalls.map((r) => r.fn)).toEqual(['local_followup_inputs', 'safety_gate'])
  })

  it('a check that could not run: asks again later, offers nothing', async () => {
    db.options.rpcError = (fn) => (fn === 'safety_gate' ? { code: 'XX000', message: 'timeout' } : null)
    expect(await list()).toMatchObject({ status: 503, body: { error: { code: 'SAFETY_UNAVAILABLE' } } })
  })
})

describe('codeWorkRefusal (the one rule) and workerFollowupRefusal', () => {
  it('refuses a captures-only lane, then a machine with no known sandbox state; allows bwrap and an explicit off its owner allowed', () => {
    expect(codeWorkRefusal({ min_severity: 'captures_only' }, { status: SANDBOXED })?.kind).toBe('captures_only')
    expect(codeWorkRefusal({ min_severity: 'captures_only' }, { status: SANDBOX_OFF })?.kind).toBe('captures_only')
    // none (no working sandbox under "auto"), missing (an older CLI), and a word this server does not know.
    for (const status of [SANDBOX_NONE, {}, null, undefined, { sandbox: {} }, { sandbox: { state: 'firejail' } }, { sandbox: 'bwrap' }]) {
      expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status })?.kind).toBe('sandbox_required')
    }
    expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status: {} })?.reason).toMatch(/Update the Mushi Mushi CLI on that machine/)
    expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status: { sandbox: { state: 'firejail' } } })?.reason).toMatch(/Update the Mushi Mushi CLI on that machine/)
    expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status: SANDBOX_NONE })?.reason).toMatch(/Install bubblewrap/)
    expect(codeWorkRefusal({ min_severity: 'major' }, { status: SANDBOXED })).toBeNull()
    expect(codeWorkRefusal({ min_severity: 'queue_only' }, { status: SANDBOXED })).toBeNull()
    // Release 8: an explicit "sandbox": "off" runs code only after its owner allowed it (audited).
    expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status: SANDBOX_OFF })?.reason).toMatch(/allow code work without a sandbox on the Workers page/)
    expect(codeWorkRefusal({ min_severity: null }, { status: SANDBOX_OFF, unsandboxed_decision: 'refused' })?.kind).toBe('sandbox_required')
    expect(codeWorkRefusal({ min_severity: null }, { status: SANDBOX_OFF, unsandboxed_decision: 'allowed' })).toBeNull()
  })

  it('judges one machine by its lanes for the app (hostFollowupRefusal)', () => {
    expect(hostFollowupRefusal({ status: SANDBOXED, lanes: [{ min_severity: null }] })).toBeNull()
    expect(hostFollowupRefusal({ status: SANDBOX_OFF, lanes: [{ min_severity: 'captures_only' }, { min_severity: null }] })?.kind).toBe('sandbox_required')
    expect(hostFollowupRefusal({ status: SANDBOX_OFF, unsandboxed_decision: 'allowed', lanes: [{ min_severity: 'captures_only' }, { min_severity: null }] })).toBeNull()
    expect(hostFollowupRefusal({ status: SANDBOXED, lanes: [] })?.kind).toBe('captures_only')
    expect(hostFollowupRefusal({ status: {}, lanes: [{ min_severity: 'captures_only' }] })?.kind).toBe('captures_only')
    expect(hostFollowupRefusal({ status: {}, lanes: [{ min_severity: null }] })?.kind).toBe('sandbox_required')
  })

  it('holds every live machine of a worker key to it; no machine = not a worker', () => {
    expect(workerFollowupRefusal([])).toBeNull()
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [{ min_severity: null }] }])).toBeNull()
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [] }])?.kind).toBe('captures_only')
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [{ min_severity: 'captures_only' }] }])?.kind).toBe('captures_only')
    expect(workerFollowupRefusal([{ status: SANDBOX_OFF, lanes: [{ min_severity: null }] }])?.kind).toBe('sandbox_required')
    expect(workerFollowupRefusal([{ status: SANDBOX_OFF, unsandboxed_decision: 'allowed', lanes: [{ min_severity: null }] }])).toBeNull()
    expect(workerFollowupRefusal([{ status: SANDBOX_NONE, lanes: [{ min_severity: null }] }])?.kind).toBe('sandbox_required')
    expect(workerFollowupRefusal([{ status: {}, lanes: [{ min_severity: null }] }])?.kind).toBe('sandbox_required')
    // The claim's order: a lane that takes captures only says so before the missing sandbox.
    expect(workerFollowupRefusal([{ status: SANDBOX_NONE, lanes: [{ min_severity: 'captures_only' }] }])?.kind).toBe('captures_only')
    // Two machines on one key, the call names neither: per machine, not per key. One machine with
    // no known sandbox state no longer blocks the other, which may run code.
    expect(
      workerFollowupRefusal([
        { status: SANDBOXED, lanes: [{ min_severity: null }] },
        { status: {}, lanes: [{ min_severity: null }] },
      ]),
    ).toBeNull()
    // Never a mix of two machines: a captures-only lane on a sandboxed machine plus a code lane on
    // one without may not run code anywhere, and the sandbox reason says why.
    expect(
      workerFollowupRefusal([
        { status: SANDBOXED, lanes: [{ min_severity: 'captures_only' }] },
        { status: SANDBOX_NONE, lanes: [{ min_severity: null }] },
      ])?.kind,
    ).toBe('sandbox_required')
  })
})

describe('review follow-ups follow the rule for code work', () => {
  it('a "Captures only" lane on a machine without the sandbox (worker k, 2026-12-05) gets 0 follow-ups and no claim', async () => {
    seed([host(HOST, SANDBOX_OFF)], [lane('l1', HOST, 'captures_only')])
    const res = await list()
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ fixes: [] })
    const refused = await claim()
    expect(refused.status).toBe(409)
    expect(refused.body.error?.code).toBe('LANE_MODE')
    expect(db.table('fix_events')).toHaveLength(0)
    expect(db.table('fix_review_followups')).toHaveLength(0)
  })

  it('a code lane on a machine whose sandbox is missing, unreported or unknown gets none either', async () => {
    for (const status of [SANDBOX_NONE, null, {}, { sandbox: { state: 'firejail' } }]) {
      seed([host(HOST, status)], [lane('l1', HOST, null)])
      expect(await offered()).toBe(0)
      const refused = await claim()
      expect(refused.status).toBe(409)
      expect(refused.body.error?.code).toBe('SANDBOX_REQUIRED')
      expect(refused.body.error?.message).toContain('sandbox')
      expect(db.table('fix_events')).toHaveLength(0)
    }
  })

  it('a code lane on a "sandbox": "off" machine gets none until its owner allowed code work without a sandbox (release 8)', async () => {
    seed([host(HOST, SANDBOX_OFF)], [lane(L1, HOST, null)])
    expect(await offered()).toBe(0)
    expect((await claim()).body.error?.code).toBe('SANDBOX_REQUIRED')
    seed([host(HOST, SANDBOX_OFF, { unsandboxed_decision: 'allowed' })], [lane(L1, HOST, null)])
    expect(await offered()).toBe(1)
    expect(await offered({ hostId: HASH, laneId: L1 })).toBe(1)
    expect(REFUSALS).not.toContain((await claim()).body.error?.code)
  })

  it('a "Captures only" lane on a sandboxed machine gets none (LANE_MODE)', async () => {
    seed([host(HOST, SANDBOXED)], [lane('l1', HOST, 'captures_only')])
    expect(await offered()).toBe(0)
    const refused = await claim()
    expect(refused.status).toBe(409)
    expect(refused.body.error?.code).toBe('LANE_MODE')
    expect(db.table('fix_events')).toHaveLength(0)
  })

  it('a sandboxed machine with a code lane for the app is offered it and may claim it', async () => {
    expect(await offered()).toBe(1)
    expect(REFUSALS).not.toContain((await claim()).body.error?.code)
  })

  it('a person, and a key with no worker machine, are offered it as before', async () => {
    seed([host(HOST, SANDBOX_OFF)], [lane('l1', HOST, 'captures_only')])
    app.apiKeyId = undefined
    expect(await offered()).toBe(1)
    app.apiKeyId = 'some-cli-key'
    expect(await offered()).toBe(1)
  })

  it('a worker-only key with no live machine (revoked, never reported) is refused; an MCP key is not', async () => {
    seed([host(HOST, SANDBOXED, { revoked_at: '2026-12-05T00:00:00Z' })], [lane('l1', HOST, null)])
    app.auth = { authMethod: 'apiKey', apiKeyScopes: ['worker:run'] }
    expect(await offered()).toBe(0)
    const refused = await claim()
    expect(refused.status).toBe(409)
    expect(refused.body.error?.code).toBe('SANDBOX_REQUIRED')
    expect(db.table('fix_events')).toHaveLength(0)
    app.auth = { authMethod: 'apiKey', apiKeyScopes: ['worker:run', 'mcp:write'] }
    expect(await offered()).toBe(1)
  })

  it('naming no machine (an older CLI): a revoked machine does not count, and a second live one that may run no code no longer blocks the key', async () => {
    seed([host(HOST, SANDBOXED), host(HOST2, {}, { revoked_at: '2026-12-05T00:00:00Z' })], [lane('l1', HOST, null), lane('l3', HOST2, null)])
    expect(await offered()).toBe(1)
    db.table('work_hosts')[1]!.revoked_at = null
    expect(await offered()).toBe(1)
    expect(REFUSALS).not.toContain((await claim()).body.error?.code)
    // Refused only when no live machine of the key may run code.
    db.table('work_hosts')[0]!.status = SANDBOX_NONE
    expect(await offered()).toBe(0)
    expect((await claim()).body.error?.code).toBe('SANDBOX_REQUIRED')
  })
})

describe('a release-5 worker names its machine and lane: the rule is per machine', () => {
  const twoMachines = () =>
    seed([host(HOST, SANDBOXED), host(HOST2, {})], [lane(L1, HOST, null), lane(L2, HOST, 'captures_only'), lane(L3, HOST2, null)])

  it('the sandboxed machine is offered follow-ups and may claim one, whatever the other machine reports', async () => {
    twoMachines()
    expect(await offered({ hostId: HASH })).toBe(1)
    expect(await offered({ hostId: HASH, laneId: L1 })).toBe(1)
    expect(REFUSALS).not.toContain((await claim({ hostId: HASH, laneId: L1 })).body.error?.code)
  })

  it('the machine with no known sandbox state is refused, though the key has a sandboxed one', async () => {
    twoMachines()
    expect(await offered({ hostId: HASH2 })).toBe(0)
    const refused = await claim({ hostId: HASH2, laneId: L3 })
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'SANDBOX_REQUIRED'])
    expect(refused.body.error?.message).toMatch(/Update the Mushi Mushi CLI on that machine/)
    expect(db.table('fix_events')).toHaveLength(0)
  })

  it('the named lane is judged: a "Captures only" lane of a sandboxed machine is refused first (LANE_MODE)', async () => {
    twoMachines()
    expect(await offered({ hostId: HASH, laneId: L2 })).toBe(0)
    const refused = await claim({ hostId: HASH, laneId: L2 })
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'LANE_MODE'])
    // A lane of another machine is not this machine's lane.
    expect(await offered({ hostId: HASH, laneId: L3 })).toBe(0)
  })

  it('a machine that is revoked, or not one of this key, is refused', async () => {
    twoMachines()
    db.table('work_hosts')[0]!.revoked_at = '2026-12-05T00:00:00Z'
    expect(await offered({ hostId: HASH })).toBe(0)
    const refused = await claim({ hostId: HASH })
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'SANDBOX_REQUIRED'])
    expect(refused.body.error?.message).toMatch(/not a live worker of this key/)
    expect(await offered({ hostId: 'c'.repeat(64) })).toBe(0)
    db.table('work_hosts')[0]!.revoked_at = null
    db.table('work_hosts')[0]!.api_key_id = 'another-key'
    expect(await offered({ hostId: HASH })).toBe(0)
  })

  it('a host id that is not one (not 64 hex) is ignored: the per-key rule decides', async () => {
    twoMachines()
    expect(await offered({ hostId: HOST })).toBe(1)
  })
})

// C2: a machine running its agents without the sandbox runs no follow-up on a security report.
describe('a machine without the sandbox and security reports', () => {
  const offAllowed = () => host(HOST, SANDBOX_OFF, { unsandboxed_decision: 'allowed' })

  it('is offered and allowed a follow-up on an ordinary report', async () => {
    seed([offAllowed()], [lane('l1', HOST, null)])
    expect(await offered({ hostId: HASH })).toBe(1)
    expect(REFUSALS).not.toContain((await claim({ hostId: HASH })).body.error?.code)
  })

  it.each([
    ['a security check finding', { source: 'security_check' }],
    ['the "security" category', { category: 'security' }],
    ['risk_kind security on an ordinary bug', { source: 'api', category: 'bug', risk_kind: 'security' }],
  ])('is offered nothing and refused the claim on %s', async (_what, over) => {
    seed([offAllowed()], [lane('l1', HOST, null)])
    Object.assign(db.table('reports')[0]!, over)
    expect(await offered({ hostId: HASH })).toBe(0)
    const res = await claim({ hostId: HASH })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatchObject({ code: 'SANDBOX_REQUIRED' })
    expect(res.body.error?.message).toMatch(/without the sandbox, so it takes no security or high-risk report/)
  })

  it('a sandboxed machine still runs the follow-up on a security report', async () => {
    seed([host(HOST, SANDBOXED)], [lane('l1', HOST, null)])
    Object.assign(db.table('reports')[0]!, { source: 'security_check' })
    expect(await offered({ hostId: HASH })).toBe(1)
  })
})
