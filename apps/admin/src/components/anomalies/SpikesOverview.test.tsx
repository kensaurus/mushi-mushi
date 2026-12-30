// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const answers = vi.hoisted(() => ({ points: null as unknown, spikes: { data: [], total: 0 } as unknown, spikesError: null as string | null }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => {
    const spikes = path.includes('/anomalies')
    return { data: path.includes('metric-series') ? answers.points : spikes ? answers.spikes : { data: [], total: 0 }, loading: false, error: spikes ? answers.spikesError : null, reload: vi.fn() }
  },
}))

import { metricName, SpikesOverview } from './SpikesOverview'

const POINTS = [1, 2, 3].map((n) => ({ metric_name: 'reports.count', ts: `2026-12-0${n}T00:00:00Z`, value: n, dimension: null }))
let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
  answers.spikes = { data: [], total: 0 }
  answers.spikesError = null
})

async function show(openCount?: number) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(<MemoryRouter><SpikesOverview projectId="p1" openCount={openCount} onConfirm={async () => {}} onDismiss={async () => {}} /></MemoryRouter>))
  return host
}

describe('SpikesOverview', () => {
  // The route sends only `data`, so the console hands over the bare array: the charts never drew.
  it.each([['a bare list', POINTS], ['a list with a total', { data: POINTS, total: 3 }]])('draws the metrics from %s', async (_name, points) => {
    answers.points = points
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root!.render(<MemoryRouter><SpikesOverview projectId="p1" /></MemoryRouter>))
    expect(host.querySelector('[data-testid="spikes-overview"]')?.textContent).toContain('reports.count')
  })

  it('says that no jump waits, and gives a calm number one line with its first and newest value', async () => {
    answers.points = POINTS
    const host = await show()
    expect(host.querySelector('h2')?.textContent).toBe('No sudden jump to check')
    const line = host.querySelector('[data-testid="spikes-line"] summary')
    expect(line?.textContent).toBe('reports.count13')
    expect(line?.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe('from 1 to 3')
  })

  it('draws a number with an open jump large, with its two answers', async () => {
    answers.points = POINTS
    answers.spikes = { data: [{ id: 's1', metric_name: 'reports.count', detected_at: '2026-12-03T00:00:00Z', value: 3, status: 'open', method: 'z-score' }], total: 1 }
    const host = await show()
    expect(host.querySelector('h2')?.textContent).toBe('1 sudden jump to check')
    expect(host.querySelector('[data-testid="spikes-line"]')).toBeNull()
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Confirm', 'Dismiss'])
  })

  // The charts hold the newest 500 values; a jump on a number that went quiet is in none of them.
  it('counts a waiting jump on a number with no values here, and says where it is', async () => {
    answers.points = POINTS
    answers.spikes = { data: [{ id: 's9', metric_name: 'checkout.latency', detected_at: '2026-11-03T00:00:00Z', value: 900, status: 'open', method: 'z-score' }], total: 1 }
    const host = await show(1)
    expect(host.querySelector('h2')?.textContent).toBe('1 sudden jump to check')
    expect(host.querySelector('[data-testid="spikes-elsewhere"]')?.textContent).toBe('1 jump to check is on a number not drawn here. See the Spikes tab.')
  })

  it('counts the open jumps the page counted when the newest 200 jumps hold none of them', async () => {
    answers.points = POINTS
    answers.spikes = { data: Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, metric_name: 'reports.count', detected_at: '2026-12-03T00:00:00Z', value: 3, status: 'dismissed', method: 'z-score' })), total: 204 }
    const host = await show(4)
    expect(host.querySelector('h2')?.textContent).toBe('4 sudden jumps to check')
    expect(host.querySelector('[data-testid="spikes-elsewhere"]')?.textContent).toBe('4 jumps to check are on numbers not drawn here. See the Spikes tab.')
  })

  it('believes a complete list over an older count: the jump was settled a moment ago', async () => {
    answers.points = POINTS
    answers.spikes = { data: [{ id: 's1', metric_name: 'reports.count', detected_at: '2026-12-03T00:00:00Z', value: 3, status: 'confirmed', method: 'z-score' }], total: 1 }
    const host = await show(1)
    expect(host.querySelector('h2')?.textContent).toBe('No sudden jump to check')
    expect(host.querySelector('[data-testid="spikes-elsewhere"]')).toBeNull()
  })

  it('does not say that nothing jumped when the jumps were confirmed or dismissed', async () => {
    answers.points = POINTS
    answers.spikes = { data: [{ id: 's1', metric_name: 'reports.count', detected_at: '2026-12-03T00:00:00Z', value: 3, status: 'confirmed', method: 'z-score' }], total: 1 }
    const host = await show(0)
    expect(host.querySelector('h2')?.textContent).toBe('No sudden jump to check')
    expect(host.querySelector('[data-testid="spikes-elsewhere"]')).toBeNull()
  })

  it('gives the dates as a range: two numbers need not start and end on the same days', async () => {
    answers.points = [...POINTS, ...[8, 9].map((n) => ({ metric_name: 'signups', ts: `2026-12-0${n}T00:00:00Z`, value: n, dimension: null }))]
    const host = await show(0)
    expect(host.textContent).not.toContain('Each number on')
    expect(host.querySelector('[data-testid="spikes-range"]')?.textContent).toMatch(/^Values from .+ to .+: each number's first and newest\. Open one for its chart\.$/)
  })

  it('never says that nothing jumped when the jumps could not be read', async () => {
    answers.points = POINTS
    answers.spikes = null
    answers.spikesError = 'down'
    const host = await show()
    expect(host.querySelector('h2')?.textContent).toBe('Your numbers')
    expect(host.textContent).not.toContain('No sudden jump')
  })

  it('names a goal number in words, and leaves an app\'s own metric as it was sent', () => {
    expect(metricName('promise.ambiguous_veto')).toBe('Unclear diagnoses shipped')
    expect(metricName('promise.brand_new')).toBe('promise.brand_new')
    expect(metricName('checkout.latency')).toBe('checkout.latency')
  })
})
