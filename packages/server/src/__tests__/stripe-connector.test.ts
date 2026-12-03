/**
 * `_shared/connectors/stripe.ts` — the read-only Stripe payer count for the
 * break-even card (ADR 0098).
 *
 * Covers: an app is named by price metadata, else product metadata; a
 * subscription with two items of one app counts once; one-time payers count
 * once per app in 30 days, from session metadata or line items; apps that are
 * not bound are ignored; a list paged past the cap is marked truncated; each
 * bound app's list prices are kept (month, year, one-time; a pack by `kind`
 * metadata; JPY in whole yen), metered and odd-interval prices are not; no
 * customer id, email or payment amount reaches the snapshot; a secret key is refused;
 * only GETs on api.stripe.com are sent. Every id and count is made up.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let mod: typeof import('../../supabase/functions/_shared/connectors/stripe.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: (k: string) => process.env[k] } }
  mod = await import('../../supabase/functions/_shared/connectors/stripe.ts')
})

const NOW = new Date('2026-01-31T00:00:00Z')
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function ctx(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, key: string | null = 'rk_test_read') {
  return { db: makeFakeDb({}) as never, organizationId: 'org-1', projectId: 'p1', instanceId: 'inst-1', readCredential: key, writeCredential: null, config: {}, fetch: fetchImpl, now: () => NOW }
}

const price = (id: string, product: string, app?: string) => ({ id, product, metadata: app ? { app } : {}, unit_amount: 999 })

function vendor(opts: { subsHasMore?: boolean } = {}) {
  const calls: Array<{ url: string; method: string }> = []
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET' })
    const u = new URL(url)
    if (u.pathname === '/v1/products') return json(200, { data: [{ id: 'prod_a', metadata: { app: 'alpha' } }, { id: 'prod_b', metadata: { app: 'beta', kind: 'pack' } }, { id: 'prod_x', metadata: {} }], has_more: false })
    if (u.pathname === '/v1/prices') {
      return json(200, {
        data: [
          { id: 'price_am', product: 'prod_a', type: 'recurring', unit_amount: 349, currency: 'usd', recurring: { interval: 'month', interval_count: 1 }, metadata: {} },
          { id: 'price_ay', product: 'prod_a', type: 'recurring', unit_amount: 2999, currency: 'usd', recurring: { interval: 'year', interval_count: 1 }, metadata: {} },
          // Not a list price Mushi can use: metered, and every 3 months.
          { id: 'price_metered', product: 'prod_a', type: 'recurring', unit_amount: 1, currency: 'usd', recurring: { interval: 'month', usage_type: 'metered' }, metadata: {} },
          { id: 'price_q', product: 'prod_a', type: 'recurring', unit_amount: 1200, currency: 'usd', recurring: { interval: 'month', interval_count: 3 }, metadata: {} },
          // Beta's product says `kind: pack`; JPY has no cents.
          { id: 'price_bp', product: 'prod_b', type: 'one_time', unit_amount: 450, currency: 'jpy', metadata: {} },
          // An app nobody bound.
          { id: 'price_g', product: 'prod_x', type: 'one_time', unit_amount: 700, currency: 'usd', metadata: { app: 'gamma' } },
        ],
        has_more: false,
      })
    }
    if (u.pathname === '/v1/subscriptions') {
      return json(200, {
        data: [
          // Two items of alpha: one subscription.
          { id: 'sub_1', customer: 'cus_secret_1', items: { data: [{ price: price('pr_1', 'prod_a') }, { price: price('pr_2', 'prod_a') }] } },
          // Price metadata wins over the product's.
          { id: 'sub_2', customer: 'cus_secret_2', items: { data: [{ price: price('pr_3', 'prod_x', 'beta') }] } },
          { id: 'sub_3', customer: 'cus_secret_3', items: { data: [{ price: price('pr_4', 'prod_b') }] } },
          // An app nobody bound.
          { id: 'sub_4', customer: 'cus_secret_4', items: { data: [{ price: price('pr_5', 'prod_x', 'gamma') }] } },
        ],
        has_more: opts.subsHasMore === true,
      })
    }
    if (u.pathname === '/v1/checkout/sessions') {
      return json(200, {
        data: [
          { id: 'cs_1', mode: 'payment', payment_status: 'paid', customer: 'cus_secret_5', customer_details: { email: 'payer@example.test' }, metadata: { app: 'alpha' }, amount_total: 500 },
          { id: 'cs_2', mode: 'payment', payment_status: 'paid', customer: 'cus_secret_5', metadata: { app: 'alpha' } },
          { id: 'cs_3', mode: 'payment', payment_status: 'paid', customer: null, customer_details: { email: 'other@example.test' }, metadata: {} },
          { id: 'cs_4', mode: 'subscription', payment_status: 'paid', customer: 'cus_secret_1', metadata: { app: 'alpha' } },
          { id: 'cs_5', mode: 'payment', payment_status: 'unpaid', customer: 'cus_secret_6', metadata: { app: 'alpha' } },
        ],
        has_more: false,
      })
    }
    if (u.pathname === '/v1/checkout/sessions/cs_3/line_items') return json(200, { data: [{ price: price('pr_6', 'prod_b') }], has_more: false })
    return json(404, {})
  })
  return { fn, calls }
}

const BINDINGS = [{ projectId: 'p1', externalId: 'alpha', role: 'billing' }, { projectId: 'p2', externalId: 'beta', role: 'billing' }]

describe('stripe connector', () => {
  it('counts active subscriptions and one-time payers per bound app, and keeps no customer data', async () => {
    const v = vendor()
    const snap = await mod.stripeConnector.snapshot(ctx(v.fn) as never, BINDINGS)
    const facts = snap.facts as unknown as { apps: import('../../supabase/functions/_shared/connectors/stripe.ts').StripeAppFacts[]; truncated: Record<string, boolean> }
    expect(facts.apps).toEqual([
      { app: 'alpha', activeSubscriptions: 1, oneTimePayers30d: 1, prices: [{ id: 'price_am', amount: 3.49, currency: 'USD', interval: 'month', pack: false }, { id: 'price_ay', amount: 29.99, currency: 'USD', interval: 'year', pack: false }] },
      { app: 'beta', activeSubscriptions: 2, oneTimePayers30d: 1, prices: [{ id: 'price_bp', amount: 450, currency: 'JPY', interval: 'once', pack: true }] },
    ])
    expect(facts.truncated).toEqual({ products: false, prices: false, subscriptions: false, sessions: false })
    const text = JSON.stringify(snap)
    // List prices are kept; customers, emails and what anyone paid are not.
    for (const secret of ['cus_secret', 'example.test', ':9.99,', ':999', '"500', 'amount_total', 'gamma', 'price_g', 'price_metered', 'price_q']) expect(text).not.toContain(secret)
    expect(v.calls.every((c) => c.method === 'GET' && c.url.startsWith('https://api.stripe.com/v1/'))).toBe(true)
    const sessions = v.calls.find((c) => c.url.includes('/checkout/sessions?'))!
    expect(new URL(sessions.url).searchParams.get('created[gte]')).toBe(String(NOW.getTime() / 1000 - 30 * 86_400))
  })

  it('marks a list Stripe paged past the cap as truncated, so counts are a floor', async () => {
    const v = vendor({ subsHasMore: true })
    const facts = (await mod.stripeConnector.snapshot(ctx(v.fn) as never, BINDINGS)).facts as { truncated: { subscriptions: boolean } }
    expect(facts.truncated.subscriptions).toBe(true)
  })

  it('refuses a secret key that could move money, and says what to use instead', async () => {
    const v = vendor()
    const probe = await mod.stripeConnector.probe(ctx(v.fn, 'sk_live_should_not_be_used') as never)
    expect(probe).toMatchObject({ ok: false, status: 'error' })
    expect(probe.reason).toMatch(/restricted key/)
    await expect(mod.stripeConnector.snapshot(ctx(v.fn, 'sk_live_should_not_be_used') as never, BINDINGS)).rejects.toThrow(/restricted/)
    expect(v.calls).toHaveLength(0)
  })

  it('a rejected key is credential_rejected; no key is not_connected', async () => {
    expect(await mod.stripeConnector.probe(ctx(async () => json(401, {})) as never)).toMatchObject({ ok: false, failure: 'credential_rejected' })
    expect(await mod.stripeConnector.probe(ctx(async () => json(200, {}), null) as never)).toMatchObject({ ok: false, status: 'not_connected' })
  })
})
