/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/portfolio/BreakEvenCard.test.tsx
 * PURPOSE: The break-even card (ADR 0098) says "Not connected" instead of 0
 *          paying customers, marks an estimate with its confidence, shows the
 *          formula lines behind every number, lets owners and admins set their
 *          own figure (members only read), labels where each price comes from
 *          (connector, entered, assumed), calls the known total an estimate and
 *          the rest not yet imported, and asks for a bill or the importer when
 *          there is no cost at all.
 *          Every figure is made up.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BreakEvenApp, BreakEvenResponse, CostLine, PriceOption } from '../../lib/breakEvenTypes'

const ORG = '0000000a-0000-4000-8000-000000000000'
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'

const line = (p: Partial<CostLine>): CostLine => ({
  projectId: P1, component: 'supabase.project', vendor: 'supabase', kind: 'fixed', label: 'Supabase project', monthlyUsd: 20, formula: 'Assumed Pro plan', inputs: {}, source: 'assumption', confidence: 'low', asOf: '2026-11-14T00:00:00Z', origin: 'estimator', share: null, ...p,
})

const fee = { value: 0.15, unit: 'fraction', url: 'https://example.test/fees', quote: 'q', readDate: '2026-12-02' }

const entered = (p: Pick<PriceOption, 'amount' | 'currency' | 'period'>): PriceOption => ({ ...p, origin: { kind: 'entered' }, amountUsd: p.currency === 'JPY' ? p.amount / 159.52 : p.amount, fx: p.currency === 'JPY' ? { amount: p.amount, currency: 'JPY', rate: 159.52, rateDate: '2026-11-27', url: 'https://example.test/h10' } : null })
const ASSUMED: PriceOption = { amount: 8, currency: 'USD', period: 'month', amountUsd: 8, fx: null, origin: { kind: 'assumed', url: 'https://example.test/report', readDate: '2026-12-02' } }
const priceOf = (source: BreakEvenApp['inputs']['price']['source'], ...options: PriceOption[]): BreakEvenApp['inputs']['price'] => ({ source, options, chosen: options[0], enteredUnused: [] })

const ALPHA: BreakEvenApp = {
  projectId: P1,
  name: 'Alpha',
  inputs: { prices: [{ amount: 10, currency: 'USD', period: 'month' }], price: priceOf('entered', entered({ amount: 10, currency: 'USD', period: 'month' })), tablePrefixes: ['al_'], mix: { appStore: 1, play: 0, stripe: 0 }, mixSet: true, stripeFxShare: 0, category: 'business', conversionOverride: null, updatedAt: null },
  cost: { monthlyUsd: 30, confidence: 'low', estimated: true, fixed: [line({}), line({ component: 'llm.mushi', vendor: 'mushi', label: 'Mushi AI on this app', monthlyUsd: 10, source: 'measured', confidence: 'high' })], variable: null },
  lines: [line({}), line({ component: 'llm.mushi', vendor: 'mushi', label: 'Mushi AI on this app', monthlyUsd: 10, source: 'measured', confidence: 'high' })],
  superseded: [],
  result: {
    state: 'short', unit: 'payer', caveat: null, monthlyCostUsd: 30, net: null, variableUsd: 0, marginUsd: 8.5, target: 4, p90Target: null,
    payers: { state: 'known', count: 1, sources: [{ source: 'revenuecat', state: 'read', count: 1, asOf: null }] },
    gapPayers: 3, gapUsd: 21.5, progress: 0.25,
    installs: { count: 116, conversion: { rate: 0.026, basis: 'benchmark', label: 'Benchmark: business 2.6%', url: 'https://example.test/report' } },
    lines: [{ label: 'Target payers', formula: 'ceil($30 ÷ $8.50)', usd: 4 }],
  },
}

const BETA: BreakEvenApp = {
  ...ALPHA,
  projectId: P2,
  name: 'Beta',
  inputs: { ...ALPHA.inputs, prices: [], price: priceOf('assumed', ASSUMED) },
  cost: { monthlyUsd: 12, confidence: 'high', estimated: false, fixed: [line({ projectId: P2, source: 'measured', confidence: 'high', monthlyUsd: 12 })], variable: null },
  lines: [line({ projectId: P2, source: 'measured', confidence: 'high', monthlyUsd: 12 })],
  result: { ...ALPHA.result, state: 'short', target: 2, payers: { state: 'unknown', reason: 'Not connected', sources: [{ source: 'revenuecat', state: 'not_connected', reason: 'RevenueCat is not connected.' }] }, gapPayers: null, gapUsd: null, progress: null, installs: null, lines: [] },
}

const DATA: BreakEvenResponse = {
  organizationId: ORG,
  asOf: '2026-11-15T00:00:00Z',
  canEdit: true,
  apps: [ALPHA, BETA],
  unattributed: { lines: [line({ projectId: null, component: 'domains', label: 'Domains', monthlyUsd: 3 })], usd: 3 },
  totals: { monthlyCostUsd: 45, appsWithCost: 2, payersNow: 1, target: 6, appsWithTarget: 2, appsNever: 0, appsPriceAssumed: 1, gapUsd: 21.5 },
  followUps: ["Beta: set this app's table prefixes under How? to split the shared Supabase project"],
  calibration: { knownMonthlyUsd: 100, knownAsOf: '2026-11-24', attributedUsd: 45, residualUsd: 55, notBilled: ['Supabase'] },
  calibrationNote: null,
  readErrors: [],
  pricing: { fees: { appleSmallBusinessCommission: fee, playSubscriptionServiceFee: { ...fee, value: 0.1 }, playBillingFee: { ...fee, value: 0.05 }, stripeJpCard: { ...fee, value: 0.036 }, stripeJpCurrencyConversion: { ...fee, value: 0.02 } }, benchmark: { business: { ...fee, value: 0.026 } } },
}

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), reload: vi.fn(), data: { value: null as unknown } }))

vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch, apiFetchMutate: mocks.apiFetch }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data.value ?? DATA, loading: false, error: null, reload: mocks.reload }),
}))

import { BreakEvenCard } from './BreakEvenCard'
import { shortDate } from './breakEvenView'

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

function button(text: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
}

describe('BreakEvenCard', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.apiFetch.mockReset()
    mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
    mocks.data.value = null
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(): Promise<void> {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(BreakEvenCard, { orgId: ORG })))
      await flush()
    })
  }

  const rowOf = (name: string) => Array.from(container.querySelectorAll('[data-testid="break-even-row"]')).find((r) => r.textContent?.includes(name))!
  const cell = (name: string, id: string) => rowOf(name).querySelector(`[data-testid="${id}"]`)!

  it('shows cost with its confidence, paying now, target, progress, the gap and installs with their basis', async () => {
    await render()
    expect(cell('Alpha', 'break-even-cost').textContent).toBe('$30.00est. · low')
    expect(cell('Alpha', 'break-even-payers').textContent).toBe('1')
    expect(cell('Alpha', 'break-even-target').textContent).toBe('4')
    expect(cell('Alpha', 'break-even-progress').textContent).toContain('1 / 4')
    expect(cell('Alpha', 'break-even-gap').textContent).toBe('$21.50/mo')
    expect(cell('Alpha', 'break-even-installs').textContent).toBe('≈ 116benchmark')
    expect(container.querySelector('[data-testid="break-even-total"]')!.textContent).toContain('$45.00')
  })

  it('says Not connected, never 0, and marks a target on the assumed price as such', async () => {
    await render()
    expect(cell('Beta', 'break-even-payers').textContent).toBe('Not connected')
    expect(cell('Beta', 'break-even-payers').getAttribute('data-state')).toBe('muted')
    expect(cell('Beta', 'break-even-target').textContent).toBe('2')
    expect(cell('Beta', 'break-even-target').getAttribute('title')).toMatch(/On the assumed price \(\$8\.00 a month\)/)
    expect(cell('Alpha', 'break-even-target').getAttribute('title')).not.toMatch(/assumed/)
    expect(container.querySelector('[data-testid="break-even-headline"]')!.textContent).toContain('1 app on an assumed price')
    // What to do so an overstated figure becomes exact is listed under the table.
    expect(container.querySelector('[data-testid="break-even-followups"]')!.textContent).toContain("Beta: set this app's table prefixes under How?")
    expect(cell('Beta', 'break-even-cost').textContent).toBe('$12.00')
    // The team headline says the payer count leaves an app out, instead of reading as complete.
    expect(container.querySelector('[data-testid="break-even-headline"]')!.textContent).toContain('1 paying customer now (1 app not counted)')
  })

  it('opens the formula lines behind a number, and an owner’s figure is saved as an override', async () => {
    await render()
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    const drill = container.querySelector('[data-testid="break-even-drilldown"]')!
    const lines = Array.from(drill.querySelectorAll('[data-testid="break-even-line"]')).map((r) => r.textContent)
    expect(lines[0]).toContain('Assumed Pro plan')
    expect(lines[0]).toContain('Assumption')
    expect(lines[1]).toContain('Measured')
    expect(drill.textContent).toContain('ceil($30 ÷ $8.50)')
    await act(async () => {
      button('Use my figure', drill)!.click()
      await flush()
    })
    const input = drill.querySelector<HTMLInputElement>('input[aria-label^="Your figure for Supabase project"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, '5')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await flush()
    })
    await act(async () => {
      button('Save', drill)!.click()
      await flush()
    })
    const [path, init] = mocks.apiFetch.mock.calls[0]
    expect(path).toBe(`/v1/admin/orgs/${ORG}/break-even/overrides`)
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({ projectId: P1, component: 'supabase.project', monthlyUsd: 5 })
  })

  it('members read the lines but get no edit controls', async () => {
    mocks.data.value = { ...DATA, canEdit: false }
    await render()
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    expect(button('Use my figure')).toBeUndefined()
    expect(container.querySelector('[data-testid="break-even-price-form"]')).toBeNull()
  })

  it('names the Supabase project a line is for, when it was read, and where to change it', async () => {
    const bound = line({ inputs: { projects: 2, appsOnProject: 1, projectRef: 'abcdefghijklmnop', observedAt: '2026-11-13T03:00:00Z' } })
    mocks.data.value = { ...DATA, apps: [{ ...ALPHA, lines: [bound, ALPHA.lines[1]], cost: { ...ALPHA.cost, fixed: [bound, ALPHA.lines[1]] } }, BETA] }
    await render()
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    const hints = container.querySelectorAll('[data-testid="break-even-binding"]')
    // Only the Supabase line carries a project; the Mushi AI line does not.
    expect(hints).toHaveLength(1)
    expect(hints[0].textContent).toBe(`Project abcdefghijklmnop · read ${shortDate('2026-11-13')} · Wrong project? Change it in the app’s settings`)
    // The app's Supabase project is set in its own settings (Advanced → Your database); Connected sources has no
    // Supabase source, so the old link to the Spend tab was a dead end.
    expect(hints[0].querySelector('a')!.getAttribute('href')).toBe(`/settings?tab=general&project=${P1}#supabase`)
  })

  it('writes a deduction in the arithmetic as −$0.75, not $-0.75', async () => {
    const lines = [{ label: 'Store and payment fees', formula: 'App Store 100% × 15% = 15%', usd: -0.75 }, ...ALPHA.result.lines]
    mocks.data.value = { ...DATA, apps: [{ ...ALPHA, result: { ...ALPHA.result, lines } }, BETA] }
    await render()
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    const arithmetic = container.querySelector('[data-testid="break-even-arithmetic"]')!.textContent
    expect(arithmetic).toContain('−$0.75')
    expect(arithmetic).not.toContain('$-')
  })

  it("calls the known total the owner's estimate, and the rest not yet imported with the vendors that have no bill", async () => {
    await render()
    const text = container.querySelector('[data-testid="break-even-calibration"]')!.textContent
    expect(text).toContain('Your figure (estimate): $100 a month, set 2026-11-24.')
    expect(text).toContain('$55.00 not yet imported. No imported bill yet from Supabase, or from any vendor with no line.')
    expect(text).not.toMatch(/unattributed|unexplained/)
  })

  it('labels each price with its source: a connector price, the ones entered that it replaces, and an assumed one', async () => {
    const rc: PriceOption = { amount: 3.49, currency: 'USD', period: 'month', amountUsd: 3.49, fx: null, origin: { kind: 'revenuecat', ref: 'example_monthly', asOf: '2026-11-14T00:00:00Z' } }
    const alpha: BreakEvenApp = { ...ALPHA, inputs: { ...ALPHA.inputs, price: { source: 'revenuecat', options: [rc, { ...rc, amount: 29.99, amountUsd: 29.99, period: 'year' }], chosen: rc, enteredUnused: [{ amount: 10, currency: 'USD', period: 'month' }] } } }
    mocks.data.value = { ...DATA, apps: [alpha, BETA] }
    await render()
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    const src = () => container.querySelector('[data-testid="break-even-price-source"]')!.textContent
    expect(src()).toBe(`Price: \$3.49 a month from the RevenueCat current offering (example_monthly, read ${shortDate('2026-11-14')}). Also sold: \$29.99 a year. Your prices (\$10.00 a month) are not used while a connector reads one.`)
    await act(async () => {
      button('Hide', rowOf('Alpha'))!.click()
      button('How?', rowOf('Beta'))!.click()
      await flush()
    })
    expect(src()).toMatch(/^Price: \$8\.00 a month, assumed: .*No connector reads a price for this app and none is set\./)
  })

  it('a pack price targets packs a month, shows the conversion and the payback caveat, and the form saves a list of prices and table prefixes', async () => {
    const pack: BreakEvenApp = {
      ...ALPHA,
      inputs: { ...ALPHA.inputs, prices: [{ amount: 450, currency: 'JPY', period: 'pack' }], price: priceOf('entered', entered({ amount: 450, currency: 'JPY', period: 'pack' })) },
      result: { ...ALPHA.result, unit: 'sale', caveat: 'A pack buys AI use. What that use costs is not counted yet, so the real margin is lower.', target: 9, progress: null, gapPayers: null, gapUsd: null, installs: null, lines: [{ label: 'Target packs a month', formula: 'ceil($30 ÷ $3.62)', usd: 9, unit: 'count' }, { label: 'Payback: months one sale covers', formula: 'floor($9 ÷ $1)', usd: 9, unit: 'months' }] },
    }
    mocks.data.value = { ...DATA, apps: [pack, BETA] }
    await render()
    expect(cell('Alpha', 'break-even-target').textContent).toBe('9 packs/mo')
    await act(async () => {
      button('How?', rowOf('Alpha'))!.click()
      await flush()
    })
    const arithmetic = container.querySelector('[data-testid="break-even-arithmetic"]')!.textContent
    expect(arithmetic).toContain('Target packs a month: ceil($30 ÷ $3.62)9')
    expect(arithmetic).toContain('9 mo')
    expect(container.querySelector('[data-testid="break-even-caveat"]')!.textContent).toMatch(/not counted yet/)
    expect(container.querySelector('[data-testid="break-even-price-source"]')!.textContent).toContain('¥450 a pack (≈ $2.82 at 159.52 per USD, 2026-11-27), your figure.')
    // Add a second price, then save: the API gets the list and the prefixes, not one amount.
    const set = async (el: Element, value: string) => {
      await act(async () => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
        await flush()
      })
    }
    await act(async () => {
      button('Add a price')!.click()
      await flush()
    })
    await set(container.querySelector('input[aria-label="Price 2, amount"]')!, '3.49')
    await set(container.querySelector('select[aria-label="Price 2, paid"]')!, 'lifetime')
    await set(container.querySelector('input[aria-label^="This app\'s table prefixes"]')!, 'al_, al2_')
    await act(async () => {
      button('Save', container.querySelector('[data-testid="break-even-price-form"]')!)!.click()
      await flush()
    })
    const [path, init] = mocks.apiFetch.mock.calls.at(-1)!
    expect(path).toBe(`/v1/admin/orgs/${ORG}/break-even/apps/${P1}`)
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      prices: [{ amount: 450, currency: 'JPY', period: 'pack' }, { amount: 3.49, currency: 'USD', period: 'lifetime' }],
      tablePrefixes: ['al_', 'al2_'],
    })
  })

  it('says how to connect payers: which rail for this app, with a link to Connected sources, also on the total', async () => {
    await render()
    expect(cell('Beta', 'break-even-payers').getAttribute('title')).toContain('connect RevenueCat for App Store and Google Play sales')
    await act(async () => {
      button('How?', rowOf('Beta'))!.click()
      await flush()
    })
    const how = container.querySelector('[data-testid="break-even-payers-connect"]')!
    expect(how.textContent).toContain('To count paying customers, connect RevenueCat')
    expect(how.textContent).not.toContain('Stripe')
    expect(how.querySelector('a')!.getAttribute('href')).toBe('/portfolio?tab=spend#portfolio-connectors')
    // A web-only app is pointed at Stripe instead.
    mocks.data.value = { ...DATA, apps: [{ ...BETA, inputs: { ...BETA.inputs, mix: { appStore: 0, play: 0, stripe: 1 } } }], totals: { ...DATA.totals, payersNow: null } }
    await render()
    expect(cell('Beta', 'break-even-payers').getAttribute('title')).toMatch(/connect Stripe for web sales.*under Spend/)
    const total = container.querySelector('[data-testid="break-even-total"]')!
    expect(total.querySelector('a[href="/portfolio?tab=spend#portfolio-connectors"]')!.textContent).toBe('Not connected: connect')
  })

  it('runs the importer from the card: creates a write key shown once, and the commands carry the team id', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { key: 'mushi_testkey000' } })
    await render()
    const panel = container.querySelector('[data-testid="break-even-importer"]')!
    expect(panel.textContent).toContain('Run the cost importer')
    expect(panel.textContent).toContain(`--org ${ORG}`)
    expect(panel.textContent).toContain('MUSHI_API_KEY=<your importer key>')
    expect(panel.querySelector('[data-testid="break-even-importer-key"]')).toBeNull()
    await act(async () => {
      button('Create an importer key', panel)!.click()
      await flush()
    })
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/mcp/mint-org-key', { method: 'POST', body: JSON.stringify({ scopes: ['mcp:write'], label: 'cost-importer' }) })
    expect(panel.querySelector('[data-testid="break-even-importer-key"]')!.textContent).toContain('mushi_testkey000')
    expect(button('Create an importer key', panel)).toBeUndefined()
  })

  it('an app marked not sold reads Not sold with no target, the headline counts it, and the form saves the choice', async () => {
    const gamma: BreakEvenApp = { ...BETA, name: 'Gamma', inputs: { ...BETA.inputs, notSold: true }, result: { ...BETA.result, state: 'not_sold', target: null, caveat: 'Marked not sold: its cost counts in the team total, and it has no paying-customer target.' } }
    mocks.data.value = { ...DATA, apps: [ALPHA, gamma], totals: { ...DATA.totals, appsNotSold: 1, appsPriceAssumed: 0 } }
    await render()
    expect(cell('Gamma', 'break-even-target').textContent).toBe('Not sold')
    expect(container.querySelector('[data-testid="break-even-headline"]')!.textContent).toContain('1 app not sold')
    expect(container.querySelector('[data-testid="break-even-headline"]')!.textContent).not.toContain('assumed price')
    await act(async () => {
      button('How?', rowOf('Gamma'))!.click()
      await flush()
    })
    expect(container.querySelector('[data-testid="break-even-price-source"]')!.textContent).toBe('Price: none: marked not sold, so this app has no target.')
    expect(container.querySelector('[data-testid="break-even-payers-connect"]')).toBeNull()
    const box = container.querySelector<HTMLInputElement>('[data-testid="break-even-not-sold"]')!
    expect(box.checked).toBe(true)
    await act(async () => {
      box.click()
      await flush()
    })
    await act(async () => {
      button('Save', container.querySelector('[data-testid="break-even-price-form"]')!)!.click()
      await flush()
    })
    expect(JSON.parse(String((mocks.apiFetch.mock.calls.at(-1)![1] as RequestInit).body))).toMatchObject({ notSold: false })
  })

  it('members get no importer key button', async () => {
    mocks.data.value = { ...DATA, canEdit: false }
    await render()
    expect(container.querySelector('[data-testid="break-even-importer"]')).toBeNull()
  })

  it('asks for a bill or the estimator when there is no cost at all', async () => {
    mocks.data.value = { ...DATA, apps: [{ ...BETA, cost: null, lines: [], result: { ...BETA.result, state: 'no_cost' } }], unattributed: { lines: [], usd: 0 }, totals: { ...DATA.totals, appsWithCost: 0, monthlyCostUsd: 0 } }
    await render()
    expect(container.textContent).toContain('Import a bill or run the estimator to set a target')
    expect(container.querySelector('[data-testid="break-even-table"]')).toBeNull()
  })
})
