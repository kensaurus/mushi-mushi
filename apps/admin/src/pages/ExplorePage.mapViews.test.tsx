/**
 * @vitest-environment jsdom
 */

/**
 * Every Map view draws its panel (2026-12-02). The Diagram panel was wired
 * into the map content on 2026-10-03, but the page rendered that content
 * only for Graph and Layers, so Map → Diagram showed the tab bar and nothing
 * else in production. Heat (B5) would have shipped the same way.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.startsWith('/v1/admin/explore/stats')
      ? { indexedFiles: 12, withEmbeddings: 12, repoUrl: 'https://github.com/acme/shop' }
      : path
        ? { nodes: [], edges: [] }
        : null,
    loading: false,
    error: null,
    reload: vi.fn(),
    lastFetchedAt: null,
    isValidating: false,
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../components/explore/ExploreDiagramPanel', () => ({
  ExploreDiagramPanel: ({ projectId }: { projectId: string }) => createElement('div', { 'data-testid': 'diagram-panel' }, projectId),
}))
vi.mock('../components/explore/ExploreHeatPanel', () => ({
  ExploreHeatPanel: ({ projectId }: { projectId: string }) => createElement('div', { 'data-testid': 'heat-panel' }, projectId),
}))

import { ExplorePage } from './ExplorePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function renderAt(url: string) {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ExplorePage)))
  })
}

describe('Explore map views', () => {
  it.each([
    ['diagram', 'diagram-panel'],
    ['heat', 'heat-panel'],
  ])('Map → %s draws its panel', async (tab, testId) => {
    await renderAt(`/explore?tab=${tab}&project=p1`)
    expect(container.querySelector('[data-testid="explore-map-controls"]')).not.toBeNull()
    expect(container.querySelector(`[data-testid="${testId}"]`)?.textContent).toBe('p1')
  })
})
