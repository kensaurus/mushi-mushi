/**
 * A paid Stripe event is never answered 200 while the buyer has no plan and nobody knows
 * (2026-12-18). Drives the real stripe-webhooks handler over the fake database:
 *   - each branch that used to end in a silent 200 writes a payment_exceptions row and alerts once;
 *   - a row that cannot be written answers 500, so Stripe retries;
 *   - an event whose first run died is run again, not answered as a duplicate;
 *   - other apps' events on the shared Stripe account change, announce and report nothing;
 *   - unpaid subscriptions are not exceptions;
 *   - no personal data in the row, the alert or Sentry.
 * `applied = 'real'` runs the real syncOrganizationPlan. The migration runs on real Postgres
 * (PGlite). Every id and secret here is made up.
 */
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDb } from './__stubs__/fake-supabase.ts'

const SECRET = 'whsec_made_up'
const ORG = '00000000-0000-4000-8000-000000000001'
const PROJECT = '00000000-0000-4000-8000-000000000002'
const BUYER = 'buyer@example.com'

const state = vi.hoisted(() => ({
  db: null as unknown,
  handler: null as null | ((r: Request) => Promise<Response>),
  applied: 'pro' as string | null,
}))
const sentry = vi.hoisted(() => ({ reportMessage: vi.fn() }))
const notify = vi.hoisted(() => ({ notifyOperator: vi.fn(async (_args: unknown) => 1) }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  reportMessage: sentry.reportMessage,
  reportError: vi.fn(),
  withSentry: (_n: string, h: (r: Request) => Promise<Response>) => h,
}))
vi.mock('../../supabase/functions/_shared/org-billing.ts', async (original) => {
  const real = await original<typeof import('../../supabase/functions/_shared/org-billing.ts')>()
  return {
    ...real,
    syncOrganizationPlan: vi.fn((...args: Parameters<typeof real.syncOrganizationPlan>) =>
      state.applied === 'real' ? real.syncOrganizationPlan(...args) : Promise.resolve(state.applied)),
  }
})
vi.mock('../../supabase/functions/_shared/operator-notify.ts', () => notify)
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/quota.ts', () => ({ invalidateQuotaCache: vi.fn(), invalidateDiagnosisCache: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plans.ts', () => ({ getPlan: vi.fn(async () => null), getPlanByBaseLookupKey: vi.fn(async () => null) }))

const env: Record<string, string> = { STRIPE_SECRET_KEY: 'sk_test_made_up', STRIPE_WEBHOOK_SECRET: SECRET }

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: (r: Request) => Promise<Response>) => { state.handler = h },
  }
  await import('../../supabase/functions/stripe-webhooks/index.ts')
})

const OURS = { kind: 'base', project: 'mushi-mushi', tier: 'pro' }
const subscription = (over: Record<string, unknown> = {}, priceMeta: Record<string, string> = OURS) => ({
  id: 'sub_1',
  status: 'active',
  livemode: true,
  metadata: { organization_id: ORG } as Record<string, string>,
  items: { data: [{ id: 'si_1', price: { id: 'price_1', metadata: priceMeta }, current_period_start: 1, current_period_end: 2 }] },
  ...over,
})

const post = (object: Record<string, unknown>, id = 'evt_1', type = 'customer.subscription.updated') => {
  // The re-fetch returns the same subscription Stripe sent.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(object)))
  const body = JSON.stringify({ id, type, created: 1, data: { object } })
  const t = Math.floor(Date.now() / 1000)
  const v1 = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')
  return state.handler!(new Request('https://x.test/stripe-webhooks', { method: 'POST', body, headers: { 'stripe-signature': `t=${t},v1=${v1}` } }))
}

type Options = ConstructorParameters<typeof FakeDb>[1]
const newDb = (options: Options = {}, seed: Record<string, Array<Record<string, unknown>>> = {}) => {
  const db = new FakeDb(
    { projects: [{ id: PROJECT, organization_id: ORG, created_at: '2026-01-01' }], ...seed },
    { uniques: { stripe_processed_events: ['event_id'], payment_exceptions: ['session_ref', 'reason'] }, ...options },
  )
  state.db = db
  return db
}

beforeEach(() => {
  state.applied = 'pro'
  sentry.reportMessage.mockClear()
  notify.notifyOperator.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('a paid subscription with no plan is recorded and alerted', () => {
  const cases: Array<[string, Record<string, unknown>, string | null, string]> = [
    ['our price, but the subscription names no team', subscription({ metadata: {} }), 'pro', 'missing_owner_metadata'],
    ['a price that maps to no plan', subscription({}, { project: 'mushi-mushi' }), 'free_cloud', 'unknown_plan'],
    ['a complimentary team', subscription(), null, 'team_not_on_stripe_billing'],
    ['a known plan, team still on Free', subscription(), 'free_cloud', 'plan_not_applied'],
  ]

  for (const [name, object, applied, reason] of cases) {
    it(`${name}: ${reason}`, async () => {
      const db = newDb()
      state.applied = applied
      const res = await post({ ...object, customer_email: BUYER })
      expect(res.status).toBe(200)
      expect(db.table('payment_exceptions')).toEqual([
        expect.objectContaining({ app: 'mushi-mushi', provider: 'stripe', provider_event_id: 'evt_1', session_ref: 'sub_1', reason, livemode: true }),
      ])
      expect(notify.notifyOperator).toHaveBeenCalledTimes(1)
      expect(notify.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ category: 'payments', level: 'urgent', kind: 'payment.exception', testMode: false }))
      expect(sentry.reportMessage).toHaveBeenCalledWith('stripe.payment_exception', 'error', { tags: { reason }, extra: { ref: 'sub_1', reason } })
      const said = JSON.stringify([db.table('payment_exceptions'), notify.notifyOperator.mock.calls, sentry.reportMessage.mock.calls])
      expect(said).not.toContain(BUYER)

      // Stripe sends more events for the same subscription: one row, one alert.
      expect((await post(object, 'evt_2')).status).toBe(200)
      expect(db.table('payment_exceptions')).toHaveLength(1)
      expect(notify.notifyOperator).toHaveBeenCalledTimes(1)
    })

    it(`${reason}: a row that cannot be written answers 500, and the retry records it`, async () => {
      let down = true
      const db = newDb({ failWrite: (table, op) => (down && table === 'payment_exceptions' && op === 'insert' ? 'connection lost' : null) })
      state.applied = applied
      expect((await post(object)).status).toBe(500)
      expect(notify.notifyOperator).not.toHaveBeenCalled()
      expect(db.table('stripe_processed_events')).toHaveLength(0)
      down = false
      expect((await post(object)).status).toBe(200)
      expect(db.table('payment_exceptions')).toHaveLength(1)
      expect(notify.notifyOperator).toHaveBeenCalledTimes(1)
    })
  }

  it('keeps the row when the alert fails', async () => {
    const db = newDb()
    state.applied = 'free_cloud'
    notify.notifyOperator.mockRejectedValueOnce(new Error('slack down'))
    expect((await post(subscription())).status).toBe(200)
    expect(db.table('payment_exceptions')).toHaveLength(1)
  })
})

describe('with the real team plan sync', () => {
  const org = (billing_mode: string, plan_id: string) => ({ organizations: [{ id: ORG, billing_mode, plan_id }] })

  it('a Stripe team gets its plan and nothing is recorded', async () => {
    const db = newDb({}, org('stripe', 'free_cloud'))
    state.applied = 'real'
    expect((await post(subscription())).status).toBe(200)
    expect(db.table('organizations')[0].plan_id).toBe('pro')
    expect(db.table('payment_exceptions')).toHaveLength(0)
  })
  it('a complimentary team that pays is recorded, and its plan is left alone', async () => {
    const db = newDb({}, org('complimentary', 'enterprise'))
    state.applied = 'real'
    expect((await post(subscription())).status).toBe(200)
    expect(db.table('organizations')[0].plan_id).toBe('enterprise')
    expect(db.table('payment_exceptions')).toEqual([expect.objectContaining({ reason: 'team_not_on_stripe_billing' })])
  })
  it('a price with no plan leaves a Stripe team on Free, and is recorded', async () => {
    const db = newDb({}, org('stripe', 'free_cloud'))
    state.applied = 'real'
    expect((await post(subscription({}, { project: 'mushi-mushi' }))).status).toBe(200)
    expect(db.table('payment_exceptions')).toEqual([expect.objectContaining({ reason: 'unknown_plan' })])
  })
})

describe('a paid renewal of a subscription we hold no row for', () => {
  const invoice = (over: Record<string, unknown> = {}, source = 'mushi-mushi') => ({
    id: 'in_1', livemode: true, billing_reason: 'subscription_cycle', amount_paid: 2900, currency: 'usd', customer_email: BUYER,
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_9', metadata: { source } } },
    ...over,
  })
  const pay = (object: Record<string, unknown>, id = 'evt_1') => post(object, id, 'invoice.payment_succeeded')

  it('is recorded with what was paid, alerted once, without the buyer', async () => {
    const db = newDb()
    expect((await pay(invoice())).status).toBe(200)
    expect((await pay(invoice({ id: 'in_2' }), 'evt_2')).status).toBe(200)
    expect(db.table('payment_exceptions')).toEqual([
      expect.objectContaining({ session_ref: 'sub_9', reason: 'unknown_subscription', amount_minor: 2900, currency: 'usd' }),
    ])
    expect(notify.notifyOperator).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([db.table('payment_exceptions'), notify.notifyOperator.mock.calls])).not.toContain(BUYER)
  })
  it('answers 500 when it cannot be recorded', async () => {
    newDb({ failWrite: (table) => (table === 'payment_exceptions' ? 'connection lost' : null) })
    expect((await pay(invoice())).status).toBe(500)
  })
  it('is not one for a known subscription, a first invoice, a free one, or another app', async () => {
    const db = newDb({}, { billing_subscriptions: [{ stripe_subscription_id: 'sub_known', status: 'active' }] })
    const known = { parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_known', metadata: { source: 'mushi-mushi' } } } }
    const quiet = [invoice(known), invoice({ billing_reason: 'subscription_create' }), invoice({ amount_paid: 0 }), invoice({}, 'other-app')]
    for (const [i, object] of quiet.entries()) expect((await pay(object, `evt_q${i}`)).status).toBe(200)
    expect(db.table('payment_exceptions')).toHaveLength(0)
  })
})

describe('not exceptions', () => {
  it('a plan that was switched on', async () => {
    const db = newDb()
    expect((await post(subscription())).status).toBe(200)
    expect(db.table('billing_subscriptions')).toHaveLength(1)
    expect(db.table('payment_exceptions')).toHaveLength(0)
  })
  it("another app's subscription on the shared Stripe account", async () => {
    const db = newDb()
    expect((await post(subscription({ metadata: { workspace_id: 'w' } }, { app: 'other' }))).status).toBe(200)
    expect(db.table('payment_exceptions')).toHaveLength(0)
  })
  for (const status of ['incomplete', 'trialing', 'canceled', 'past_due']) {
    it(`a subscription that is ${status}, so nothing was paid for this period`, async () => {
      const db = newDb()
      state.applied = 'free_cloud'
      expect((await post(subscription({ status, metadata: {} }))).status).toBe(200)
      expect((await post(subscription({ status }), 'evt_2')).status).toBe(200)
      expect(db.table('payment_exceptions')).toHaveLength(0)
    })
  }
})

describe("other apps' events on the shared Stripe account", () => {
  // The shape of tsumagoi's one-time passes, the only checkouts this endpoint ever received.
  const yenPass = {
    id: 'cs_1', object: 'checkout.session', mode: 'payment', payment_status: 'paid', livemode: true, currency: 'jpy', amount_total: 7200,
    customer: 'cus_9', customer_details: { email: BUYER }, metadata: { app: 'other-app', kind: 'pass', pass_type: 'day', valid_from: '2026-10-11' },
  }
  const failedInvoice = {
    id: 'in_9', livemode: true, amount_due: 600, currency: 'jpy', attempt_count: 3, customer: 'cus_9', customer_email: BUYER,
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_9', metadata: { workspace_id: 'w' } } },
  }
  const theirs = subscription({ id: 'sub_9', metadata: { workspace_id: 'w' }, cancel_at_period_end: true }, { app: 'other' })
  const events: Array<[string, Record<string, unknown>]> = [
    ['checkout.session.completed', yenPass],
    ['checkout.session.async_payment_failed', yenPass],
    ['customer.subscription.created', theirs],
    ['customer.subscription.updated', theirs],
    ['customer.subscription.deleted', { ...theirs, status: 'canceled' }],
    // Names we use too, with ids that are not a team or app of ours.
    ['customer.subscription.updated', { ...theirs, metadata: { organization_id: 'org_42', project_id: 'p-7' } }],
    ['customer.subscription.updated', { ...theirs, metadata: { organization_id: '00000000-0000-4000-8000-0000000000ff' } }],
    ['invoice.payment_failed', failedInvoice],
    ['invoice.payment_succeeded', { ...failedInvoice, billing_reason: 'subscription_cycle', amount_paid: 600 }],
  ]
  for (const [i, [type, object]] of events.entries()) {
    it(`${type} (${i + 1}): no notice, no exception row, nothing in Sentry`, async () => {
      const db = newDb()
      expect((await post(object, `evt_${i}`, type)).status).toBe(200)
      expect(notify.notifyOperator).not.toHaveBeenCalled()
      expect(sentry.reportMessage).not.toHaveBeenCalled()
      for (const table of ['payment_exceptions', 'billing_subscriptions', 'billing_customers']) expect(db.table(table), table).toHaveLength(0)
    })
  }

  it('answers 500 when it cannot tell whose event it is', async () => {
    newDb({ failRead: (table: string) => (table === 'organizations' ? 'connection lost' : null) } as Options)
    const unsure = { ...yenPass, metadata: { organization_id: ORG } }
    expect((await post(unsure, 'evt_1', 'checkout.session.completed')).status).toBe(500)
    expect(notify.notifyOperator).not.toHaveBeenCalled()
  })
})

describe('our own events are still announced, with the right dashboard', () => {
  const seed = { organizations: [{ id: ORG, billing_mode: 'stripe', plan_id: 'free_cloud' }] }
  const sale = { id: 'cs_2', mode: 'subscription', payment_status: 'paid', currency: 'usd', amount_total: 2900, customer: 'cus_1', metadata: { organization_id: ORG, project_id: PROJECT, plan_id: 'indie' } }
  const failed = (metadata: Record<string, string>) => ({
    id: 'in_3', livemode: true, amount_due: 2900, currency: 'usd', attempt_count: 1, customer: 'cus_1',
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1', metadata } },
  })

  it.each([[true, 'https://dashboard.stripe.com/customers/cus_1'], [false, 'https://dashboard.stripe.com/test/customers/cus_1']])(
    'a sale (livemode %s)', async (livemode, url) => {
      newDb({}, seed)
      expect((await post({ ...sale, livemode }, 'evt_1', 'checkout.session.completed')).status).toBe(200)
      expect(notify.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ title: 'New paid customer', testMode: !livemode, url }))
    })
  it('a failed renewal, known by our marker or by the row we hold', async () => {
    newDb({}, seed)
    await post(failed({ source: 'mushi-mushi' }), 'evt_1', 'invoice.payment_failed')
    expect(notify.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ kind: 'payment.failed', url: 'https://dashboard.stripe.com/invoices/in_3' }))
    newDb({}, { billing_subscriptions: [{ stripe_subscription_id: 'sub_1', status: 'active' }] })
    await post(failed({}), 'evt_2', 'invoice.payment_failed')
    expect(notify.notifyOperator).toHaveBeenCalledTimes(2)
  })
  it('a subscription we sold by hand: a custom price, but a team of ours', async () => {
    const db = newDb({}, seed)
    await post(subscription({ metadata: { organization_id: ORG, plan_id: 'enterprise' } }, {}))
    expect(db.table('billing_subscriptions')).toEqual([expect.objectContaining({ organization_id: ORG, plan_id: 'enterprise' })])
  })
})

describe('an event is a duplicate only once it finished', () => {
  const seen = (over: Record<string, unknown>) => ({ stripe_processed_events: [{ event_id: 'evt_1', event_type: 'x', completed_at: null, ...over }] })
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()

  it('marks the event done, and then answers a repeat as a duplicate', async () => {
    const db = newDb()
    await post(subscription())
    expect(db.table('stripe_processed_events')[0].completed_at).toBeTruthy()
    const again = await post(subscription())
    expect(await again.json()).toMatchObject({ ok: true, deduped: true })
  })

  it('runs an event again when its first run died', async () => {
    const db = newDb({}, seen({ processed_at: minutesAgo(30) }))
    const res = await post(subscription())
    expect(res.status).toBe(200)
    expect(db.table('billing_subscriptions')).toHaveLength(1)
    expect(db.table('stripe_processed_events')[0].completed_at).toBeTruthy()
  })

  it('does not acknowledge an event another run may still be handling', async () => {
    const db = newDb({}, seen({ processed_at: minutesAgo(1) }))
    const res = await post(subscription())
    expect(res.status).toBe(409)
    expect(db.table('billing_subscriptions')).toHaveLength(0)
  })
})

describe('the daily reminder of open rows', () => {
  const MORNING = new Date('2026-12-20T00:13:00Z')
  const row = (over: Record<string, unknown> = {}) => ({
    created_at: '2026-12-19T20:13:00Z', session_ref: 'sub_1', reason: 'unknown_plan', livemode: true, resolved_at: null, ...over,
  })
  const remind = async (rows: Array<Record<string, unknown>>, now = MORNING, options: Options = {}) => {
    const { reportOpenPaymentExceptions } = await import('../../supabase/functions/_shared/payment-exceptions.ts')
    return reportOpenPaymentExceptions(newDb(options, { payment_exceptions: rows }) as never, now)
  }

  it('says how many are open and how long the oldest has waited', async () => {
    expect(await remind([row(), row({ session_ref: 'sub_2', created_at: '2026-12-15T00:00:00Z', reason: 'plan_not_applied' })])).toBe(2)
    expect(notify.notifyOperator).toHaveBeenCalledTimes(1)
    expect(notify.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({
      category: 'payments', level: 'urgent', testMode: false, title: '2 paid subscriptions still have no plan',
      body: expect.stringContaining('waited 5 days'), dedupeKey: 'payment-exceptions:open:2026-12-20',
      fields: [{ label: 'sub_2', value: 'plan_not_applied, 5 days' }, { label: 'sub_1', value: 'unknown_plan, 4 h' }],
    }))
  })

  it('catches a row whose first alert was never sent', async () => {
    const db = newDb()
    state.applied = 'free_cloud'
    // Killed between the row and the alert: the row is there, and the retry stays quiet.
    db.table('payment_exceptions').push(row({ reason: 'plan_not_applied' }))
    expect((await post(subscription())).status).toBe(200)
    expect(notify.notifyOperator).not.toHaveBeenCalled()
    expect(await remind(db.table('payment_exceptions'))).toBe(1)
    expect(notify.notifyOperator).toHaveBeenCalledWith(expect.objectContaining({ title: '1 paid subscription still has no plan' }))
  })

  it('is silent with none open, for test-mode and resolved rows, and at every other hour', async () => {
    expect(await remind([])).toBe(0)
    expect(await remind([row({ livemode: false }), row({ resolved_at: '2026-12-19T21:00:00Z' })])).toBe(0)
    expect(await remind([row()], new Date('2026-12-20T01:13:00Z'))).toBe(0)
    expect(notify.notifyOperator).not.toHaveBeenCalled()
  })

  it('throws when the rows cannot be read, so the job reports it', async () => {
    await expect(remind([row()], MORNING, { failRead: (t: string) => (t === 'payment_exceptions' ? 'connection lost' : null) } as Options)).rejects.toThrow(/read_failed/)
  })
})

describe('migration 20261218330000 on Postgres', () => {
  let pg: PGlite
  const sql = readFileSync(join(__dirname, '../../supabase/migrations/20261218330000_payment_exceptions.sql'), 'utf8')
  const add = (event: string, ref = 'sub_1', reason = 'unknown_plan') =>
    pg.query(`insert into payment_exceptions (app, provider_event_id, session_ref, reason) values ('mushi-mushi', $1, $2, $3)`, [event, ref, reason])

  beforeAll(async () => {
    pg = new PGlite()
    await pg.waitReady
    await pg.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      alter default privileges in schema public grant select on tables to anon, authenticated;
      create table public.stripe_processed_events (event_id text primary key, event_type text not null, processed_at timestamptz not null default now());
      insert into public.stripe_processed_events values ('evt_old', 'x', '2026-10-10');
    `)
    await pg.exec(sql)
  }, 60_000)
  afterAll(() => pg.close())

  it('counts old rows, and rows from code that does not know the column, as finished; null stays null', async () => {
    await pg.exec(`insert into stripe_processed_events (event_id, event_type) values ('evt_old_code', 'x');
      insert into stripe_processed_events (event_id, event_type, completed_at) values ('evt_new_code', 'x', null)`)
    const { rows } = await pg.query('select event_id, completed_at is not null as done from stripe_processed_events order by 1')
    expect(rows).toEqual([
      { event_id: 'evt_new_code', done: false }, { event_id: 'evt_old', done: true }, { event_id: 'evt_old_code', done: true },
    ])
  })

  it('has RLS on and nothing for browsers', async () => {
    const { rows } = await pg.query(`select relrowsecurity as rls,
      has_table_privilege('anon', oid, 'select') as anon, has_table_privilege('authenticated', oid, 'select') as auth,
      has_table_privilege('service_role', oid, 'insert') as service from pg_class where relname = 'payment_exceptions'`)
    expect(rows).toEqual([{ rls: true, anon: false, auth: false, service: true }])
  })

  it('keeps one row per event and one open row per problem, and a new one after it is resolved', async () => {
    await add('evt_a')
    await expect(add('evt_a', 'sub_2')).rejects.toMatchObject({ code: '23505' })
    await expect(add('evt_b')).rejects.toMatchObject({ code: '23505' })
    await add('evt_b', 'sub_1', 'plan_not_applied')
    await pg.exec(`update payment_exceptions set resolved_at = now(), resolved_note = 'switched on' where provider_event_id = 'evt_a'`)
    await add('evt_c')
  })
})
