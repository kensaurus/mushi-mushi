/**
 * @vitest-environment jsdom
 *
 * /revenue (Payments & revenue): yen and dollars are never added together; a test purchase is
 * marked; a payment nobody was given leads the page; no sales says so and names the apps; an
 * old server answers "not deployed", not an empty page; nothing on the page can refund.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blindSpots, currencySums, exceptionReason, moneyText, revenueLead, type RevenueData, type RevenueTotal } from '../lib/revenueView'

const state = vi.hoisted(() => ({
  read: null as unknown,
  error: null as null | { code: string; message: string },
  paths: [] as string[],
}))

vi.mock('../lib/supabase', () => ({
  apiFetch: async (path: string) => {
    if (path.startsWith('/v1/admin/kensaurus/revenue')) state.paths.push(path)
    return state.error ? { ok: false, error: state.error } : { ok: true, data: state.read }
  },
}))
vi.mock('../lib/useNow', () => ({ useNow: () => Date.parse('2026-12-20T12:00:00Z') }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] } }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never) }
})

const { RevenuePage } = await import('./RevenuePage')

const m = (count: number, paid: number, refunded = 0) => ({ count, paid, refunded, kept: paid - refunded })
const total = (over: Partial<RevenueTotal>): RevenueTotal => ({ app: 'tsumagoi', rail: 'stripe', currency: 'JPY', month: m(2, 48800, 13700), all: m(9, 96700, 13700), ...over })

const data = (over: Partial<RevenueData> = {}): RevenueData => ({
  generated_at: '2026-12-20T12:00:00Z',
  month: '2026-12',
  totals: [total({}), total({ app: 'yen-yen', rail: 'play_store', month: m(1, 800), all: m(1, 800) }), total({ app: 'how-to-talk-to-girls', currency: 'USD', month: m(1, 1000), all: m(3, 3500) })],
  payments: [
    { at: '2026-12-19T03:00:00Z', app: 'tsumagoi', product: 'Free field', rail: 'stripe', amount: 13700, refunded: 13700, currency: 'JPY', status: 'refunded', test: false, link: 'https://dashboard.stripe.com/payments/pi_1', ref: 'pi_1' },
    { at: '2026-12-18T03:00:00Z', app: 'yen-yen', product: '500 AI credits', rail: 'play_store', amount: 800, refunded: 0, currency: 'JPY', status: 'paid', test: true, link: null, ref: 'GPA.1' },
  ],
  payments_total: 2,
  tests_left_out: 1,
  subscriptions: [],
  exceptions: [],
  webhooks: [
    { rail: 'stripe', last_at: '2026-12-20T11:00:00Z', last_type: 'charge.refunded' },
    { rail: 'app_store', last_at: null, last_type: null },
    { rail: 'play_store', last_at: null, last_type: null },
  ],
  gaps: [],
  ...over,
})
const empty = { totals: [], payments: [], payments_total: 0, tests_left_out: 0 }

let root: Root | null = null
let host: HTMLDivElement | null = null
async function render(revenue: RevenueData | null, error: typeof state.error = null) {
  state.read = revenue && { revenue, fetched_at: '2026-12-20T11:59:00Z', cached: false }
  state.error = error
  state.paths = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(createElement(MemoryRouter, null, createElement(RevenuePage)))
  })
  return host
}
const part = (id: string) => host!.querySelector(`[data-testid="${id}"]`)

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
})

describe('sums', () => {
  it('adds apps within a currency and never across', () => {
    expect(currencySums(data().totals).map((s) => [s.currency, s.month.kept, s.all.kept])).toEqual([
      ['JPY', 35900, 83800],
      ['USD', 1000, 3500],
    ])
  })

  it('leads with a buyer who got nothing, then the month, then honest emptiness', () => {
    const exception = { at: '2026-12-20T00:00:00Z', app: 'yen-yen', provider: 'stripe', ref: 'pi_9', reason: 'unknown_pack', amount: 500, currency: 'USD' }
    expect(revenueLead(data({ exceptions: [exception] }))).toEqual({ tone: 'danger', sentence: '1 payment arrived, but the buyer may not have what they paid for.' })
    expect(revenueLead(data()).sentence).toBe('¥35,900 and $10.00 kept in December 2026, after ¥13,700 refunded.')
    expect(revenueLead(data(empty)).sentence).toBe('No sales yet, in any app.')
    expect(revenueLead(data({ totals: [total({ month: m(0, 0) })] })).sentence).toBe('No sales in December 2026 yet.')
  })

  it('calls a silent Stripe missing data, not zero sales', () => {
    const silent = data({ ...empty, gaps: [{ code: 'stripe_unavailable' }] })
    expect(revenueLead(silent).tone).toBe('danger')
    expect(blindSpots(silent)[0]).toContain('Stripe did not answer')
  })

  it('never invents a price or shows a raw code', () => {
    expect(moneyText(null, null)).toBe('Price not recorded')
    expect(blindSpots(data({ gaps: [{ code: 'store_amount_missing', count: 1 }] }))[0]).toBe('1 store purchase has no price on record and is not in the totals. Find it in RevenueCat.')
    expect(exceptionReason('some_new_code')).toBe('some new code.')
  })
})

describe('RevenuePage', () => {
  it('shows each currency on its own, marks the test purchase and links the Stripe payment', async () => {
    await render(data())
    expect(part('revenue-month-JPY')?.textContent).toContain('¥35,900')
    expect(part('revenue-month-USD')?.textContent).toContain('$10.00')
    const rows = [...host!.querySelectorAll('[data-testid="revenue-payment"]')]
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Refunded')
    expect(rows[0].querySelector('a')?.getAttribute('href')).toBe('https://dashboard.stripe.com/payments/pi_1')
    expect(rows[1].textContent).toContain('test')
    expect(rows[1].textContent).toContain('GPA.1')
    expect(part('revenue-webhooks')?.textContent).toContain('Never')
    // Refunds are made in Stripe or the store.
    expect([...host!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Refresh'])
  })

  it('says no sales yet, and names no app it was not sent', async () => {
    await render(data(empty))
    expect(host!.textContent).toContain('No sales yet, in any app.')
    expect(part('revenue-month-JPY')).toBeNull()
    expect(part('revenue-by-app')).toBeNull()
    expect(host!.textContent).not.toMatch(/tsumagoi|yen-yen|lets-talk/i)
    expect(part('revenue-payments')?.textContent).toContain('No payments yet.')
  })

  it('draws what an app kept and gave back this month, on a scale of its own currency', async () => {
    await render(data())
    const yen = [...part('revenue-month-JPY')!.querySelectorAll('[data-testid="revenue-app-row"]')]
    expect(yen).toHaveLength(2)
    expect(yen[0].querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('¥35,100 kept, ¥13,700 given back')
    const widths = [...yen[0].querySelectorAll<HTMLElement>('[role="img"] > span')].map((x) => Number.parseFloat(x.style.width))
    expect(widths[0] + widths[1]).toBeCloseTo(100)
    expect([...part('revenue-month-USD')!.querySelectorAll<HTMLElement>('[role="img"] > span')][0].style.width).toBe('100%')
  })

  it('a payment that gave nothing has the one filled button, and opens where that payment is', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    await render(data({ exceptions: [{ at: '2026-12-20T00:00:00Z', app: 'tsumagoi', provider: 'stripe', ref: 'pi_1', reason: 'unknown_pack', amount: 500, currency: 'JPY' }, { at: '2026-12-19T00:00:00Z', app: 'yen-yen', provider: 'revenuecat', ref: 'GPA.7', reason: 'unknown_product', amount: null, currency: null }] }))
    expect(host!.querySelectorAll('button.bg-brand')).toHaveLength(1)
    await act(async () => (part('revenue-first-action') as HTMLButtonElement).click())
    expect(opened).toHaveBeenCalledWith('https://dashboard.stripe.com/payments/pi_1', '_blank', 'noreferrer')
    expect(part('revenue-exceptions')!.querySelector('a')?.textContent).toBe('Look it up in RevenueCat')
    opened.mockRestore()
  })

  it('refreshes past the server’s hold', async () => {
    await render(data())
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click()
    })
    expect(state.paths).toEqual(['/v1/admin/kensaurus/revenue', '/v1/admin/kensaurus/revenue?fresh=1'])
  })

  it('shows the error when the payments API is not deployed, never an empty page', async () => {
    await render(null, { code: 'upstream_invalid', message: 'The payments API is not deployed yet.' })
    expect(host!.textContent).toContain('not deployed yet')
    expect(part('revenue-payments')).toBeNull()
  })
})
