/**
 * @vitest-environment jsdom
 *
 * What the credit bought (owner's request, 2026-12-17): one funnel of pull requests per account, the two
 * pools never added, what no run claims shown, "at most" per shipped fix, and an unread meter said so.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreditBoughtSection } from './CreditBoughtSection'
import { measuredWords, type AccountBought, type CreditBoughtData } from '../../lib/creditBought'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const pool = (meter: number, write: number, review: number, plan: number, perShipped: number | null, notMeasured = false) => ({
  runs: { measured: 10, notMeasured: notMeasured ? 30 : 0 },
  untrusted: notMeasured ? 56.1 : 0,
  notMeasured,
  meter,
  byRole: { write, review, plan },
  measured: write + review + plan,
  unclaimed: Math.max(0, meter - write - review - plan),
  perShipped,
})
const account: AccountBought = {
  keyId: 'k1',
  label: 'kensaurus',
  period: { from: '2026-11-19T00:00:00Z', to: '2026-12-19T00:00:00Z' },
  pools: { first: pool(100, 24.9, 0, 1.3, 1.4), other: pool(100, 0, 67.5, 0, 3.8) },
  runs: { write: { routed: 42, measured: 42, endUnknown: 0, tooLow: 0 }, review: { routed: 94, measured: 94, endUnknown: 0, tooLow: 0 }, plan: { routed: 42, measured: 14, endUnknown: 2, tooLow: 3 } },
  funnel: { attempts: 42, noPr: 4, written: 36, approved: 20, shipped: 18, confirmed: 3 },
  stuck: { approvedNotMerged: 2, waitingForOwner: 5, closedUnmerged: 7 },
}
const data: CreditBoughtData = { accounts: [account, { ...account, keyId: 'k2', label: 'spare', period: null, pools: null }], notRouted: { attempts: 99, prs: 16 } }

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
const q = (sel: string) => container.querySelector<HTMLElement>(sel)

describe('CreditBoughtSection', () => {
  it('one funnel of pull requests, each pool apart, the stuck ones linked', async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(CreditBoughtSection, { data }))))
    const funnel = q('[data-testid="credit-bought-funnel"]')!
    expect([...funnel.querySelectorAll('[data-step]')].map((s) => s.textContent)).toEqual(['36written', '20approved', '18shipped', '3confirmed'])
    // One scale for all four bars: the pull requests written are the whole (2026-12-25).
    expect([...funnel.querySelectorAll<HTMLElement>('[data-bar]')].map((b) => Math.round(parseFloat(b.style.width)))).toEqual([100, 56, 50, 8])
    const pools = [...container.querySelectorAll('[data-testid="credit-bought-pool"]')]
    expect(pools.map((p) => p.getAttribute('data-pool'))).toEqual(['first', 'other'])
    expect(pools[1]!.textContent).toContain('100% of the plan usedat most 3.8 points of the plan per shipped fix')
    expect(pools[1]!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Reviewing fixes 67.5')
    expect(pools[1]!.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('Not linked to a run 32.5')
    expect([...container.querySelectorAll('[data-stuck]')].map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Approved, not merged 2', '/fixes?status=review_merge'],
      ['Waiting for you 5', '/sign-offs'],
      ['Closed without merging 7', '/fixes?view=attempts'],
    ])
    expect(q('[data-read="no"]')!.textContent).toBe('spare: its meter was not read yet')
    expect(q('[data-testid="credit-bought-not-routed"]')!.textContent).toContain('99 fix runs (16 pull requests) with no routing record')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('says how much was measured, the gaps first', () => {
    expect(measuredWords(account.runs)).toBe('Measured: 14 of 42 planning runs, 42 of 42 writing fixes runs, 94 of 94 reviewing fixes runs, 5 marked unreliable')
  })

  it('a pool whose runs are mostly not measured shows no split and no per-fix credit', async () => {
    const a = { ...account, pools: { first: pool(100, 1, 0, 0, 0.1, true), other: account.pools!.other } }
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(CreditBoughtSection, { data: { accounts: [a], notRouted: { attempts: 0, prs: 0 } } }))))
    const first = container.querySelector('[data-pool="first"]')!
    expect(first.querySelector('[data-testid="credit-bought-pool-not-measured"]')!.textContent).toBe('Not measured: 56.1 of its points are on runs with no stored end')
    expect(first.querySelector('[role="img"]')).toBeNull()
    expect(first.textContent).not.toContain('per shipped fix')
  })
})
