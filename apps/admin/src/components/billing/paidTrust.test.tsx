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

import { PlanPicker } from './ProjectBillingCard'
import { supportPromise } from './BillingSupportPanel'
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

function renderPicker(interval: 'monthly' | 'annual') {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(PlanPicker, {
          plans: [builder],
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
