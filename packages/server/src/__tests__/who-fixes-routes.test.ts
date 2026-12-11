/**
 * FILE: who-fixes-routes.test.ts
 * PURPOSE: GET /v1/admin/who-fixes counts the apps it does not list (r8, Screens check 2026-12-11:
 *          /credits read "No app yet. Add one" for a guest with mushi-mushi open). The route lists
 *          only apps of teams the caller is on (review r5); an app the caller can open on another
 *          team is counted in `hidden`, never listed, and none of its team's accounts are read.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const USER = '2000000f-0000-4000-8000-000000000000'
const GUEST_APP = '1000000f-0000-4000-8000-000000000001'
const OTHER_TEAM = '3000000f-0000-4000-8000-000000000001'

const state = vi.hoisted(() => ({ ids: [] as string[], teams: new Map<string, string>() }))
let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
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
    enumerateAccessibleProjectIds: async () => state.ids,
    memberTeams: async () => state.teams,
  }
})
vi.mock('../../supabase/functions/_shared/byok-scope.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, ownerUserColumnReady: async () => true }
})

let app: Hono
beforeAll(async () => {
  const { registerWhoFixesRoutes } = await import('../../supabase/functions/api/routes/who-fixes.ts')
  app = new Hono()
  registerWhoFixesRoutes(app as never)
})

beforeEach(() => {
  state.ids = [GUEST_APP]
  state.teams = new Map()
  db = makeFakeDb({
    projects: [{ id: GUEST_APP, name: 'mushi-mushi', organization_id: OTHER_TEAM }],
    project_settings: [{ project_id: GUEST_APP, autofix_enabled: true, autofix_agent: 'cursor_cloud', cursor_api_key_ref: null, github_repo_url: null, autofix_mode: 'fix' }],
    project_repos: [],
    byok_keys: [],
    organizations: [],
  } as never)
})

async function whoFixes() {
  const res = await app.request('/v1/admin/who-fixes')
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: { apps: unknown[]; accounts: unknown[]; hidden?: number } } }
}

describe('GET /v1/admin/who-fixes', () => {
  it('counts an app the caller can open on a team they are not on as hidden, and lists none of it', async () => {
    const { status, body } = await whoFixes()
    expect(status).toBe(200)
    expect(body.data.apps).toEqual([])
    expect(body.data.accounts).toEqual([])
    expect(body.data.hidden).toBe(1)
  })

  it('lists the app and hides nothing once the caller is on its team', async () => {
    state.teams = new Map([[OTHER_TEAM, 'member']])
    const { body } = await whoFixes()
    expect(body.data.apps).toHaveLength(1)
    expect(body.data.hidden).toBe(0)
  })
})
