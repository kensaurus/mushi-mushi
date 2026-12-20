/**
 * FILE: packages/server/src/__tests__/payout-guard.test.ts
 * PURPOSE: Tester payouts need a person (ADR 0146, lead 2026-12-17 on audits2's read):
 *            - every review verdict refuses an AI agent's own account; a paying one (accepted,
 *              informative) also needs a fresh authenticator check for that submission, asked last;
 *            - opening redemption is an operator's, with the check and no unverified fallback; closing
 *              is free;
 *            - a gift card needs its app's budget: 0 or an app it cannot tell refuses;
 *            - raising an app's gift-card budget is a loosening the setting guard checks.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import { loosens } from '../../supabase/functions/_shared/setting-marks.ts'

const OPERATOR = '20000000-0000-4000-8000-0000000000a1'
const AGENT = '20000000-0000-4000-8000-0000000000a2'
const P = '10000000-0000-4000-8000-0000000000a1'
const h = vi.hoisted(() => ({ caller: '', amr: [] as Array<{ method: string; timestamp: number }>, factors: [] as unknown[], guard: [] as unknown[], guardProof: null as string | null }))
let db: FakeDb

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  jwtAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', h.caller)
    c.set('authMethod', 'jwt')
    c.set('authSessionId', 's1')
    c.set('authAmr', h.amr)
    await next()
  },
}))
vi.mock('../../supabase/functions/_shared/setting-guard.ts', () => ({
  askSettingGuard: async (_c: unknown, _p: unknown, changes: unknown[]) => {
    h.guard.push(...changes)
    return { proofId: h.guardProof }
  },
  sendSettingMarks: async () => {},
}))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = {
    env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OPERATOR : k === 'MUSHI_AGENT_USER_IDS' ? AGENT : undefined) },
  }
  app = new Hono()
  const { registerRedemptionSwitchRoutes } = await import('../../supabase/functions/api/routes/redemption-switch.ts')
  const { registerPublishedAppsRoutes } = await import('../../supabase/functions/api/routes/published-apps.ts')
  registerRedemptionSwitchRoutes(app as never)
  registerPublishedAppsRoutes(app as never)
})

beforeEach(() => {
  h.caller = OPERATOR
  h.amr = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) - 5 }]
  h.factors = [{ id: 'f1', type: 'totp', created_at: '2026-12-01T00:00:00Z', counts: true }]
  h.guard = []
  h.guardProof = 'proof-1'
  db = makeFakeDb(
    {
      mushi_runtime_config: [],
      setting_marks: [],
      projects: [{ id: P, owner_id: OPERATOR, organization_id: '30000000-0000-4000-8000-0000000000a1' }],
      project_members: [],
      organization_members: [],
      project_settings: [{ project_id: P, marketplace_monthly_budget_usd: 0, marketplace_max_testers: 100 }],
    },
    {
      autoId: true,
      rpc: (fn) => {
        if (fn === 'person_factors') return h.factors
        if (fn === 'claim_person_proof') return { ok: true, proof_id: '30000000-0000-4000-8000-000000000001' }
        if (fn === 'get_org_feature_flags') return { marketplace_publish: true }
        return null
      },
    },
  )
})

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}
const setOpen = (open: unknown) => call('PUT', '/v1/admin/rewards/redemptions', { open })
const switchValue = () => db.table('mushi_runtime_config').find((r) => r.key === 'bounty_redemptions')?.value

describe('the redemption switch', () => {
  it('opens for an operator with a fresh check, and marks it verified', async () => {
    expect((await setOpen(true)).status).toBe(200)
    expect(switchValue()).toBe('on')
    expect(db.table('setting_marks')).toEqual([expect.objectContaining({ key: 'bounty_redemptions', to_value: true, proof_id: '30000000-0000-4000-8000-000000000001', by_agent: false })])
    expect((await call('GET', '/v1/admin/rewards/redemptions')).json.data).toMatchObject({ open: true, mark: { verified: true, byAgent: false } })
  })

  it('refuses an agent account, a non-operator, a stale check and a person with no authenticator', async () => {
    h.caller = AGENT
    expect((await setOpen(true)).json.error.code).toBe('AGENT_ACCOUNT')
    h.caller = '20000000-0000-4000-8000-0000000000a3'
    expect((await setOpen(true)).status).toBe(403)
    h.caller = OPERATOR
    h.amr = []
    expect((await setOpen(true)).json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh' })
    // No authenticator: never "saved, not verified" for money.
    h.factors = []
    expect((await setOpen(true)).json.error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'no_factor' })
    expect(switchValue()).toBeUndefined()
    expect((await setOpen('yes')).status).toBe(400)
  })

  it('spends the mark when the switch does not save, so no hand-written update can ride on it', async () => {
    ;(db as unknown as { options: { failWrite?: (t: string, op: string) => unknown } }).options.failWrite = (t) =>
      t === 'mushi_runtime_config' ? { code: '23514', message: 'refused' } : null
    expect((await setOpen(true)).status).toBe(409)
    expect(db.table('setting_marks')).toEqual([])
    expect(switchValue()).toBeUndefined()
  })

  it('closes with no check at all', async () => {
    db.table('mushi_runtime_config').push({ key: 'bounty_redemptions', value: 'on' })
    h.amr = []
    expect((await setOpen(false)).status).toBe(200)
    expect(switchValue()).toBe('off')
  })
})

describe('the gift-card budget', () => {
  it('raising it goes through the setting guard; it is a loosening, lowering is not', async () => {
    expect((await call('PUT', `/v1/admin/published-apps/${P}/marketplace-settings`, { marketplace_monthly_budget_usd: 200 })).status).toBe(200)
    expect(h.guard).toEqual([{ key: 'gift_card_budget', from: 0, to: 200 }])
    // No authenticator yet: the guard would save it unverified, and money refuses that.
    h.guardProof = null
    const res = await call('PUT', `/v1/admin/published-apps/${P}/marketplace-settings`, { marketplace_monthly_budget_usd: 500 })
    expect([res.status, res.json.error?.reason]).toEqual([403, 'no_factor'])
    expect(db.table('project_settings')[0]!.marketplace_monthly_budget_usd).toBe(200)
    // Lowering never asks.
    expect((await call('PUT', `/v1/admin/published-apps/${P}/marketplace-settings`, { marketplace_monthly_budget_usd: 50 })).status).toBe(200)
    expect(loosens({ key: 'gift_card_budget', from: 0, to: 200 })).toBe(true)
    expect(loosens({ key: 'gift_card_budget', from: 200, to: 50 })).toBe(false)
    expect(loosens({ key: 'bounty_redemptions', from: false, to: true })).toBe(true)
    expect(loosens({ key: 'bounty_redemptions', from: true, to: false })).toBe(false)
  })

  it('a gift card needs a budget: 0, an app it cannot tell, or an unread budget refuses', async () => {
    const { giftCardBudget } = await import('../../supabase/functions/_shared/tester-marketplace-helpers.ts')
    const fake = (cap: number | null, app: boolean) =>
      makeFakeDb(
        { tester_credit_ledger: app ? [{ tester_id: 't1', app_id: 'a1', created_at: '2026-12-01T00:00:00Z' }] : [], published_apps: [{ id: 'a1', project_id: P }], tester_app_subscriptions: [] },
        { rpc: (fn, args) => (fn !== 'check_marketplace_budget' || cap === null ? null : { cap, closed: cap <= 0, would_exceed: cap <= 0 || Number(args.p_requested_amount_usd) > cap }) },
      ) as never
    expect(await giftCardBudget(fake(0, true), 't1', 10)).toMatchObject({ ok: false, code: 'gift_card_no_budget' })
    expect(await giftCardBudget(fake(100, false), 't1', 10)).toMatchObject({ ok: false, code: 'gift_card_no_budget' })
    expect(await giftCardBudget(fake(null, true), 't1', 10)).toMatchObject({ ok: false, code: 'budget_unavailable' })
    expect(await giftCardBudget(fake(100, true), 't1', 101)).toMatchObject({ ok: false, code: 'budget_exceeded' })
    expect(await giftCardBudget(fake(100, true), 't1', 10)).toEqual({ ok: true, projectId: P })
  })
})

describe('a review verdict', () => {
  // The route module imports Deno-only code, so this reads its source (as account-ban.test.ts).
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/tester-marketplace.ts'), 'utf8')
  const review = src.slice(src.indexOf('async function handleReview('), src.indexOf("app.post('/v1/admin/tester-submissions/:id/accept'"))

  it('releasing a withheld payout refuses an agent account first, then asks for the check before anything moves', () => {
    const approve = src.slice(src.indexOf("app.post('/v1/admin/tester-redemptions/:id/approve'"), src.indexOf("app.post('/v1/admin/tester-redemptions/:id/deny'"))
    const agent = approve.indexOf('if (isAgentAccount(')
    const proof = approve.indexOf("claimPersonProof(c, supabase, { purpose: 'redemption_release', items: [redemption.id] })")
    expect(agent).toBeGreaterThan(0)
    expect(agent).toBeLessThan(approve.indexOf('getServiceClient()'))
    expect(proof).toBeGreaterThan(approve.indexOf('withheldNotFound(c)'))
    expect(proof).toBeLessThan(approve.indexOf(".update({ status: 'pending' })"))
  })

  it('refuses an agent account first, for every verdict', () => {
    const agent = review.indexOf('if (isAgentAccount(userId))')
    expect(agent).toBeGreaterThan(0)
    expect(agent).toBeLessThan(review.indexOf('getServiceClient()'))
    for (const v of ['accepted', 'informative', 'duplicate', 'spam']) expect(src).toContain(`handleReview(c, '${v}')`)
  })

  it('asks for the check for this submission when it pays, after every cheaper refusal and before paying', () => {
    const proof = review.indexOf("claimPersonProof(c, supabase, { purpose: 'bounty_award', items: [sub.id] })")
    expect(proof).toBeGreaterThan(review.indexOf('checkDailyBountyCap('))
    expect(proof).toBeGreaterThan(review.indexOf("code: 'own_submission'"))
    expect(proof).toBeLessThan(review.indexOf('awardPointsChecked('))
    expect(review.slice(review.lastIndexOf('if (points > 0)', proof), proof)).toContain('if (points > 0)')
  })
})
