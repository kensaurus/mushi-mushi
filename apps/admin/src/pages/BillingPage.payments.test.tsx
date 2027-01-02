/**
 * @vitest-environment jsdom
 */

/**
 * What the Billing summary sends when somebody pays, changes a plan or saves a limit. The summary went
 * from one card per app to one panel per team (2026-12-24); these addresses and bodies were written down
 * on the old cards first, and must stay the same: the app somebody has open stands for its team, and an
 * alert email is saved on its own app.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../lib/supabase', () => ({ apiFetch: api.apiFetch }))
vi.mock('../lib/track', () => ({ trackAdHoc: vi.fn(), trackSelf: vi.fn() }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() }) }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { email: 'sam@acme.example' } }) }))
vi.mock('../lib/activeProject', () => ({ useActiveProjectSignal: () => 'a2', useProjectDataEpoch: () => 0 }))
vi.mock('../lib/activeOrg', () => ({ useActiveOrgSignal: () => 'team-a' }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'a2' }))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => 'team-a' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ getStep: () => ({ complete: true }) }) }))
vi.mock('../lib/useActivePlan', async (original) => ({ ...(await original<object>()), useActivePlan: () => ({ plan: null }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))

import { BillingPage } from './BillingPage'
import { EMPTY_BILLING_STATS, type BillingProject, type PlanCatalog } from '../components/billing/types'
import { clearLastGood } from '../lib/lastGoodCache'
import { resetPageDataThrottle } from '../lib/usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const plan = (id: string, display_name: string, position: number, price: number, included: number): PlanCatalog => ({
  id, display_name, position, monthly_price_usd: price, base_price_lookup_key: null, overage_price_lookup_key: null,
  included_reports_per_month: null, overage_unit_amount_decimal: null, included_diagnoses_per_month: included,
  overage_unit_amount_decimal_diagnoses: price ? 0.03 : null, max_projects: 3, retention_days: 90, seat_limit: 1,
  monthly_spend_cap_usd: price ? 50 : null,
  is_self_serve: true, active: true, feature_flags: {}, annual_price_usd: price ? price * 10 : null, annual_discount_pct: price ? 17 : null,
})
const PLANS = [plan('free_cloud', 'Free', 10, 0, 300), plan('indie', 'Builder', 11, 29, 1000), plan('pro', 'Studio', 12, 79, 3000)]

const app = (id: string, team: string, name: string, planId: string, paying: boolean): BillingProject => {
  const p = PLANS.find((x) => x.id === planId)!
  return {
    project_id: id, organization_id: team, project_name: name, plan: paying ? 'price_1' : 'free',
    // The cap in force (billing.ts puts the team's own over the plan's).
    tier: { ...p, monthly_spend_cap_usd: paying ? 120 : null },
    subscription: paying ? { status: 'active', plan_id: planId, billing_interval: 'monthly', overage_subscription_item_id: 'si_1', current_period_end: '2027-01-01T00:00:00Z' } : null,
    customer: paying ? { stripe_customer_id: 'cus_1', default_payment_ok: true } : null,
    billing_mode: 'stripe', period_start: '2026-12-01T00:00:00Z', usage: { reports: 4, fixes: 0, tokens: 0 },
    limit_reports: null, over_quota: false, diagnoses_used: 20, limit_diagnoses: p.included_diagnoses_per_month, diagnoses_usage_pct: 2,
    spend_cap_usd: paying ? 120 : null, alert_email: null, usage_series: null,
  }
}
// The open app (a2) is not the first of its team, and a second team is on Free.
const APPS = [app('a1', 'team-a', 'first-app', 'indie', true), app('a2', 'team-a', 'open-app', 'indie', true), app('b1', 'team-b', 'free-app', 'free_cloud', false)]

/** The open team's diagnoses; $120 at $0.03 is 4,000 past its 1,000. */
let used = 20
/** All the team's apps as the server counts them; this page's own list is the open app's. */
let teamApps: number | undefined
/** Mushi Mushi covers the open team: no subscription of its own, and no cap field. */
let covered = false
let roles: [string, string] = ['owner', 'owner']
/** How GET /v1/org answers: with the list, not yet, or never. */
let teamList: 'ok' | 'loading' | 'failed' = 'ok'
let seatsRead = true
// A guest of a team gets its app and its counts, and no plan.
const COVERED = { billing_mode: 'complimentary' as const, subscription: null, customer: null }
const seen = () => APPS.map((a) => (covered && a.organization_id === 'team-a' ? { ...a, ...COVERED } : a)).map((a) => ((a.organization_id === 'team-a' ? roles[0] : roles[1]) === 'guest' ? { ...a, tier: undefined, subscription: null, customer: null, limit_diagnoses: null, diagnoses_used: undefined } : a))

function answer(path: string): unknown {
  if (path === '/v1/admin/billing') return { projects: seen(), plans: PLANS, free_limit_reports_per_month: 1000 }
  if (path === '/v1/admin/billing/stats') return { ...EMPTY_BILLING_STATS, billingInterval: 'monthly', overageRateDiagnoses: 0.03, monthlySpendCapUsd: 120, projectId: 'a2', projectName: 'open-app', projectCount: 3, teamApps, planId: 'indie', planDisplayName: 'Builder', diagnosesUsed: used, diagnosesLimit: 1000, hasStripeCustomer: true, paymentOk: true, reportsUsed: 4, ...(covered ? { isComplimentary: true, billingInterval: null, hasStripeCustomer: false } : {}) }
  if (path.startsWith('/v1/admin/billing/invoices')) return { invoices: [] }
  if (path === '/v1/org') return { organizations: [{ id: 'team-a', name: 'Team A', role: roles[0] }, { id: 'team-b', name: 'Team B', role: roles[1] }] }
  return { seatsUsed: 1, seatLimit: 1 }
}

let host: HTMLDivElement
let root: Root
let sent: Array<[string, string, unknown]>
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })

beforeEach(async () => {
  sent = []
  used = 20
  teamApps = undefined
  covered = false
  seatsRead = true
  api.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (init?.method && init.method !== 'GET') {
      sent.push([init.method, path, JSON.parse(init.body ?? 'null')])
      // Refused on purpose: nothing may leave for Stripe from a test.
      return { ok: false, error: { code: 'TEST', message: 'not sent' } }
    }
    if (path === '/v1/org' && teamList === 'loading') return new Promise(() => {})
    if (path === '/v1/org' && teamList === 'failed') return { ok: false, error: { code: 'TEST', message: 'no answer' } }
    if (path.endsWith('/members/stats') && !seatsRead) return { ok: false, error: { code: 'TEST', message: 'no answer' } }
    return { ok: true, data: answer(path) }
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  await open(['owner', 'owner'])
})
async function open(as: [string, string], list: typeof teamList = 'ok', at = '/team?view=billing') {
  roles = as
  teamList = list
  clearLastGood()
  resetPageDataThrottle()
  if (root) act(() => root.unmount())
  root = createRoot(host)
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(BillingPage)))
  })
  await settle()
}
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const buttons = (within: Element, name: RegExp) => [...within.querySelectorAll('button')].filter((b) => name.test(b.textContent ?? ''))
/** The smallest block that holds this app's name and what we look for: its card before, its team's panel or its row now. */
function around(appName: string, find: (el: Element) => boolean): Element {
  const label = [...host.querySelectorAll('h3, h4, h5, span, p')].find((e) => e.textContent === appName)
  for (let el = label?.parentElement ?? null; el && el !== host; el = el.parentElement) if (find(el)) return el
  throw new Error(`nothing around ${appName}`)
}
async function press(within: Element, name: RegExp) {
  const b = buttons(within, name)[0]
  if (!b) throw new Error(`no button ${name}`)
  await act(async () => { b.click() })
  await settle()
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('whether the team fits a plan', () => {
  const fit = () => host.querySelector('[title^="On Studio:"]')?.getAttribute('title') ?? null

  it('goes by all the team\'s apps, and says nothing while their number is not known', async () => {
    const plans = () => open(['owner', 'owner'], 'ok', '/team?view=billing&tab=plans')
    await plans()
    expect(host.textContent).toContain('Studio')
    expect(fit()).toBeNull()
    teamApps = 7
    await plans()
    expect(fit()).toBe('On Studio: 7 of 3 apps, 20 of 3,000 diagnoses.')
  })
})

describe('what the Billing summary sends', () => {
  it('a free team starts a checkout for its app', async () => {
    await press(around('free-app', (el) => buttons(el, /^Upgrade team$/).length > 0), /^Upgrade team$/)
    await press(around('free-app', (el) => buttons(el, /^Select Studio$/).length > 0), /^Select Studio$/)
    expect(sent).toEqual([['POST', '/v1/admin/billing/checkout', { project_id: 'b1', email: 'sam@acme.example', plan_id: 'pro', billing_interval: 'monthly' }]])
  })

  it('a paying team is asked first: the change is previewed, never sent to a checkout', async () => {
    await press(around('open-app', (el) => buttons(el, /^Change team plan$/).length > 0), /^Change team plan$/)
    await press(around('open-app', (el) => buttons(el, /^Select Studio$/).length > 0), /^Select Studio$/)
    expect(sent).toEqual([['POST', '/v1/admin/billing/change-plan/preview', { project_id: 'a2', plan_id: 'pro', billing_interval: 'monthly' }]])
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('Manage opens the Stripe page of the team of the open app', async () => {
    await press(around('open-app', (el) => buttons(el, /^Manage/).length > 0), /^Manage/)
    expect(sent).toEqual([['POST', '/v1/admin/billing/portal', { project_id: 'a2' }]])
  })

  // `tier.monthly_spend_cap_usd` is the team's own cap when it set one, and read as "Plan default: $120".
  it("the plan default is the plan's, not the team's own cap", () => {
    const team = around('open-app', (el) => buttons(el, /^Save cap$/).length > 0)
    expect(team.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('120')
    expect(team.textContent).toContain('Plan default: $50 a month.')
  })

  it('at the cap, the banner on any tab goes to the cap field and sends nothing', async () => {
    used = 5000
    await open(['owner', 'owner'], 'ok', '/team?view=billing&tab=plans')
    expect(host.textContent).toContain('Spend cap reached')
    await press(host, /^Change the cap$/)
    expect(document.activeElement?.getAttribute('type')).toBe('number')
    expect(sent).toEqual([])
  })

  it('a complimentary team at its limit is offered no button for a cap it does not have', async () => {
    used = 5000
    covered = true
    await open(['owner', 'owner'])
    expect(host.textContent).toContain('Monthly limit reached')
    expect(buttons(host, /Change the cap|Compare plans|Upgrade plan/)).toEqual([])
  })

  it('the spend cap is saved for the team of the open app', async () => {
    const team = around('open-app', (el) => buttons(el, /^Save cap$/).length > 0)
    await type(team.querySelector<HTMLInputElement>('input[type="number"]')!, '75')
    await press(team, /^Save cap$/)
    expect(sent).toEqual([['PUT', '/v1/admin/billing/spend-cap', { project_id: 'a2', spend_cap_usd: 75 }]])
  })

  it.each([['first-app', 'a1'], ['open-app', 'a2'], ['free-app', 'b1']])('the alert email of %s is saved on that app', async (name, id) => {
    const row = around(name, (el) => el.querySelector('input[type="email"]') != null)
    await type(row.querySelector<HTMLInputElement>('input[type="email"]')!, 'ops@acme.example')
    await press(row, /^Save alert email/)
    expect(sent).toEqual([['PUT', '/v1/admin/billing/alert-email', { project_id: id, alert_email: 'ops@acme.example' }]])
  })
})

// 2026-12-25: a failed read of the totals took the whole page away, with Manage and the cancelling.
it('keeps the plan, Manage and the ruler when only the totals cannot be read', async () => {
  const normal = api.apiFetch.getMockImplementation()!
  api.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) =>
    path === '/v1/admin/billing/stats' ? { ok: false, error: { code: 'TEST', message: 'no answer' } } : normal(path, init))
  await open(['owner', 'owner'])
  const text = host.textContent ?? ''
  expect(text).toContain("Could not read whether a payment failed, and the team's totals.")
  expect(buttons(host, /^Manage/)).toHaveLength(1)
  expect(host.querySelector('[data-testid="allowance-ruler"] [role="img"]')?.getAttribute('aria-label')).toContain('20 of 1,000 diagnoses used')
  // Nothing it does not know is said: no "add your first app", no seats, no spend cap tile.
  expect(host.querySelector('[data-testid^="billing-meter-"]')).toBeNull()
  expect(text).not.toMatch(/first app|No app/)
})

describe('the one filled button', () => {
  const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
  it('there is none while all is fine, and at the cap it is the way out', async () => {
    expect(filled()).toEqual([])
    used = 5000
    await open(['owner', 'owner'])
    expect(filled()).toEqual(['Change the cap'])
  })
})

describe('who may not change billing', () => {
  const panels = () => [...host.querySelectorAll('[data-testid="billing-team"]')]
  const off = (el: Element, name: RegExp) => buttons(el, name).map((b) => b.disabled)

  it("the role counts per team: a viewer's own team still pays, the other one is locked and says why", async () => {
    await open(['owner', 'viewer'])
    const [a, b] = panels()
    expect(off(a!, /^(Change team plan|Manage)/)).toEqual([false, false])
    expect(a!.querySelector('input[type="number"]')).not.toBeNull()
    expect(off(b!, /^Upgrade team$/)).toEqual([true])
    expect(b!.textContent).toContain('Owners and admins only.')
    expect(b!.querySelector('input')).toBeNull()
  })

  // Lead, 2026-12-24: nothing to press while the role is not known, and nothing that jumps after.
  it('while the team list loads there is no button and no hint', async () => {
    await open(['viewer', 'viewer'], 'loading')
    expect(panels()).toHaveLength(0)
    expect(buttons(host, /Upgrade team|Change team plan|Manage/)).toHaveLength(0)
    expect(host.textContent).not.toContain('Owners and admins only.')
  })

  it('if the team list fails, an owner still reaches the plan, the cancelling and the cap', async () => {
    await open(['viewer', 'viewer'], 'failed')
    const [a, b] = panels()
    expect(off(a!, /^(Change team plan|Manage)/)).toEqual([false, false])
    expect(off(b!, /^Upgrade team$/)).toEqual([false])
    expect(a!.querySelector('input[type="number"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Owners and admins only.')
  })

  it('a guest sees the apps shared with them, and is told no plan and offered none', async () => {
    await open(['guest', 'guest'])
    const text = host.textContent ?? ''
    expect(text).toContain('open-app')
    expect(text).toContain('You are a guest in this team')
    expect(text).not.toMatch(/\bFree\b|Builder|Upgrade team|Manage|Spend/)
  })
})

describe('Billing, seats not read', () => {
  it('says that the seats could not be read, and draws none as used or free', async () => {
    expect(host.querySelector('[data-testid="billing-meter-seats"]')).not.toBeNull()
    seatsRead = false
    await open(['owner', 'owner'])
    expect(host.querySelector('[data-testid="billing-meter-seats"]')).toBeNull()
    expect(host.querySelector('[data-testid="numbers-unread"]')?.textContent).toMatch(/Could not read how many seats are used.*Retry/)
  })
})
