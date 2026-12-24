/**
 * Team → Billing meters. Report 1c802df2: "Fixes · period 4/0" (succeeded of
 * attempted) because local fixes are counted when merged but never when
 * attempted. Fixes are now a plain merged count; no meter ever shows a
 * numerator above its denominator.
 */

import { describe, expect, it } from 'vitest'
import { billingMeters, fixesMeter, resetsIn } from './billingMeters'
import { EMPTY_BILLING_STATS, type BillingStats } from './types'

const NOW = Date.parse('2026-10-27T00:00:00Z')
const PERIOD_END = '2026-11-01T00:00:00Z'

function stats(over: Partial<BillingStats> = {}): BillingStats {
  return { ...EMPTY_BILLING_STATS, planDisplayName: 'Pro', periodEnd: PERIOD_END, ...over }
}

describe('fixesMeter (1c802df2)', () => {
  it('shows merged fixes as a count, never "4/0"', () => {
    const m = fixesMeter({ fixesSucceeded: 4, fixesAttempted: 0 })
    expect(m.value).toBe('4')
    expect(m.value).not.toContain('/')
    expect(m.pct).toBeNull()
    expect(m.detail).toBe('Fix PRs from Mushi Mushi merged this period, from any agent')
  })

  it("names the server agent's runs only when there are some", () => {
    expect(fixesMeter({ fixesSucceeded: 1, fixesAttempted: 3 }).detail).toBe('This period, from any agent · 3 by the server agent')
  })
})

describe('billingMeters', () => {
  it('a diagnoses meter with its bar, seats, fixes and the spend cap', () => {
    const meters = billingMeters(
      stats({ diagnosesUsed: 47, diagnosesLimit: 2000, diagnosesUsagePct: 2, monthlySpendCapUsd: 50, overageRateDiagnoses: 0.03, fixesSucceeded: 4 }),
      { used: 2, limit: 5 },
      NOW,
    )
    expect(meters.map((m) => m.id)).toEqual(['diagnoses', 'seats', 'fixes', 'spend'])
    expect(meters[0]).toMatchObject({ value: '47 / 2,000', pct: 2, tone: 'ok', detail: '2% used · resets in 5 days' })
    expect(meters[1]).toMatchObject({ value: '2 / 5', pct: 40, detail: '3 left' })
    expect(meters[3]).toMatchObject({ label: 'Spend cap', value: '$50 / month' })
  })

  it.each([
    ['complimentary', { isComplimentary: true }],
    ['given to a team with no subscription', { planId: 'pro', billingInterval: null, overageRateDiagnoses: 0.03, monthlySpendCapUsd: 200 }],
  ])('a plan that is %s has no charges tile', (_, over) => {
    const meters = billingMeters(stats({ diagnosesUsed: 24, diagnosesLimit: 3000, ...over }), { used: 3, limit: 5 }, NOW)
    expect(meters.map((m) => m.id)).toEqual(['diagnoses', 'seats', 'fixes'])
    expect(meters.some((m) => /charge/i.test(`${m.label} ${m.detail}`))).toBe(false)
  })

  it('warns near a limit and flags one that is over', () => {
    expect(billingMeters(stats({ diagnosesUsed: 1700, diagnosesLimit: 2000, diagnosesUsagePct: 85 }), null, NOW)[0].tone).toBe('warn')
    expect(billingMeters(stats({ reportsUsed: 1200, reportsLimit: 1000, overQuota: true }), null, NOW)[0]).toMatchObject({ tone: 'danger', pct: 100 })
  })

  it('no meter shows more used than its limit allows on the bar', () => {
    for (const m of billingMeters(stats({ reportsUsed: 5000, reportsLimit: 1000 }), { used: 9, limit: 5 }, NOW)) {
      if (m.pct != null) expect(m.pct).toBeLessThanOrEqual(100)
    }
  })

  it('a paid monthly plan without a cap says to set one', () => {
    const spend = billingMeters(stats({ planId: 'indie', billingInterval: 'monthly', overageRateDiagnoses: 0.03 }), null, NOW).find((m) => m.id === 'spend')!
    expect(spend).toMatchObject({ value: 'Not set' })
  })

  // Billing screen review 2026-12-18: Free was told "Set one so extra usage can never surprise you",
  // but Free cannot set a cap and is never charged for extra use.
  it('Free is told it is never charged extra, not to set a cap', () => {
    const spend = billingMeters(stats({ planId: 'free_cloud', overageRateDiagnoses: null }), null, NOW).find((m) => m.id === 'spend')!
    expect(spend).toMatchObject({ label: 'Extra charges', value: 'None' })
    expect(spend.detail).not.toMatch(/cap|set one/i)
    const enterprise = billingMeters(stats({ planId: 'enterprise', overageRateDiagnoses: null }), null, NOW).find((m) => m.id === 'spend')!
    expect(enterprise.detail).not.toMatch(/Free/)
  })

  // An annual plan has no overage, and its allowance resets each month, not at the yearly renewal.
  it('annual: the allowance resets with the month and there is no monthly cap to show', () => {
    const annual = stats({
      planId: 'indie',
      billingInterval: 'annual',
      overageRateDiagnoses: null,
      monthlySpendCapUsd: 50,
      diagnosesUsed: 640,
      diagnosesLimit: 1000,
      diagnosesUsagePct: 64,
      periodEnd: '2027-10-27T00:00:00Z',
      renewsAt: '2027-10-27T00:00:00Z',
      quotaResetsAt: PERIOD_END,
    })
    const meters = billingMeters(annual, null, NOW)
    expect(meters[0].detail).toBe('64% used · resets in 5 days')
    const spend = meters.find((m) => m.id === 'spend')!
    expect(spend).toMatchObject({ label: 'Extra charges', value: 'None' })
    expect(spend.value).not.toMatch(/month/)
  })

  // One person on a plan for one is normal, not a full red meter (review 2026-12-18).
  it('a one-seat plan with its one person reads as normal', () => {
    const seats = billingMeters(stats(), { used: 1, limit: 1 }, NOW).find((m) => m.id === 'seats')!
    expect(seats.tone).toBe('neutral')
    expect(seats.pct).toBeNull()
    expect(seats.detail).toBe('Just you on this plan')
    expect(billingMeters(stats(), { used: 5, limit: 5 }, NOW).find((m) => m.id === 'seats')!.tone).toBe('danger')
  })
})

describe('resetsIn', () => {
  it('handles a missing or past period end', () => {
    expect(resetsIn(null, NOW)).toBeNull()
    expect(resetsIn('2026-10-26T00:00:00Z', NOW)).toBe('resets today')
    expect(resetsIn(PERIOD_END, NOW)).toBe('resets in 5 days')
  })
})
