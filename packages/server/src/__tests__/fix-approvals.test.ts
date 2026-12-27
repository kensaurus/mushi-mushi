/**
 * FILE: fix-approvals.test.ts
 * PURPOSE: A key's fix dispatch waits for a person's OK (ADR 0088), driven
 *          through the real routes on an in-memory database:
 *            - POST /v1/admin/fixes/dispatch from an API key stores one
 *              pending approval and queues nothing (409 APPROVAL_REQUIRED);
 *              asking again returns the same request;
 *            - a signed person confirmation from the hosted MCP server for
 *              exactly that report and key starts it; a forged one, one for
 *              another report or another key does not;
 *            - POST /v1/admin/approvals/:id/approve runs the dispatch as the
 *              person who approved, once (a second click is 409), audited;
 *              viewers cannot; decline runs nothing; an expired request
 *              never runs; another project's request is not found;
 *            - Slack's service-role approve (POST /v1/internal/approvals/:id/
 *              approve) checks the named member's role again and runs the
 *              action as that member, decided via slack;
 *            - the key scope switches (PATCH .../keys/:keyId/scopes) are
 *              owner/admin only, change only fixes:merge / fixes:dispatch,
 *              and only on a coding-agent key.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-0000000000a1'
const OTHER_PROJECT = '1000000b-0000-4000-8000-0000000000a1'
const REPORT = '2000000a-0000-4000-8000-0000000000a1'
const KEY_ID = '5000000a-0000-4000-8000-0000000000a1'
const OTHER_KEY = '5000000b-0000-4000-8000-0000000000a1'
const OWNER = 'user-owner'
const SECRET = 'test-internal-secret-0088'

const state = vi.hoisted(() => ({
  db: null as unknown,
  userId: 'user-owner',
  authMethod: 'jwt' as string,
  keyId: null as string | null,
  role: 'owner' as string | null,
  projects: ['1000000a-0000-4000-8000-0000000000a1'] as string[],
  invoked: [] as string[],
  audit: [] as Array<{ action: string; resourceId: string; meta: Record<string, unknown> }>,
}))

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', state.userId)
    c.set('authMethod', state.authMethod)
    if (state.keyId) {
      c.set('apiKeyId', state.keyId)
      c.set('apiKeyPrefix', 'mushi_test01')
    }
    await next()
  }
  // The service role, as the real check sees it: a bearer that is the service key.
  const requireServiceRoleAuth = (req: Request) =>
    req.headers.get('authorization') === 'Bearer service-role-key'
      ? null
      : new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED' } }), { status: 401 })
  return { adminOrApiKey: () => pass, apiKeyAuth: pass, jwtAuth: pass, requireServiceRoleAuth }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {}, reportMessage: () => {} }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({
  logAudit: async (_db: unknown, _p: string, _u: string, action: string, _t: string, resourceId: string, meta: Record<string, unknown>) => {
    state.audit.push({ action, resourceId, meta })
  },
}))
vi.mock('../../supabase/functions/_shared/idempotency.ts', () => ({
  withIdempotency: (_c: unknown, fn: () => Promise<unknown>) => fn(),
}))
vi.mock('../../supabase/functions/_shared/autofix-budget.ts', () => ({
  checkAutofixBudget: async () => ({
    allowed: true, trigger: 'manual', spendUsd30d: 0, dispatchesToday: 0, maxSpendUsd: null, maxDispatchesPerDay: null, capExceeded: false,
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
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) =>
      c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
    ownedProjectIds: async () => state.projects,
    callerProjectIds: async () => state.projects,
    callerCanAccessProject: async (_c: unknown, _db: unknown, _userId: string, projectId: string) => ({
      allowed: state.projects.includes(projectId),
      role: state.role,
    }),
  }
})

let app: Hono
let confirmation: typeof import('../../supabase/functions/_shared/person-confirmation.ts')
beforeAll(async () => {
  process.env.MUSHI_INTERNAL_CALLER_SECRET = SECRET
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  const dispatch = await import('../../supabase/functions/api/routes/fix-dispatch.ts')
  const approvals = await import('../../supabase/functions/api/routes/approvals.ts')
  const keys = await import('../../supabase/functions/api/routes/project-keys.ts')
  confirmation = await import('../../supabase/functions/_shared/person-confirmation.ts')
  app = new Hono()
  dispatch.registerFixDispatchRoutes(app as never)
  approvals.registerApprovalsRoutes(app as never)
  keys.registerProjectKeysRoutes(app as never)
})

let db: FakeDb
beforeEach(() => {
  db = makeFakeDb(
    {
      reports: [{ id: REPORT, project_id: PROJECT, category: 'bug', user_category: 'bug' }],
      project_settings: [{ project_id: PROJECT, autofix_enabled: true }],
      project_repos: [{ id: '3000000a-0000-4000-8000-0000000000a1', project_id: PROJECT, repo_url: 'https://github.com/acme/app', is_primary: true }],
      fix_dispatch_jobs: [],
      approvals: [],
      project_api_keys: [
        { id: KEY_ID, project_id: PROJECT, key_prefix: 'mushi_test01', is_active: true, scopes: ['report:write', 'mcp:read', 'mcp:write', 'fixes:dispatch'] },
        { id: OTHER_KEY, project_id: PROJECT, key_prefix: 'mushi_sdk000', is_active: true, scopes: ['report:write'] },
      ],
    },
    { autoId: true },
  )
  state.db = db
  state.userId = OWNER
  state.authMethod = 'jwt'
  state.keyId = null
  state.role = 'owner'
  state.projects = [PROJECT]
  state.invoked = []
  state.audit = []
})

function asKey(keyId = KEY_ID) {
  state.authMethod = 'apiKey'
  state.keyId = keyId
}
function asPerson(role: string, userId = 'user-approver') {
  state.authMethod = 'jwt'
  state.keyId = null
  state.role = role
  state.userId = userId
}

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

const DISPATCH = '/v1/admin/fixes/dispatch'
const ask = () => call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT })

describe('a key\'s fix dispatch waits for a person (ADR 0088)', () => {
  it('a console session starts the fix at once', async () => {
    const res = await ask()
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(1)
    expect(db.table('approvals')).toHaveLength(0)
  })

  it('a drift finding whose saved removals wait for a person on Security: 409, nothing queued, for a person and a key', async () => {
    Object.assign(db.table('reports')[0]!, { environment: { securityCheck: { ruleId: 'live_only', target: { kind: 'drift', name: 'objects' } } }, custom_metadata: { security_check: { remove: { objects: ['public.f'], reason: 'old plan', at: '2026-12-04', by: 'u' } } } })
    const res = await ask()
    expect(res.status).toBe(409)
    expect(res.json.error).toMatchObject({ code: 'DRIFT_CONFIRM_FIRST', message: 'Confirm these removals on the page "Is it safe to ship?" first: tick the objects to remove there and press Fix it. Waiting: public.f.' })
    asKey()
    const key = await ask()
    expect(key.json.error.code).toBe('DRIFT_CONFIRM_FIRST')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    expect(db.table('approvals')).toHaveLength(0)
    expect(state.invoked).toEqual([])
  })

  it('while fixes are paused (Pause: Coding agents) a person gets 423 with the reason, and nothing is queued', async () => {
    db.table('automation_switches').push({ project_id: PROJECT, dispatch_paused: false, fix_paused: true, merge_paused: false, llm_paused: false })
    const res = await ask()
    expect(res.status).toBe(423)
    expect(res.json.error).toMatchObject({ code: 'PROJECT_PAUSED', message: 'Paused for this app.' })
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    expect(state.invoked).toEqual([])
  })

  it('an API key stores one pending request, queues nothing, and gets the console link', async () => {
    asKey()
    const res = await ask()
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('APPROVAL_REQUIRED')
    expect(res.json.data.approval).toMatchObject({ kind: 'fix_dispatch', status: 'pending' })
    // The console's own origin (ADR 0091), never the legacy shared-origin path.
    expect(res.json.data.approval.url).toMatch(/^https:\/\/mushi\.kensaur\.us\/approvals\?id=/)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    expect(state.invoked).toEqual([])
    expect(db.table('approvals')).toEqual([
      expect.objectContaining({ project_id: PROJECT, kind: 'fix_dispatch', status: 'pending', requested_by_key_id: KEY_ID, requested_by_key_prefix: 'mushi_test01' }),
    ])
    const again = await ask()
    expect(again.json.data.approval.id).toBe(res.json.data.approval.id)
    expect(db.table('approvals')).toHaveLength(1)
  })

  it('a signed person confirmation for exactly this report and key starts it; any other does not', async () => {
    asKey()
    const forged = await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: 'not-a-token' })
    expect(forged.status).toBe(409)
    const otherSecret = await confirmation.signPersonConfirmation({ action: 'fix_dispatch', target: REPORT, keyId: KEY_ID }, { secret: 'someone-elses-secret' })
    expect((await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: otherSecret! })).status).toBe(409)
    const otherKey = await confirmation.signPersonConfirmation({ action: 'fix_dispatch', target: REPORT, keyId: OTHER_KEY })
    expect((await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: otherKey! })).status).toBe(409)
    const merge = await confirmation.signPersonConfirmation({ action: 'fix_merge', target: REPORT, keyId: KEY_ID })
    expect((await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: merge! })).status).toBe(409)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)

    const good = await confirmation.signPersonConfirmation({ action: 'fix_dispatch', target: REPORT, keyId: KEY_ID })
    const res = await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: good! })
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0].dispatch_metadata).toMatchObject({ confirmed_via: 'mcp_elicitation' })
  })

  it('a confirmation expires after two minutes', async () => {
    asKey()
    const old = await confirmation.signPersonConfirmation({ action: 'fix_dispatch', target: REPORT, keyId: KEY_ID }, { now: Date.now() - 3 * 60_000 })
    expect((await call('POST', DISPATCH, { reportId: REPORT, projectId: PROJECT }, { [confirmation.PERSON_CONFIRMED_HEADER]: old! })).status).toBe(409)
  })
})

describe('POST /v1/admin/approvals/:id/approve and /decline', () => {
  async function pending(): Promise<string> {
    asKey()
    const res = await ask()
    return res.json.data.approval.id as string
  }

  it('runs the dispatch as the person who approved, once, and audits it', async () => {
    const id = await pending()
    asPerson('member')
    const res = await call('POST', `/v1/admin/approvals/${id}/approve`, { reason: 'Looks right' })
    expect(res.status).toBe(200)
    const jobs = db.table('fix_dispatch_jobs')
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ requested_by: 'user-approver' })
    expect(jobs[0].dispatch_metadata).toMatchObject({ approval_id: id })
    expect(db.table('approvals')[0]).toMatchObject({
      status: 'approved', approver_user_id: 'user-approver', decided_via: 'console', reason: 'Looks right', result: { dispatchId: jobs[0].id },
    })
    expect(state.audit).toContainEqual(expect.objectContaining({ action: 'approval.approved', resourceId: id }))

    const twice = await call('POST', `/v1/admin/approvals/${id}/approve`, {})
    expect(twice.status).toBe(409)
    expect(twice.json.error.code).toBe('APPROVAL_NOT_PENDING')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(1)
  })

  it('a viewer cannot approve or decline', async () => {
    const id = await pending()
    asPerson('viewer')
    expect((await call('POST', `/v1/admin/approvals/${id}/approve`, {})).status).toBe(403)
    expect((await call('POST', `/v1/admin/approvals/${id}/decline`, {})).status).toBe(403)
    expect(db.table('approvals')[0].status).toBe('pending')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })

  it('decline runs nothing and the request can no longer be approved', async () => {
    const id = await pending()
    asPerson('admin')
    const res = await call('POST', `/v1/admin/approvals/${id}/decline`, { reason: 'Wrong report' })
    expect(res.status).toBe(200)
    expect(db.table('approvals')[0]).toMatchObject({ status: 'declined', reason: 'Wrong report' })
    expect((await call('POST', `/v1/admin/approvals/${id}/approve`, {})).status).toBe(409)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    expect(state.audit).toContainEqual(expect.objectContaining({ action: 'approval.declined', resourceId: id }))
  })

  it('an expired request never runs and reads as expired', async () => {
    const id = await pending()
    db.table('approvals')[0].expires_at = new Date(Date.now() - 1000).toISOString()
    asPerson('owner')
    const res = await call('POST', `/v1/admin/approvals/${id}/approve`, {})
    expect(res.status).toBe(409)
    expect(res.json.error.message).toContain('expired')
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    asKey()
    expect((await call('GET', `/v1/admin/approvals/${id}`)).json.data.approval.status).toBe('expired')
  })

  it('the key that asked can read its request; another project\'s request is not found', async () => {
    const id = await pending()
    const read = await call('GET', `/v1/admin/approvals/${id}`)
    expect(read.status).toBe(200)
    expect(read.json.data.approval).toMatchObject({ id, status: 'pending', requestedBy: { keyPrefix: 'mushi_test01' } })
    state.projects = [OTHER_PROJECT]
    expect((await call('GET', `/v1/admin/approvals/${id}`)).status).toBe(404)
    asPerson('owner')
    expect((await call('POST', `/v1/admin/approvals/${id}/approve`, {})).status).toBe(404)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
  })
})

describe('POST /v1/internal/approvals/:id/approve (Slack, ADR 0093)', () => {
  const SERVICE = { authorization: 'Bearer service-role-key' }
  const MEMBER = '7000000a-0000-4000-8000-0000000000a1'
  async function pending(): Promise<string> {
    asKey()
    return (await ask()).json.data.approval.id as string
  }

  it('refuses a caller without the service role, and a bad body', async () => {
    const id = await pending()
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'slack' })).status).toBe(401)
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: 'someone', decidedVia: 'slack' }, SERVICE)).status).toBe(400)
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'console' }, SERVICE)).status).toBe(400)
    expect(db.table('approvals')[0].status).toBe('pending')
  })

  it('re-checks the member: a viewer or a non-member cannot, a member runs it as themself', async () => {
    const id = await pending()
    state.role = 'viewer'
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'slack' }, SERVICE)).status).toBe(403)
    state.role = 'member'
    state.projects = [OTHER_PROJECT]
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'slack' }, SERVICE)).status).toBe(404)
    expect(db.table('fix_dispatch_jobs')).toHaveLength(0)
    state.projects = [PROJECT]
    const res = await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'slack', reason: 'OK from Slack' }, SERVICE)
    expect(res.status).toBe(200)
    expect(db.table('fix_dispatch_jobs')[0]).toMatchObject({ requested_by: MEMBER })
    expect(db.table('approvals')[0]).toMatchObject({ status: 'approved', approver_user_id: MEMBER, decided_via: 'slack' })
    expect(state.audit).toContainEqual(expect.objectContaining({ action: 'approval.approved', meta: expect.objectContaining({ decided_via: 'slack' }) }))
    expect((await call('POST', `/v1/internal/approvals/${id}/approve`, { approverUserId: MEMBER, decidedVia: 'slack' }, SERVICE)).status).toBe(409)
  })
})

describe('PATCH /v1/admin/projects/:id/keys/:keyId/scopes (ADR 0088)', () => {
  const path = (keyId = KEY_ID) => `/v1/admin/projects/${PROJECT}/keys/${keyId}/scopes`

  it('an owner or admin turns fixes:merge on and off on a coding-agent key, audited', async () => {
    const on = await call('PATCH', path(), { add: ['fixes:merge'] })
    expect(on.status).toBe(200)
    expect(on.json.data.scopes).toEqual(['report:write', 'mcp:read', 'mcp:write', 'fixes:dispatch', 'fixes:merge'])
    expect(db.table('project_api_keys')[0].scopes).toContain('fixes:merge')
    // Written before the change (ADR 0090).
    expect(db.table('audit_logs')).toContainEqual(expect.objectContaining({ action: 'api_key.scopes_changed', resource_id: KEY_ID, metadata: expect.objectContaining({ added: ['fixes:merge'], scopes_before: ['report:write', 'mcp:read', 'mcp:write', 'fixes:dispatch'] }) }))
    asPerson('admin')
    const off = await call('PATCH', path(), { remove: ['fixes:merge', 'fixes:dispatch'] })
    expect(off.json.data.scopes).toEqual(['report:write', 'mcp:read', 'mcp:write'])
  })

  it('refuses members, other scopes, and a key that is not a coding-agent key', async () => {
    asPerson('member')
    expect((await call('PATCH', path(), { add: ['fixes:merge'] })).status).toBe(403)
    asPerson('owner')
    const widen = await call('PATCH', path(), { add: ['worker:run'] })
    expect(widen.status).toBe(400)
    expect(widen.json.error.code).toBe('INVALID_SCOPES')
    const sdk = await call('PATCH', path(OTHER_KEY), { add: ['fixes:merge'] })
    expect(sdk.status).toBe(400)
    expect(db.table('project_api_keys')[1].scopes).toEqual(['report:write'])
  })
})
