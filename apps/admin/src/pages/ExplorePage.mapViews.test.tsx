/**
 * @vitest-environment jsdom
 */

/**
 * Every Map view draws its panel (2026-12-02). The Diagram panel was wired
 * into the map content on 2026-10-03, but the page rendered that content
 * only for Graph and Layers, so Map → Diagram showed the tab bar and nothing
 * else in production. Heat (B5) would have shipped the same way.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The stats route's ready label (project-codebase.ts), as a partial index words it. */
const PARTIAL_LABEL = 'Partly indexed: 5,000 of 5,341 files indexed (plan limit 5,000). Answers only see those files.'
const statsState = vi.hoisted(() => ({ label: '', coverage: null as { state: string } | null }))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.startsWith('/v1/admin/explore/stats')
      ? {
          hasAnyProject: true,
          projectId: 'p1',
          topPriority: 'ready',
          topPriorityLabel: statsState.label,
          indexCoverage: statsState.coverage,
          codebaseIndexEnabled: true,
          indexedFiles: 12,
          withEmbeddings: 12,
          repoUrl: 'https://github.com/acme/shop',
          layers: { ui: 4, lib: 3, backend: 2, test: 1, config: 1, other: 1 },
        }
      : path
        ? { nodes: [], edges: [], layers: { ui: 4, lib: 3, backend: 2, test: 1, config: 1, other: 1 }, total_files: 12 }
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
  PageHeaderBar: ({ title, strip }: { title: string; strip?: ReactNode }) => createElement('div', null, createElement('h1', null, title), strip),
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
  statsState.label = PARTIAL_LABEL
  statsState.coverage = null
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

describe('Explore, full at the plan limit with few files left out (2026-12-30)', () => {
  it('Summary says how many files answers do not see, without a warning', async () => {
    statsState.label = '5,000 of 5,021 code files, the most your plan keeps. Answers do not see the other 21.'
    statsState.coverage = { state: 'capped' }
    await renderAt('/explore?tab=overview&project=p1')
    const banner = container.querySelector('[data-status-banner]')!
    expect(banner.textContent).toContain('Answers do not see the other 21.')
    expect(banner.getAttribute('data-tone')).toBe('ok')
  })
})

/**
 * At 390 px the canvas sat below the fold (before-shots 2026-12-02): a five-line
 * banner, the readout, open folders, two rows of layer chips, a filename box and
 * Diff impact all stacked above it. On a phone they fold into one Filters row.
 */
describe('Explore map controls on a phone', () => {
  const realMatchMedia = window.matchMedia
  afterEach(() => {
    window.matchMedia = realMatchMedia
  })
  function setWidth(phone: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: phone && query === '(max-width: 640px)',
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }
  const filtersButton = () =>
    [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) =>
      b.textContent?.startsWith('Filters'),
    )
  const filenameBox = () => container.querySelector('input[aria-label="Filter files by name"]')
  const chip = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((b) => b.textContent?.endsWith(label))

  it('folds chips, filename box and Diff impact into one closed Filters row', async () => {
    setWidth(true)
    await renderAt('/explore?tab=layers&project=p1')
    expect(container.querySelector('[data-testid="explore-map-controls-compact"]')).not.toBeNull()
    expect(filenameBox()).toBeNull()
    expect(chip('UI')).toBeUndefined()
    expect(container.textContent).not.toContain('Diff impact')
    // The readout rides in the row itself.
    expect(filtersButton()?.textContent).toMatch(/files · \d+ links?/)

    await act(async () => filtersButton()!.click())
    expect(filenameBox()).not.toBeNull()
    expect(chip('UI')).toBeDefined()
  })

  it('marks the closed row while a filter narrows the map', async () => {
    setWidth(true)
    await renderAt('/explore?tab=layers&project=p1')
    await act(async () => filtersButton()!.click())
    await act(async () => chip('UI')!.click())
    await act(async () => filtersButton()!.click())
    expect(filenameBox()).toBeNull()
    expect(filtersButton()?.textContent).toMatch(/on$/)
  })

  it('keeps one short coverage line in the banner on a phone map view', async () => {
    // Answers only cover the indexed files, so a partial index still says so;
    // only the second sentence and the plan-limit aside go (team lead, 2026-12-02).
    statsState.label = PARTIAL_LABEL
    setWidth(true)
    await renderAt('/explore?tab=layers&project=p1')
    expect(container.textContent).toContain('Partly indexed: 5,000 of 5,341 files.')
    expect(container.textContent).not.toContain('Answers only see those files')
    expect(container.textContent).not.toContain('plan limit')
  })

  it('shows no counts line on a phone map view when the index is complete', async () => {
    statsState.label = '12 files ready · 12 search chunks embedded.'
    setWidth(true)
    await renderAt('/explore?tab=layers&project=p1')
    expect(container.textContent).not.toContain('files ready')
  })

  it('keeps the full controls and banner on a wide screen', async () => {
    setWidth(false)
    await renderAt('/explore?tab=layers&project=p1')
    expect(container.querySelector('[data-testid="explore-map-controls-compact"]')).toBeNull()
    expect(filenameBox()).not.toBeNull()
    expect(chip('UI')).toBeDefined()
    expect(container.textContent).toContain('Diff impact')
    expect(container.textContent).toContain(PARTIAL_LABEL)
  })
})

/**
 * Index is not in the section switcher until it is open (one console mode). The live
 * e2e run (2026-12-05) found `?tab=index` and the "Open Index tab" button showing the Index panel
 * with no section selected, so the user could not tell where they were.
 */
describe('Explore Index section', () => {
  const sectionRadios = () =>
    [...container.querySelectorAll<HTMLElement>('[role="tablist"][aria-label="Explore sections"] [role="tab"]')]

  it('selects Index in the switcher when Index is open', async () => {
    await renderAt('/explore?tab=index&project=p1')
    const checked = sectionRadios().filter((r) => r.getAttribute('aria-selected') === 'true')
    expect(checked.map((r) => r.textContent?.trim())).toEqual(['Index'])
  })

  it('keeps Index out of the switcher on the other sections', async () => {
    await renderAt('/explore?tab=search&project=p1')
    expect(sectionRadios().map((r) => r.textContent?.trim())).not.toContain('Index')
  })
})
