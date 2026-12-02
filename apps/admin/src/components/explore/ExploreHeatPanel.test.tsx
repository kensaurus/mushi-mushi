/**
 * Map → Heat panel (B5, 2026-12-02): loads /codebase/heat, draws one folder
 * as tiles, opens folders, and lists a file's open reports with links to
 * them. An empty index says so instead of drawing an empty box.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))

import { ExploreHeatPanel } from './ExploreHeatPanel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const HEAT = {
  paths: ['app/cart/Cart.tsx', 'app/cart/price.ts', 'app/home/Home.tsx', 'lib/db.ts'],
  lines: [300, 100, 200, 50],
  reports: [1, 0, 0, 0],
  fixes: [0, 0, 0, 2],
  findings: [0, 0, 0, 0],
  report_list: [{ id: 'rep-1', summary: 'Cart total is wrong', severity: 'high', status: 'new', paths: [0] }],
  unplaced_reports: 2,
  source: 'file_graph',
  window_days: 90,
  considered: { reports: 3, fixes: 1, findings: 0 },
}

async function render(data: unknown) {
  apiFetch.mockResolvedValue({ ok: true, data })
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ExploreHeatPanel, { projectId: 'p1', repoUrl: 'https://github.com/acme/shop' })))
  })
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found')
  act(() => (el as HTMLElement).click())
}

describe('ExploreHeatPanel', () => {
  it('draws the top folders, opens one, and lists a file\'s open reports', async () => {
    await render(HEAT)
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/codebase/heat', { cache: 'no-store' })
    expect(container.textContent).toContain('1 open report on files, 2 not on any file')
    expect(container.textContent).not.toContain('some files missing')
    const folders = [...container.querySelectorAll('[data-testid="heat-tile-folder"]')]
    expect(folders.map((b) => b.getAttribute('aria-label')?.split(' · ')[0])).toEqual(['app', 'lib'])

    click(folders[0])
    // app holds cart/ and home/; the crumb shows where we are.
    expect(container.querySelector('nav[aria-label="Folder"]')?.textContent).toContain('app')
    click(container.querySelector('[aria-label^="app/cart ·"]'))
    const files = [...container.querySelectorAll('[data-testid="heat-tile-file"]')]
    expect(files.map((b) => b.getAttribute('aria-label')?.split(' · ')[0])).toEqual(['app/cart/Cart.tsx', 'app/cart/price.ts'])

    click(files[0])
    const panel = container.querySelector('[data-testid="explore-heat-file"]')!
    expect(panel.querySelector('a[href="/reports/rep-1"]')?.textContent).toBe('Cart total is wrong')
    expect(panel.querySelector('a[href^="https://github.com/acme/shop/blob/"]')).not.toBeNull()

    // Back to the root from the crumb.
    click([...container.querySelectorAll('nav[aria-label="Folder"] button')].find((b) => b.textContent === 'All files'))
    expect(container.querySelectorAll('[data-testid="heat-tile-folder"]')).toHaveLength(2)
  })

  it('lists the hottest files with their bug and fix counts', async () => {
    await render(HEAT)
    const hot = container.querySelector('[data-testid="explore-heat-hot"]')!
    expect([...hot.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Cart.tsx1 bug', 'db.ts2 fixes'])
  })

  it('says when the map could not read the whole index', async () => {
    await render({ ...HEAT, source: 'index_rows', partial: true })
    expect(container.textContent).toContain('some files missing until the next Analyze')
  })

  it('says the index is empty instead of drawing an empty box', async () => {
    await render({ ...HEAT, paths: [], lines: [], reports: [], fixes: [], findings: [], report_list: [] })
    expect(container.textContent).toContain('Nothing indexed yet')
    expect(container.querySelector('[data-testid="explore-heat-map"]')).toBeNull()
  })

  it('shows the error with a retry', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { message: 'boom' } })
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ExploreHeatPanel, { projectId: 'p1' })))
    })
    expect(container.textContent).toContain('boom')
  })
})
