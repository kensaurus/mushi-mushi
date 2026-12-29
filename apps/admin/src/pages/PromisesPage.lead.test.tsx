/**
 * @vitest-environment jsdom
 */

/**
 * Promises starts with the first promise that needs you (2026-12-25): its number, its target and its days,
 * and the page's one filled button, which opens that promise in the table. When every promise is kept, the
 * table is the page. Each number with a scale has its ruler; one without a target has none.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromiseHealthData, PromiseHealthMetric, PromiseHealthRow } from '../lib/promiseHealth'
import { PromisesPage } from './PromisesPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({ health: null as unknown }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.includes('/promise-health') ? h.health : null, loading: false, error: null, reload: () => {} }),
}))

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
const metric = (id: string, over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({ id, computed: true, unit: 'count', value: 0, of: 50, windowDays: 30, lastAt: day(0), producedLately: true, state: 'ok', ...over })
const row = (promise: PromiseHealthRow['promise'], metrics: PromiseHealthMetric[]): PromiseHealthRow => ({ promise, state: 'ok', measured: 1, total: metrics.length, metrics })
const told = row('N4', [metric('told_fixed_before_live', {})])
const untold = row('N3', [metric('closed_untold', { value: 11, of: 64, state: 'needs_you' }), metric('reporter_told', { unit: 'share', value: 0.8, of: 64 })])
const health = (promises: PromiseHealthRow[], trends: PromiseHealthData['trends'] = {}): PromiseHealthData => ({ projectId: 'p1', generatedAt: day(0), freshDays: 7, promises, trends })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const show = async (data: PromiseHealthData) => {
  h.health = data
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(PromisesPage))))
}
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
const metricsShown = () => [...host.querySelectorAll('[data-testid="promises-row"]')].map((r) => r.getAttribute('data-metric'))

describe('Promises, the one that needs you', () => {
  it('leads with its number, target and days, and its button opens it in the table', async () => {
    await show(health([told, untold], { closed_untold: [3, 2, 1].map((n) => ({ day: day(n).slice(0, 10), value: 8 })) }))
    const lead = byTest('promises-broken')!
    expect(lead.textContent).toContain('Closed without a fix or a word: 11 of 64')
    expect(lead.textContent).toContain('Target: 0 reports.')
    expect(lead.querySelector('[data-testid="promise-trend"]')?.getAttribute('data-points')).toBe('4')
    expect(filled()).toEqual(['Open this goal'])
    expect(metricsShown()).not.toContain('reporter_told')
    await act(async () => byTest('promises-open-broken')!.click())
    expect(metricsShown()).toContain('reporter_told')
  })

  it('names a miss the card does not show, once, without the target of another number', async () => {
    const vitals = ['visit_lcp_p75', 'visit_inp_p75', 'visit_cls_p75'].map((id) => metric(id, { unit: 'ms', value: null, of: 0, windowDays: 7, lastAt: null, producedLately: false, state: 'not_checked', notMeasuredReason: 'empty_window' }))
    const rage = metric('rage_clicks_per_1000_sessions', { unit: 'rate', value: 0, of: 20, windowDays: 7, lastAt: day(5), producedLately: true })
    // Old data alone is no miss: nothing leads.
    await show(health([row('N2', [...vitals, rage])]))
    expect(byTest('promises-broken')).toBeNull()
    const jumps = metric('visit_cls_p75', { unit: 'score', value: 0.4, of: 60, windowDays: 7, producedLately: true, state: 'needs_you' })
    await show(health([row('N2', [...vitals.slice(0, 2), jumps, rage])]))
    const text = byTest('promises-broken')!.textContent!
    expect(text).toContain('misses its target')
    expect(text.split('Is the app quick').length - 1).toBe(1)
    expect(text).not.toContain('Target:')
  })

  it('says nothing of the kind when all are kept, and has no filled button then', async () => {
    await show(health([told]))
    expect(byTest('promises-broken')).toBeNull()
    expect(filled()).toEqual([])
    expect(byTest('promises-states')?.textContent).toContain('Meets target')
  })

  it('draws a ruler for a number with a scale and a target, and none for a number without a target', async () => {
    await show(health([untold, row('N5', [metric('body_reports', { value: 6 })])]))
    const ruler = (id: string) => host.querySelector(`[data-testid="promises-row"][data-metric="${id}"] [role="img"][aria-label*="target"]`)?.getAttribute('aria-label') ?? null
    expect(ruler('closed_untold')).toBe('11 of 64, target 0 reports')
    expect(ruler('body_reports')).toBeNull()
  })

  it('says what the fixes nobody confirmed are, because Home no longer does', async () => {
    const shipped = metric('confirmed_after_ship', { unit: 'share', value: 9 / 21, of: 21, detail: { confirmed: 9, shipped: 21, came_back: 1, not_seen: 5, no_chance: 6 } })
    await show(health([row('N4', [shipped])]))
    expect(host.querySelector('[data-metric="confirmed_after_ship"]')?.textContent).toContain('1 came back · 5 checked, not seen again · 6 too new to check')
  })
})
