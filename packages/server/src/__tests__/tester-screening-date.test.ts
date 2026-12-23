/**
 * FILE: packages/server/src/__tests__/tester-screening-date.test.ts
 * PURPOSE: Sending in a tax form screens nobody, so the route stores no screening date. Redeeming looks
 *          at the tester's country each time, whatever that date says.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const signedIn = async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => { c.set('userId', 'user-1'); await next() }
  return { jwtAuth: signedIn, apiKeyAuth: signedIn, adminOrApiKey: () => signedIn }
})
vi.mock('../../supabase/functions/_shared/account-ban.ts', () => ({ accountState: async () => ({ state: 'ok', email: null }) }))
vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'TESTER_TIN_PEPPER' ? 'p'.repeat(32) : undefined), toObject: () => ({}) } })

const { registerTesterMarketplaceRoutes } = await import('../../supabase/functions/api/routes/tester-marketplace.ts')
const app = new Hono()
registerTesterMarketplaceRoutes(app as never)
const send = (method: string, path: string, body: unknown) => app.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

const seed = (country: string, kyc: Array<Record<string, unknown>> = []) => {
  db = makeFakeDb({
    mushi_testers: [{ id: 'tester-1', auth_user_id: 'user-1', country_code: country, public_handle: 'h', created_at: '2026-06-01T00:00:00Z' }],
    mushi_runtime_config: [{ key: 'bounty_redemptions', value: 'on' }],
    tester_balances: [{ tester_id: 'tester-1', current_points: 5000 }],
    tester_kyc: kyc, tester_redemptions: [], tremendous_orders: [],
  }, { autoId: true })
}
const SCREENED = '2026-12-01T00:00:00.000Z'
beforeEach(() => seed('US'))

describe('PUT /v1/tester/kyc', () => {
  const form = { jurisdiction: 'US', taxFormKind: 'w9', legalName: 'Test Person', tin: '000-00-0000' }

  it('stores no screening date, and a form sent again removes an earlier one', async () => {
    for (const kyc of [[], [{ tester_id: 'tester-1', sanctions_screened_at: SCREENED, withholding_status: 'cleared' }]]) {
      seed('US', kyc)
      expect((await send('PUT', '/v1/tester/kyc', form)).status).toBe(200)
      expect(db.table('tester_kyc')).toMatchObject([{ withholding_status: 'pending', sanctions_screened_at: null }])
    }
  })
})

describe('POST /v1/tester/wallet/redeem', () => {
  it.each(['pro-1000', 'gc-amazon-10'])('refuses a blocked country for %s although the form is cleared and has a date', async (catalogItemId) => {
    seed('IR', [{ tester_id: 'tester-1', sanctions_screened_at: SCREENED, withholding_status: 'cleared' }])
    const res = await send('POST', '/v1/tester/wallet/redeem', { catalogItemId, clientEventId: 'e1' })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: { code: 'region_not_supported' } })
    expect(db.table('tester_redemptions')).toEqual([])
    expect(db.rpcCalls).toEqual([])
  })
})
