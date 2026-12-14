/**
 * FILE: org-byok-keys-routes.test.ts
 * PURPOSE: An organization's AI keys without an app (lead, 2026-12-05), through
 *          the real handlers on an in-memory database:
 *            - a company organization with no apps lists its shared keys and
 *              its owners' keys for all apps; a non-member gets 404;
 *            - an owner or admin removes a shared key, with an audit row that
 *              names the organization (no app);
 *            - another owner's key for all apps is removed only when Mushi
 *              tests it now and the provider rejects it: audited first, its
 *              owner emailed once; a key that works, or a test that is not
 *              sure, removes nothing;
 *            - removing a key whose secret another organization's row still
 *              holds says where, naming only places the remover can see.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const ORG = '7a7b7991-0000-4000-8000-000000000001' // no apps
const ORG_B = '7a7b7991-0000-4000-8000-000000000002'
const ORG_HIDDEN = '7a7b7991-0000-4000-8000-000000000003'
const ADMIN = 'aaaaaaaa-0000-4000-8000-00000000000a'
const OTHER_OWNER = 'bbbbbbbb-0000-4000-8000-00000000000b'
const MEMBER = 'cccccccc-0000-4000-8000-00000000000c'
const STRANGER = 'dddddddd-0000-4000-8000-00000000000d'
const ORG_KEY = '20000000-0000-4000-8000-000000000001'
const THEIR_UNIVERSAL = '20000000-0000-4000-8000-000000000002'
const ORG_B_KEY = '20000000-0000-4000-8000-000000000003'
const HIDDEN_COPY = '20000000-0000-4000-8000-000000000004'
const SHARED_SECRET = '30000000-0000-4000-8000-000000000001'

const state = vi.hoisted(() => ({
  db: null as unknown,
  userId: '',
  probe: { status: 'error_auth', keyStatus: 'auth_failed', detail: 'Provider rejected the credential' } as Record<string, unknown>,
  probes: 0,
  emails: [] as Array<{ to: string; subject: string }>,
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', state.userId)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/byok-validation.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeByokKey: async () => {
    state.probes++
    return { ...state.probe, latencyMs: 1 }
  },
}))
vi.mock('../../supabase/functions/_shared/email.ts', () => ({
  sendTransactionalEmail: async (m: { to: string; subject: string }) => {
    state.emails.push({ to: m.to, subject: m.subject })
    return { ok: true }
  },
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerOrgByokKeyRoutes } = await import('../../supabase/functions/api/routes/org-byok-keys.ts')
  app = new Hono()
  registerOrgByokKeyRoutes(app as never)
})

const key = (id: string, owner: { organization_id?: string; owner_user_id?: string }, secret = `vault-${id}`) => ({
  id,
  provider_slug: 'anthropic',
  project_id: null,
  organization_id: owner.organization_id ?? null,
  owner_user_id: owner.owner_user_id ?? null,
  vault_secret_id: secret,
  key_hint: '…RwAA',
  label: null,
  priority: 100,
  status: 'active',
  test_status: 'ok',
  last_tested_at: null,
  last_error: null,
  base_url: null,
  created_by: owner.owner_user_id ?? ADMIN,
  created_at: '2026-11-01T00:00:00Z',
})

let db: FakeDb
function seed(opts: { auditFails?: boolean } = {}) {
  db = makeFakeDb(
    {
      organizations: [
        { id: ORG, name: 'mushi-company', slug: 'mushi-company' },
        { id: ORG_B, name: 'kenji', slug: 'kenji' },
        { id: ORG_HIDDEN, name: 'someone-else', slug: 'someone-else' },
      ],
      organization_members: [
        { organization_id: ORG, user_id: ADMIN, role: 'admin' },
        { organization_id: ORG, user_id: OTHER_OWNER, role: 'owner' },
        { organization_id: ORG, user_id: MEMBER, role: 'member' },
        { organization_id: ORG_B, user_id: ADMIN, role: 'owner' },
      ],
      projects: [],
      byok_keys: [
        key(ORG_KEY, { organization_id: ORG }, SHARED_SECRET),
        key(THEIR_UNIVERSAL, { owner_user_id: OTHER_OWNER }),
        key(ORG_B_KEY, { organization_id: ORG_B }, SHARED_SECRET),
        key(HIDDEN_COPY, { organization_id: ORG_HIDDEN }, SHARED_SECRET),
      ],
      // A seeded row makes the next insert collide (23505): the audit log refuses the write.
      byok_audit_log: opts.auditFails ? [{ provider: 'anthropic', action: 'added' }] : [],
    },
    {
      autoId: true,
      ...(opts.auditFails ? { uniques: { byok_audit_log: ['provider'] } } : {}),
      rpc: (fn) =>
        fn === 'vault_get_secret'
          ? 'sk-ant-FAKE-dead-key'
          : fn === 'get_user_emails_by_ids'
            ? [
                { id: OTHER_OWNER, email: 'owner@example.test' },
                { id: ADMIN, email: 'admin@example.test' },
              ]
            : null,
    },
  )
  state.db = db
}

beforeEach(() => {
  state.userId = ADMIN
  state.probe = { status: 'error_auth', keyStatus: 'auth_failed', detail: 'Provider rejected the credential' }
  state.probes = 0
  state.emails = []
  seed()
})

async function call(method: string, path: string) {
  const res = await app.request(path, { method })
  return { status: res.status, body: (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message?: string } } }
}
const keyIds = () => db.table('byok_keys').map((k: Record<string, unknown>) => k.id)
const audits = () => db.table('byok_audit_log') as Array<Record<string, unknown>>

describe('why a key fails, as the key list says it', () => {
  it("sends a fixed plain reason to every role, never the provider's own text", async () => {
    const raw = 'HTTP 401: invalid x-api-key for org acme-private (req_0123), billing contact someone@example.com'
    const cases: Array<[string, string, string | null]> = [
      ['auth_failed', 'error_auth', 'The provider rejected this key.'],
      ['quota_exhausted', 'error_quota', 'The account is rate-limited or out of quota.'],
      ['active', 'error_network', "Mushi Mushi could not reach the provider to test this key."],
      ['active', 'ok', null],
    ]
    for (const [status, test_status, reason] of cases) {
      seed()
      const row = db.table('byok_keys').find((r) => r.id === ORG_KEY)!
      Object.assign(row, { status, test_status, last_error: raw })
      for (const user of [ADMIN, MEMBER]) {
        state.userId = user
        const res = await app.request(`/v1/org/${ORG}/byok/keys`)
        const text = await res.text()
        expect(text).not.toContain('acme-private')
        expect(text).not.toContain('someone@example.com')
        const sent = (JSON.parse(text) as { data: { keys: Array<{ id: string; lastError: string | null }> } }).data.keys.find((k) => k.id === ORG_KEY)!
        expect(sent.lastError, `${test_status} as ${user}`).toBe(reason)
      }
    }
  })
})

describe('GET /v1/org/:id/byok/keys', () => {
  it('a company organization with no apps lists its shared key and its owners’ keys for all apps', async () => {
    const res = await call('GET', `/v1/org/${ORG}/byok/keys`)
    expect(res.status).toBe(200)
    expect(res.body.data?.organization).toMatchObject({ id: ORG, name: 'mushi-company', apps: 0 })
    const keys = res.body.data?.keys as Array<Record<string, unknown>>
    expect(keys.map((k) => [k.id, k.scope, k.removal]).sort()).toEqual([
      [ORG_KEY, 'organization', 'yes'],
      [THEIR_UNIVERSAL, 'universal', 'if_dead'],
    ])
    // Never secret material.
    expect(JSON.stringify(keys)).not.toContain('vault')
  })

  it('a member sees the keys but may remove none; a non-member gets 404', async () => {
    state.userId = MEMBER
    const keys = (await call('GET', `/v1/org/${ORG}/byok/keys`)).body.data?.keys as Array<Record<string, unknown>>
    expect(keys.every((k) => k.removal === 'no')).toBe(true)
    state.userId = STRANGER
    expect((await call('GET', `/v1/org/${ORG}/byok/keys`)).status).toBe(404)
  })
})

describe('DELETE /v1/org/:id/byok/keys/:keyId', () => {
  it('an admin removes the shared key; the audit row names the organization, with no app', async () => {
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${ORG_KEY}`)
    expect(res.status).toBe(200)
    expect(keyIds()).not.toContain(ORG_KEY)
    expect(audits()).toEqual([expect.objectContaining({ organization_id: ORG, project_id: null, action: 'removed', actor_user_id: ADMIN })])
    expect(state.probes).toBe(0)
    expect(state.emails).toEqual([])
  })

  it("another owner's dead key for all apps: tested now, removed, audited first, its owner emailed once", async () => {
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${THEIR_UNIVERSAL}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ removed: true, ownerEmailed: true })
    expect(state.probes).toBe(1)
    expect(keyIds()).not.toContain(THEIR_UNIVERSAL)
    expect(audits()[0]).toMatchObject({ organization_id: ORG, meta: expect.objectContaining({ removedDeadKeyOf: OTHER_OWNER, scope: 'universal' }) })
    expect(state.emails).toEqual([{ to: 'owner@example.test', subject: 'Your Anthropic (Claude) key was removed from mushi-company' }])
  })

  it('a key that still works is never removed, and its status is brought up to date', async () => {
    state.probe = { status: 'ok', keyStatus: 'active', detail: 'Credential validated (HTTP 200)' }
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${THEIR_UNIVERSAL}`)
    expect(res.status).toBe(409)
    expect(res.body.error?.code).toBe('KEY_STILL_WORKS')
    expect(keyIds()).toContain(THEIR_UNIVERSAL)
    expect(audits()).toEqual([])
    expect(state.emails).toEqual([])
  })

  it('a test that is not sure (rate limit, network) removes nothing', async () => {
    for (const probe of [
      { status: 'error_quota', keyStatus: 'quota_exhausted', detail: 'rate-limited' },
      { status: 'error_network', keyStatus: 'pending_validation', detail: 'HTTP 503' },
    ]) {
      state.probe = probe
      const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${THEIR_UNIVERSAL}`)
      expect(res.status).toBe(503)
      expect(res.body.error?.code).toBe('KEY_NOT_CONFIRMED')
    }
    expect(keyIds()).toContain(THEIR_UNIVERSAL)
    expect(audits()).toEqual([])
  })

  it('a member may not remove a shared key or another owner’s key; it is not even tested', async () => {
    state.userId = MEMBER
    for (const id of [ORG_KEY, THEIR_UNIVERSAL]) expect((await call('DELETE', `/v1/org/${ORG}/byok/keys/${id}`)).status).toBe(403)
    expect(state.probes).toBe(0)
    expect(keyIds()).toEqual(expect.arrayContaining([ORG_KEY, THEIR_UNIVERSAL]))
  })

  it("another organization's key is not found here", async () => {
    expect((await call('DELETE', `/v1/org/${ORG}/byok/keys/${ORG_B_KEY}`)).status).toBe(404)
    expect(keyIds()).toContain(ORG_B_KEY)
  })

  it('no audit row, no removal', async () => {
    seed({ auditFails: true })
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${ORG_KEY}`)
    expect(res.status).toBe(503)
    expect(res.body.error?.code).toBe('AUDIT_UNAVAILABLE')
    expect(keyIds()).toContain(ORG_KEY)
  })

  it('a key another organization still holds: names the one the remover belongs to, counts the other', async () => {
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${ORG_KEY}`)
    expect(res.body.data?.alsoSavedIn).toEqual({
      places: [{ scope: 'organization', organizationId: ORG_B, organizationName: 'kenji', organizationSlug: 'kenji', projectName: null }],
      hidden: 1,
    })
    // The copies are untouched: the secret stays for them (vault_delete_secret_if_unused decides).
    expect(keyIds()).toEqual(expect.arrayContaining([ORG_B_KEY, HIDDEN_COPY]))
    expect(db.rpcCalls.filter((r) => r.fn === 'vault_delete_secret_if_unused')).toEqual([{ fn: 'vault_delete_secret_if_unused', args: { secret_id: SHARED_SECRET } }])
  })

  it('the last copy of a key reports no other place', async () => {
    const res = await call('DELETE', `/v1/org/${ORG}/byok/keys/${THEIR_UNIVERSAL}`)
    expect(res.body.data?.alsoSavedIn).toEqual({ places: [], hidden: 0 })
  })
})
