/**
 * @vitest-environment jsdom
 *
 * Report a4076e99: "Check again" on a check made from uploaded screenshots opened the generic setup
 * drawer, which cannot take those screens again. Its button now asks for new screenshots, and the
 * press opens the folder picker itself. These tests follow the click to the file input.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: null }),
  apiFetchMutate: async () => ({ ok: true, data: null }),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.includes('/ux-scorecard') ? state.data : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'mushi-mushi' }] } : null,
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
  local_run_id: '20261209-022101-up01',
  status: 'done',
  started_at: new Date(Date.now() - 12 * DAY).toISOString(),
  platform: 'web',
  capture_source: 'other',
  start_url: null,
  env_url: null,
  siteCheck: null,
  appCapture: null,
  saved: 1,
  counts: { typical: 7, pages: 1 },
}
const show = (run: Record<string, unknown>) => {
  state.data = {
    run,
    runs: [run],
    rows: [{ key: '/credits', label: 'Spend credits', overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} }],
    causes: [],
    reports: [],
    viewport: '1440x900',
    fixesSince: { count: 4, latestAt: new Date().toISOString() },
    moved: null,
  }
  act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/screens'] }, createElement(ScreensPage))))
}

let host: HTMLDivElement
let root: Root
/** The inputs whose file picker was opened, in order. */
let opened: HTMLInputElement[]
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  opened = []
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    if (this.type === 'file') opened.push(this)
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label)

describe('an out-of-date check made from uploaded screenshots', () => {
  it('one press opens the folder picker of the upload form, once', () => {
    show(uploaded)
    const again = byTest('screens-check-again')!
    expect(again.textContent).toBe('Upload new screenshots')
    expect(again.getAttribute('data-button-strength')).toBe('main')
    expect(opened).toEqual([])
    act(() => again.click())
    expect(opened).toHaveLength(1)
    expect(opened[0]!.hasAttribute('webkitdirectory')).toBe(true)
    expect(byTest('screens-add')!.contains(opened[0]!)).toBe(true)
    // Closing the picker without a folder leaves the person on the button that opens it again.
    act(() => void opened[0]!.dispatchEvent(new Event('cancel')))
    expect(document.activeElement?.hasAttribute('data-pick-folder')).toBe(true)
  })

  it('opening the setup drawer another way later does not open the picker by itself', async () => {
    show(uploaded)
    act(() => byTest('screens-check-again')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label*="lose"]')!.click())
    const open = button('Check new screens')!
    await act(async () => open.click())
    expect(byTest('screens-add')).not.toBeNull()
    expect(opened).toHaveLength(1)
  })

  it('a check that stopped early offers the same next step', () => {
    show({ ...uploaded, started_at: new Date(Date.now() - 3_600_000).toISOString(), error: 'Grouping did not finish: This check used all the AI budget held for it when it started.' })
    const again = byTest('screens-stopped-early-again')!
    expect(again.textContent).toBe('Upload new screenshots')
    act(() => again.click())
    expect(opened).toHaveLength(1)
  })

  it.each([
    ['a site check', { start_url: 'https://example.com', capture_source: 'playwright' }],
    ['a phone capture', { platform: 'android', capture_source: 'adb', appCapture: { planned: 5, known: 5 } }],
  ])('%s keeps "Check again" and opens no picker', (_name, over) => {
    show({ ...uploaded, ...over })
    const again = byTest('screens-check-again')!
    expect(again.textContent).toBe('Check again')
    act(() => again.click())
    expect(byTest('screens-add')).not.toBeNull()
    expect(opened).toEqual([])
  })
})
