/**
 * FILE: local-followups-code-refusal.test.ts
 * PURPOSE: A review follow-up runs a coding agent on the repo, so it follows the one rule for code
 *          work (codeWorkRefusal): never on a "Captures only" lane, never on a machine that does not
 *          report its sandbox on (2026-12-05: worker k's cap-hhtp lane, Takes "Captures only", sandbox
 *          off, started a follow-up on a Mushi PR). Through the real local-followups handlers on an
 *          in-memory database:
 *            - GET …/local-followups offers such a worker nothing;
 *            - POST …/local-followup refuses its claim (409) and records nothing;
 *            - a sandboxed worker with a code lane for the app, a person, and a key with no worker
 *              machine are offered and allowed the follow-up as before.
 *          Server side of screens-rescore's CLI gate (the daemon reads the heartbeat's capturesOnly).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { codeWorkRefusal, workerFollowupRefusal } from '../../supabase/functions/_shared/work-lanes.ts'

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

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; path: string; handlers: Handler[] }> = []
  apiKeyId: string | undefined
  /** How the caller signed in: a person (default) or a key with these scopes. */
  auth: { authMethod?: string; apiKeyScopes?: string[] } = {}
  get(path: string, ...h: Handler[]) { this.routes.push({ method: 'GET', path, handlers: h }) }
  post(path: string, ...h: Handler[]) { this.routes.push({ method: 'POST', path, handlers: h }) }
  async call(method: string, path: string, params: Record<string, string>): Promise<Res> {
    const route = this.routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`no route ${method} ${path}`)
    const vars: Record<string, unknown> = { userId: 'u1', apiKeyId: this.apiKeyId, ...this.auth }
    const c = {
      req: { json: async () => ({}), param: (k: string) => params[k], header: () => undefined, query: () => undefined },
      get: (k: string) => vars[k],
      set: (k: string, v: unknown) => { vars[k] = v },
      json: (b: unknown, status = 200) => ({ body: b, status }),
    }
    return (await route.handlers[route.handlers.length - 1](c)) as Res
  }
}

let db: FakeDb
let app: FakeApp

const list = () => app.call('GET', '/v1/admin/projects/:id/local-followups', { id: P })
const claim = () => app.call('POST', '/v1/admin/fixes/:id/local-followup', { id: F })
const offered = async () => ((await list()).body.data as { fixes: unknown[] }).fixes.length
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

const host = (id: string, status: unknown, extra: Record<string, unknown> = {}) => ({ id, api_key_id: KEY, hostname: 'k', status, revoked_at: null, ...extra })
const lane = (id: string, hostId: string, minSeverity: string | null, projectId = P) => ({ id, host_id: hostId, project_id: projectId, min_severity: minSeverity })

beforeEach(() => seed([host(HOST, SANDBOXED)], [lane('l1', HOST, null), lane('l2', HOST, 'captures_only', OTHER_APP)]))

describe('codeWorkRefusal (the one rule) and workerFollowupRefusal', () => {
  it('refuses a captures-only lane, then a machine without the sandbox, and allows a sandboxed code lane', () => {
    expect(codeWorkRefusal({ min_severity: 'captures_only' }, { status: SANDBOXED })?.kind).toBe('captures_only')
    expect(codeWorkRefusal({ min_severity: 'captures_only' }, { status: SANDBOX_OFF })?.kind).toBe('captures_only')
    for (const status of [SANDBOX_OFF, { sandbox: { state: 'none' } }, {}, null, undefined]) {
      expect(codeWorkRefusal({ min_severity: null }, { hostname: 'k', status })?.kind).toBe('sandbox_required')
    }
    expect(codeWorkRefusal({ min_severity: 'major' }, { status: SANDBOXED })).toBeNull()
    expect(codeWorkRefusal({ min_severity: 'queue_only' }, { status: SANDBOXED })).toBeNull()
  })

  it('holds every live machine of a worker key to it; no machine = not a worker', () => {
    expect(workerFollowupRefusal([])).toBeNull()
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [{ min_severity: null }] }])).toBeNull()
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [] }])?.kind).toBe('captures_only')
    expect(workerFollowupRefusal([{ status: SANDBOXED, lanes: [{ min_severity: 'captures_only' }] }])?.kind).toBe('captures_only')
    expect(workerFollowupRefusal([{ status: SANDBOX_OFF, lanes: [{ min_severity: null }] }])?.kind).toBe('sandbox_required')
    // The claim's order: a lane that takes captures only says so before the missing sandbox.
    expect(workerFollowupRefusal([{ status: SANDBOX_OFF, lanes: [{ min_severity: 'captures_only' }] }])?.kind).toBe('captures_only')
    // Two machines on one key: the call names neither, so the one without the sandbox refuses both.
    expect(
      workerFollowupRefusal([
        { status: SANDBOXED, lanes: [{ min_severity: null }] },
        { status: SANDBOX_OFF, lanes: [{ min_severity: 'captures_only' }] },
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

  it('a code lane on a machine whose sandbox is off, missing or unreported gets none either', async () => {
    for (const status of [SANDBOX_OFF, { sandbox: { state: 'none' } }, null]) {
      seed([host(HOST, status)], [lane('l1', HOST, null)])
      expect(await offered()).toBe(0)
      const refused = await claim()
      expect(refused.status).toBe(409)
      expect(refused.body.error?.code).toBe('SANDBOX_REQUIRED')
      expect(refused.body.error?.message).toContain('sandbox')
      expect(db.table('fix_events')).toHaveLength(0)
    }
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

  it('a revoked machine of the same key does not count; a second live one without the sandbox does', async () => {
    seed([host(HOST, SANDBOXED), host(HOST2, SANDBOX_OFF, { revoked_at: '2026-12-05T00:00:00Z' })], [lane('l1', HOST, null), lane('l3', HOST2, 'captures_only')])
    expect(await offered()).toBe(1)
    db.table('work_hosts')[1]!.revoked_at = null
    expect(await offered()).toBe(0)
  })
})
