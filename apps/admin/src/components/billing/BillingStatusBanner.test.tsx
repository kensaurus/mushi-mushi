/**
 * @vitest-environment jsdom
 */

/**
 * What Billing says above its tabs, and that it says nothing when all is well. (A complimentary team had
 * a banner here, 2026-10-28; its plan now reads "Studio · no charge" in the team's panel, once.)
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BillingStatusBanner, billingNotice } from './BillingStatusBanner'
import { EMPTY_BILLING_STATS } from './types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('BillingStatusBanner', () => {
  it('a team that pays nothing has no banner', () => {
    expect(billingNotice({ ...EMPTY_BILLING_STATS, projectCount: 1, planId: 'pro', planDisplayName: 'Studio', isComplimentary: true, reportsUsed: 70 })).toBeNull()
  })
})

// Billing screen review 2026-12-18.
describe('BillingStatusBanner on a paying team', () => {
  const paid = {
    ...EMPTY_BILLING_STATS,
    projectName: 'acme-shop',
    projectCount: 1,
    planId: 'indie',
    planDisplayName: 'Builder',
    hasStripeCustomer: true,
    paymentOk: true,
    diagnosesUsed: 640,
    diagnosesLimit: 1000,
    diagnosesUsagePct: 64,
    llmCostUsdMonth: 0.0412,
    renewsAt: '2027-01-03T00:00:00Z',
    periodEnd: '2027-01-03T00:00:00Z',
  }
  async function show(stats: typeof paid, extra: Record<string, unknown> = {}) {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(BillingStatusBanner, { stats, ...extra })))
    })
    return container.textContent ?? ''
  }

  it('a failed payment says how much, when it was due, when Stripe tries again and what happens next', async () => {
    const text = await show(
      { ...paid, subscriptionStatus: 'past_due', pastDueProjects: 1, paymentOk: false },
      { owedInvoice: { amount_due: 2900, currency: 'usd', created: Date.UTC(2027, 0, 3) / 1000, next_payment_attempt: Date.UTC(2027, 0, 7) / 1000 } },
    )
    expect(text).toContain('Payment of $29.00')
    expect(text).toContain('3 Jan')
    expect(text).toContain('7 Jan')
    expect(text).toMatch(/14 days/)
    expect(text).toMatch(/Free limits/)
    expect(text).not.toMatch(/ingest/i)
  })

  it('a scheduled cancellation names the day the plan ends', async () => {
    const text = await show({ ...paid, cancelAtPeriodEnd: true })
    expect(text).toContain('3 Jan')
    expect(text).not.toMatch(/\bin \d+ days?\b|days ago/)
  })

  const over = { ...paid, billingInterval: 'monthly' as const, overageRateDiagnoses: 0.03, monthlySpendCapUsd: 50, quotaResetsAt: '2027-01-03T12:00:00Z' }
  const button = () => container.querySelector('button')?.textContent

  it('from 100% on it never says "Approaching": the rate, the amount and the cap', async () => {
    const text = await show({ ...over, diagnosesUsed: 1400, approachingDiagnosisQuota: true } as typeof paid, { onUpgrade: () => {}, onRaiseCap: () => {} })
    expect(text).toContain('Over the monthly allowance')
    expect(text).toContain('New diagnoses go on at $0.03 each: $12.00 so far. The spend cap is $50.')
    expect(text).not.toMatch(/Approaching|paused/)
    expect(button()).toBe('Upgrade plan')
  })

  it('at the cap: paused until the day, and the way to the cap', async () => {
    const text = await show({ ...over, diagnosesUsed: 2700 } as typeof paid, { onUpgrade: () => {}, onRaiseCap: () => {} })
    expect(text).toContain('Spend cap reached')
    expect(text).toMatch(/New diagnoses are paused until 3 Jan( 2027)?\. Reports are still captured\./)
    expect(button()).toBe('Change the cap')
  })

  it('an annual plan at its allowance is paused, whatever cap its plan has', async () => {
    const text = await show({ ...over, billingInterval: 'annual', overageRateDiagnoses: null, diagnosesUsed: 1000 } as typeof paid)
    expect(text).toContain('New diagnoses are paused until the quota resets.')
  })

  // The plan, its count and its renewal are in the team's panel (2026-12-24): a green "Builder active"
  // above it said them a second time.
  it('with nothing wrong there is no banner', async () => {
    expect(billingNotice(paid)).toBeNull()
    expect(await show(paid)).toBe('')
  })
})
