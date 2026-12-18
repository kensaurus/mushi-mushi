/**
 * @vitest-environment jsdom
 */

/**
 * Coming back from Stripe Checkout (2026-12-18). /billing/success froze the tab for good right
 * after paying: while the URL still said checkout=success the effect reloaded the billing data,
 * each reload rendered the page with new inputs for the same effect, and it ran again before the
 * URL was cleaned. Each return is now handled once. This renders the real page over the real data
 * hook; only the panels below it are stubbed. Before the fix the first test stopped at the loop
 * guard (checkout_completed sent 60 times).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
const track = vi.hoisted(() => ({ trackAdHoc: vi.fn(), trackSelf: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() }))
const seen = vi.hoisted(() => ({ renders: 0, search: '', realtime: null as null | (() => void) }))

vi.mock('../lib/supabase', () => ({ apiFetch: api.apiFetch }))
vi.mock('../lib/track', () => track)
vi.mock('../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { email: 'sam@acme.example' } }) }))
vi.mock('../lib/activeProject', () => ({ useActiveProjectSignal: () => 'p1', useProjectDataEpoch: () => 0 }))
vi.mock('../lib/activeOrg', () => ({ useActiveOrgSignal: () => 'o1' }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => 'o1' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ getStep: () => null }) }))
vi.mock('../lib/useActivePlan', async (original) => ({ ...(await original<object>()), useActivePlan: () => ({ plan: null }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => undefined }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: (_t: unknown, reload: () => void) => { seen.realtime = reload } }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => { seen.renders += 1; return null } }))
vi.mock('../components/billing/BillingOverviewPanel', () => ({ BillingOverviewPanel: () => null }))
vi.mock('../components/billing/BillingSupportPanel', () => ({ BillingSupportPanel: () => null }))
vi.mock('../components/billing/BillingSnapshotStrip', () => ({ BillingSnapshotStrip: () => null }))
vi.mock('../components/billing/ChangePlanDialog', () => ({ ChangePlanDialog: () => null }))

import { BillingPage } from './BillingPage'
import { EMPTY_BILLING_STATS } from '../components/billing/types'
import { clearLastGood } from '../lib/lastGoodCache'
import { resetPageDataThrottle } from '../lib/usePageData'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** A loop never ends on its own: stop it here, so it fails instead of hanging the run. */
const LOOP = 60

let plan = { id: 'free_cloud', display_name: 'Free' }
let pastDue = false
function answer(path: string): unknown {
  if (path.startsWith('/v1/admin/billing/invoices')) {
    return { invoices: [{ id: 'in_1', number: 'A-1', status: 'open', amount_due: 2900, amount_paid: 0, currency: 'usd', created: Date.UTC(2027, 0, 3) / 1000, next_payment_attempt: Date.UTC(2027, 0, 7) / 1000, hosted_invoice_url: null, invoice_pdf: null, period_start: 0, period_end: 0 }] }
  }
  if (pastDue && path === '/v1/admin/billing') {
    return { plans: [], projects: [{ project_id: 'p1', organization_id: 'o1', project_name: 'acme-shop', plan: 'indie', tier: { ...plan, monthly_price_usd: 29, feature_flags: {} }, subscription: { status: 'past_due', plan_id: 'indie' }, customer: { stripe_customer_id: 'cus_1' }, usage: {} }] }
  }
  if (pastDue && path === '/v1/admin/billing/stats') {
    return { ...EMPTY_BILLING_STATS, projectId: 'p1', projectCount: 1, planId: plan.id, planDisplayName: plan.display_name, subscriptionStatus: 'past_due', pastDueProjects: 1, hasStripeCustomer: true }
  }
  if (path === '/v1/admin/billing') {
    return { plans: [], projects: [{ project_id: 'p1', organization_id: 'o1', project_name: 'acme-shop', plan: 'free', tier: { ...plan, monthly_price_usd: 0, feature_flags: {} }, subscription: null, customer: null, usage: {} }] }
  }
  if (path === '/v1/admin/billing/stats') return { ...EMPTY_BILLING_STATS, projectId: 'p1', projectCount: 1, planId: plan.id, planDisplayName: plan.display_name }
  return { seatsUsed: 1 }
}

function Where() {
  seen.search = useLocation().search
  return null
}

let host: HTMLDivElement
let root: Root
const reads = (path: string) => api.apiFetch.mock.calls.filter(([p]) => p === path).length
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })

async function open(url: string): Promise<void> {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(BillingPage), createElement(Where)))
  })
  await settle()
}

beforeEach(() => {
  plan = { id: 'free_cloud', display_name: 'Free' }
  pastDue = false
  seen.renders = 0
  clearLastGood()
  resetPageDataThrottle()
  vi.clearAllMocks()
  track.trackAdHoc.mockImplementation((name: string) => {
    if (name === 'checkout_completed' && track.trackAdHoc.mock.calls.length > LOOP) throw new Error(`endless loop: checkout_completed sent ${LOOP} times`)
  })
  api.apiFetch.mockImplementation(async (path: string) => ({ ok: true, data: answer(path) }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('back from Stripe Checkout', () => {
  it('a payment is handled once: one event, one message, one read of each endpoint, and the URL is clean', async () => {
    await open('/team?view=billing&checkout=success')
    expect(track.trackAdHoc.mock.calls.filter(([n]) => n === 'checkout_completed')).toHaveLength(1)
    // On the page until it is closed, not a toast that fades in seconds (review 2026-12-18).
    expect(host.textContent).toContain('Payment received')
    expect(host.textContent).toContain('within a minute')
    expect(toast.success).not.toHaveBeenCalled()
    expect(reads('/v1/admin/billing')).toBe(1)
    expect(reads('/v1/admin/billing/stats')).toBe(1)
    expect(reads('/v1/org/o1/members/stats')).toBe(1)
    expect(seen.search).toBe('?view=billing')
    expect(seen.renders).toBeLessThan(20)
  })

  it('the webhook landing later reloads the page without counting the payment again', async () => {
    await open('/team?view=billing&checkout=success')
    await act(async () => { seen.realtime!() })
    await settle()
    expect(reads('/v1/admin/billing')).toBe(2)
    expect(track.trackAdHoc.mock.calls.filter(([n]) => n === 'checkout_completed')).toHaveLength(1)
    expect(host.textContent).toContain('Payment received')
  })

  it('names the plan once Stripe has put it on, and goes when closed', async () => {
    await open('/team?view=billing&checkout=success')
    plan = { id: 'indie', display_name: 'Builder' }
    await act(async () => { seen.realtime!() })
    await settle()
    expect(host.textContent).toContain('Your team is on Builder')
    expect(host.textContent).not.toContain('within a minute')
    const close = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Close')!
    await act(async () => { close.click() })
    expect(host.textContent).not.toContain('Payment received')
  })

  it('a checkout that was left counts no sale and cleans the URL', async () => {
    await open('/team?view=billing&checkout=cancelled')
    expect(track.trackAdHoc).not.toHaveBeenCalledWith('checkout_completed', expect.anything())
    expect(toast.success).not.toHaveBeenCalled()
    expect(host.textContent).toContain('You were not charged')
    expect(reads('/v1/admin/billing')).toBe(1)
    expect(seen.search).toBe('?view=billing')
  })

  it('an ordinary visit says neither, and reads no invoices', async () => {
    await open('/team?view=billing')
    expect(host.textContent).not.toMatch(/Payment received|not charged/)
    expect(api.apiFetch.mock.calls.filter(([p]) => String(p).startsWith('/v1/admin/billing/invoices'))).toHaveLength(0)
  })

  it('a failed payment reads the owed invoice once and says its amount', async () => {
    pastDue = true
    await open('/team?view=billing')
    expect(api.apiFetch.mock.calls.filter(([p]) => String(p).startsWith('/v1/admin/billing/invoices'))).toHaveLength(1)
    expect(host.textContent).toContain('Payment of $29.00')
  })

  it('gives the realtime listener the same reload on every render', async () => {
    await open('/team?view=billing')
    const first = seen.realtime
    await act(async () => { seen.realtime!() })
    await settle()
    expect(seen.realtime).toBe(first)
  })
})
