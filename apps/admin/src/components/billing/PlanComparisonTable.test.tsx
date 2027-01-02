/**
 * @vitest-environment jsdom
 */

/**
 * The plans table follows the 2026-10-28 catalog (docs/plan-pricing.md):
 * apps first, diagnoses as the one meter, no report quota or per-report
 * price, Builder marked popular, Enterprise with its starting price, and the
 * fit check reads apps and diagnoses.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isPlanToFill, PlanComparisonTable, planFit, planPriceLabel } from './PlanComparisonTable'
import { PAID_PLAN_IDS } from '../../lib/useActivePlan'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base = { is_self_serve: true, active: true, feature_flags: {} as Record<string, unknown> }
const PLANS = [
  { ...base, id: 'free_cloud', display_name: 'Free', position: 10, monthly_price_usd: 0, max_projects: 1, included_diagnoses_per_month: 100, overage_unit_amount_decimal_diagnoses: null, retention_days: 14, seat_limit: 1, feature_flags: { byok: true } },
  { ...base, id: 'indie', display_name: 'Builder', position: 11, monthly_price_usd: 29, max_projects: 3, included_diagnoses_per_month: 1000, overage_unit_amount_decimal_diagnoses: 0.03, retention_days: 90, seat_limit: 1 },
  { ...base, id: 'pro', display_name: 'Studio', position: 12, monthly_price_usd: 79, max_projects: 10, included_diagnoses_per_month: 3000, overage_unit_amount_decimal_diagnoses: 0.03, retention_days: 180, seat_limit: 5, feature_flags: { teams: true } },
  { ...base, id: 'enterprise', display_name: 'Enterprise', position: 13, monthly_price_usd: 499, is_self_serve: false, max_projects: null, included_diagnoses_per_month: null, overage_unit_amount_decimal_diagnoses: null, retention_days: 365, seat_limit: null },
]

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(props: Partial<Parameters<typeof PlanComparisonTable>[0]> = {}) {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(PlanComparisonTable, { plans: PLANS, currentPlanId: 'free_cloud', ...props })))
  })
  return container.textContent ?? ''
}

describe('PlanComparisonTable', () => {
  it('leads with apps and diagnoses, and shows no report quota or per-report price', () => {
    const text = render()
    expect(text).toContain('Apps')
    expect(text).toContain('No limit')
    expect(text).toContain('Diagnoses / month')
    expect(text).toContain('$0.03 each')
    expect(text).toContain('Stops at the limit')
    expect(text).not.toContain('Reports / month')
    expect(text).not.toContain('/ report')
    expect(text.indexOf('Apps')).toBeLessThan(text.indexOf('Diagnoses / month'))
  })

  it('fills only the recommended plan, and only as a first plan or an upgrade (ADR 0130)', () => {
    const filled = () => [...container.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
    render({ onSelectPlan: vi.fn() })
    expect(filled()).toEqual(['Start Builder'])
    // On Builder or above, a filled "Switch to Builder" would push a downgrade.
    for (const currentPlanId of ['indie', 'pro', 'enterprise']) {
      render({ onSelectPlan: vi.fn(), currentPlanId })
      expect(filled(), currentPlanId).toEqual([])
    }
    // A cheaper paid plan is an upgrade; a plan the catalog does not list fills nothing.
    expect(isPlanToFill('indie', 'starter', [...PLANS, { id: 'starter', position: 10.5 }])).toBe(true)
    expect(isPlanToFill('indie', 'starter', PLANS)).toBe(false)
  })

  // Paid-trust 2026-12-17: no plan is labelled popular (nothing sources it), and the terms say
  // tax is added where it applies (the Stripe prices are tax-exclusive).
  it('labels no plan popular, says tax is extra, and shows where Enterprise starts', () => {
    const text = render()
    expect(text).not.toMatch(/popular/i)
    expect(text).toContain('plus tax where it applies')
    expect(text).toContain('From $499/mo')
    expect(planPriceLabel(PLANS[1])).toBe('$29/mo')
    expect(planPriceLabel(PLANS[0])).toBe('Free')
  })

  it('checks fit on apps and diagnoses, the worse of the two winning', () => {
    expect(planFit({ apps: 2, diagnoses: 50 }, PLANS[0]).verdict.label).toBe('Over')
    expect(planFit({ apps: 1, diagnoses: 50 }, PLANS[0]).verdict.label).toBe('Fits')
    expect(planFit({ apps: 1, diagnoses: 95 }, PLANS[0]).verdict.label).toBe('Tight')
    expect(planFit({ apps: 40, diagnoses: 9000 }, PLANS[3]).verdict.label).toBe('No cap')
    const text = render({ currentUsage: { apps: 2, diagnoses: 75 } })
    expect(text).toContain('your 2 apps and 75 diagnoses this period would fit')
    expect(text).toContain('2 / 1 apps')
  })

  it('colours only the line that does not fit', () => {
    render({ currentUsage: { apps: 2, diagnoses: 20 } })
    const line = (words: string) => [...container.querySelectorAll('span')].find((s) => s.textContent === words)!.className
    expect(line('2 / 1 apps')).toContain('text-danger')
    expect(line('20 / 100')).toContain('text-ok')
  })

  it('hands the picked plan to the page, which records plan_selected with the real interval', () => {
    const onSelectPlan = vi.fn()
    render({ onSelectPlan })
    const builder = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Start Builder')!
    act(() => builder.click())
    expect(onSelectPlan).toHaveBeenCalledWith('indie', 'monthly')
  })

  const press = (label: string) => {
    const b = [...container.querySelectorAll<HTMLElement>('button, a, [role="radio"], [role="tab"]')].find((x) => x.textContent === label)
    if (!b) throw new Error(`no "${label}"`)
    act(() => b.click())
  }
  const YEARLY = PLANS.map((p) => (p.id === 'indie' ? { ...p, annual_price_usd: 290 } : p))

  // mushi-report 1a363a2d: the terms said "or yearly" and nothing on the tab could start a yearly plan.
  it('starts a yearly plan from the table, at the price it shows; no switch without a yearly price', () => {
    const onSelectPlan = vi.fn()
    render({ onSelectPlan, plans: YEARLY })
    press('Yearly')
    expect(container.textContent).toContain('$290 a year')
    press('Start Builder')
    // Studio has no yearly price here: it keeps its monthly price and is bought monthly.
    press('Start Studio')
    expect(onSelectPlan.mock.calls).toEqual([['indie', 'annual'], ['pro', 'monthly']])
    expect(render({ onSelectPlan, plans: PLANS })).not.toContain('Yearly')
  })

  it('a team with no app is told why there is no button, with the way to add one', () => {
    expect(render({ needsApp: true })).toContain('this team has none yet')
    expect(container.querySelector('[data-testid="plans-need-app"] a')?.getAttribute('href')).toBe('/onboarding')
  })

  // mushi-report 0b352c45: the server refuses a change to Free, so the button could only fail.
  it('a paying team cancels to get to Free; no plan offers "Switch to Free"', () => {
    const onCancelPlan = vi.fn()
    const text = render({ currentPlanId: 'indie', onSelectPlan: vi.fn(), onCancelPlan })
    expect(text).not.toContain('Switch to Free')
    expect(text).toContain('Your plan runs to the end of the paid period.')
    press('Cancel plan')
    expect(onCancelPlan).toHaveBeenCalledTimes(1)
    expect(render({ currentPlanId: 'free_cloud', onSelectPlan: vi.fn(), onCancelPlan })).not.toContain('Cancel plan')
  })

  // Consistency pass 2026-12-06: each plan column needs 8rem, so at 390 px the table ran 222 px
  // past the page. The table now scrolls sideways inside its own region.
  it('scrolls sideways inside its own region, never past the page', () => {
    render()
    const table = container.querySelector('[role="table"]')!
    const scroller = table.parentElement!
    expect(scroller.getAttribute('data-testid')).toBe('plan-comparison-scroll')
    expect(scroller.className).toContain('overflow-x-auto')
  })

  it('counts Builder (indie) as a paid plan', () => {
    expect(PAID_PLAN_IDS.has('indie')).toBe(true)
    expect(PAID_PLAN_IDS.has('free_cloud')).toBe(false)
  })
})

// Billing screen review 2026-12-18: on a phone the table scrolled sideways inside the page (the paid
// prices off screen, a scrollbar inside a scrollbar), and the highlighted plan's ring was cut off.
describe('PlanComparisonTable on a phone', () => {
  const realMatchMedia = window.matchMedia
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  })
  afterEach(() => {
    window.matchMedia = realMatchMedia
  })

  it('stacks the plans, each with its price and button, and scrolls nothing sideways', () => {
    const text = render({ onSelectPlan: vi.fn() })
    expect(container.querySelector('[role="table"]')).toBeNull()
    expect(container.querySelector('.overflow-x-auto')).toBeNull()
    const plans = [...container.querySelectorAll('[data-testid="plan-stack-item"]')]
    expect(plans.map((p) => p.querySelector('h4')?.textContent)).toEqual(['FreeYour plan', 'Builder', 'Studio', 'Enterprise'])
    expect(text).toContain('$29/mo')
    expect(text).toContain('Start Builder')
    expect(text).toContain('Diagnoses / month')
  })
})

describe('PlanComparisonTable on a wide screen', () => {
  it("leaves room for the highlighted plan's ring inside the scroll area", () => {
    render()
    expect(container.querySelector('[data-testid="plan-comparison-scroll"]')!.className).toMatch(/\bp-1\b/)
  })
})

