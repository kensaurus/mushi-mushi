/**
 * POST /v1/tester/wallet/redeem takes the points, then records the redemption
 * (security pass 2026-12-14). Two requests with the same idempotency key used
 * to race: the second one's deduct was an idempotent skip (treated as
 * success), its insert hit the unique key, and its error branch refunded the
 * points under a new key, so the tester kept the points and got the gift card.
 * A failed Tremendous order insert was ignored, so the points were spent with
 * no order. And a gift card the database refuses (annual cap or identity
 * check, migration 20261216230000) must give the points back.
 */
import { describe, expect, it } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { commitRedemption } from '../../supabase/functions/_shared/tester-marketplace-helpers.ts'

const TESTER = 'tester-1'
const KEY = `redeem:${TESTER}:gc-amazon-10:evt-1`

/** award_tester_points: one ledger row per idempotency key, balance never below 0. */
function ledgerDb(opts: {
  balance: number
  seededKeys?: string[]
  redemptions?: Array<Record<string, unknown>>
  failWrite?: Parameters<typeof makeFakeDb>[1]['failWrite']
}): { db: FakeDb; ledger: Map<string, number>; balance: () => number } {
  const ledger = new Map<string, number>((opts.seededKeys ?? []).map((k) => [k, 0]))
  let balance = opts.balance
  const db = makeFakeDb(
    { tester_redemptions: opts.redemptions ?? [], tremendous_orders: [] },
    {
      autoId: true,
      uniques: { tester_redemptions: ['idempotency_key'] },
      failWrite: opts.failWrite,
      rpc: (fn, args) => {
        if (fn !== 'award_tester_points') return null
        const key = String(args.p_idempotency_key)
        const delta = Number(args.p_delta_points)
        if (ledger.has(key)) return { idempotent_skip: true, balance_after: balance }
        if (balance + delta < 0) return { error: 'insufficient_balance' }
        ledger.set(key, delta)
        balance += delta
        return { idempotent_skip: false, balance_after: balance }
      },
    },
  )
  return { db, ledger, balance: () => balance }
}

const giftCard = {
  testerId: TESTER,
  kind: 'gift_card' as const,
  pointsSpent: 1000,
  faceValueUsd: 10,
  premiumMultiplier: 1,
  sku: 'AMAZON',
  idempotencyKey: KEY,
}

const refunds = (ledger: Map<string, number>) => [...ledger.keys()].filter((k) => k.startsWith('refund:'))

describe('commitRedemption', () => {
  it('takes the points once and records the redemption and its gift card order', async () => {
    const { db, balance } = ledgerDb({ balance: 1500 })
    const res = await commitRedemption(db as never, giftCard)
    expect(res).toMatchObject({ ok: true, replay: false })
    expect(balance()).toBe(500)
    expect(db.table('tester_redemptions')).toHaveLength(1)
    expect(db.table('tremendous_orders')).toMatchObject([{ status: 'pending', amount_usd: 10, sku: 'AMAZON' }])
  })

  it('a second request whose deduct was already done returns the first redemption and refunds nothing', async () => {
    const first = { id: 'red-1', tester_id: TESTER, kind: 'gift_card', status: 'pending', idempotency_key: KEY }
    const { db, ledger, balance } = ledgerDb({ balance: 500, seededKeys: [`deduct:${KEY}`], redemptions: [first] })
    const res = await commitRedemption(db as never, giftCard)
    expect(res).toEqual({ ok: true, redemption: first, replay: true })
    expect(refunds(ledger)).toEqual([])
    expect(balance()).toBe(500)
    expect(db.table('tester_redemptions')).toHaveLength(1)
    expect(db.table('tremendous_orders')).toHaveLength(0)
  })

  it('a second request that arrives before the first has written its row gets 409, with no refund and no row', async () => {
    const { db, ledger, balance } = ledgerDb({ balance: 500, seededKeys: [`deduct:${KEY}`] })
    const res = await commitRedemption(db as never, giftCard)
    expect(res).toMatchObject({ ok: false, status: 409, code: 'redemption_in_progress' })
    expect(refunds(ledger)).toEqual([])
    expect(balance()).toBe(500)
    expect(db.table('tester_redemptions')).toHaveLength(0)
  })

  it('a gift card order that cannot be written closes the redemption and gives the points back', async () => {
    const { db, ledger, balance } = ledgerDb({
      balance: 1500,
      failWrite: (table, op) => (table === 'tremendous_orders' && op === 'insert' ? 'insert failed' : null),
    })
    const res = await commitRedemption(db as never, giftCard)
    expect(res).toMatchObject({ ok: false, status: 500, code: 'order_failed' })
    expect(refunds(ledger)).toHaveLength(1)
    expect(balance()).toBe(1500)
    expect(db.table('tester_redemptions')).toMatchObject([{ status: 'failed', failure_reason: 'gift_card_order_not_created' }])
  })

  it.each([
    ['gift_card_annual_cap_exceeded', 'annual_cap_exceeded'],
    ['gift_card_kyc_required', 'kyc_required'],
  ])('a gift card the database refuses (%s) answers 402 %s and gives the points back', async (dbMessage, code) => {
    const { db, ledger, balance } = ledgerDb({
      balance: 1500,
      failWrite: (table, op) => (table === 'tester_redemptions' && op === 'insert' ? { code: '23514', message: dbMessage } : null),
    })
    const res = await commitRedemption(db as never, giftCard)
    expect(res).toMatchObject({ ok: false, status: 402, code })
    expect(refunds(ledger)).toHaveLength(1)
    expect(balance()).toBe(1500)
  })
})
