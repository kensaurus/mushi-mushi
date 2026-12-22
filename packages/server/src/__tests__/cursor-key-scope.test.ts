/**
 * Home, Connections and the header read Cursor keys through one lookup:
 * the key a fix would start on (fix-availability-db.ts). The same tested,
 * exhausted and out-of-scope rows decide all three.
 */

import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'owner-1')
    await next()
  },
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    enumerateAccessibleProjectIds: async () => [APP],
    callerCanAccessProjects: async () => new Map([[APP, { allowed: true, role: 'owner' }]]),
  }
})

import { readFixerOnRequest } from '../../supabase/functions/_shared/fix-availability-db.ts'
import { registerConnectionsRoutes } from '../../supabase/functions/api/routes/connections.ts'

const APP = 'aaaaaaaa-0000-4000-8000-000000000000'
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000000'
const ORG = 'cccccccc-0000-4000-8000-000000000000'
const OWNER = 'owner-1'
const STRANGER = 'eeeeeeee-0000-4000-8000-000000000000'
const REPO = 'https://github.com/acme/app'
const LATER = '2999-01-01T00:00:00+00:00'

const key = (over: Record<string, unknown> = {}) => ({
  id: 'k1', provider_slug: 'cursor', project_id: APP, organization_id: null, owner_user_id: null,
  vault_secret_id: 'v1', label: 'Cursor', priority: 1, status: 'active', test_status: 'ok',
  cooldown_until: null, exhausted_until: null, repo_reach: null, base_url: null, ...over,
})

function world(keys: Array<Record<string, unknown>>, opts: { failKeys?: boolean } = {}): FakeDb {
  const db = makeFakeDb({
    projects: [{ id: APP, name: 'Alpha', organization_id: ORG, owner_id: OWNER }],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner' }],
    project_settings: [{ project_id: APP, autofix_enabled: true, autofix_agent: 'cursor_cloud', autofix_mode: 'confident', github_repo_url: REPO, cursor_api_key_ref: null, cursor_turn_key_ids: null }],
    project_repos: [{ project_id: APP, repo_url: REPO, is_primary: true, github_app_installation_id: 1 }],
    byok_keys: keys,
    work_lanes: [],
    work_hosts: [],
    project_api_keys: [],
    audit_logs: [],
    ux_runs: [],
    integration_health_history: [{ project_id: APP, kind: 'github', status: 'ok', checked_at: new Date().toISOString() }],
  }, {
    rpc: (fn) => (fn === 'vault_get_secret' ? 'cursor-key' : null),
    failRead: (table) => (opts.failKeys && table === 'byok_keys' ? { code: 'XX000', message: 'keys down' } : null),
  })
  state.db = db
  return db
}

/** The same sentence ConnectionsView.attentionLine shows on Connections and on Home. */
function attention(n: number): string | null {
  return n <= 0 ? null : `${n} app${n === 1 ? ' needs' : 's need'} attention`
}

async function view(db: FakeDb) {
  state.db = db
  const home = await readFixerOnRequest(db as never, APP)
  const app = new Hono()
  registerConnectionsRoutes(app as never)
  const res = await app.request('/v1/admin/connections')
  const body = (await res.json()) as { data: { needsAttention: number; apps: Array<{ fixAgent: { state: string; reason: string }; github: { state: string } }> } }
  return { home, connections: body.data, header: attention(body.data.needsAttention) }
}

beforeEach(() => {
  state.db = null
})

describe('Home, Connections and the header share the Cursor key lookup', () => {
  it('the header sentence follows the Connections count', () => {
    expect(attention(0)).toBeNull()
    expect(attention(1)).toBe('1 app needs attention')
  })

  it('a tested key for the app, its team or its owner serves it; an exhausted key and an out-of-scope key do not', async () => {
    const active = await view(world([key()]))
    expect(active.home).toBe(true)
    expect(active.connections.apps[0]!.fixAgent.state).toBe('ok')
    expect(active.connections.apps[0]!.github.state).toBe('ok')
    expect(active.header).toBeNull()

    const team = await view(world([key({ project_id: null, organization_id: ORG })]))
    expect(team.home).toBe(true)
    expect(team.header).toBeNull()

    const owner = await view(world([key({ project_id: null, owner_user_id: OWNER })]))
    expect(owner.home).toBe(true)
    expect(owner.connections.needsAttention).toBe(0)

    const exhausted = await view(world([key({ exhausted_until: LATER })]))
    expect(exhausted.home).toBe(false)
    expect(exhausted.connections.apps[0]!.fixAgent.state).toBe('problem')
    expect(exhausted.header).toBe('1 app needs attention')

    const elsewhere = await view(world([key({ project_id: OTHER, owner_user_id: STRANGER })]))
    expect(elsewhere.home).toBe(false)
    expect(elsewhere.connections.apps[0]!.fixAgent.state).toBe('problem')
    expect(elsewhere.header).toBe('1 app needs attention')
  })

  it('a failed key read keeps GitHub and says Cursor could not be checked', async () => {
    const failed = await view(world([key()], { failKeys: true }))
    expect(failed.home).toBeUndefined()
    expect(failed.connections.apps[0]!.fixAgent).toMatchObject({ state: 'unknown' })
    expect(failed.connections.apps[0]!.github.state).toBe('ok')
    expect(failed.header).toBeNull()
  })
})
