/**
 * Stripe money paths (security pass 2026-12-14):
 *   - a signature header with several `v1` values (Stripe sends one per secret
 *     while a signing secret is rolled) verifies when any of them matches;
 *   - createConnectAccount forwards an idempotency key, so a retried onboarding
 *     returns the same Connect account instead of opening a second one;
 *   - the webhook never writes a subscription from the event payload when the
 *     re-fetch fails (500, Stripe retries);
 *   - a failed idempotency rollback pages the operator instead of vanishing.
 * Every id and secret here is made up.
 */
import { createHmac } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDb } from './__stubs__/fake-supabase.ts'

const SECRET = 'whsec_new_made_up'
const OLD_SECRET = 'whsec_old_made_up'
const ORG = '00000000-0000-4000-8000-000000000001'
const PROJECT = '00000000-0000-4000-8000-000000000002'

const state = vi.hoisted(() => ({ db: null as unknown, handler: null as null | ((r: Request) => Promise<Response>) }))
const sentry = vi.hoisted(() => ({ reportMessage: vi.fn() }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  reportMessage: sentry.reportMessage,
  reportError: vi.fn(),
  withSentry: (_n: string, h: (r: Request) => Promise<Response>) => h,
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', () => ({ syncOrganizationPlan: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/operator-notify.ts', () => ({ notifyOperator: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ invalidateQuotaCache: vi.fn(), invalidateDiagnosisCache: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ getPlan: vi.fn(async () => null), getPlanByBaseLookupKey: vi.fn(async () => null) }))

const env: Record<string, string> = { STRIPE_SECRET_KEY: 'sk_test_made_up', STRIPE_WEBHOOK_SECRET: SECRET }
let stripe: typeof import('../../supabase/functions/_shared/stripe.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: (r: Request) => Promise<Response>) => { state.handler = h },
  }
  stripe = await import('../../supabase/functions/_shared/stripe.ts')
  await import('../../supabase/functions/stripe-webhooks/index.ts')
})

const sign = (secret: string, body: string, t: number) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')

describe('verifyStripeSignature', () => {
  const body = '{"id":"evt_1"}'
  const t = 1_800_000_000
  it('accepts a header whose matching v1 is not the last one (secret rotation)', async () => {
    const header = `t=${t},v1=${sign(SECRET, body, t)},v1=${sign(OLD_SECRET, body, t)}`
    expect(await stripe.verifyStripeSignature({ rawBody: body, signatureHeader: header, secret: SECRET, now: t })).toBe(true)
    expect(await stripe.verifyStripeSignature({ rawBody: body, signatureHeader: header, secret: OLD_SECRET, now: t })).toBe(true)
  })
  it('still refuses when no v1 matches, and a stale timestamp', async () => {
    const header = `t=${t},v1=${sign('whsec_other', body, t)},v1=${sign(OLD_SECRET, body, t)}`
    expect(await stripe.verifyStripeSignature({ rawBody: body, signatureHeader: header, secret: SECRET, now: t })).toBe(false)
    const ok = `t=${t},v1=${sign(SECRET, body, t)}`
    expect(await stripe.verifyStripeSignature({ rawBody: body, signatureHeader: ok, secret: SECRET, now: t + 3600 })).toBe(false)
    expect(await stripe.verifyStripeSignature({ rawBody: body, signatureHeader: `t=${t}`, secret: SECRET, now: t })).toBe(false)
  })
})

describe('createConnectAccount', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('sends the idempotency key it is given, and none when not given', async () => {
    const seen: Array<string | null> = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get('Idempotency-Key'))
      return new Response(JSON.stringify({ id: 'acct_1' }), { status: 200 })
    }))
    const cfg = stripe.stripeFromEnv()
    await stripe.createConnectAccount(cfg, { endUserId: 'eu-1', idempotencyKey: 'connect-account:eu-1' })
    await stripe.createConnectAccount(cfg, { endUserId: 'eu-1' })
    expect(seen).toEqual(['connect-account:eu-1', null])
  })
})

describe('createCheckoutSession', () => {
  afterEach(() => vi.unstubAllGlobals())
  const args = { customer: 'cus_team', projectId: 'p', organizationId: ORG, planId: 'builder', lineItems: [{ price: 'price_x', quantity: 1 }] }
  const stub = (expireStatus = 200) => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const u = new URL(url)
      calls.push(`${init.method} ${u.pathname}`)
      if (init.method === 'POST' && u.pathname === '/v1/checkout/sessions') return Response.json({ id: 'cs_new', url: 'https://checkout.test/new', created: 200 })
      if (init.method === 'GET') {
        expect(u.searchParams.get('customer')).toBe('cus_team')
        expect(u.searchParams.get('status')).toBe('open')
        return Response.json({ data: [
          { id: 'cs_new', mode: 'subscription', created: 200 },
          { id: 'cs_other_tab', mode: 'subscription', created: 100 },
          { id: 'cs_one_time', mode: 'payment', created: 100 },
          // A second request (double click) opened this one after ours: it lists ours as older and
          // expires it, so this request must leave it alone or neither checkout stays payable.
          { id: 'cs_newer_click', mode: 'subscription', created: 300 },
          { id: 'cs_a_same_second_lower', mode: 'subscription', created: 200 },
          { id: 'cs_zz_same_second_higher', mode: 'subscription', created: 200 },
        ] })
      }
      return new Response('{}', { status: expireStatus })
    }))
    return calls
  }
  it("expires the team's other open checkout sessions, so only one can be paid", async () => {
    const calls = stub()
    const session = await stripe.createCheckoutSession(stripe.stripeFromEnv(), args)
    expect(session.id).toBe('cs_new')
    expect(calls).toContain('POST /v1/checkout/sessions/cs_other_tab/expire')
    expect(calls).not.toContain('POST /v1/checkout/sessions/cs_new/expire')
    // A one-time payment opened elsewhere is not a plan checkout: it stays payable.
    expect(calls).not.toContain('POST /v1/checkout/sessions/cs_one_time/expire')
    expect(calls).not.toContain('POST /v1/checkout/sessions/cs_newer_click/expire')
    expect(calls).toContain('POST /v1/checkout/sessions/cs_a_same_second_lower/expire')
    expect(calls).not.toContain('POST /v1/checkout/sessions/cs_zz_same_second_higher/expire')
  })
  it('fails (no URL handed out) when the other session cannot be expired', async () => {
    stub(500)
    await expect(stripe.createCheckoutSession(stripe.stripeFromEnv(), args)).rejects.toThrow(/expire/)
  })
})

describe('stripe-webhooks handler', () => {
  const event = {
    id: 'evt_sub_1',
    type: 'customer.subscription.updated',
    created: 1,
    data: {
      object: {
        id: 'sub_1',
        status: 'active',
        metadata: { organization_id: ORG, source: 'mushi-mushi' },
        items: { data: [{ id: 'si_1', price: { id: 'price_1', metadata: { tier: 'pro' } }, current_period_start: 1, current_period_end: 2 }] },
      },
    },
  }
  const post = () => {
    const body = JSON.stringify(event)
    const t = Math.floor(Date.now() / 1000)
    return state.handler!(new Request('https://x.test/stripe-webhooks', {
      method: 'POST', body, headers: { 'stripe-signature': `t=${t},v1=${sign(SECRET, body, t)}` },
    }))
  }

  beforeEach(() => {
    sentry.reportMessage.mockClear()
    // Stripe is down: the subscription re-fetch fails.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"type":"api_error"}}', { status: 503 })))
  })
  afterEach(() => vi.unstubAllGlobals())

  const send = (signature: (body: string, t: number) => string | null, id = 'evt_1') => {
    const body = JSON.stringify({ id, type: 'product.updated', created: 1, data: { object: { id: 'prod_1' } } })
    const t = Math.floor(Date.now() / 1000)
    const v1 = signature(body, t)
    return state.handler!(new Request('https://x.test/stripe-webhooks', { method: 'POST', body, headers: v1 === null ? {} : { 'stripe-signature': `t=${t},v1=${v1}` } }))
  }
  const good = (body: string, t: number) => sign(SECRET, body, t)

  it.each([
    ['no signature', () => null],
    ['a wrong signature', (b: string, t: number) => sign('another-secret', b, t)],
  ])('refuses a delivery with %s before it records the event', async (_case, signature) => {
    const db = new FakeDb({})
    state.db = db
    expect((await send(signature)).status).toBe(400)
    expect(db.table('stripe_processed_events')).toHaveLength(0)
  })

  it('without a signing secret it accepts nothing', async () => {
    const db = new FakeDb({})
    state.db = db
    delete env.STRIPE_WEBHOOK_SECRET
    try {
      for (const signature of [good, (b: string, t: number) => sign('', b, t)]) expect((await send(signature)).status).toBeGreaterThanOrEqual(400)
    } finally {
      env.STRIPE_WEBHOOK_SECRET = SECRET
    }
    expect(db.table('stripe_processed_events')).toHaveLength(0)
  })

  it('the same event twice runs once', async () => {
    const db = new FakeDb({}, { uniques: { stripe_processed_events: ['event_id'] } })
    state.db = db
    expect(await (await send(good)).json()).toEqual({ ok: true, event_id: 'evt_1' })
    const first = JSON.stringify(db.table('stripe_processed_events'))
    const again = await send(good)
    expect(again.status).toBe(200)
    expect(await again.json()).not.toEqual({ ok: true, event_id: 'evt_1' })
    expect(JSON.stringify(db.table('stripe_processed_events'))).toBe(first)
  })

  it('does not write the subscription from the event payload when the re-fetch fails', async () => {
    const db = new FakeDb({ projects: [{ id: PROJECT, organization_id: ORG, created_at: '2026-01-01' }] })
    state.db = db
    const res = await post()
    expect(res.status).toBe(500)
    expect(db.table('billing_subscriptions')).toHaveLength(0)
    // Rolled back, so Stripe's retry re-enters the handler.
    expect(db.table('stripe_processed_events')).toHaveLength(0)
    expect(sentry.reportMessage).not.toHaveBeenCalledWith('stripe.webhook.idempotency_rollback_failed', expect.anything(), expect.anything())
  })

  it('pages the operator when the idempotency rollback fails', async () => {
    state.db = new FakeDb(
      { projects: [{ id: PROJECT, organization_id: ORG, created_at: '2026-01-01' }] },
      { failWrite: (table, op) => (table === 'stripe_processed_events' && op === 'delete' ? 'connection lost' : null) },
    )
    const res = await post()
    expect(res.status).toBe(500)
    expect(sentry.reportMessage).toHaveBeenCalledWith(
      'stripe.webhook.idempotency_rollback_failed',
      'error',
      expect.objectContaining({ extra: expect.objectContaining({ event_id: 'evt_sub_1' }) }),
    )
  })
})
