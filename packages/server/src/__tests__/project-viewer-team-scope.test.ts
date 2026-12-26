/**
 * FILE: packages/server/src/__tests__/project-viewer-team-scope.test.ts
 * PURPOSE: Review r5 (lead, on the owner's delegation, 2026-12-10). Someone given one app by a
 *          project_members row, without being on the app's team (the viewer account of a
 *          signed-in Screens check, a returning test persona), sees that app and only that app:
 *
 *   - the team's project list holds exactly that app (it held nothing, so the 2026-12-10
 *     Screens run reached 1 page);
 *   - the app's pages resolve, read only (resolveOwnedProject answers it with the row's role);
 *   - GET /v1/org and the project directory list the team as a guest team, name only;
 *   - every other app in the team, and every other team, stays out of reach;
 *   - team-level reads and changes (members, invites, settings, portfolio) still refuse;
 *   - writes are refused on three routes with three different gates;
 *   - a team member's list is unchanged.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const T = 'a0000000-0000-4000-8000-0000000000a1' // the team that owns the checked app
const U = 'a0000000-0000-4000-8000-0000000000a2' // another team
const VP = 'a0000000-0000-4000-8000-0000000000a3' // the viewer's own (empty) Personal team
const T_OWNER = 'c0000000-0000-4000-8000-000000000001'
const T_MEMBER = 'c0000000-0000-4000-8000-000000000002'
const U_OWNER = 'c0000000-0000-4000-8000-000000000003'
const VIEWER = 'c0000000-0000-4000-8000-000000000004'
const appId = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const P1 = appId(1)
const P2 = appId(2)
const T_APPS = Array.from({ length: 10 }, (_, i) => appId(i + 1))
const Q1 = 'b0000000-0000-4000-8000-0000000000f1'

let db: FakeDb
let currentUser = VIEWER
/** Send the next calls as the user's account key (authMethod apiKey, no bound project). */
let asAccountKey = false
let keyScopes = ['mcp:read']

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', async (importOriginal) => {
  // As the real jwtAuth: a changing request runs in the write scope (request-write-scope.ts).
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', asAccountKey ? 'apiKey' : 'jwt')
    c.set('userEmail', 'person@example.com')
    if (asAccountKey) c.set('isOrgScopedKey', true)
    if (asAccountKey) c.set('apiKeyScopes', keyScopes)
    await runForRequestMethod(c.req.method, next)
  }
  const { keyGrantsAnyScope } = await importOriginal<typeof import('../../supabase/functions/_shared/auth.ts')>()
  return { keyGrantsAnyScope, jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass, timingSafeEqual: (a: string, b: string) => a === b, requireServiceRoleAuth: () => null }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

type Shared = typeof import('../../supabase/functions/api/shared.ts')
type Access = typeof import('../../supabase/functions/_shared/project-access.ts')
let shared: Shared
let access: Access
let portfolioAccess: typeof import('../../supabase/functions/api/routes/portfolio-access.ts').portfolioAccess
let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  shared = await import('../../supabase/functions/api/shared.ts')
  access = await import('../../supabase/functions/_shared/project-access.ts')
  portfolioAccess = (await import('../../supabase/functions/api/routes/portfolio-access.ts')).portfolioAccess
  const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
  const pass = async (c: { set: (k: string, v: unknown) => void; req: { method: string } }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', asAccountKey ? 'apiKey' : 'jwt')
    c.set('userEmail', 'person@example.com')
    if (asAccountKey) c.set('isOrgScopedKey', true)
    if (asAccountKey) c.set('apiKeyScopes', keyScopes)
    await runForRequestMethod(c.req.method, next)
  }
  const routes = [
    await import('../../supabase/functions/api/routes/organizations.ts').then((m) => m.registerOrganizationRoutes),
    await import('../../supabase/functions/api/routes/integrations.ts').then((m) => m.registerIntegrationsRoutes),
    await import('../../supabase/functions/api/routes/content-quality.ts').then((m) => m.registerContentQualityRoutes),
    await import('../../supabase/functions/api/routes/personas.ts').then((m) => m.registerPersonaRoutes),
    await import('../../supabase/functions/api/routes/billing.ts').then((m) => m.registerBillingRoutes),
    await import('../../supabase/functions/api/routes/admin-ops.ts').then((m) => m.registerAdminOpsRoutes),
    await import('../../supabase/functions/api/routes/costs.ts').then((m) => m.registerCostsRoutes),
    await import('../../supabase/functions/api/routes/who-fixes.ts').then((m) => m.registerWhoFixesRoutes),
    await import('../../supabase/functions/api/routes/project-home.ts').then((m) => m.registerProjectHomeRoutes),
    await import('../../supabase/functions/api/routes/mcp-admin.ts').then((m) => m.registerMcpAdminRoutes),
    await import('../../supabase/functions/api/routes/settings-research.ts').then((m) => m.registerSettingsResearchRoutes),
    await import('../../supabase/functions/api/routes/byok-keys.ts').then((m) => m.registerByokKeysRoutes),
    await import('../../supabase/functions/api/routes/research.ts').then((m) => m.registerResearchRoutes),
    await import('../../supabase/functions/api/routes/byok-spend-down.ts').then((m) => m.registerByokSpendDownRoutes),
    await import('../../supabase/functions/api/routes/recipe-changes.ts').then((m) => m.registerRecipeChangeRoutes),
    await import('../../supabase/functions/api/routes/lifecycle-emails.ts').then((m) => m.registerLifecycleEmailRoutes),
    await import('../../supabase/functions/api/routes/codebase-understand.ts').then((m) => m.registerCodebaseUnderstandRoutes),
    await import('../../supabase/functions/api/routes/project-codebase.ts').then((m) => m.registerProjectCodebaseRoutes),
    await import('../../supabase/functions/api/routes/reports.ts').then((m) => m.registerReportsRoutes),
    await import('../../supabase/functions/api/routes/billing-change-plan.ts').then((m) => m.registerBillingChangePlanRoutes),
    await import('../../supabase/functions/api/routes/repo-digest.ts').then((m) => m.registerRepoDigestRoutes),
    await import('../../supabase/functions/api/routes/approvals.ts').then((m) => m.registerApprovalsRoutes),
  ]
  const navMeta = await import('../../supabase/functions/api/routes/workspace-nav-meta.ts')
  app = new Hono()
  for (const register of routes) register(app as never)
  navMeta.registerWorkspaceNavMetaRoutes(app as never, pass as never)
})

const org = (id: string, name: string, isPersonal = false) => ({
  id,
  slug: name.toLowerCase(),
  name,
  plan_id: 'pro',
  billing_mode: 'stripe',
  is_personal: isPersonal,
  created_at: '2026-01-01',
})
// The routes read members with an `organizations!inner(...)` embed; the fake returns rows as
// stored, so each membership row carries its team.
const member = (orgRow: ReturnType<typeof org>, userId: string, role: string, at: string) => ({
  organization_id: orgRow.id,
  user_id: userId,
  role,
  created_at: at,
  organizations: orgRow,
})

function seed() {
  const team = org(T, 'Acme')
  const other = org(U, 'Other')
  const personal = org(VP, 'Viewer personal', true)
  db = makeFakeDb(
    {
      organizations: [team, other, personal],
      organization_members: [
        member(team, T_OWNER, 'owner', '2026-01-01'),
        member(team, T_MEMBER, 'member', '2026-01-02'),
        member(other, U_OWNER, 'owner', '2026-01-01'),
        member(personal, VIEWER, 'owner', '2026-12-10'),
      ],
      projects: [
        ...T_APPS.map((id, i) => ({ id, name: `app ${i + 1}`, owner_id: T_OWNER, organization_id: T, created_at: `2026-02-${String(i + 1).padStart(2, '0')}` })),
        { id: Q1, name: 'other app', owner_id: U_OWNER, organization_id: U, created_at: '2026-02-01' },
      ],
      // The Screens check's grant (work-fresh-eyes.ts grantViewer): one app, viewer.
      project_members: [{ project_id: P1, user_id: VIEWER, role: 'viewer', invited_by: T_OWNER }],
      project_integrations: [{ project_id: P1, integration_type: 'jira', config: { token: 'fake' }, is_active: true }],
      project_personas: [],
      content_quality_issues: [],
      invitations: [],
      // Team data a guest must not read (security review r5, finding 6).
      billing_subscriptions: [{ project_id: P2, organization_id: T, status: 'active', plan_id: 'pro', stripe_subscription_id: 'sub_team_secret' }],
      billing_customers: [{ project_id: P2, organization_id: T, stripe_customer_id: 'cus_team_secret', email: 'billing@acme.example', default_payment_ok: true }],
      llm_cost_reconciliations: [{ organization_id: T, provider: 'openai', day: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10), status: 'ok', vendor_usd: 12.5, ledger_usd: 12.5 }],
      connector_instances: [{ id: 'ci-1', organization_id: T, kind: 'llm_usage', config: { provider: 'openai' }, read_credential_ref: 'vault://team-admin-key' }],
      project_api_keys: [],
      project_repos: [{ id: 'pr-2', project_id: P2, repo_url: 'https://github.com/acme/team-secret-repo', is_primary: true }],
      codebase_tours: [],
      byok_keys: [{ id: 'bk-1', provider_slug: 'cursor', organization_id: T, project_id: null, label: 'team cursor key secret', owner_user_id: null }],
    },
    { autoId: true },
  )
}

beforeEach(() => {
  currentUser = VIEWER
  asAccountKey = false
  seed()
})

interface Ctx {
  vars: Record<string, unknown>
  get: (k: string) => unknown
  set: (k: string, v: unknown) => void
  req: { method: string; query: (k: string) => string | undefined; header: (k: string) => string | undefined }
  json: (body: unknown, status?: number) => { body: { ok: boolean; error?: { code: string; message: string } }; status: number }
}

function ctx(opts: { user?: string; method?: string; headers?: Record<string, string> } = {}): Ctx {
  const vars: Record<string, unknown> = { userId: opts.user ?? VIEWER, authMethod: 'jwt' }
  const headers = Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    vars,
    get: (k) => vars[k],
    set: (k, v) => {
      vars[k] = v
    },
    req: { method: opts.method ?? 'GET', query: () => undefined, header: (k) => headers[k.toLowerCase()] },
    json: (body, status = 200) => ({ body: body as never, status }),
  }
}

type Resolution = {
  project?: { id: string; organization_id?: string | null; organization_role?: string | null }
  response?: { status: number; body: { error?: { code: string; message: string } } }
}
const resolve = async (c: Ctx, user = VIEWER) =>
  (await shared.resolveOwnedProject(c as never, db as never, user)) as unknown as Resolution

async function call(as: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  currentUser = as
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  let json: Record<string, any> = {}
  try {
    json = text ? JSON.parse(text) : {}
  } catch {
    json = { raw: text }
  }
  return { status: res.status, json }
}
const onApp = { 'X-Mushi-Project-Id': P1, 'X-Mushi-Org-Id': T }

describe('the team project list for a project-only viewer', () => {
  it('holds exactly the app they were given, out of the team\'s 10', async () => {
    expect(await access.accessibleProjectIdsInOrganization(db as never, VIEWER, T)).toEqual([P1])
    expect(await shared.enumerateAccessibleProjectIds(ctx({ headers: { 'X-Mushi-Org-Id': T } }) as never, db as never, VIEWER)).toEqual([P1])
  })

  it('holds nothing for another team, and nothing more in their own empty team', async () => {
    expect(await access.accessibleProjectIdsInOrganization(db as never, VIEWER, U)).toEqual([])
    expect(await access.accessibleProjectIdsInOrganization(db as never, VIEWER, VP)).toEqual([])
  })

  it('is never wider than their whole list (the team filter only narrows)', async () => {
    const all = await access.accessibleProjectIds(db as never, VIEWER)
    expect(all).toEqual([P1])
    for (const team of [T, U, VP]) {
      const inTeam = await access.accessibleProjectIdsInOrganization(db as never, VIEWER, team)
      expect(inTeam.every((id) => all.includes(id))).toBe(true)
    }
  })

  it('a project header for another app of the team answers nothing', async () => {
    const c = ctx({ headers: { 'X-Mushi-Org-Id': T, 'X-Mushi-Project-Id': P2 } })
    expect(await shared.intersectOrgAndProjectScope(c as never, db as never, VIEWER)).toEqual([])
    const own = ctx({ headers: onApp })
    expect(await shared.intersectOrgAndProjectScope(own as never, db as never, VIEWER)).toEqual([P1])
  })

  it('a team member\'s list is unchanged: all 10 apps', async () => {
    const ids = await access.accessibleProjectIdsInOrganization(db as never, T_MEMBER, T)
    expect([...ids].sort()).toEqual([...T_APPS].sort())
    expect(await access.accessibleProjectIdsInOrganization(db as never, T_MEMBER, U)).toEqual([])
  })
})

describe('one app at a time', () => {
  it('callerCanAccessProject: the given app as viewer; another app of the team and another team\'s app denied', async () => {
    const c = ctx()
    expect(await shared.callerCanAccessProject(c as never, db as never, VIEWER, P1)).toEqual({ allowed: true, role: 'viewer' })
    expect(await shared.callerCanAccessProject(c as never, db as never, VIEWER, P2)).toEqual({ allowed: false, role: null })
    expect(await shared.callerCanAccessProject(c as never, db as never, VIEWER, Q1)).toEqual({ allowed: false, role: null })
  })

  it('resolveOwnedProject answers the given app, as viewer, so its pages load', async () => {
    const c = ctx({ headers: onApp })
    const out = await resolve(c)
    // No team on the answer: routes read team-wide data by project.organization_id.
    expect(out.project).toMatchObject({ id: P1, name: 'app 1', organization_id: null, organization_role: 'viewer' })
    expect(c.vars.projectId).toBe(P1)
    expect(c.vars.organizationId).toBeUndefined()
    // requireProjectAdmin (credential and owner-level writes) refuses it.
    const refused = shared.requireProjectAdmin(c as never, out.project!) as unknown as { status: number } | null
    expect(refused?.status).toBe(403)
    expect(shared.isProjectAdmin(out.project!)).toBe(false)
  })

  it('a team with no app named opens on the app they were given', async () => {
    const out = await resolve(ctx({ headers: { 'X-Mushi-Org-Id': T } }))
    expect(out.project).toMatchObject({ id: P1, organization_role: 'viewer' })
  })

  it('resolveOwnedProject refuses another app of the same team, and the given app under another team', async () => {
    const other = await resolve(ctx({ headers: { 'X-Mushi-Project-Id': P2, 'X-Mushi-Org-Id': T } }))
    expect(other.project).toBeUndefined()
    expect(other.response?.status).toBe(404)
    const wrongTeam = await resolve(ctx({ headers: { 'X-Mushi-Project-Id': P1, 'X-Mushi-Org-Id': U } }))
    expect(wrongTeam.project).toBeUndefined()
    expect(wrongTeam.response?.status).toBe(404)
    const otherTeam = await resolve(ctx({ headers: { 'X-Mushi-Org-Id': U } }))
    expect(otherTeam.project).toBeUndefined()
  })

  it('resolveOwnedProject refuses any changing request on the given app (read only by construction)', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const out = await resolve(ctx({ method, headers: onApp }))
      expect(out.project).toBeUndefined()
      expect(out.response?.status).toBe(403)
      expect(out.response?.body.error?.message).toContain("not on this app's team")
    }
  })

  // Security review r5, finding 1: the guest branch was read only for 'viewer' rows alone.
  for (const role of ['member', 'admin', 'owner']) {
    it(`a ${role} row on an app of a team they are not on reads it and changes nothing through the resolver`, async () => {
      ;(db.tables.project_members as Array<{ role: string }>)[0]!.role = role
      // Migration 20261216190100: an app row off the team answers 'viewer', whatever its role.
      expect((await resolve(ctx({ headers: onApp }))).project).toMatchObject({ id: P1, organization_id: null, organization_role: 'viewer' })
      for (const method of ['POST', 'PATCH', 'DELETE']) {
        const out = await resolve(ctx({ method, headers: onApp }))
        expect(out.project, method).toBeUndefined()
        expect(out.response?.status, method).toBe(403)
      }
    })
  }

  it('a team viewer is read only through the resolver too', async () => {
    ;(db.tables.organization_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === T_MEMBER)!.role = 'viewer'
    expect((await resolve(ctx({ user: T_MEMBER, headers: { 'X-Mushi-Org-Id': T } }), T_MEMBER)).project).toMatchObject({ organization_role: 'viewer' })
    const out = await resolve(ctx({ user: T_MEMBER, method: 'POST', headers: { 'X-Mushi-Org-Id': T } }), T_MEMBER)
    expect(out.response?.status).toBe(403)
    expect(out.response?.body.error?.message).toContain('read-only')
  })

  it('a team member resolves the team\'s first app with their team role, as before', async () => {
    const out = await resolve(ctx({ user: T_MEMBER, method: 'POST', headers: { 'X-Mushi-Org-Id': T } }), T_MEMBER)
    expect(out.project).toMatchObject({ id: P1, organization_role: 'member' })
  })
})

describe('team-level reads and changes still refuse a guest', () => {
  it('resolveAccessibleOrg refuses the team', async () => {
    const c = ctx({ headers: { 'X-Mushi-Org-Id': T } })
    const out = (await shared.resolveAccessibleOrg(c as never, db as never, VIEWER)) as unknown as { ok: boolean; response?: { status: number } }
    expect(out.ok).toBe(false)
    expect(out.response?.status).toBe(403)
  })

  it('the team portfolio refuses', async () => {
    const out = (await portfolioAccess(ctx() as never, db as never, T)) as unknown as { ok: boolean; response?: Response }
    expect(out.ok).toBe(false)
    expect(out.response?.status).toBe(403)
  })

  it('the team\'s members, rename and invites refuse, and nothing is written', async () => {
    const members = await call(VIEWER, 'GET', `/v1/org/${T}/members`)
    expect(members.status).toBe(404)
    expect(members.json.error.code).toBe('NOT_A_MEMBER')
    const rename = await call(VIEWER, 'PATCH', `/v1/org/${T}`, { name: 'Mine now' })
    expect(rename.status).toBeGreaterThanOrEqual(400)
    expect(db.tables.organizations!.find((o) => o.id === T)!.name).toBe('Acme')
    const invite = await call(VIEWER, 'POST', `/v1/org/${T}/invitations`, { email: 'friend@example.com', role: 'admin' })
    expect(invite.status).toBeGreaterThanOrEqual(400)
    expect(db.tables.invitations).toEqual([])
    expect(db.tables.organization_members!.filter((m) => m.user_id === VIEWER).map((m) => m.organization_id)).toEqual([VP])
  })
})

describe('the team switcher and the project directory', () => {
  it('GET /v1/org lists the guest team after their own, with its name only', async () => {
    const res = await call(VIEWER, 'GET', '/v1/org')
    expect(res.status).toBe(200)
    const orgs = res.json.data.organizations as Array<Record<string, unknown>>
    expect(orgs.map((o) => [o.id, o.role])).toEqual([[VP, 'owner'], [T, 'guest']])
    // No slug, plan or billing: a guest learns the team's name and nothing else about it.
    expect(orgs[1]).toEqual({ id: T, name: 'Acme', is_personal: false, role: 'guest' })
  })

  it('GET /v1/org for a team member lists no guest team', async () => {
    const res = await call(T_MEMBER, 'GET', '/v1/org')
    expect((res.json.data.organizations as Array<{ id: string; role: string }>).map((o) => [o.id, o.role])).toEqual([[T, 'member']])
  })

  it('the project directory lists the given app and its team as a guest team', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/workspace/projects')
    expect(res.status).toBe(200)
    expect(res.json.data.teams).toEqual([
      { id: VP, name: 'Viewer personal', role: 'owner', isPersonal: true },
      { id: T, name: 'Acme', role: 'guest', isPersonal: false },
    ])
    expect(res.json.data.projects).toEqual([{ id: P1, name: 'app 1', organizationId: T }])
  })
})

describe('a project-only viewer cannot write (three gates)', () => {
  it('can read the app\'s integrations (a resolveOwnedProject read)', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/integrations', undefined, onApp)
    expect(res.status).toBe(200)
    expect(res.json.data.integrations).toHaveLength(1)
  })

  it('resolveOwnedProject + requireProjectAdmin: cannot delete an integration', async () => {
    const res = await call(VIEWER, 'DELETE', '/v1/admin/integrations/jira', undefined, onApp)
    expect(res.status).toBe(403)
    expect(db.tables.project_integrations).toHaveLength(1)
  })

  // In a changing request a viewer role is no access (api/shared.ts forRequest), so these routes
  // answer as for an app the caller cannot open, before their own viewer checks run.
  it('callerCanAccessProject + denyViewerWrite: cannot dismiss content issues', async () => {
    const res = await call(VIEWER, 'POST', `/v1/admin/projects/${P1}/content-quality/dismiss`, { ids: ['x'] }, onApp)
    expect(res.status).toBe(404)
    expect(db.tables.content_quality_issues).toEqual([])
  })

  it('an inline viewer check: cannot add a persona', async () => {
    const res = await call(VIEWER, 'POST', `/v1/admin/projects/${P1}/personas`, { name: 'Power user' }, onApp)
    expect(res.status).toBe(403)
    expect(db.tables.project_personas).toEqual([])
  })

  it('in a changing request, the viewer reaches no app (single checks and the list)', async () => {
    const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
    await runForRequestMethod('POST', async () => {
      expect(await shared.callerCanAccessProject(ctx({ method: 'POST' }) as never, db as never, VIEWER, P1)).toEqual({ allowed: false, role: null })
      expect(await access.accessibleProjectIds(db as never, VIEWER)).toEqual([])
      // A team member keeps every app.
      expect((await access.accessibleProjectIds(db as never, T_MEMBER)).length).toBe(10)
    })
    // Reads are unchanged.
    expect(await shared.callerCanAccessProject(ctx() as never, db as never, VIEWER, P1)).toEqual({ allowed: true, role: 'viewer' })
  })

  it('and none of the three reaches another app of the team', async () => {
    const other = { 'X-Mushi-Project-Id': P2, 'X-Mushi-Org-Id': T }
    expect((await call(VIEWER, 'GET', '/v1/admin/integrations', undefined, other)).status).toBe(404)
    expect((await call(VIEWER, 'POST', `/v1/admin/projects/${P2}/content-quality/dismiss`, { ids: ['x'] }, other)).status).toBe(404)
    expect((await call(VIEWER, 'POST', `/v1/admin/projects/${P2}/personas`, { name: 'x' }, other)).status).toBe(403)
  })
})

// Security review r5, finding 6: team data reached through access to one app of the team.
describe('a guest reads the app, never the team\'s billing, people, keys or cost checks', () => {
  const TEAM_SECRETS = ['cus_team_secret', 'sub_team_secret', 'billing@acme.example', 'team cursor key secret', 'vault://team-admin-key', T_MEMBER]

  it('billing stats: the app, not the team\'s plan or customer', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/billing/stats', undefined, onApp)
    expect(res.status).toBe(200)
    expect(res.json.data).toMatchObject({ projectId: P1, organizationId: null, subscriptionStatus: null, hasStripeCustomer: false })
    for (const secret of TEAM_SECRETS) expect(JSON.stringify(res.json), secret).not.toContain(secret)
  })

  it('billing: no team subscription, customer or alert settings', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/billing', undefined, onApp)
    expect(res.status).toBe(200)
    for (const secret of TEAM_SECRETS) expect(JSON.stringify(res.json), secret).not.toContain(secret)
  })

  it('invoices are refused', async () => {
    const res = await call(VIEWER, 'GET', `/v1/admin/billing/invoices?project_id=${P1}`, undefined, onApp)
    expect(res.status).toBe(403)
  })

  it('the team\'s vendor cost check is not listed', async () => {
    const res = await call(VIEWER, 'GET', `/v1/admin/costs/reconciliation?project_id=${P1}`, undefined, onApp)
    expect(res.status).toBe(200)
    expect(res.json.data).toEqual({ providers: [], rows: [] })
  })

  it('who fixes: none of the team\'s fix accounts or keys', async () => {
    const res = await call(VIEWER, 'GET', `/v1/admin/who-fixes?projectId=${P1}`, undefined, onApp)
    expect(res.status).toBe(200)
    for (const secret of TEAM_SECRETS) expect(JSON.stringify(res.json), secret).not.toContain(secret)
  })

  it('the app\'s Home lists none of the team\'s members', async () => {
    const res = await call(VIEWER, 'GET', `/v1/admin/projects/${P1}/home`, undefined, onApp)
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.json)).not.toContain(T_MEMBER)
  })

  it('control: a team member does read the team\'s plan and cost check', async () => {
    const stats = await call(T_MEMBER, 'GET', '/v1/admin/billing/stats', undefined, onApp)
    expect(stats.json.data.organizationId).toBe(T)
    const costs = await call(T_MEMBER, 'GET', `/v1/admin/costs/reconciliation?project_id=${P1}`, undefined, onApp)
    expect(costs.json.data.rows).toHaveLength(1)
  })
})

// Security review r5, findings 3 and 5: keys and GET routes the write scope does not cover.
describe('a viewer on every app gets read keys only, and GETs that write or list private names refuse', () => {
  it('mint-org-key: a write scope is refused, a read key is minted', async () => {
    const write = await call(VIEWER, 'POST', '/v1/admin/mcp/mint-org-key', { scopes: ['mcp:read', 'mcp:write'] })
    expect(write.status).toBe(403)
    expect(db.tables.project_api_keys).toEqual([])
    const read = await call(VIEWER, 'POST', '/v1/admin/mcp/mint-org-key', { scopes: ['mcp:read'] })
    expect(read.status).toBe(201)
    expect(db.tables.project_api_keys).toHaveLength(1)
    expect(db.tables.project_api_keys![0]).toMatchObject({ is_org_scoped: true, scopes: ['mcp:read'] })
  })

  it('control: a team member mints a write key', async () => {
    const res = await call(T_MEMBER, 'POST', '/v1/admin/mcp/mint-org-key', { scopes: ['mcp:read', 'mcp:write'] })
    expect(res.status).toBe(201)
    expect((db.tables.project_api_keys![0] as { scopes: string[] }).scopes).toContain('mcp:write')
  })

  it('MCP test-connection (a GET that writes a probe key) refuses a viewer and writes nothing', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/mcp/test-connection', undefined, onApp)
    expect(res.status).toBe(403)
    expect(db.tables.project_api_keys).toEqual([])
  })

  it('Slack channel names are not listed to a viewer', async () => {
    const res = await call(VIEWER, 'GET', '/v1/admin/integrations/slack/channels', undefined, onApp)
    expect(res.status).toBe(403)
  })
})

// Security review r5 round 3.
describe('round 3: account keys, task writes, GETs that write, own rows', () => {
  const SECRETS = ['team cursor key secret', 'team-secret-repo', 'cus_team_secret', 'billing@acme.example']

  it('H1: a guest\'s account key reads the app, never the team\'s keys, repos or billing', async () => {
    asAccountKey = true
    for (const path of ['/v1/admin/byok/keys', '/v1/admin/byok/spend-down', '/v1/admin/billing', '/v1/admin/billing/stats', `/v1/admin/who-fixes?projectId=${P1}`]) {
      const res = await call(VIEWER, 'GET', path, undefined, { 'X-Mushi-Project-Id': P1 })
      expect(res.status, path).toBeLessThan(500)
      for (const secret of SECRETS) expect(JSON.stringify(res.json), `${path} carries ${secret}`).not.toContain(secret)
    }
  })

  it('H1: a guest\'s account key resolves the app with no team and changes nothing', async () => {
    asAccountKey = true
    const c = ctx({ headers: { 'X-Mushi-Project-Id': P1 } })
    c.vars.authMethod = 'apiKey'
    c.vars.isOrgScopedKey = true
    const out = await resolve(c)
    expect(out.project).toMatchObject({ id: P1, organization_id: null })
    expect(c.vars.organizationId).toBeUndefined()
    // A member row on an app of another team, through a key: still no change.
    ;(db.tables.project_members as Array<{ role: string }>)[0]!.role = 'member'
    const w = ctx({ method: 'POST', headers: { 'X-Mushi-Project-Id': P1 } })
    w.vars.authMethod = 'apiKey'
    w.vars.isOrgScopedKey = true
    expect((await resolve(w)).response?.status).toBe(403)
  })

  it('an app owner who is a team viewer is the app\'s owner', async () => {
    ;(db.tables.projects as Array<{ id: string; owner_id: string }>).find((p) => p.id === P1)!.owner_id = T_MEMBER
    ;(db.tables.organization_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === T_MEMBER)!.role = 'viewer'
    const out = await resolve(ctx({ user: T_MEMBER, method: 'POST', headers: { 'X-Mushi-Project-Id': P1, 'X-Mushi-Org-Id': T } }), T_MEMBER)
    expect(out.project).toMatchObject({ id: P1, organization_role: 'owner' })
  })

  it('a failed team read is an error, never "not on the team"', async () => {
    const fail = makeFakeDb({ organization_members: [] }, { failRead: (t) => (t === 'organization_members' ? 'boom' : null) })
    await expect(shared.memberTeams(fail as never, VIEWER)).rejects.toThrow(/organization_members/)
    const appsFail = makeFakeDb({ organization_members: [] }, { failRead: (t) => (t === 'projects' ? 'down' : null) })
    await expect(access.writableApps(appsFail as never, VIEWER, [P1])).rejects.toThrow(/projects/)
  })

  it('W1: a team viewer files no connector action', async () => {
    ;(db.tables.organization_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === T_MEMBER)!.role = 'viewer'
    const res = await call(T_MEMBER, 'POST', `/v1/admin/orgs/${T}/connector-actions`, { connectorId: 'ci-1', action: 'x', payload: {} })
    expect(res.status).toBe(403)
    expect(db.tables.connector_actions ?? []).toEqual([])
  })

  it('W2: a viewer\'s ?force=1 tour and domains read what is built, never build', async () => {
    ;(db.tables.project_settings ??= []).push({ project_id: P1, codebase_index_enabled: true })
    ;(db.tables.project_codebase_tours ??= []).push({ project_id: P1, stops: [{ title: 'built' }], updated_at: '2026-12-01', index_fingerprint: 'old' })
    const before = JSON.stringify(db.tables.project_codebase_tours)
    const tour = await call(VIEWER, 'GET', `/v1/admin/projects/${P1}/codebase/tour?force=1`, undefined, onApp)
    expect(tour.status).toBe(200)
    expect(tour.json.data).toMatchObject({ cached: true, stops: [{ title: 'built' }] })
    expect(JSON.stringify(db.tables.project_codebase_tours)).toBe(before)
    const domains = await call(VIEWER, 'GET', `/v1/admin/projects/${P1}/codebase/domains?force=1`, undefined, onApp)
    expect(domains.status).toBe(200)
    expect(domains.json.data).toMatchObject({ domains: [], cached: false })
    expect(db.tables.project_codebase_domains ?? []).toEqual([])
  })

  it('support: a viewer writes about the app they can read, and about no other', async () => {
    const write = (who: string, project_id?: string) => call(who, 'POST', '/v1/support/contact', { subject: 'A question', body: 'How do I read this page?', category: 'other', project_id }, onApp)
    const sent = await write(VIEWER, P1)
    expect(sent.status).toBe(200)
    expect(db.tables.support_tickets).toMatchObject([{ project_id: P1, user_id: VIEWER, subject: 'A question' }])
    for (const other of [P2, Q1]) expect((await write(VIEWER, other)).status).toBe(403)
    expect((await write(U_OWNER, P1)).status).toBe(403)
    expect(db.tables.support_tickets).toHaveLength(1)
  })

  it('code search: whoever only reads the app searches by name; by meaning is for its members', async () => {
    ;(db.tables.project_codebase_files ??= []).push({ id: 'f1', project_id: P1, file_path: 'src/pay.ts', symbol_name: null, tombstoned_at: null })
    ;(db.tables.project_members ??= []).push({ project_id: P1, user_id: U_OWNER, role: 'admin', invited_by: T_OWNER })
    const search = (who: string, mode?: string) => call(who, 'POST', `/v1/admin/projects/${P1}/codebase/search`, { query: 'pay', mode }, onApp)
    for (const who of [VIEWER, U_OWNER, T_MEMBER]) {
      const byName = await search(who, 'name')
      expect(byName.status).toBe(200)
      expect(byName.json.data.results.map((h: { file_path: string }) => h.file_path)).toEqual(['src/pay.ts'])
    }
    for (const mode of ['semantic', undefined]) {
      expect((await search(VIEWER, mode)).json.error.code).toBe('NAME_SEARCH_ONLY')
      expect((await search(U_OWNER, mode)).json.error.code).toBe('NAME_SEARCH_ONLY')
      expect((await search(T_MEMBER, mode)).json.error?.code).not.toBe('NAME_SEARCH_ONLY')
    }
    db.tables.project_members = (db.tables.project_members ?? []).filter((m) => (m as { user_id: string }).user_id !== U_OWNER)
    expect((await search(U_OWNER, 'name')).json.error).toMatchObject({ code: 'FORBIDDEN', message: 'Not a member of this project' })
  })

  it('a file explanation: whoever only reads the app gets the stored one, with its date', async () => {
    ;(db.tables.project_settings ??= []).push({ project_id: P1, codebase_index_enabled: true })
    const file = (file_path: string, symbol_name: string | null = null) => ({ project_id: P1, file_path, symbol_name, content_hash: 'now', content_preview: 'x', signature: null, tombstoned_at: null })
    ;(db.tables.project_codebase_files ??= []).push(file('pay.ts'), file('pay.ts', 'total'), file('new.ts'))
    const stored = (symbol_name: string | null, content_hash: string) => ({ project_id: P1, file_path: 'pay.ts', symbol_name, summary: `about ${symbol_name}`, model: 'm', content_hash, updated_at: '2026-12-01' })
    ;(db.tables.project_codebase_summaries ??= []).push(stored(null, 'before'), stored('total', 'now'))
    ;(db.tables.project_members ??= []).push({ project_id: P1, user_id: U_OWNER, role: 'admin', invited_by: T_OWNER })
    const before = JSON.stringify(db.tables.project_codebase_summaries)
    const read = async (who: string, query: string) => (await call(who, 'GET', `/v1/admin/projects/${P1}/codebase/summary?${query}`, undefined, onApp)).json.data
    // The viewer of the app, and a guest: an app row without the team.
    for (const who of [VIEWER, U_OWNER]) {
      for (const force of ['', '&force=1']) {
        expect(await read(who, `file_path=pay.ts${force}`)).toMatchObject({ summary: 'about null', cached: true, outdated: true, updated_at: '2026-12-01' })
        expect(await read(who, `file_path=pay.ts&symbol_name=total${force}`)).toMatchObject({ summary: 'about total', cached: true, outdated: false })
        expect(await read(who, `file_path=new.ts${force}`)).toMatchObject({ summary: null, cached: false, updated_at: null })
      }
      const again = await call(who, 'POST', `/v1/admin/projects/${P1}/codebase/summary`, { file_path: 'pay.ts' }, onApp)
      expect(again.status).toBe(403)
      expect(again.json.error.message).toBe('You can read this app, not change it. Ask an owner or member.')
    }
    expect(JSON.stringify(db.tables.project_codebase_summaries)).toBe(before)
    // A member gets the stored one while it fits, and is past it (here: no AI key) when the file changed.
    expect(await read(T_MEMBER, 'file_path=pay.ts&symbol_name=total')).toMatchObject({ summary: 'about total', cached: true })
    expect((await call(T_MEMBER, 'GET', `/v1/admin/projects/${P1}/codebase/summary?file_path=pay.ts`, undefined, onApp)).json.error.code).toBe('NO_LLM_KEY')
    // A key that only reads does not renew an answer that still fits; one that writes does.
    asAccountKey = true
    try {
      expect(await read(T_MEMBER, 'file_path=pay.ts&symbol_name=total&force=1')).toMatchObject({ summary: 'about total', cached: true })
      keyScopes = ['mcp:write']
      expect((await call(T_MEMBER, 'GET', `/v1/admin/projects/${P1}/codebase/summary?file_path=pay.ts&symbol_name=total&force=1`, undefined, onApp)).json.error.code).toBe('NO_LLM_KEY')
    } finally {
      asAccountKey = false
      keyScopes = ['mcp:read']
    }
  })

  it('W2: a viewer opening a report, or a read with seen=0, does not mark it seen for the team; the owner opening it does', async () => {
    const R = 'd0000000-0000-4000-8000-000000000001'
    ;(db.tables.reports ??= []).push({ id: R, project_id: P1, status: 'new', summary: 'x', created_at: '2026-12-10' })
    const settle = () => new Promise((r) => setTimeout(r, 20))
    // The fake database stops this route after the stamp is decided (an rpc it does not model), so
    // only the stamp is checked here.
    await call(VIEWER, 'GET', `/v1/admin/reports/${R}`, undefined, onApp)
    await settle()
    expect((db.tables.reports as Array<{ id: string; admin_seen_at?: string }>).find((r) => r.id === R)!.admin_seen_at).toBeUndefined()
    // Copying the fix prompt from the list reads the report too, and shows nobody the reply.
    await call(T_OWNER, 'GET', `/v1/admin/reports/${R}?seen=0`, undefined, onApp)
    await settle()
    expect((db.tables.reports as Array<{ id: string; admin_seen_at?: string }>).find((r) => r.id === R)!.admin_seen_at).toBeUndefined()
    await call(T_OWNER, 'GET', `/v1/admin/reports/${R}`, undefined, onApp)
    await settle()
    expect((db.tables.reports as Array<{ id: string; admin_seen_at?: string }>).find((r) => r.id === R)!.admin_seen_at).toBeTruthy()
  })

  it('W4: a viewer leaves an app they were given; an owner cannot leave theirs', async () => {
    const left = await call(VIEWER, 'DELETE', `/v1/admin/projects/${P1}/membership`)
    expect(left.status).toBe(200)
    expect((db.tables.project_members as Array<{ user_id: string }>).some((m) => m.user_id === VIEWER)).toBe(false)
    const owner = await call(T_OWNER, 'DELETE', `/v1/admin/projects/${P1}/membership`)
    expect(owner.status).toBe(409)
  })

  it('W4: a viewer still changes their own settings', async () => {
    const res = await call(VIEWER, 'PUT', '/v1/admin/me/lifecycle-emails', { enabled: false })
    expect(res.status).toBe(200)
    expect(db.tables.lifecycle_email_optout).toEqual([expect.objectContaining({ user_id: VIEWER })])
  })
})

// Security review r5 round 4.
describe('round 4: guests write nothing whatever their app role; team billing needs the team', () => {
  const asGuestAdmin = () => {
    ;(db.tables.project_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === VIEWER)!.role = 'admin'
  }
  const BILLING_WRITES: Array<[string, string, Record<string, unknown>]> = [
    ['POST', '/v1/admin/billing/checkout', { project_id: P1, email: 'a@example.com', plan_id: 'pro' }],
    ['POST', '/v1/admin/billing/portal', { project_id: P1 }],
    ['POST', '/v1/admin/billing/change-plan', { project_id: P1, plan_id: 'pro', billing_interval: 'monthly' }],
    ['PUT', '/v1/admin/billing/spend-cap', { project_id: P1, spend_cap_usd: 1 }],
    ['PUT', '/v1/admin/billing/alert-email', { project_id: P1, alert_email: 'x@example.com' }],
  ]

  for (const key of [false, true]) {
    it(`C2: a guest with an admin app row (${key ? 'account key' : 'console'}) changes no team billing`, async () => {
      asGuestAdmin()
      asAccountKey = key
      const before = JSON.stringify(db.tables)
      for (const [method, path, body] of BILLING_WRITES) {
        const res = await call(VIEWER, method, path, body, onApp)
        expect([401, 403, 404], `${method} ${path}: ${res.status}`).toContain(res.status)
      }
      expect(JSON.stringify(db.tables)).toBe(before)
    })
  }

  it('C2: an app owner not on the team changes no team billing', async () => {
    ;(db.tables.projects as Array<{ id: string; owner_id: string }>).find((p) => p.id === P1)!.owner_id = VIEWER
    const before = JSON.stringify(db.tables)
    for (const [method, path, body] of BILLING_WRITES) {
      const res = await call(VIEWER, method, path, body, onApp)
      expect([401, 403, 404], `${method} ${path}: ${res.status}`).toContain(res.status)
    }
    expect(JSON.stringify(db.tables)).toBe(before)
  })

  it('C2: assertTargetProjectAccess gives a guest the app with no team and refuses its writes', async () => {
    asGuestAdmin()
    const read = (await shared.assertTargetProjectAccess(ctx() as never, db as never, VIEWER, P1)) as unknown as { ok: boolean; organizationId: string | null }
    expect(read).toMatchObject({ ok: true, organizationId: null })
    const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
    const write = await runForRequestMethod('POST', () => shared.assertTargetProjectAccess(ctx({ method: 'POST' }) as never, db as never, VIEWER, P1)) as unknown as { ok: boolean }
    expect(write.ok).toBe(false)
  })

  it('a guest admin reaches no app in a changing request (single check and list)', async () => {
    asGuestAdmin()
    const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
    await runForRequestMethod('POST', async () => {
      expect(await shared.callerCanAccessProject(ctx({ method: 'POST' }) as never, db as never, VIEWER, P1)).toEqual({ allowed: false, role: null })
      expect(await access.accessibleProjectIds(db as never, VIEWER)).toEqual([])
    })
    // Reads: allowed, and the role is 'viewer' (migration 20261216190100).
    expect(await shared.callerCanAccessProject(ctx() as never, db as never, VIEWER, P1)).toEqual({ allowed: true, role: 'viewer' })
  })

  it('leaving answers 409 when the team has no owner to take over', async () => {
    const del = db.from.bind(db)
    db.from = ((t: string) => t === 'project_members'
      ? { delete: () => ({ eq: () => ({ eq: () => ({ select: async () => ({ data: null, error: { code: 'P0001', message: 'cannot_remove_last_owner' } }) }) }) }) }
      : del(t)) as never
    const res = await call(VIEWER, 'DELETE', `/v1/admin/projects/${P1}/membership`)
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('NO_HEIR')
  })

  it('a viewer gets a digest someone made, never builds one with the app\'s GitHub token', async () => {
    const missing = await call(VIEWER, 'GET', `/v1/admin/projects/${P1}/codebase/digest`, undefined, onApp)
    expect(missing.status).toBe(404)
    expect(missing.json.error.code).toBe('NOT_BUILT')
    expect(db.tables.repo_digest_cache ?? []).toEqual([])
  })
})

// Security review r5 round 5: the guest rule in the database role and every caller of it.
describe('round 5: an app row off the team is a viewer everywhere the role is read', () => {
  const asGuestAdmin = () => {
    ;(db.tables.project_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === VIEWER)!.role = 'admin'
  }

  it('B2: a guest admin linked in Slack cannot act or approve', async () => {
    asGuestAdmin()
    ;(db.tables.slack_user_links ??= []).push({ slack_team_id: 'T1', slack_user_id: 'U1', user_id: VIEWER })
    const slack = await import('../../supabase/functions/_shared/slack-identity.ts')
    const acting = await slack.slackMemberForProject(db as never, { teamId: 'T1', slackUserId: 'U1' } as never, P1)
    expect(acting).toMatchObject({ ok: false, reason: 'role' })
    const { SLACK_APPROVER_ROLES } = await import('../../supabase/functions/_shared/slack-approval.ts')
    const approving = await slack.slackMemberForProject(db as never, { teamId: 'T1', slackUserId: 'U1' } as never, P1, SLACK_APPROVER_ROLES)
    expect(approving).toMatchObject({ ok: false, reason: 'role' })
  })

  it('B3: the Slack approve relay refuses a guest admin and leaves the approval pending', async () => {
    asGuestAdmin()
    const A = 'f0000000-0000-4000-8000-0000000000a1'
    ;(db.tables.approvals ??= []).push({ id: A, project_id: P1, kind: 'merge', target: 'x', status: 'pending', created_at: '2026-12-10', expires_at: '2099-01-01' })
    const res = await call(VIEWER, 'POST', `/v1/internal/approvals/${A}/approve`, { approverUserId: VIEWER, decidedVia: 'slack' })
    expect([403, 404]).toContain(res.status)
    expect((db.tables.approvals as Array<{ id: string; status: string }>).find((a) => a.id === A)!.status).toBe('pending')
  })

  it('R1: an on-team member with an admin app row keeps SDK config; a guest admin and a team viewer do not', async () => {
    const helpers = await import('../../supabase/functions/api/helpers.ts')
    ;(db.tables.project_members as unknown[]).push({ project_id: P1, user_id: T_MEMBER, role: 'admin' })
    expect(await helpers.canManageProjectSdkConfig(db as never, P1, T_MEMBER)).toBe(true)
    asGuestAdmin()
    expect(await helpers.canManageProjectSdkConfig(db as never, P1, VIEWER)).toBe(false)
    ;(db.tables.organization_members as Array<{ user_id: string; role: string }>).find((m) => m.user_id === T_MEMBER)!.role = 'viewer'
    expect(await helpers.canManageProjectSdkConfig(db as never, P1, T_MEMBER)).toBe(false)
  })
// One after another: loads that overlap can hand a mock a half-loaded original (vitest), seen on a busy machine.
})
