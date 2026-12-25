import { describe, expect, it } from 'vitest'
import { allowanceEnd, allowanceOfStats, allowanceOfTeam, diagnosisAllowance, isNoChargeStats, isNoChargeTeam, type DiagnosisAllowanceInput } from './diagnosisAllowance'
import { EMPTY_BILLING_STATS, type BillingProject } from '../components/billing/types'
import { consoleDate } from './format'

const RESETS = '2027-01-01T12:00:00Z'
const at = (over: Partial<DiagnosisAllowanceInput>) =>
  diagnosisAllowance({ used: 3310, limit: 3000, rateUsd: 0.03, capUsd: 120, resetsAt: RESETS, ...over })

// One case for each way through the server's gate (quota.ts decideDiagnosisQuota).
describe('new diagnoses at the monthly allowance', () => {
  it('a plan without a limit has nothing to say', () => {
    expect(at({ limit: null })).toBeNull()
  })

  it('below it: how many are left, and near it from 80%', () => {
    expect(at({ used: 100 })).toMatchObject({ state: 'within', tone: 'ok' })
    expect(at({ used: 2400 })).toMatchObject({
      state: 'near',
      tone: 'warn',
      title: 'Approaching the monthly allowance: 80% used',
      text: '600 diagnoses left this period.',
    })
    expect(at({ used: 2999 })).toMatchObject({
      title: 'Approaching the monthly allowance: 99% used',
      text: '1 diagnosis left this period.',
    })
  })

  it('billed: the rate, the amount so far and the cap', () => {
    expect(at({})).toEqual({
      state: 'billed',
      tone: 'warn',
      title: 'Over the monthly allowance',
      text: 'New diagnoses go on at $0.03 each: $9.30 so far. The spend cap is $120.',
    })
  })

  it('billed without a cap says there is none', () => {
    expect(at({ capUsd: null })?.text).toBe('New diagnoses go on at $0.03 each: $9.30 so far. No spend cap is set.')
  })

  it('exactly at the allowance is over it, as at the gate, never "Approaching"', () => {
    expect(at({ used: 3000 })).toMatchObject({ state: 'billed' })
    expect(at({ used: 3000, rateUsd: null })).toMatchObject({ state: 'paused' })
    expect(at({ used: 3000, capUsd: 0 })).toMatchObject({ state: 'cap' })
  })

  it('the extra amount at or over the cap: paused until the day it resets', () => {
    // $120 at $0.03 is 4,000 past the allowance.
    expect(at({ used: 6999 })).toMatchObject({ state: 'billed' })
    expect(at({ used: 7000 })).toEqual({
      state: 'cap',
      tone: 'danger',
      title: 'Spend cap reached',
      text: `New diagnoses are paused until ${consoleDate(RESETS)}. Reports are still captured.`,
    })
    expect(at({ used: 7000, resetsAt: null })?.text).toContain('until the quota resets')
  })

  it('Free and annual cannot bill more: paused, whatever cap the plan row names', () => {
    expect(at({ rateUsd: null })).toEqual({
      state: 'paused',
      tone: 'danger',
      title: 'Diagnosis quota reached',
      text: 'New diagnoses are paused until the quota resets. Reports are still captured.',
    })
  })

  it('a free app on its own AI key goes on (ADR 0063); the key lifts no spend cap', () => {
    expect(at({ rateUsd: null, ownKey: true })).toMatchObject({ state: 'own-key' })
    expect(at({ used: 7000, ownKey: true })).toMatchObject({ state: 'cap' })
  })

  it('a team Mushi Mushi covers: no price, but the gate stops it at the same count', () => {
    const on = at({ noCharge: true })!
    expect(on).toMatchObject({ state: 'no-charge', text: 'New diagnoses go on, at no charge.' })
    const off = at({ noCharge: true, used: 7000 })!
    expect(off).toMatchObject({ state: 'cap', title: 'Monthly limit reached' })
    expect([on.title, on.text, off.title, off.text].join(' ')).not.toMatch(/\$|\bcap\b|Free/)
  })
})

const studio = (over: Partial<BillingProject> = {}) => {
  const app: BillingProject = {
    project_id: 'p1',
    organization_id: 't1',
    project_name: 'acme',
    plan: 'price_1',
    tier: {
      id: 'pro',
      display_name: 'Studio',
      monthly_price_usd: 79,
      included_reports_per_month: null,
      overage_unit_amount_decimal: null,
      included_diagnoses_per_month: 3000,
      overage_unit_amount_decimal_diagnoses: 0.03,
      monthly_spend_cap_usd: 120,
      retention_days: 180,
      feature_flags: {},
    },
    subscription: { status: 'active', overage_subscription_item_id: 'si_1', current_period_end: '2026-12-20T00:00:00Z' },
    customer: null,
    billing_mode: 'stripe',
    period_start: '2026-11-20T00:00:00Z',
    usage: { reports: 0, fixes: 0, tokens: 0 },
    limit_reports: null,
    over_quota: false,
    diagnoses_used: 3310,
    limit_diagnoses: 3000,
    spend_cap_usd: 120,
    ...over,
  }
  return { key: 't1', organizationId: 't1', app, apps: [app] }
}

describe('read from the two answers of the server', () => {
  it.each([
    ['a free team', { subscription: null, tier: { ...studio().app.tier!, id: 'free_cloud', monthly_price_usd: 0, overage_unit_amount_decimal_diagnoses: null } }, ' Use Upgrade team for more.'],
    ['an annual plan', { subscription: { status: 'active', billing_interval: 'annual', overage_subscription_item_id: null, current_period_end: '2027-10-01T00:00:00Z' } }, ' Use Change team plan for more.'],
    ['a complimentary team', { billing_mode: 'complimentary', tier: { ...studio().app.tier!, overage_unit_amount_decimal_diagnoses: null } }, ''],
  ] as Array<[string, Partial<BillingProject>, string]>)('%s is told the button it really has, or none', (_who, over, says) => {
    expect(allowanceOfTeam(studio(over))?.text).toBe(`New diagnoses are paused until the quota resets. Reports are still captured.${says}`)
  })

  it('a monthly plan bills on over its own period; the same plan without the overage item stops', () => {
    expect(allowanceOfTeam(studio())?.state).toBe('billed')
    expect(allowanceEnd(studio())).toBe('2026-12-20T00:00:00Z')
    const annual = studio({ subscription: { status: 'active', billing_interval: 'annual', overage_subscription_item_id: null, current_period_end: '2027-10-01T00:00:00Z' } })
    expect(allowanceOfTeam(annual)?.state).toBe('paused')
    // The month, not the yearly renewal.
    expect(allowanceEnd(annual)).toBe('2026-12-01T00:00:00.000Z')
  })

  it.each([
    ['complimentary', { billing_mode: 'complimentary' as const, subscription: { status: 'active', synthetic: true } }],
    ['given without a subscription', { subscription: null }],
    ['given after one that ended', { subscription: { status: 'canceled', overage_subscription_item_id: 'si_old', current_period_end: '2026-10-01T00:00:00Z' } }],
  ])('a Studio team that is %s pays nothing', (_, over) => {
    expect(isNoChargeTeam(studio(over))).toBe(true)
    expect(allowanceOfTeam(studio(over))?.state).toBe('no-charge')
    expect(allowanceEnd(studio(over))).toBe('2026-12-01T00:00:00.000Z')
  })

  it('who pays, owes or has a contract is never told "no charge"', () => {
    expect(isNoChargeTeam(studio())).toBe(false)
    expect(isNoChargeTeam(studio({ subscription: { status: 'past_due', overage_subscription_item_id: 'si_1' } }))).toBe(false)
    expect(isNoChargeTeam(studio({ subscription: { status: 'unpaid' } }))).toBe(false)
    const tier = studio().app.tier!
    expect(isNoChargeTeam(studio({ subscription: null, tier: { ...tier, id: 'enterprise', monthly_price_usd: 499 } }))).toBe(false)
    expect(isNoChargeTeam(studio({ subscription: null, tier: { ...tier, id: 'free_cloud', monthly_price_usd: 0 } }))).toBe(false)
  })

  it('the numbers of the open team give the same answer', () => {
    const stats = { ...EMPTY_BILLING_STATS, planId: 'pro', billingInterval: 'monthly' as const, diagnosesUsed: 3310, diagnosesLimit: 3000, overageRateDiagnoses: 0.03, monthlySpendCapUsd: 120 }
    expect(allowanceOfStats(stats)).toEqual(allowanceOfTeam(studio()))
    expect(isNoChargeStats({ ...stats, billingInterval: null })).toBe(true)
    expect(isNoChargeStats({ ...stats, billingInterval: null, planId: 'enterprise' })).toBe(false)
    expect(isNoChargeStats(EMPTY_BILLING_STATS)).toBe(false)
  })
})
