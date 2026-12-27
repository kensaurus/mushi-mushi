// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const answers = vi.hoisted(() => ({ points: null as unknown }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => ({ data: path.includes('metric-series') ? answers.points : { data: [], total: 0 }, loading: false, error: null, reload: vi.fn() }),
}))

import { SpikesOverview } from './SpikesOverview'

const POINTS = [1, 2, 3].map((n) => ({ metric_name: 'reports.count', ts: `2026-12-0${n}T00:00:00Z`, value: n, dimension: null }))
let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
})

describe('SpikesOverview', () => {
  // The route sends only `data`, so the console hands over the bare array: the charts never drew.
  it.each([['a bare list', POINTS], ['a list with a total', { data: POINTS, total: 3 }]])('draws the metrics from %s', async (_name, points) => {
    answers.points = points
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root!.render(<MemoryRouter><SpikesOverview projectId="p1" /></MemoryRouter>))
    expect(host.querySelector('[data-testid="spikes-overview"]')?.textContent).toContain('reports.count')
  })
})
