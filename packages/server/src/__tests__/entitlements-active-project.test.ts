/**
 * Walk r8 #6: an owner of a Free team ("Personal workspace") and a Studio team read
 * "You're on Free." on SSO, Weekly insights and Rewards while the header and Billing
 * said Studio. resolveActiveEntitlement ignored the console's X-Mushi-Project-Id and
 * took any one project (`limit(1)`, no order), which on production was the Free
 * team's app. It now follows the app the console has open, when the caller can open it.
 */
import { Hono } from 'hono'
import { describe, it, expect, vi } from 'vitest'

const FREE = { id: 'free_cloud', display_name: 'Free', feature_flags: { teams: false, intelligence_reports: false } }
const STUDIO = { id: 'pro', display_name: 'Studio', feature_flags: { teams: true, intelligence_reports: true } }

const STUDIO_ORG = 'aaaaaaaa-0000-4000-8000-000000000001'
const FREE_ORG = 'aaaaaaaa-0000-4000-8000-000000000002'
const STUDIO_APP = '11111111-1111-4111-8111-111111111111'
const FREE_APP = 'bbbbbbbb-0000-4000-8000-000000000002'
const OTHER_APP = '99999999-9999-4999-8999-999999999999'

const OWN_APP = '77777777-7777-4777-8777-777777777777'
const OTHER_ORG = '88888888-8888-4888-8888-888888888888'

const PROJECTS = [
  // The Free team's app is what an unordered `limit(1)` returned on production.
  { id: FREE_APP, organization_id: FREE_ORG, owner_id: 'user-1', created_at: '2026-05-18' },
  { id: STUDIO_APP, organization_id: STUDIO_ORG, owner_id: 'user-1', created_at: '2026-04-28' },
  // Someone else's team: a header naming it must be ignored.
  { id: OTHER_APP, organization_id: OTHER_ORG, owner_id: 'user-2', created_at: '2026-01-01' },
  // No team, owned by the caller (legacy ownership).
  { id: OWN_APP, organization_id: null as unknown as string, owner_id: 'user-1', created_at: '2026-06-01' },
]

function projectsQuery() {
  let rows = [...PROJECTS]
  let max = Infinity
  const q = {
    select: () => q,
    in: (_col: string, ids: string[]) => {
      rows = rows.filter((r) => ids.includes(r.organization_id))
      return q
    },
    eq: (col: string, v: string) => {
      rows = rows.filter((r) => (r as Record<string, unknown>)[col] === v)
      return q
    },
    order: (_col: string, opts: { ascending?: boolean } = {}) => {
      rows.sort((a, b) => (opts.ascending !== false ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)))
      return q
    },
    // Like PostgREST, filters apply whatever order they are chained in: the limit is kept for the end.
    limit: (n: number) => {
      max = n
      return q
    },
    maybeSingle: async () => ({ data: rows.slice(0, max)[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: rows[0] ? null : { message: 'none' } }),
  }
  return q
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === 'organization_members') {
        return {
          select: () => ({
            eq: async () => ({ data: [{ organization_id: FREE_ORG }, { organization_id: STUDIO_ORG }], error: null }),
          }),
        }
      }
      return projectsQuery()
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({
  listPlans: async () => [FREE, STUDIO],
  getPlan: async () => FREE,
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({
  resolveOrgPlan: async (_db: unknown, orgId: string) => (orgId === STUDIO_ORG ? STUDIO : FREE),
  resolveProjectBilling: async () => ({ plan: FREE }),
}))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({
  projectOrgRow: async (_db: unknown, id: string) => ({
    data: { organization_id: PROJECTS.find((p) => p.id === id)?.organization_id ?? null },
  }),
}))

vi.mock('../../supabase/functions/_shared/account-close-flag.ts', () => ({ accountCloseOpen: async () => false }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'user-1'); await next() }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})

const { resolveActiveEntitlement, requireFeature } = await import('../../supabase/functions/_shared/entitlements.ts')

function ctx(
  headers: Record<string, string> = {},
  at: { params?: Record<string, string>; query?: Record<string, string>; path?: string } = {},
) {
  const store = new Map<string, unknown>([['userId', 'user-1']])
  let response: { status: number; body: unknown } | null = null
  const c = {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
    req: {
      path: at.path ?? '/v1/admin/entitlements',
      method: 'POST',
      header: (name: string) => headers[name.toLowerCase()],
      param: (k: string) => at.params?.[k],
      query: (k: string) => at.query?.[k],
    },
    json: (body: unknown, status = 200) => {
      response = { status, body }
      return response
    },
    response: () => response,
  }
  return c as unknown as Parameters<typeof resolveActiveEntitlement>[0] & { response: () => { status: number; body: unknown } | null }
}

describe('resolveActiveEntitlement follows the app the console has open', () => {
  it('reads the Studio plan when the console has the Studio team app open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': STUDIO_APP }))
    expect(e?.projectId).toBe(STUDIO_APP)
    expect(e?.plan.display_name).toBe('Studio')
    expect(e?.hasFeature('intelligence_reports' as never)).toBe(true)
  })

  it('reads the Free plan when the Free team app is open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': FREE_APP }))
    expect(e?.plan.display_name).toBe('Free')
  })

  it('ignores a header naming an app the caller cannot open', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': OTHER_APP }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })

  it('trusts a header for an app the caller owns outside any team', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': OWN_APP }))
    expect(e?.projectId).toBe(OWN_APP)
  })

  it('with no app named, picks the oldest app in a fixed order', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-org-id': '00000000-0000-4000-8000-000000000000' }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })

  it('ignores a malformed header', async () => {
    const e = await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': 'not-a-uuid' }))
    expect(e?.projectId).toBe(STUDIO_APP)
  })

  // Review r8: a handler writes to the app in its address (`:projectId`, `?project_id`), so the
  // gate reads that app's plan. A Studio app in the header never unlocks a Free team's app.
  it('the address wins over the header: Studio header + Free app in the query reads Free', async () => {
    const studioHeader = { 'x-mushi-project-id': STUDIO_APP }
    expect((await resolveActiveEntitlement(ctx(studioHeader, { query: { project_id: FREE_APP } })))?.plan.display_name).toBe('Free')
    expect((await resolveActiveEntitlement(ctx(studioHeader, { query: { projectId: FREE_APP } })))?.plan.display_name).toBe('Free')
    expect((await resolveActiveEntitlement(ctx(studioHeader, { params: { projectId: FREE_APP } })))?.plan.display_name).toBe('Free')
  })

  it('refuses an address outside the caller\'s teams instead of falling back to the header', async () => {
    expect(await resolveActiveEntitlement(ctx({ 'x-mushi-project-id': STUDIO_APP }, { params: { projectId: OTHER_APP } }))).toBeNull()
  })

  it('a gated write to a Free team\'s app answers 402 with a Studio app open', async () => {
    const c = ctx({ 'x-mushi-project-id': STUDIO_APP }, { params: { projectId: FREE_APP }, path: `/v1/admin/inventory/${FREE_APP}` })
    let ran = false
    await requireFeature('intelligence_reports')(c as never, async () => { ran = true })
    expect(ran).toBe(false)
    expect(c.response()?.status).toBe(402)
  })
})

describe('team routes are gated on the team in the address', () => {
  it('inviting to the Free team answers 402 even with a Studio app open', async () => {
    const c = ctx({ 'x-mushi-project-id': STUDIO_APP }, { params: { id: FREE_ORG }, path: `/v1/org/${FREE_ORG}/invitations` })
    let ran = false
    await requireFeature('teams')(c as never, async () => { ran = true })
    expect(ran).toBe(false)
    expect(c.response()?.status).toBe(402)
  })

  it('inviting to the Studio team goes through even with the Free app open', async () => {
    const c = ctx({ 'x-mushi-project-id': FREE_APP }, { params: { id: STUDIO_ORG }, path: `/v1/org/${STUDIO_ORG}/invitations` })
    let ran = false
    await requireFeature('teams')(c as never, async () => { ran = true })
    expect(ran).toBe(true)
  })
})

// A team without an app names no app, so the console read the plan of the caller's oldest app:
// a Free workspace said "You are on Studio" on its locked pages.
describe('GET /v1/admin/entitlements names the plan of the open team', () => {
  const read = async (headers: Record<string, string>) => {
    ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
    const app = new Hono()
    ;(await import('../../supabase/functions/api/routes/modernization-health-super.ts')).registerModernizationHealthSuperRoutes(app as never)
    const res = await app.request('/v1/admin/entitlements', { headers })
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: Record<string, unknown> }).data
  }

  it('a team with no app open: its own plan and features', async () => {
    expect(await read({ 'x-mushi-org-id': FREE_ORG })).toMatchObject({ planId: 'free_cloud', planName: 'Free', organizationId: FREE_ORG, featureFlags: { intelligence_reports: false } })
    expect(await read({ 'x-mushi-org-id': STUDIO_ORG })).toMatchObject({ planName: 'Studio', organizationId: STUDIO_ORG, featureFlags: { intelligence_reports: true } })
  })

  it('an open app still decides, and a team the caller is not on is never read', async () => {
    expect(await read({ 'x-mushi-org-id': STUDIO_ORG, 'x-mushi-project-id': FREE_APP })).toMatchObject({ planName: 'Free' })
    expect(await read({ 'x-mushi-org-id': OTHER_ORG })).toMatchObject({ planName: 'Studio', organizationId: STUDIO_ORG })
  })
})
