/**
 * FILE: fix-agent-routes.test.ts
 * PURPOSE: GET/PUT /v1/admin/projects/:id/fix-agent (api/routes/fix-agent.ts) through the real
 *          handlers on an in-memory database. user-walk 2026-12-06: nothing in the console wrote
 *          project_settings.autofix_agent, so an app could not be switched to Cursor; the choice
 *          now saves for owners and admins, is audited, and is what the next dispatch runs.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { resolveRequestedAgent } from '../../supabase/functions/_shared/fix-agent-choice.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
  apiKeyAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let routes: typeof import('../../supabase/functions/api/routes/fix-agent.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  routes = await import('../../supabase/functions/api/routes/fix-agent.ts')
})

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const ORG = '5000000a-0000-4000-8000-000000000000'
const OWNER = 'user-owner'
const ADMIN = 'user-admin'
const MEMBER = 'user-member'

type Res = { status: number; body: { ok: boolean; data?: { agent?: string; can_change?: boolean; cursor_key?: boolean }; error?: { code: string } } }
type Handler = (c: unknown, next?: () => Promise<void>) => Promise<unknown> | unknown

class FakeApp {
  routes: Array<{ method: string; pattern: RegExp; handlers: Handler[] }> = []
  private add(method: string, path: string, handlers: Handler[]) {
    this.routes.push({ method, handlers, pattern: new RegExp(`^${path.replace(/:(\w+)/g, '([^/]+)')}$`) })
  }
  get(path: string, ...handlers: Handler[]) { this.add('GET', path, handlers) }
  put(path: string, ...handlers: Handler[]) { this.add('PUT', path, handlers) }
  async call(method: string, url: string, opts: { user?: string; body?: unknown } = {}): Promise<Res> {
    for (const r of this.routes) {
      const m = r.method === method ? r.pattern.exec(url) : null
      if (!m) continue
      const vars: Record<string, unknown> = { userId: opts.user ?? OWNER, authMethod: 'jwt' }
      const c = {
        req: { param: () => m[1], query: () => undefined, header: () => undefined, json: async () => opts.body },
        get: (k: string) => vars[k],
        set: (k: string, v: unknown) => { vars[k] = v },
        json: (body: unknown, status = 200) => ({ body, status }),
      }
      return (await r.handlers[r.handlers.length - 1](c)) as Res
    }
    throw new Error(`no route ${method} ${url}`)
  }
}

function setup(keys: Array<Record<string, unknown>> = []) {
  const db = makeFakeDb({
    projects: [{ id: PROJECT, owner_id: OWNER, organization_id: ORG }],
    organization_members: [
      { organization_id: ORG, user_id: ADMIN, role: 'admin' },
      { organization_id: ORG, user_id: MEMBER, role: 'member' },
    ],
    project_members: [],
    project_settings: [{ project_id: PROJECT, autofix_agent: 'claude_code' }],
    byok_keys: keys,
    audit_logs: [],
  }, { uniques: { project_settings: ['project_id'] } })
  const audits: unknown[][] = []
  const app = new FakeApp()
  const pass = (async (_c: unknown, next: () => Promise<void>) => next()) as never
  routes.registerFixAgentRoutes(app as never, {
    getServiceClient: () => db as never,
    adminOrApiKeyRead: pass,
    adminOrApiKeyWrite: pass,
    logAudit: (async (...args: unknown[]) => { audits.push(args) }) as never,
  })
  return { db, app, audits }
}

const url = `/v1/admin/projects/${PROJECT}/fix-agent`
const agentOf = (db: ReturnType<typeof setup>['db']) => db.table('project_settings').find((r) => r.project_id === PROJECT)?.autofix_agent

describe('fix agent choice', () => {
  it('an owner or admin sets Cursor, it is audited, and the next dispatch runs Cursor', async () => {
    for (const user of [OWNER, ADMIN]) {
      const { db, app, audits } = setup()
      const res = await app.call('PUT', url, { user, body: { agent: 'cursor_cloud' } })
      expect(res).toMatchObject({ status: 200, body: { ok: true, data: { agent: 'cursor_cloud' } } })
      expect(agentOf(db)).toBe('cursor_cloud')
      expect(audits).toHaveLength(1)
      expect(audits[0]![3]).toBe('settings.updated')
      expect(audits[0]![6]).toMatchObject({ action: 'fix_agent.set', from: 'claude_code', to: 'cursor_cloud' })
      // The fix-worker's rule: no override on the dispatch, so the app's choice runs.
      expect(resolveRequestedAgent(undefined, agentOf(db))).toBe('cursor_cloud')
      // A Retry's own pick still wins.
      expect(resolveRequestedAgent('claude_code', agentOf(db))).toBe('claude_code')
    }
  })

  it('a dispatch that names the Cursor account paying runs Cursor, on an app set to the fixer (2026-12-15)', () => {
    expect(resolveRequestedAgent(undefined, 'claude_code', { cursorPayerChosen: true })).toBe('cursor_cloud')
    expect(resolveRequestedAgent(undefined, null, { cursorPayerChosen: true })).toBe('cursor_cloud')
    // No payer named: the app's choice, as before.
    expect(resolveRequestedAgent(undefined, 'claude_code', { cursorPayerChosen: false })).toBe('claude_code')
    expect(resolveRequestedAgent(undefined, 'claude_code')).toBe('claude_code')
    // The dispatch's own agent still wins over the payer.
    expect(resolveRequestedAgent('github_cloud_agent', 'claude_code', { cursorPayerChosen: true })).toBe('github_cloud_agent')
    expect(resolveRequestedAgent('auto', 'claude_code', { cursorPayerChosen: true })).toBe('cursor_cloud')
  })

  it('a member cannot change it; an unknown agent is refused; nothing is written', async () => {
    const { db, app, audits } = setup()
    expect((await app.call('PUT', url, { user: MEMBER, body: { agent: 'cursor_cloud' } })).status).toBe(403)
    expect((await app.call('PUT', url, { user: OWNER, body: { agent: 'codex' } })).status).toBe(400)
    expect(agentOf(db)).toBe('claude_code')
    expect(audits).toHaveLength(0)
  })

  it('GET says the agent, who may change it, and whether a Cursor key in AI keys serves the app', async () => {
    const none = await setup().app.call('GET', url, { user: MEMBER })
    expect(none).toMatchObject({ status: 200, body: { data: { agent: 'claude_code', can_change: false, cursor_key: false } } })
    const withKey = setup([{ provider_slug: 'cursor', project_id: PROJECT, organization_id: null, owner_user_id: null, status: 'active', exhausted_until: null }])
    const res = await withKey.app.call('GET', url, { user: OWNER })
    expect(res).toMatchObject({ status: 200, body: { data: { can_change: true, cursor_key: true } } })
  })
})
