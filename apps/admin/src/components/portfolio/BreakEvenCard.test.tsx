/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/portfolio/BreakEvenCard.test.tsx
 * PURPOSE: The break-even card (ADR 0098) says "Not connected" instead of 0
 *          paying customers, marks an estimate with its confidence, shows the
 *          formula lines behind every number, lets owners and admins set their
 *          own figure (members only read), shows the unexplained residual,
 *          and asks for a bill or the importer when there is no cost at all.
 *          Every figure is made up.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BreakEvenApp, BreakEvenResponse, CostLine } from '../../lib/breakEvenTypes'

const ORG = '0000000a-0000-4000-8000-000000000000'
const P1 = '1000000a-0000-4000-8000-000000000000'
const P2 = '1000000b-0000-4000-8000-000000000000'

const line = (p: Partial<CostLine>): CostLine => ({
  projectId: P1, component: 'supabase.project', vendor: 'supabase', kind: 'fixed', label: 'Supabase project', monthlyUsd: 20, formula: 'Assumed Pro plan', inputs: {}, source: 'assumption', confidence: 'low', asOf: '2026-11-14T00:00:00Z', origin: 'estimator', share: null, ...p,
})

const fee = { value: 0.15, unit: 'fraction', url: 'https://example.test/fees', quote: 'q', readDate: '2026-12-02' }

const ALPHA: BreakEvenApp = {
  projectId: P1,
  name: 'Alpha',
  inputs: { priceUsd: 10, period: 'month', mix: { appStore: 1, play: 0, stripe: 0 }, mixSet: true, stripeFxShare: 0, category: 'business', conversionOverride: null, updatedAt: null },
  cost: { monthlyUsd: 30, confidence: 'low', estimated: true, fixed: [line({}), line({ component: 'llm.mushi', vendor: 'mushi', label: 'Mushi AI on this app', monthlyUsd: 10, source: 'measured', confidence: 'high' })], variable: null },
  lines: [line({}), line({ component: 'llm.mushi', vendor: 'mushi', label: 'Mushi AI on this app', monthlyUsd: 10, source: 'measured', confidence: 'high' })],
  superseded: [],
  result: {
    state: 'short', monthlyCostUsd: 30, net: null, variableUsd: 0, marginUsd: 8.5, target: 4, p90Target: null,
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
  inputs: { ...ALPHA.inputs, priceUsd: null },
  cost: { monthlyUsd: 12, confidence: 'high', estimated: false, fixed: [line({ projectId: P2, source: 'measured', confidence: 'high', monthlyUsd: 12 })], variable: null },
  lines: [line({ projectId: P2, source: 'measured', confidence: 'high', monthlyUsd: 12 })],
  result: { ...ALPHA.result, state: 'no_price', target: null, payers: { state: 'unknown', reason: 'Not connected', sources: [{ source: 'revenuecat', state: 'not_connected', reason: 'RevenueCat is not connected.' }] }, gapPayers: null, gapUsd: null, progress: null, installs: null, lines: [] },
}

const DATA: BreakEvenResponse = {
  organizationId: ORG,
  asOf: '2026-11-15T00:00:00Z',
  canEdit: true,
  apps: [ALPHA, BETA],
  unattributed: { lines: [line({ projectId: null, component: 'domains', label: 'Domains', monthlyUsd: 3 })], usd: 3 },
  totals: { monthlyCostUsd: 45, appsWithCost: 2, payersNow: 1, target: 4, appsWithTarget: 1, appsNever: 0, appsNoPrice: 1, gapUsd: 21.5 },
  calibration: { knownMonthlyUsd: 100, attributedUsd: 45, residualUsd: 55 },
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

  it('says Not connected and Set a price, never 0 or a made-up target', async () => {
    await render()
    expect(cell('Beta', 'break-even-payers').textContent).toBe('Not connected')
    expect(cell('Beta', 'break-even-payers').getAttribute('data-state')).toBe('muted')
    expect(cell('Beta', 'break-even-target').textContent).toBe('Set a price')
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
    expect(hints[0].textContent).toBe('Project abcdefghijklmnop · read 2026-11-13 · Wrong project? Change it')
    expect(hints[0].querySelector('a')!.getAttribute('href')).toBe(`/settings?project=${P1}&tab=general`)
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

  it('shows what no line explains against the known monthly total', async () => {
    await render()
    expect(container.querySelector('[data-testid="break-even-calibration"]')!.textContent).toContain('$55.00 unattributed')
  })

  it('asks for a bill or the estimator when there is no cost at all', async () => {
    mocks.data.value = { ...DATA, apps: [{ ...BETA, cost: null, lines: [], result: { ...BETA.result, state: 'no_cost' } }], unattributed: { lines: [], usd: 0 }, totals: { ...DATA.totals, appsWithCost: 0, monthlyCostUsd: 0 } }
    await render()
    expect(container.textContent).toContain('Import a bill or run the estimator to set a target')
    expect(container.querySelector('[data-testid="break-even-table"]')).toBeNull()
  })
})
