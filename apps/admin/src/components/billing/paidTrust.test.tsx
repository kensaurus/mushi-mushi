/**
 * @vitest-environment jsdom
 */

/**
 * Paid-trust fixes, 2026-12-17 (docs/DESIGN-SYSTEM.md, "Paid screens"):
 * - an annual plan card leads with the amount billed a year; the per-month figure is secondary;
 * - the support promise comes from the plan's own reply target, and Free gets the public promise;
 * - every plan id, Builder included, has a badge glyph.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn() }))
vi.mock('../../lib/env', async (original) => ({ ...(await original<object>()), isCloudMode: () => true }))

import { PlanPicker, planBadgePrice, planStatusWord, purchasablePlans } from './TeamBillingPanel'
import { replyWait, supportPromise } from './BillingSupportPanel'
import { planGlyph } from '../PlanBadge'
import type { PlanCatalog } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const builder: PlanCatalog = {
  id: 'indie',
  display_name: 'Builder',
  position: 11,
  monthly_price_usd: 29,
  base_price_lookup_key: null,
  overage_price_lookup_key: null,
  included_reports_per_month: null,
  overage_unit_amount_decimal: null,
  included_diagnoses_per_month: 1000,
  overage_unit_amount_decimal_diagnoses: 0.03,
  max_projects: 3,
  retention_days: 90,
  seat_limit: 1,
  is_self_serve: true,
  active: true,
  feature_flags: {},
  annual_price_usd: 290,
  annual_discount_pct: 17,
}

const studio: PlanCatalog = {
  ...builder,
  id: 'pro',
  display_name: 'Studio',
  position: 12,
  monthly_price_usd: 79,
  included_diagnoses_per_month: 3000,
  max_projects: 10,
  retention_days: 180,
  seat_limit: 5,
  annual_price_usd: 790,
  feature_flags: { teams: true, email_support: true, byok: true, intelligence_reports: true },
}

function renderPicker(interval: 'monthly' | 'annual', plans: PlanCatalog[] = [builder]) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(PlanPicker, {
          plans,
          currentPlanId: 'free_cloud',
          currentInterval: interval,
          busy: false,
          onPick: () => {},
        }),
      ),
    )
  })
}

describe('plan card price', () => {
  it('annual: the yearly amount billed is the headline price, the per-month figure sits under it', () => {
    renderPicker('annual')
    const billed = host.querySelector('[data-testid="plan-billed-price"]')!
    expect(billed.textContent).toBe('$290 a year')
    const breakdown = host.querySelector('[data-testid="plan-price-breakdown"]')!
    expect(breakdown.textContent).toContain('$24.17/mo')
    // The breakdown is the smaller text (the 14 px caption step under the billed line's larger one).
    expect(breakdown.className).toContain('text-xs')
    expect(breakdown.className).not.toContain('text-sm')
    expect(billed.className).toContain('text-sm')
  })

  it('monthly: the monthly amount billed is the headline price', () => {
    renderPicker('monthly')
    expect(host.querySelector('[data-testid="plan-billed-price"]')!.textContent).toBe('$29 a month')
  })

  it('says tax is added where it applies (the Stripe prices are tax-exclusive)', () => {
    renderPicker('monthly')
    expect(host.querySelector('[data-testid="plan-tax-note"]')!.textContent).toContain('plus tax where it applies')
  })

  it('says reports are not billed instead of an infinity sign', () => {
    renderPicker('monthly')
    expect(host.textContent).toContain('Bug reports are not billed')
    expect(host.textContent).not.toContain('∞')
  })
})

describe('support promise', () => {
  it('quotes the plan reply target from its sla_hours', () => {
    expect(supportPromise({ display_name: 'Builder', feature_flags: { sla_hours: 48 } }).text).toContain('within 48 hours')
    expect(supportPromise({ display_name: 'Studio', feature_flags: { sla_hours: 8 } }).text).toContain('On Studio')
  })

  it('gives Free the public promise: community support, no reply-time target', () => {
    // A waiting ticket names its own plan's target; it promised "one business day" to every paid plan and two on Free.
    expect(replyWait({ display_name: 'Studio', feature_flags: { sla_hours: 8 } })).toContain('within 8 hours')
    expect(replyWait({ display_name: 'Free', feature_flags: { sla_hours: null } })).toBe("No reply yet. You'll see the response here and in the original email thread.")
    expect(replyWait(undefined)).toBe("No reply yet. You'll see the response here and in the original email thread.")
    const free = supportPromise({ display_name: 'Free', feature_flags: { sla_hours: null } })
    expect(free.community).toBe(true)
    expect(free.text).toContain('GitHub Discussions')
    expect(free.text).not.toMatch(/business day/i)
  })
})

describe('plan badge glyph', () => {
  it('gives every live plan id its own glyph, Builder (indie) included', () => {
    expect(planGlyph('free_cloud')).toBe('○')
    expect(planGlyph('indie')).toBe('◆')
    expect(planGlyph('pro')).toBe('◆◆')
    expect(planGlyph('enterprise')).toBe('★')
  })
})

// Billing screen review 2026-12-18.
describe('plan picker in plain words', () => {
  it('states apps, seats, history and support, and no BYOK / Intelligence / retention chips', () => {
    renderPicker('monthly', [{ ...builder, feature_flags: { email_support: true, byok: true } }, studio])
    const text = host.textContent ?? ''
    expect(text).toContain('3 apps')
    expect(text).toContain('Just you')
    expect(text).toContain('5 seats')
    expect(text).toContain('90 days of history')
    expect(text).toContain('Email support')
    expect(text).not.toMatch(/BYOK|Intelligence|retention/)
  })

  it('says how to cancel beside the plans', () => {
    renderPicker('monthly')
    expect(host.querySelector('[data-testid="plan-cancel-note"]')?.textContent).toMatch(/Cancel any time under Manage/)
  })

  it('names the seller and links the published terms', () => {
    renderPicker('monthly')
    const seller = host.querySelector('[data-testid="seller-note"]')!
    // Ordinary letters in the English console; the registered full-width form is on the 特商法 page.
    expect(seller.textContent).toContain('Sold by Kensaurus LLC, Japan. Card payments are handled by Stripe.')
    const hrefs = [...seller.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('https://kensaur.us/mushi-mushi/docs/legal/tokushoho')
    expect(hrefs).toContain('https://kensaur.us/mushi-mushi/docs/legal/terms')
    expect(hrefs).toContain('mailto:kensaurus@gmail.com')
  })
})

describe('the app card', () => {
  const starter = { ...builder, id: 'starter', display_name: 'Starter', monthly_price_usd: 19, active: false }

  it('never offers a plan that is off sale', () => {
    const offered = purchasablePlans([builder, studio, starter], { subscribed: false, synthetic: false, tierId: 'free_cloud' })
    expect(offered.map((p) => p.id)).toEqual(['indie', 'pro'])
    const switching = purchasablePlans([builder, { ...studio, active: false }], { subscribed: true, synthetic: false, tierId: 'indie' })
    expect(switching.map((p) => p.id)).toEqual(['indie'])
  })

  it('shows what an annual plan bills, not a monthly price', () => {
    expect(planBadgePrice(29, 'annual', 290)).toBe('$290 a year')
    expect(planBadgePrice(29, 'monthly', 290)).toBe('$29 a month')
  })

  it('names a status in words', () => {
    expect(planStatusWord('past_due')).toBe('Payment failed')
    expect(planStatusWord('active')).toBe('Active')
  })
})
