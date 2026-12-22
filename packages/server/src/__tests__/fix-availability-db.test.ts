/**
 * Report 5a140227 and its first review: Home, the setup gaps and Connections say a fix can start on a
 * Cursor key exactly when the code that starts fixes would take one. Every case below asks both, over
 * the same rows: the real key pick (cursor-keys.ts), never a mock of it.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown, errors: [] as Array<Record<string, unknown>> }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, debug: () => {}, error: (_m: string, f: Record<string, unknown>) => void state.errors.push(f), child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'owner-1')
    await next()
  }
  return { jwtAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  enumerateAccessibleProjectIds: async () => ['app-1'],
  callerCanAccessProjects: async (_c: unknown, _db: unknown, _u: string, ids: string[]) => new Map(ids.map((id) => [id, { role: 'owner' }])),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
}))
vi.mock('../../supabase/functions/_shared/integration-health-rollup.ts', async (original) => ({ ...(await original<object>()), loadIntegrationHealth: async () => ({ rows: [] }) }))

import { cursorKeyForNewWork } from '../../supabase/functions/_shared/cursor-keys.ts'
import { readCursorKeyServes } from '../../supabase/functions/_shared/fix-availability.ts'
import { readFixerOnRequest } from '../../supabase/functions/_shared/fix-availability-db.ts'
import { registerConnectionsRoutes } from '../../supabase/functions/api/routes/connections.ts'

const P = 'app-1'
const REPO = 'https://github.com/example/app'
const LATER = '2999-01-01T00:00:00+00:00'
/** Was used up once and has room again (the in-memory `gt` matches NULL, Postgres' never does). */
const PAST = '2020-01-01T00:00:00+00:00'
const key = (over: Record<string, unknown> = {}) => ({ id: 'k1', provider_slug: 'cursor', project_id: P, organization_id: null, owner_user_id: null, vault_secret_id: 'v1', label: 'Cursor', priority: 1, status: 'active', test_status: 'ok', cooldown_until: null, exhausted_until: null, repo_reach: null, base_url: null, ...over })

function seed(keys: Array<Record<string, unknown>>, settings: Record<string, unknown> = {}, failRead?: (t: string) => string | null): FakeDb {
  const db = makeFakeDb(
    {
      projects: [{ id: P, name: 'Shop', organization_id: 'org-1', owner_id: 'creator' }],
      organization_members: [{ organization_id: 'org-1', user_id: 'owner-1', role: 'owner' }, { organization_id: 'org-1', user_id: 'admin-1', role: 'admin' }],
      project_settings: [{ project_id: P, autofix_mode: 'confident', autofix_enabled: true, autofix_agent: 'cursor_cloud', github_repo_url: null, cursor_api_key_ref: null, cursor_turn_key_ids: null, ...settings }],
      project_repos: [{ project_id: P, repo_url: REPO, is_primary: true, github_app_installation_id: 5 }],
      byok_keys: keys, work_lanes: [], work_hosts: [], project_api_keys: [], audit_logs: [], ux_runs: [],
    },
    { rpc: (fn) => (fn === 'vault_get_secret' ? 'cursor-key' : null), ...(failRead ? { failRead } : {}) },
  )
  state.db = db
  return db
}

/** Connections and the header's count, through the real route. */
async function connections() {
  const app = new Hono()
  registerConnectionsRoutes(app as never)
  const res = await app.request('/v1/admin/connections')
  const body = (await res.json()) as { data: { apps: Array<{ fixAgent: { state: string; reason: string; readFailed?: true } }>; needsAttention: number } }
  return { status: res.status, fixAgent: body.data?.apps[0]!.fixAgent, needsAttention: body.data?.needsAttention }
}

beforeEach(() => void (state.errors = []))

describe('the key that starts a fix, Home and Connections agree', () => {
  const cases: Array<[string, Array<Record<string, unknown>>, Record<string, unknown>, boolean]> = [
    ["the app's own tested key", [key()], {}, true],
    ['an active key that was never tested', [key({ test_status: null })], {}, false],
    ['a key whose test was refused', [key({ status: 'auth_failed', test_status: 'error_auth' })], {}, false],
    ["the team's key", [key({ project_id: null, organization_id: 'org-1' })], {}, true],
    ["an owner's universal key", [key({ project_id: null, owner_user_id: 'owner-1' })], {}, true],
    ["an admin's universal key, which never pays for the team", [key({ project_id: null, owner_user_id: 'admin-1' })], {}, false],
    ["another app's key", [key({ project_id: 'app-2' })], {}, false],
    ['a key that cannot reach the repo', [key({ repo_reach: { checkedAt: '2026-12-22T00:00:00Z', repos: ['example/other'] } })], {}, false],
    ["the app's Integrations key alone", [], { cursor_api_key_ref: 'vault://v9' }, true],
    ['accounts that take turns, none of them here', [key()], { cursor_turn_key_ids: ['gone'] }, false],
    ['no key', [], {}, false],
  ]
  for (const [name, keys, settings, starts] of cases) {
    it(`${name}: ${starts ? 'a fix starts' : 'no fix starts'}`, async () => {
      const db = seed(keys, settings)
      expect(!!(await cursorKeyForNewWork(db as never, P, { repoUrl: REPO }))).toBe(starts)
      expect(await readFixerOnRequest(db as never, P)).toBe(starts)
      const c = await connections()
      expect(c.fixAgent!.state).toBe(starts ? 'ok' : 'problem')
      expect(c.needsAttention).toBe(starts ? 0 : 1)
    })
  }

  it('a used-up key: the dispatch would still try it and Cursor would refuse, so nobody promises a fix', async () => {
    const db = seed([key({ exhausted_until: LATER })])
    expect(await readFixerOnRequest(db as never, P)).toBe(false)
    expect((await connections()).fixAgent!.state).toBe('problem')
    // A second key with room starts it.
    expect(await readFixerOnRequest(seed([key({ exhausted_until: LATER }), key({ id: 'k2', priority: 2, exhausted_until: PAST })]) as never, P)).toBe(true)
  })

  it("Settings' picker keeps its own question: is an active key saved, tested or not", async () => {
    expect(await readCursorKeyServes(seed([key({ test_status: null })]) as never, P)).toBe(true)
    expect(await readCursorKeyServes(seed([key({ exhausted_until: LATER })]) as never, P)).toBe(false)
  })
})

describe('what else the rule reads', () => {
  it('the repo: project_repos, else the older settings address; a fixer with no key needs one as well', async () => {
    const own = { autofix_agent: 'claude_code' }
    expect(await readFixerOnRequest(seed([], own) as never, P)).toBe(true)
    const noRepo = seed([], own)
    noRepo.tables.project_repos = []
    expect(await readFixerOnRequest(noRepo as never, P)).toBe(false)
    const older = seed([], { ...own, github_repo_url: REPO })
    older.tables.project_repos = []
    expect(await readFixerOnRequest(older as never, P)).toBe(true)
  })

  it('a failed read is not known, never "no key", and is logged with what was read', async () => {
    for (const table of ['project_repos', 'byok_keys', 'organization_members', 'project_settings']) {
      state.errors = []
      expect(await readFixerOnRequest(seed([key()], {}, (t) => (t === table ? 'timeout' : null)) as never, P), table).toBeUndefined()
      expect(state.errors, table).toEqual([expect.objectContaining({ what: expect.any(String), projectId: P, err: expect.stringContaining('timeout') })])
    }
  })

  it('Connections keeps its other lines when only the key could not be read', async () => {
    seed([key()], {}, (t) => (t === 'byok_keys' ? 'timeout' : null))
    const c = await connections()
    expect(c.status).toBe(200)
    expect(c.fixAgent).toMatchObject({ state: 'unknown', readFailed: true })
    expect(c.needsAttention).toBe(0)
  })
})
