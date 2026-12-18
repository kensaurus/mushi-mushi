/**
 * @vitest-environment jsdom
 */

/**
 * Billing for an admin account opened on a red-toned "Admin account — no
 * charges" banner that repeated "70 / 2,000 diagnoses · 4% used" (also the
 * tile right below and the plan card), spoke of "Stripe charges", and its
 * button "View LLM cost" went to a page named AI spend (2026-10-28).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BillingStatusBanner } from './BillingStatusBanner'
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
  it('tells an admin account plainly that nothing is billed, once', async () => {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(BillingStatusBanner, {
            stats: {
              ...EMPTY_BILLING_STATS,
              projectName: 'mushi-mushi',
              projectCount: 1,
              planDisplayName: 'Pro',
              isComplimentary: true,
              reportsUsed: 70,
              reportsLimit: 2000,
              usagePct: 4,
            },
          }),
        ),
      )
    })
    const text = container.textContent ?? ''
    expect(text).toContain('Admin account — no charges')
    expect(text).toContain('nothing is billed')
    expect(text).not.toMatch(/Stripe|2,000|4%/)
    expect(container.querySelector('a[href="/team?view=spend"]')?.textContent).toBe('See AI spend')
    expect(container.querySelector('[data-button-strength="main"], .bg-brand')).toBeNull()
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

  it('an active plan names its renewal and never Mushi Mushi\'s own AI cost', async () => {
    const text = await show(paid)
    expect(text).toContain('Renews 3 Jan')
    expect(text).not.toMatch(/COGS|0\.0412/)
  })
})

