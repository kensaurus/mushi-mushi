/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ScreensPage.uploaded-again.test.tsx
 * PURPOSE: An out-of-date check made from uploaded screenshots. "Check again"
 *          opened Set up checks, which cannot repeat an upload: the action
 *          now says "Upload new screenshots" and opens the folder picker.
 *          A website check keeps "Check again".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async () => ({ ok: true, data: null }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.includes('/ux-scorecard') ? state.data : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'glot.it' }] } : null,
    loading: false,
    error: null,
    isValidating: false,
    reload: () => {},
    lastFetchedAt: null,
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never) }
})

import { ScreensPage } from './ScreensPage'

const DAY = 86_400_000
const uploaded = {
  local_run_id: '20261201-090000-upld',
  status: 'done',
  started_at: new Date(Date.now() - 12 * DAY).toISOString(),
  platform: 'android',
  capture_source: 'other',
  start_url: null,
  env_url: null,
  siteCheck: null,
  appCapture: null,
  saved: 2,
  counts: { typical: 4, pages: 2 },
}
const scorecard = (run: Record<string, unknown>) => ({
  run,
  runs: [run],
  rows: [
    { key: 'home', label: 'Home', overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} },
    { key: 'settings', label: 'Settings', overall: 4, issues: [], history: [], sameAs: null, scores: {}, why: {} },
  ],
  causes: [],
  reports: [],
  viewport: '390x844',
  fixesSince: { count: 9, latestAt: new Date().toISOString() },
  moved: null,
})

let host: HTMLDivElement
let root: Root
let path = ''
function Where() {
  path = `${useLocation().pathname}${useLocation().search}`
  return null
}
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})
const mount = () => act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(ScreensPage), createElement(Where))))
const again = () => document.querySelector<HTMLElement>('[data-testid="screens-check-again"]')!

describe('an out-of-date check made from uploaded screenshots', () => {
  // mushi-report: a4076e99-2bc4-4a6b-ba1f-39b16c4c6caa
  it('names the next step, Upload new screenshots, and opens the folder picker', async () => {
    state.data = scorecard(uploaded)
    mount()
    expect(again().textContent).toBe('Upload new screenshots')
    const opened: HTMLInputElement[] = []
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      opened.push(this)
    })
    act(() => again().click())
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    expect(path).toContain('view=add')
    expect(document.activeElement?.hasAttribute('data-pick-folder')).toBe(true)
    // The folder window itself, not only the drawer that holds the button.
    expect(opened).toHaveLength(1)
    expect(opened[0]!.type).toBe('file')
    expect(opened[0]!.hasAttribute('webkitdirectory')).toBe(true)
  })

  it('a website check keeps Check again', () => {
    state.data = scorecard({ ...uploaded, platform: 'web', start_url: 'https://glot.it/', capture_source: 'other' })
    mount()
    expect(again().textContent).toBe('Check again')
  })
})
