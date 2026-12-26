/**
 * @vitest-environment jsdom
 *
 * "Map my live site", the first step of an app with no user stories: the form opens with the address
 * Mushi Mushi knows, the crawl it starts opens its draft, and a used-up day says so.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  runs: { runs: [] as unknown[], quota: { runsToday: 0, pagesToday: 0, maxRuns: 5, maxPages: 100 } },
  toast: { success: vi.fn(), error: vi.fn(), push: vi.fn() },
}))
const SITE = { watch: null, suggestedUrl: 'https://shop.example' }
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => ({ data: path.endsWith('/site-watch') ? SITE : mocks.runs, loading: false, error: null, reload: mocks.reload }),
}))

import { MapLiveCard } from './MapLiveCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onDraft = vi.fn()
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
async function render(url = '/inventory?tab=discovery', locked: string | null = null) {
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(MapLiveCard, { projectId: 'p1', locked, first: true, onDraft }))))
}

beforeEach(() => {
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: { runId: 'r1' } })
  mocks.runs = { runs: [], quota: { runsToday: 0, pagesToday: 0, maxRuns: 5, maxPages: 100 } }
  onDraft.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('MapLiveCard', () => {
  it('opens the form from the first step, starts the crawl, and opens its draft when it is written', async () => {
    await render('/inventory?tab=discovery&map=1#map-live')
    expect((document.querySelector('input[type=url]') as HTMLInputElement).value).toBe('https://shop.example')
    await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit())
    const [path, init] = mocks.apiFetch.mock.calls[0]!
    expect(path).toBe('/v1/admin/inventory/p1/map-from-live')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ base_url: 'https://shop.example', max_pages: 20, provider: 'firecrawl', cursor_cloud_refine: false })
    expect(document.querySelector('form')).toBeNull()

    mocks.runs = { ...mocks.runs, runs: [{ id: 'r1', status: 'running', base_url: 'https://shop.example', pages_crawled: 3, proposal_id: null, error_message: null }] }
    await render()
    expect(host.textContent).toContain('3 pages read')
    expect(onDraft).not.toHaveBeenCalled()
    mocks.runs = { ...mocks.runs, runs: [{ id: 'r1', status: 'completed', base_url: 'https://shop.example', pages_crawled: 9, proposal_id: 'd1', error_message: null }] }
    await render()
    expect(onDraft).toHaveBeenCalledTimes(1)
    expect(onDraft).toHaveBeenCalledWith('d1')
  })

  it('says that no answer came once a crawl runs for over 20 minutes', async () => {
    const crawl = (minutes: number) => ({ id: 'r1', status: 'running', base_url: 'https://shop.example', pages_crawled: 3, proposal_id: null, error_message: null, started_at: new Date(Date.now() - minutes * 60_000).toISOString() })
    mocks.runs = { ...mocks.runs, runs: [crawl(5)] }
    await render()
    expect(host.querySelector('[data-testid="map-live-late"]')).toBeNull()
    mocks.runs = { ...mocks.runs, runs: [crawl(21)] }
    await render()
    expect(host.querySelector('[data-testid="map-live-late"]')?.textContent).toContain('No answer for over 20 minutes')
  })

  it('says when today’s budget is used up, and what raises it', async () => {
    mocks.runs = { runs: [], quota: { runsToday: 5, pagesToday: 80, maxRuns: 5, maxPages: 100 } }
    await render()
    expect(button('Map my live site')?.disabled).toBe(true)
    expect(host.querySelector('[data-testid="map-live-spent"] a[href="/settings?tab=general"]')).not.toBeNull()
  })

  it('offers a viewer no crawl, also from the link', async () => {
    await render('/inventory?tab=discovery&map=1', 'Viewers have read-only access.')
    expect(document.querySelector('form')).toBeNull()
    expect(button('Map my live site')).toBeUndefined()
  })
})
