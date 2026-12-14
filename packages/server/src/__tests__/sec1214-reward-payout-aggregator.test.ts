/**
 * reward-payout-aggregator (security pass 2026-12-14):
 *   - a failed budget check pays nothing (it used to read as "within budget");
 *   - a payout withheld only for the monthly budget is retried on a later run;
 *   - an anti-fraud withhold is never picked up.
 * The claim itself (budget + status in one locked transaction) is covered on
 * Postgres by sec1214-reward-payout-budget.runtime.test.ts. Ids are made up.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown, handler: null as null | ((r: Request) => Promise<Response>) }))
const stripe = vi.hoisted(() => ({
  createConnectTransfer: vi.fn(async () => ({ id: 'tr_1' })),
  retrieveConnectAccount: vi.fn(async () => ({ payouts_enabled: true })),
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ requireServiceRoleAuth: () => null }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({
  withSentry: (a: unknown, b?: unknown) => (typeof a === 'function' ? a : b),
  reportError: vi.fn(),
  reportMessage: vi.fn(),
}))
vi.mock('../../supabase/functions/_shared/stripe.ts', () => ({
  stripeFromEnv: () => ({}),
  retrieveConnectAccount: stripe.retrieveConnectAccount,
  createConnectTransfer: stripe.createConnectTransfer,
}))

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: () => undefined },
    serve: (h: (r: Request) => Promise<Response>) => { state.handler = h },
  }
  await import('../../supabase/functions/reward-payout-aggregator/index.ts')
})

const ORG = '00000000-0000-4000-8000-000000000001'
const payout = (id: string, extra: Row = {}): Row => ({
  id,
  end_user_id: 'eu-1',
  organization_id: ORG,
  amount_usd: 10,
  currency: 'usd',
  tier_slug: null,
  idempotency_key: null,
  status: 'pending',
  withheld_reason: null,
  requested_at: '2026-12-01T00:00:00Z',
  reward_payout_accounts: { stripe_connect_account_id: 'acct_1', kyc_status: 'complete' },
  end_users: { anti_fraud_flags: [] },
  ...extra,
})
const run = async () => (await (await state.handler!(new Request('https://x.test/', { method: 'POST' }))).json()) as {
  data: Record<string, number>
}

beforeEach(() => {
  stripe.createConnectTransfer.mockClear()
})

describe('reward-payout-aggregator', () => {
  it('pays nothing when the budget check fails', async () => {
    const db = new FakeDb({ reward_payouts: [payout('po-1')] }, { rpcError: () => ({ code: 'XX000', message: 'statement timeout' }) })
    state.db = db
    const { data } = await run()
    expect(stripe.createConnectTransfer).not.toHaveBeenCalled()
    expect(data.paid).toBe(0)
    expect(db.table('reward_payouts')[0].status).toBe('pending')
  })

  it('retries a payout withheld for the monthly budget once the claim allows it', async () => {
    const db = new FakeDb(
      { reward_payouts: [payout('po-2', { status: 'withheld', withheld_reason: 'monthly_budget_cap_exceeded' })] },
      { rpc: (fn) => (fn === 'claim_reward_payout' ? { claimed: true } : null) },
    )
    state.db = db
    const { data } = await run()
    expect(db.rpcCalls.map((c) => c.fn)).toEqual(['claim_reward_payout'])
    expect(stripe.createConnectTransfer).toHaveBeenCalledTimes(1)
    expect(data.paid).toBe(1)
    expect(db.table('reward_payouts')[0].status).toBe('paid')
  })

  it('leaves an over-budget payout withheld and never pays it', async () => {
    const db = new FakeDb(
      { reward_payouts: [payout('po-3')] },
      { rpc: (fn) => (fn === 'claim_reward_payout' ? { claimed: false, withheld: true, reason: 'monthly_budget_cap_exceeded' } : null) },
    )
    state.db = db
    const { data } = await run()
    expect(stripe.createConnectTransfer).not.toHaveBeenCalled()
    expect(data.withheld).toBe(1)
  })

  it('never picks up an anti-fraud withhold', async () => {
    const db = new FakeDb(
      { reward_payouts: [payout('po-4', { status: 'withheld', withheld_reason: 'anti_fraud_flags: velocity_anomaly' })] },
      { rpc: () => ({ claimed: true }) },
    )
    state.db = db
    const { data } = await run()
    expect(data.processed).toBe(0)
    expect(db.rpcCalls).toHaveLength(0)
    expect(stripe.createConnectTransfer).not.toHaveBeenCalled()
  })
})
