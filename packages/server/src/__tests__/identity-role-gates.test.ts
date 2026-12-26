/**
 * ADR 0093, enforced on the real route modules (Hono, in-memory database):
 *   - Prompt Lab writes, project settings, SSO setup and Telegram connect
 *     need a team owner or admin. A member is refused with ROLE_REQUIRED and
 *     nothing is written; an admin gets through.
 *   - SSO domains route sign-in only once verified: registering a provider
 *     sends Supabase Auth only verified domains, gives each requested domain
 *     a TXT challenge, and refuses a domain another team has verified.
 *   - The team rule "require two-step sign-in" is changed only by an owner
 *     or admin, and only from a two-step session.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-000000000001'
const OTHER_ORG = 'a0000000-0000-4000-8000-000000000002'
const P = 'a0000000-0000-4000-8000-0000000000aa'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const ADMIN = 'c0000000-0000-4000-8000-000000000002'
const MEMBER = 'c0000000-0000-4000-8000-000000000003'
const PROMPT = 'd0000000-0000-4000-8000-000000000001'
const TOKEN = 'f'.repeat(48)

let db: FakeDb
let currentUser = OWNER
let currentAal = 'aal1'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', currentUser)
    c.set('authMethod', 'jwt')
    c.set('authAal', currentAal)
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next(), resolveActiveEntitlement: async () => null }
})
vi.mock('../../supabase/functions/_shared/ee-gate.ts', () => ({
  requireEeLicense: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const goTrue = vi.fn(async () => new Response(JSON.stringify({ id: 'b0000000-0000-4000-8000-000000000001', saml: { entity_id: 'https://idp.test' } }), { status: 201 }))
const checkDomain = vi.fn()
const syncDomains = vi.fn(async () => ({ updated: 1, failed: [] }))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => ({ SUPABASE_URL: 'https://auth.test', SUPABASE_SERVICE_ROLE_KEY: 'svc' } as Record<string, string>)[k] },
  }
  // One after another: loads that overlap can hand a mock a half-loaded original (vitest), seen on a busy machine.
  const [promptLab, sso, telegram, identity] = [
    await import('../../supabase/functions/api/routes/prompt-lab.ts').then((m) => m.registerPromptLabRoutes),
    await import('../../supabase/functions/api/routes/sso-audit.ts').then((m) => m.registerSsoAuditRoutes),
    await import('../../supabase/functions/api/routes/telegram-admin.ts').then((m) => m.registerTelegramAdminRoutes),
    await import('../../supabase/functions/api/routes/identity.ts').then((m) => m.registerIdentityRoutes),
  ]
  app = new Hono()
  for (const register of [promptLab, sso, telegram]) register(app as never)
  identity(app as never, { checkDomain, syncDomains } as never)
})

function seed() {
  db = makeFakeDb(
    {
      organizations: [
        { id: ORG, name: 'Team', require_mfa: false, require_mfa_changed_at: null },
        { id: OTHER_ORG, name: 'Other', require_mfa: false },
      ],
      projects: [{ id: P, name: 'App', owner_id: OWNER, organization_id: ORG, created_at: '2026-01-01T00:00:00Z' }],
      organization_members: [
        { organization_id: ORG, user_id: OWNER, role: 'owner' },
        { organization_id: ORG, user_id: ADMIN, role: 'admin' },
        { organization_id: ORG, user_id: MEMBER, role: 'member' },
      ],
      project_members: [],
      project_settings: [{ project_id: P, stage2_model: 'old-model' }],
      prompt_versions: [{ id: PROMPT, project_id: P, stage: 'stage1', version: 'v1', prompt_template: 'old', is_active: false, is_candidate: true }],
      telegram_bind_codes: [],
      enterprise_sso_configs: [],
      sso_domain_verifications: [],
    },
    { autoId: true, uniques: { sso_domain_verifications: ['organization_id', 'domain'] } },
  )
}

beforeEach(() => {
  currentUser = OWNER
  currentAal = 'aal1'
  seed()
  goTrue.mockClear()
  checkDomain.mockReset()
  syncDomains.mockClear()
  vi.stubGlobal('fetch', goTrue)
})
afterEach(() => vi.unstubAllGlobals())

async function call(as: string, method: string, path: string, body?: unknown) {
  currentUser = as
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Mushi-Project-Id': P, 'X-Mushi-Org-Id': ORG },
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

const t = (name: string) => db.tables[name]!

describe('Prompt Lab writes need an owner or admin', () => {
  it('a member cannot add, edit, activate or delete a prompt', async () => {
    const add = await call(MEMBER, 'POST', '/v1/admin/prompt-lab/prompts', { stage: 'stage1', version: 'v2', promptTemplate: 'new', projectId: P })
    expect(add.status).toBe(403)
    // Prompt Lab uses the project owner/admin gate (projectConfigDenied, ADR 0089), which answers FORBIDDEN.
    expect(add.json.error.code).toBe('FORBIDDEN')
    expect(add.json.error.message).toContain('change prompts')
    expect((await call(MEMBER, 'PATCH', `/v1/admin/prompt-lab/prompts/${PROMPT}`, { promptTemplate: 'hijack', isActive: true })).status).toBe(403)
    expect((await call(MEMBER, 'DELETE', `/v1/admin/prompt-lab/prompts/${PROMPT}`)).status).toBe(403)
    expect(t('prompt_versions')).toHaveLength(1)
    expect(t('prompt_versions')[0]).toMatchObject({ prompt_template: 'old', is_active: false })
  })

  it('an admin can edit a prompt, which saves a new version (ADR 0089: versions never change)', async () => {
    const res = await call(ADMIN, 'PATCH', `/v1/admin/prompt-lab/prompts/${PROMPT}`, { promptTemplate: 'better' })
    expect(res.status).toBe(200)
    expect(res.json.data.newVersion).toBe(true)
    expect(t('prompt_versions')).toHaveLength(2)
    expect(t('prompt_versions')[0]!.prompt_template).toBe('old')
    expect(t('prompt_versions')[1]).toMatchObject({ prompt_template: 'better', parent_version_id: PROMPT, is_active: false, traffic_percentage: 0 })
  })
})

describe('Telegram connect needs an owner or admin', () => {
  it('a member cannot mint a bind code; an admin can', async () => {
    const denied = await call(MEMBER, 'POST', '/v1/admin/telegram/bind-code')
    expect(denied.status).toBe(403)
    expect(denied.json.error.code).toBe('ROLE_REQUIRED')
    expect(t('telegram_bind_codes')).toHaveLength(0)
    expect((await call(ADMIN, 'POST', '/v1/admin/telegram/bind-code')).status).toBe(200)
    expect(t('telegram_bind_codes')).toHaveLength(1)
  })
})

describe('SSO setup', () => {
  const saml = { providerType: 'saml', providerName: 'Okta', metadataUrl: 'https://idp.test/metadata', domains: ['Acme.com'] }

  it('a failed read of the providers is an error, never "none set up"', async () => {
    const real = db
    const failing: Record<string, unknown> = { then: (ok: (r: unknown) => unknown) => ok({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }) }
    for (const step of ['select', 'eq', 'limit']) failing[step] = () => failing
    db = { ...real, from: (table: string) => (table === 'enterprise_sso_configs' ? failing : real.from(table)) } as never
    for (const path of ['/v1/admin/sso', '/v1/admin/sso/stats']) {
      const res = await call(OWNER, 'GET', path)
      expect(res.status, path).toBeGreaterThanOrEqual(500)
    }
  })

  it('a member cannot register or remove a provider', async () => {
    const res = await call(MEMBER, 'POST', '/v1/admin/sso', saml)
    expect(res.status).toBe(403)
    expect(res.json.error.code).toBe('ROLE_REQUIRED')
    expect(t('enterprise_sso_configs')).toHaveLength(0)
    expect(goTrue).not.toHaveBeenCalled()
  })

  it('an unverified domain is not sent to Supabase Auth; it gets a TXT challenge instead', async () => {
    const res = await call(ADMIN, 'POST', '/v1/admin/sso', saml)
    expect(res.status).toBe(200)
    const sent = JSON.parse(String((goTrue.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(sent.domains).toEqual([])
    expect(t('enterprise_sso_configs')[0]!.domains).toEqual(['acme.com'])
    expect(t('sso_domain_verifications')).toHaveLength(1)
    expect(t('sso_domain_verifications')[0]).toMatchObject({ organization_id: ORG, domain: 'acme.com', status: 'pending' })
    expect(res.json.data.domains[0]).toMatchObject({ domain: 'acme.com', recordName: '_mushi-verification.acme.com' })
  })

  it('a verified domain is sent to Supabase Auth', async () => {
    t('sso_domain_verifications').push({ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'verified' })
    await call(ADMIN, 'POST', '/v1/admin/sso', saml)
    const sent = JSON.parse(String((goTrue.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(sent.domains).toEqual(['acme.com'])
  })

  it('a domain another team verified is refused before anything is registered', async () => {
    t('sso_domain_verifications').push({ id: 'v1', organization_id: OTHER_ORG, domain: 'acme.com', token: TOKEN, status: 'verified' })
    const res = await call(ADMIN, 'POST', '/v1/admin/sso', saml)
    expect(res.status).toBe(409)
    expect(res.json.error.code).toBe('DOMAIN_CLAIMED')
    expect(goTrue).not.toHaveBeenCalled()
    expect(t('enterprise_sso_configs')).toHaveLength(0)
  })

  it('checking a domain verifies it only when the TXT record matches, then re-syncs Supabase Auth', async () => {
    await call(ADMIN, 'POST', '/v1/admin/sso/domains', { domain: 'acme.com' })
    checkDomain.mockResolvedValueOnce({ outcome: 'not_found', detail: 'No TXT record at _mushi-verification.acme.com yet.' })
    const miss = await call(ADMIN, 'POST', '/v1/admin/sso/domains/verify', { domain: 'acme.com' })
    expect(miss.status).toBe(409)
    expect(miss.json.error.code).toBe('TXT_NOT_FOUND')
    expect(t('sso_domain_verifications')[0]!.status).toBe('pending')
    expect(syncDomains).not.toHaveBeenCalled()

    checkDomain.mockResolvedValueOnce({ outcome: 'verified' })
    const ok = await call(ADMIN, 'POST', '/v1/admin/sso/domains/verify', { domain: 'acme.com' })
    expect(ok.status).toBe(200)
    expect(t('sso_domain_verifications')[0]!.status).toBe('verified')
    expect(checkDomain).toHaveBeenLastCalledWith('acme.com', t('sso_domain_verifications')[0]!.token)
    expect(syncDomains).toHaveBeenCalledWith(db, ORG)
  })

  it('a member sees the domains but not the TXT tokens, and cannot add or verify one', async () => {
    t('sso_domain_verifications').push({ id: 'v1', organization_id: ORG, domain: 'acme.com', token: TOKEN, status: 'pending' })
    const list = await call(MEMBER, 'GET', '/v1/admin/sso/domains')
    expect(list.json.data.canManage).toBe(false)
    expect(list.json.data.domains[0].recordValue).toBeNull()
    expect((await call(MEMBER, 'POST', '/v1/admin/sso/domains', { domain: 'acme.io' })).status).toBe(403)
    expect((await call(MEMBER, 'POST', '/v1/admin/sso/domains/verify', { domain: 'acme.com' })).status).toBe(403)
    expect(checkDomain).not.toHaveBeenCalled()
  })
})

describe('team rule: require two-step sign-in', () => {
  it('a member cannot change it', async () => {
    currentAal = 'aal2'
    const res = await call(MEMBER, 'PATCH', `/v1/org/${ORG}/security`, { requireMfa: true })
    expect(res.status).toBe(403)
    expect(res.json.error.code).toBe('ROLE_REQUIRED')
    expect(t('organizations')[0]!.require_mfa).toBe(false)
  })

  it('an admin on a one-step session is told to set up their own first', async () => {
    currentAal = 'aal1'
    const res = await call(ADMIN, 'PATCH', `/v1/org/${ORG}/security`, { requireMfa: true })
    expect(res.status).toBe(403)
    expect(res.json.error.code).toBe('MFA_SELF_REQUIRED')
    expect(t('organizations')[0]!.require_mfa).toBe(false)
  })

  it('an admin on a two-step session turns it on, and it is recorded who and when', async () => {
    currentAal = 'aal2'
    const res = await call(ADMIN, 'PATCH', `/v1/org/${ORG}/security`, { requireMfa: true })
    expect(res.status).toBe(200)
    expect(t('organizations')[0]).toMatchObject({ require_mfa: true, require_mfa_changed_by: ADMIN })
    const read = await call(MEMBER, 'GET', `/v1/org/${ORG}/security`)
    expect(read.json.data).toMatchObject({ requireMfa: true, canManage: false })
  })
})
