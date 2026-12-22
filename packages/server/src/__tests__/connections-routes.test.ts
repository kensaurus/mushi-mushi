/**
 * GET /v1/admin/connections: an app set to Cursor with an active Cursor key
 * is healthy, and the header sentence is the one Connections and Home read
 * from that same answer.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const APP = 'aaaaaaaa-0000-4000-8000-000000000000'
const ORG = 'cccccccc-0000-4000-8000-000000000000'
const OWNER = 'dddddddd-0000-4000-8000-000000000000'
const USER = '2000000c-0000-4000-8000-000000000000'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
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
vi.mock('../../supabase/functions/_shared/byok-scope.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, ownerUserColumnReady: async () => true }
})

let app: Hono
let db: FakeDb

beforeAll(async () => {
  const { registerConnectionsRoutes } = await import('../../supabase/functions/api/routes/connections.ts')
  app = new Hono()
  registerConnectionsRoutes(app as never)
})

beforeEach(() => {
  db = makeFakeDb({
    projects: [{ id: APP, name: 'Alpha', organization_id: ORG, owner_id: OWNER }],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner' }],
    project_settings: [{
      project_id: APP, github_repo_url: 'https://github.com/acme/app', github_installation_token_ref: null,
      sentry_org_slug: null, sentry_auth_token_ref: null, autofix_enabled: true, autofix_agent: 'cursor_cloud', autofix_mode: 'confident',
      cursor_api_key_ref: null, cursor_turn_key_ids: null,
    }],
    project_repos: [{ project_id: APP, repo_url: 'https://github.com/acme/app', is_primary: true, github_app_installation_id: 1 }],
    work_lanes: [],
    work_hosts: [],
    project_api_keys: [],
    audit_logs: [],
    ux_runs: [],
    byok_keys: [{ id: 'k1', project_id: APP, organization_id: null, owner_user_id: null, status: 'active', provider_slug: 'cursor', test_status: 'ok', priority: 1, vault_secret_id: 'v1', exhausted_until: null, cooldown_until: null, repo_reach: null }],
    integration_health_history: [{ project_id: APP, kind: 'github', status: 'ok', checked_at: new Date().toISOString() }],
  }, { rpc: (fn) => (fn === 'vault_get_secret' ? 'cursor-key' : null) })
  state.db = db
})

/** The sentence ConnectionsView.attentionLine shows from this response. */
function headerFrom(data: { needsAttention: number } | null): string | null {
  if (!data || data.needsAttention <= 0) return null
  return `${data.needsAttention} app${data.needsAttention === 1 ? ' needs' : 's need'} attention`
}

describe('GET /v1/admin/connections', () => {
  it('an app with an active Cursor key is healthy, and the header from that response says nothing needs attention', async () => {
    const res = await app.request('/v1/admin/connections')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; data: { needsAttention: number; apps: Array<{ projectId: string; fixAgent: { state: string }; github: { state: string } }> } }
    expect(body.ok).toBe(true)
    expect(body.data.apps).toHaveLength(1)
    expect(body.data.apps[0]).toMatchObject({ projectId: APP, fixAgent: { state: 'ok' }, github: { state: 'ok' } })
    expect(body.data.needsAttention).toBe(0)
    expect(headerFrom(body.data)).toBeNull()
  })

  it('without a Cursor key the same route counts the app, and the header from that response names it', async () => {
    db = makeFakeDb({
      projects: [{ id: APP, name: 'Alpha', organization_id: ORG, owner_id: OWNER }],
      organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner' }],
      project_settings: [{
        project_id: APP, github_repo_url: 'https://github.com/acme/app', github_installation_token_ref: null,
        sentry_org_slug: null, sentry_auth_token_ref: null, autofix_enabled: true, autofix_agent: 'cursor_cloud', autofix_mode: 'confident',
        cursor_api_key_ref: null, cursor_turn_key_ids: null,
      }],
      project_repos: [{ project_id: APP, repo_url: 'https://github.com/acme/app', is_primary: true, github_app_installation_id: 1 }],
      work_lanes: [],
      work_hosts: [],
      project_api_keys: [],
      audit_logs: [],
      ux_runs: [],
      byok_keys: [],
      integration_health_history: [{ project_id: APP, kind: 'github', status: 'ok', checked_at: new Date().toISOString() }],
    }, { rpc: (fn) => (fn === 'vault_get_secret' ? 'cursor-key' : null) })
    state.db = db
    const res = await app.request('/v1/admin/connections')
    const body = (await res.json()) as { data: { needsAttention: number; apps: Array<{ fixAgent: { state: string } }> } }
    expect(body.data.apps[0]!.fixAgent.state).toBe('problem')
    expect(body.data.needsAttention).toBe(1)
    expect(headerFrom(body.data)).toBe('1 app needs attention')
  })
})
