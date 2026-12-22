/**
 * Report 9db915d0: /team said "Plan: Studio" and "You're on Free" together. The label came from
 * the team's own plan and the gate from the open app's team. GET /v1/org/:id/members/stats now
 * answers both from this team's plan, whichever app the console has open.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const STUDIO = 'a0000000-0000-4000-8000-0000000000a1'
const FREE = 'a0000000-0000-4000-8000-0000000000a2'
const ME = 'c0000000-0000-4000-8000-000000000001'
const FREE_APP = 'b0000000-0000-4000-8000-000000000002'
let db: FakeDb
let app: Hono

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', ME)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: (a: string, b: string) => a === b, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plans.ts', async (importOriginal) => {
  const plan = (id: string) => ({ id, display_name: id === 'pro' ? 'Studio' : 'Free', seat_limit: id === 'pro' ? 5 : 1, feature_flags: { teams: id === 'pro' } })
  return { ...(await importOriginal<Record<string, unknown>>()), getPlan: async (id: string) => plan(id), listPlans: async () => [plan('free_cloud'), plan('pro')] }
})

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerOrganizationRoutes } = await import('../../supabase/functions/api/routes/organizations.ts')
  app = new Hono()
  registerOrganizationRoutes(app as never)
})
beforeEach(() => {
  const org = (id: string, plan_id: string) => ({ id, slug: id, name: id, plan_id, billing_mode: 'manual' })
  db = makeFakeDb({
    organizations: [org(STUDIO, 'pro'), org(FREE, 'free_cloud')],
    organization_members: [STUDIO, FREE].map((organization_id) => ({ organization_id, user_id: ME, role: 'owner', last_active_at: null })),
    projects: [{ id: FREE_APP, organization_id: FREE, owner_id: ME }],
    invitations: [],
    billing_subscriptions: [],
  })
})

const stats = async (org: string) => {
  const res = await app.request(`/v1/org/${org}/members/stats`, { headers: { 'x-mushi-project-id': FREE_APP } })
  return ((await res.json()) as { data: Record<string, unknown> }).data
}

describe("the team page's plan", () => {
  it("label and gate are the team's own, with another team's app open", async () => {
    expect(await stats(STUDIO)).toMatchObject({ planId: 'pro', planDisplayName: 'Studio', teamsEnabled: true })
    expect(await stats(FREE)).toMatchObject({ planId: 'free_cloud', planDisplayName: 'Free', teamsEnabled: false })
  })
})
