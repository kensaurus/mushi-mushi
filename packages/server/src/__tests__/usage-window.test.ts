/**
 * FILE: packages/server/src/__tests__/usage-window.test.ts
 * PURPOSE: Which days a team's included diagnoses and spend cap are counted over (lead, 2026-12-18).
 *          Stripe's graduated overage price gives the included diagnoses free per subscription
 *          period, which starts on the day the team subscribed; the gate counted calendar months.
 *          A monthly subscriber from the 15th had two windows. Now a paid team with metered
 *          overage is counted over its own Stripe period; Free and annual plans (no metered
 *          overage) keep the calendar month; a paid team whose stored period is missing or stale
 *          falls back to the calendar month, and the caller logs it.
 */
import { describe, expect, it } from 'vitest'
import { usageWindow } from '../../supabase/functions/_shared/billing-rules.ts'

const MONTHLY_FROM_15TH = {
  status: 'active',
  overage_subscription_item_id: 'si_overage',
  current_period_start: '2026-12-15T09:30:00.000Z',
  current_period_end: '2027-01-15T09:30:00.000Z',
}

describe('usageWindow', () => {
  it("a monthly subscriber from the 15th is counted over its Stripe period, across the month's end", () => {
    const w = usageWindow(MONTHLY_FROM_15TH, new Date('2027-01-03T00:00:00Z'))
    expect(w).toEqual({
      start: new Date('2026-12-15T09:30:00.000Z'),
      end: new Date('2027-01-15T09:30:00.000Z'),
      source: 'subscription',
    })
  })

  it('Free counts the calendar month (UTC)', () => {
    expect(usageWindow(null, new Date('2027-01-03T00:00:00Z'))).toEqual({
      start: new Date('2027-01-01T00:00:00Z'),
      end: new Date('2027-02-01T00:00:00Z'),
      source: 'calendar',
    })
  })

  it('an annual plan (no metered overage) keeps the calendar month', () => {
    const annual = { ...MONTHLY_FROM_15TH, overage_subscription_item_id: null, current_period_end: '2027-12-15T09:30:00.000Z' }
    expect(usageWindow(annual, new Date('2027-01-03T00:00:00Z')).source).toBe('calendar')
  })

  it('a paid team with no stored period, or one already over, falls back to the calendar month', () => {
    const missing = { ...MONTHLY_FROM_15TH, current_period_start: null }
    expect(usageWindow(missing, new Date('2027-01-03T00:00:00Z')).source).toBe('calendar_fallback')
    // The webhook for the next period has not landed yet.
    const stale = usageWindow(MONTHLY_FROM_15TH, new Date('2027-01-16T00:00:00Z'))
    expect(stale).toMatchObject({ source: 'calendar_fallback', start: new Date('2027-01-01T00:00:00Z') })
  })

  it('a subscription that is not live counts like Free', () => {
    expect(usageWindow({ ...MONTHLY_FROM_15TH, status: 'canceled' }, new Date('2027-01-03T00:00:00Z')).source).toBe('calendar')
  })
})
