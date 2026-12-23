/**
 * FILE: packages/server/src/__tests__/sec1214-payout-onboard-proof.test.ts
 * PURPOSE: POST /v1/sdk/me/payout/onboard runs on the public SDK key, so it
 *          must see proof on THIS request that the caller acts for the user
 *          (api/routes/rewards.ts proveEndUser) before it reads or creates a
 *          Stripe Connect account or returns an onboarding link.
 *
 * Security pass 2026-12-14: the only gate was end_users.jwt_verified_at, a
 * flag any earlier verification set, so anyone with the public key and a
 * user id got that user's onboarding link (or opened an account for them).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

let hostProviders = 0
let tokenUser: string | null = null
let hostJwtSub = 'user-42'
let existingAccount: Record<string, unknown> | null = null
let accountReadError: { message: string } | null = null
let saveError: { message: string } | null = null
let appUrl: string | undefined = 'https://console.example'
let knownUser = true
let claims: string[] = []
let limitError: (scope: string) => { message: string } | null = () => null
const marked: unknown[] = []
const reads: string[] = []
const stripeCalls: Array<{ fn: string; args: unknown }> = []

function fakeDb() {
  let table = ''
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'limit', 'in', 'order', 'update']) chain[m] = () => chain
  chain.maybeSingle = async () => {
    if (table === 'end_users') return { data: knownUser ? { id: 'eu-1', jwt_verified_at: '2026-01-01T00:00:00Z' } : null, error: null }
    if (table === 'reward_payout_accounts') return { data: existingAccount, error: accountReadError }
    return { data: null, error: null }
  }
  chain.upsert = async () => ({ data: null, error: saveError })
  // The pre-fix route read with .single(): same answers, so the red run reaches its gate.
  chain.single = async () => (chain.maybeSingle as () => Promise<unknown>)()
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null, count: table === 'host_auth_providers' ? hostProviders : 1 }).then(resolve)
  return {
    from: (t: string) => {
      table = t
      reads.push(t)
      return chain
    },
    rpc: async (_fn: string, args: { p_scope: string }) => {
      claims.push(args.p_scope)
      return { data: 1, error: limitError(args.p_scope) }
    },
  }
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', 'proj-1')
    await next()
  },
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({
  projectOrgRow: async () => ({ data: { organization_id: 'org-1' }, error: null }),
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({
  resolveOrgPlan: async () => ({ id: 'enterprise' }),
}))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
  checkEndUserToken: async (_db: unknown, _p: string, token: string | undefined) =>
    token && tokenUser ? { externalUserId: tokenUser } : null,
}))
vi.mock('../../supabase/functions/_shared/verify-host-jwt.ts', () => ({
  verifyHostJwt: async (opts: { token: string }) => {
    if (opts.token === 'bad') throw new Error('signature')
    return { sub: hostJwtSub }
  },
  markJwtVerified: async (_db: unknown, id: string) => { marked.push(id) },
}))
vi.mock('../../supabase/functions/_shared/stripe.ts', () => ({
  stripeFromEnv: () => ({ secretKey: 'sk_test' }),
  createConnectAccount: async (_cfg: unknown, args: unknown) => {
    stripeCalls.push({ fn: 'createConnectAccount', args })
    return { id: 'acct_new' }
  },
  createConnectOnboardingLink: async (_cfg: unknown, args: unknown) => {
    stripeCalls.push({ fn: 'createConnectOnboardingLink', args })
    return { url: 'https://connect.stripe.com/setup/x', expires_at: 1_900_000_000 }
  },
  retrieveConnectAccount: async () => ({}),
}))

vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'APP_URL' ? appUrl : undefined), toObject: () => ({}) } })

const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')

function onboard(headers: Record<string, string> = {}) {
  const a = new Hono()
  registerRewardsRoutes(a as never)
  return a.request('/v1/sdk/me/payout/onboard?userId=user-42', { method: 'POST', headers })
}

beforeEach(() => {
  hostProviders = 0
  tokenUser = null
  hostJwtSub = 'user-42'
  existingAccount = null
  accountReadError = null
  saveError = null
  appUrl = 'https://console.example'
  knownUser = true
  claims = []
  limitError = () => null
  marked.length = 0
  reads.length = 0
  stripeCalls.length = 0
})

describe('POST /v1/sdk/me/payout/onboard needs proof on this request', () => {
  it('refuses the public SDK key alone, even when the user was verified before', async () => {
    existingAccount = { stripe_connect_account_id: 'acct_victim', kyc_status: 'in_progress' }
    const res = await onboard()
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'IDENTITY_PROOF_REQUIRED' } })
    expect(stripeCalls).toEqual([])
  })

  it('refuses a signed token for another user', async () => {
    tokenUser = 'someone-else'
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(403)
    expect(stripeCalls).toEqual([])
  })

  it('with a host auth provider, needs a host JWT whose subject is the user', async () => {
    hostProviders = 1
    expect((await onboard()).status).toBe(401)
    expect((await onboard({ 'X-Mushi-Host-Jwt': 'bad' })).status).toBe(403)
    hostJwtSub = 'someone-else'
    expect((await onboard({ 'X-Mushi-Host-Jwt': 'good' })).status).toBe(403)
    expect(stripeCalls).toEqual([])
    hostJwtSub = 'user-42'
    const res = await onboard({ 'X-Mushi-Host-Jwt': 'good' })
    expect(res.status).toBe(200)
    expect(marked).toEqual(['eu-1']) // the payout run pays only a person verified this way
  })

  it.each([0, 1])('without proof, a known and an unknown person get the same answer (host providers: %s)', async (providers) => {
    hostProviders = providers
    const known = await onboard()
    knownUser = false
    const unknown = await onboard()
    expect(unknown.status).toBe(401)
    expect([unknown.status, await unknown.json()]).toEqual([known.status, await known.json()])
    expect(reads).not.toContain('end_users')
  })

  it('with proof, an unknown person is a 404', async () => {
    hostProviders = 1
    knownUser = false
    const res = await onboard({ 'X-Mushi-Host-Jwt': 'good' })
    expect(res.status).toBe(404)
    expect(marked).toEqual([])
  })

  it.each([
    ['the address', 'sdk_payout_ip', 'rate_limit_exceeded', 429, 'RATE_LIMITED'],
    ['the project', 'sdk_payout_project', 'rate_limit_exceeded', 429, 'RATE_LIMITED'],
    ['a budget that cannot be read', 'sdk_payout_ip', 'timeout', 503, 'RATE_LIMIT_UNAVAILABLE'],
  ])('has a call budget: %s', async (_case, scope, message, status, code) => {
    tokenUser = 'user-42'
    limitError = (s) => (s === scope ? { message } : null)
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(status)
    expect(res.headers.get('Retry-After')).toMatch(/^\d+$/)
    expect(await res.json()).toMatchObject({ error: { code } })
    expect(reads).toEqual([])
    expect(stripeCalls).toEqual([])
  })

  it('with proof, opens one account per user (idempotency key) and returns its link', async () => {
    tokenUser = 'user-42'
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, data: { onboarding_url: 'https://connect.stripe.com/setup/x' } })
    expect(stripeCalls[0]).toMatchObject({ fn: 'createConnectAccount', args: { idempotencyKey: 'payout-connect-account:eu-1' } })
    expect(stripeCalls[1]).toMatchObject({ args: { returnUrl: 'https://console.example/rewards/payout/complete', refreshUrl: 'https://console.example/rewards/payout/onboard' } })
  })

  // Completion review 2026-12-14: both are public console pages (apps/admin PayoutSetupReturnPage).
  it('builds the return and expired-link addresses from the console address', async () => {
    const { payoutOnboardingUrls } = await import('../../supabase/functions/api/routes/rewards.ts')
    expect(payoutOnboardingUrls('https://console.example/mushi-mushi/admin//')).toEqual({
      returnUrl: 'https://console.example/mushi-mushi/admin/rewards/payout/complete',
      refreshUrl: 'https://console.example/mushi-mushi/admin/rewards/payout/onboard',
    })
  })

  it('fails closed when APP_URL is not set, before any Stripe call', async () => {
    tokenUser = 'user-42'
    appUrl = undefined
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: { code: 'PAYOUTS_NOT_CONFIGURED' } })
    expect(stripeCalls).toEqual([])
  })

  it('a failed account read never opens a second account', async () => {
    tokenUser = 'user-42'
    accountReadError = { message: 'timeout' }
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(500)
    expect(stripeCalls).toEqual([])
  })

  it('a failed save of a new account is a 500, not a link to an account Mushi Mushi does not know', async () => {
    tokenUser = 'user-42'
    saveError = { message: 'constraint' }
    const res = await onboard({ 'X-Mushi-User-Token': 'signed' })
    expect(res.status).toBe(500)
    expect(stripeCalls.map((c) => c.fn)).toEqual(['createConnectAccount'])
  })
})
