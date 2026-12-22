/**
 * Gift-card orders are claimed before they are sent, and keep their
 * idempotency key (security pass 2026-12-14).
 *
 * The worker selected pending orders and POSTed each one with no claim, so
 * two runs at once could both send the same order. Approving a withheld
 * redemption reset the order's external_id to null. Now:
 *   - a run claims an order ('pending' → 'sending' in one conditional UPDATE)
 *     before the POST, and skips it when another run claimed it first;
 *   - an order a crashed run left in 'sending' is claimed again after 15
 *     minutes and re-sent under the same key (`mushi-bounties:<order id>`);
 *   - approve re-opens the order without touching external_id, and the
 *     worker sends a re-opened order even though it has one.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
const h = vi.hoisted(() => ({ served: null as null | ((req: Request) => Promise<Response>), fresh: true }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => logger }
  return { log: logger }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  withSentry: (fn: unknown) => fn,
  reportError: vi.fn(),
  reportMessage: vi.fn(),
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', 'admin-1')
    c.set('authMethod', 'jwt')
    // A fresh authenticator check: releasing a withheld payout needs one (ADR 0146).
    c.set('authSessionId', 's1')
    c.set('authAmr', h.fresh ? [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) - 5 }] : [])
    await next()
  }
  return { requireServiceRoleAuth: () => null, jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/super-admin.ts', () => ({
  requireSuperAdmin: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const LONG_AGO = '2026-01-01T00:00:00.000Z'
const ORDER = {
  id: 'ord-1',
  tester_id: 'tester-1',
  redemption_id: 'red-1',
  status: 'pending',
  amount_usd: 10,
  sku: 'AMAZON',
  external_id: null as string | null,
  raw_payload: null,
  last_synced_at: LONG_AGO,
  mushi_testers: { auth_user_id: 'user-1', display_name: 'T' },
}

function seed(order: Partial<typeof ORDER>) {
  db = makeFakeDb(
    {
      mushi_runtime_config: [
        { key: 'bounty_redemptions', value: 'on' },
        { key: 'tremendous_funding_source_id', value: 'FUND_1' },
      ],
      tremendous_orders: [{ ...ORDER, ...order }],
      tester_redemptions: [{ id: 'red-1', tester_id: 'tester-1', kind: 'gift_card', points_spent: 1000, status: 'pending' }],
      // The app the gift card is charged to, with a monthly budget (ADR 0146).
      tester_credit_ledger: [{ tester_id: 'tester-1', app_id: 'app-1', created_at: LONG_AGO }],
      published_apps: [{ id: 'app-1', project_id: 'p-1' }],
    },
    // Both runs read the pending list before either claims anything.
    { readDelayMs: (table) => (table === 'tremendous_orders' ? 20 : 0), rpc: (fn) => (fn === 'check_marketplace_budget' ? { cap: 100, closed: false, would_exceed: false } : fn === 'claim_person_proof' ? { ok: true, proof_id: 'proof-1' } : fn === 'person_factors' ? [{ id: 'f1' }] : null) },
  )
  ;(db as unknown as { auth: unknown }).auth = {
    admin: { getUserById: async () => ({ data: { user: { email: 'tester@example.com', banned_until: null } }, error: null }) },
  }
}

const fetchMock = vi.fn()
const tremendousAnswer = (id: string | null) =>
  new Response(JSON.stringify({ order: id ? { id, status: 'EXECUTED' } : { status: 'EXECUTED' } }))
const sentKeys = () => fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)).external_id)

beforeEach(async () => {
  h.served = null
  fetchMock.mockReset().mockImplementation(async () => tremendousAnswer('TREM-1'))
  vi.resetModules()
  vi.stubGlobal('Deno', {
    env: { get: (k: string) => ({ TREMENDOUS_API_KEY: 'key', TREMENDOUS_API_URL: 'https://testflight.tremendous.com/api/v2' })[k] },
    serve: (handler: (req: Request) => Promise<Response>) => {
      h.served = handler
    },
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const runWorker = async () => {
  if (!h.served) await import('../../supabase/functions/tremendous-redemption-worker/index.ts')
  return h.served!(new Request('https://edge.local/tremendous-redemption-worker', { method: 'POST' }))
}
const order = () => db.table('tremendous_orders')[0]

describe('tremendous-redemption-worker claims each order before sending it', () => {
  it('two runs at once send the order once', async () => {
    seed({})
    await import('../../supabase/functions/tremendous-redemption-worker/index.ts')
    await Promise.all([runWorker(), runWorker()])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(order()).toMatchObject({ status: 'processing', external_id: 'TREM-1' })
  })

  it('re-sends an order a crashed run left claimed, under the same key', async () => {
    seed({ status: 'sending', last_synced_at: LONG_AGO })
    await runWorker()
    expect(sentKeys()).toEqual(['mushi-bounties:ord-1'])
    expect(order()).toMatchObject({ status: 'processing', external_id: 'TREM-1' })
  })

  it('leaves an order another run claimed a moment ago alone', async () => {
    seed({ status: 'sending', last_synced_at: new Date().toISOString() })
    await runWorker()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(order().status).toBe('sending')
  })

  it('sends a re-opened order that already has a Tremendous id, under its own key, and keeps the id', async () => {
    seed({ external_id: 'TREM-OLD' })
    fetchMock.mockImplementation(async () => tremendousAnswer(null))
    await runWorker()
    expect(sentKeys()).toEqual(['mushi-bounties:ord-1'])
    expect(order()).toMatchObject({ status: 'processing', external_id: 'TREM-OLD' })
  })

  it('a retryable failure releases the claim back to pending', async () => {
    seed({})
    fetchMock.mockImplementation(async () => new Response('down', { status: 503 }))
    await runWorker()
    expect(order()).toMatchObject({ status: 'pending', raw_payload: { attempts: 1 } })
  })
})

describe('approving a withheld gift card', () => {
  it('needs a fresh authenticator check, and moves nothing without one', async () => {
    seed({ status: 'failed', external_id: 'TREM-OLD' })
    db.table('tester_redemptions')[0].status = 'withheld'
    h.fresh = false
    const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
    const app = new Hono()
    registerTesterMarketplaceRoutes(app as never)
    const res = await app.request('/v1/admin/tester-redemptions/red-1/approve', { method: 'POST', headers: { Authorization: 'Bearer t' } })
    h.fresh = true
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED' } })
    expect(db.table('tester_redemptions')[0].status).toBe('withheld')
    expect(order()).toMatchObject({ status: 'failed' })
  })

  it('re-opens the order without clearing its external_id', async () => {
    seed({ status: 'failed', external_id: 'TREM-OLD', raw_payload: { attempts: 10 } as never })
    db.table('tester_redemptions')[0].status = 'withheld'
    const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
    const app = new Hono()
    registerTesterMarketplaceRoutes(app as never)
    const res = await app.request('/v1/admin/tester-redemptions/red-1/approve', { method: 'POST', headers: { Authorization: 'Bearer t' } })
    expect(res.status).toBe(200)
    expect(order()).toMatchObject({ status: 'pending', external_id: 'TREM-OLD', raw_payload: null })
    expect(db.table('tester_redemptions')[0].status).toBe('pending')
  })

  // Completion review 2026-12-14: the release is held to the yearly cap and the identity check
  // (trigger from migration 20261216233500). A refusal says which limit, stays withheld and
  // re-opens no order; before, it read as a 500 "try again" that could never succeed.
  it.each([
    ['gift_card_annual_cap_exceeded', 'annual_cap_exceeded'],
    ['gift_card_kyc_required', 'kyc_required'],
  ])('a database refusal (%s) answers 402 with the limit and re-opens nothing', async (dbMessage, code) => {
    seed({ status: 'failed', external_id: 'TREM-OLD' })
    db.table('tester_redemptions')[0].status = 'withheld'
    ;(db as unknown as { options: { failWrite?: (t: string, op: string) => unknown } }).options.failWrite = (t, op) =>
      t === 'tester_redemptions' && op === 'update' ? { code: '23514', message: dbMessage } : null
    const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
    const app = new Hono()
    registerTesterMarketplaceRoutes(app as never)
    const res = await app.request('/v1/admin/tester-redemptions/red-1/approve', { method: 'POST', headers: { Authorization: 'Bearer t' } })
    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ ok: false, error: { code } })
    expect(order()).toMatchObject({ status: 'failed', external_id: 'TREM-OLD' })
    expect(db.table('tester_redemptions')[0].status).toBe('withheld')
  })
})
