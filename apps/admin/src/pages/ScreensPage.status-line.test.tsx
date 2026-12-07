/**
 * @vitest-environment jsdom
 *
 * FILE: ScreensPage.status-line.test.tsx
 * PURPOSE: The Screens overview has one status line and one main action.
 *          A count chip that hides the open screen closes its review.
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
const run = (startedAt: string) => ({
  local_run_id: '20261121-130357-tfwt',
  status: 'done',
  started_at: startedAt,
  platform: 'web',
  start_url: 'https://kensaur.us/mushi-mushi/admin/',
  env_url: null,
  saved: 2,
  counts: { typical: 7, pages: 2 },
})
const scorecard = (over: Record<string, unknown> = {}) => {
  const r = run(new Date(Date.now() - 12 * DAY).toISOString())
  return {
    run: r,
    runs: [r],
    rows: [
      { key: '/credits', label: 'Spend credits', overall: 3, issues: [], history: [], sameAs: null, scores: {}, why: {} },
      { key: '/ci', label: 'CI runners', overall: 4, issues: [], history: [], sameAs: null, scores: {}, why: {} },
    ],
    causes: [],
    reports: [],
    viewport: '1440x900',
    fixesSince: { count: 48, latestAt: new Date().toISOString() },
    moved: null,
    ...over,
  }
}

let host: HTMLDivElement
let root: Root
let path = ''
function Where() {
  const l = useLocation()
  path = `${l.pathname}${l.search}`
  return null
}
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  path = ''
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = (search = '') => act(() => root.render(createElement(MemoryRouter, { initialEntries: [`/screens${search}`] }, createElement(ScreensPage), createElement(Where))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('one status line above the screens', () => {
  it('puts budget, launch, stopped early and out of date on one line with one action', () => {
    const r = {
      ...run(new Date(Date.now() - 12 * DAY).toISOString()),
      error: 'Grouping did not finish: This check used all the AI budget held for it when it started.',
    }
    state.data = scorecard({
      run: r,
      runs: [r],
      unscored: [
        { key: '/un', label: 'Unscored page', status: 'blocked', note: null, budgetLeft: true },
        { key: '/home2', label: 'Home two', status: 'blocked', note: null, looksLikeHome: true },
      ],
    })
    mount()
    const bars = [...host.querySelectorAll('[role="status"]')].filter((el) => el.className.includes('border-l-2'))
    expect(bars).toHaveLength(1)
    const lead = bars[0]!
    expect(lead.textContent).toContain('Your last check is 12 days old')
    expect(lead.textContent).toContain('stopped early')
    expect(lead.textContent).toMatch(/not scored/i)
    expect(lead.textContent).toMatch(/looks like the launch screen/)
    const buttons = [...lead.querySelectorAll('button')]
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.textContent).toBe('Check again')
    // The one filled button (ADR 0130: strength, not a colour class).
    expect(buttons[0]!.getAttribute('data-button-strength')).toBe('main')
    const header = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Check new screens')!
    expect(header.getAttribute('data-button-strength')).not.toBe('main')
  })
})

describe('a filter that hides the open screen', () => {
  it('clears the screen and the finding, and leaves them when the screen stays', () => {
    state.data = scorecard({
      run: run(new Date(Date.now() - DAY).toISOString()),
      fixesSince: { count: 0, latestAt: null },
      unscored: [{ key: '/un', label: 'Unscored page', status: 'blocked', note: null, budgetLeft: true }],
    })
    mount('?screen=/credits&finding=ux:copy:x')
    expect(byTest('screen-review')).toBeTruthy()
    expect(path).toContain('screen=')
    expect(path).toContain('finding=')
    act(() => byTest('screens-group-needsWork')!.click())
    expect(path).toContain('screen=')
    expect(byTest('screen-review')).toBeTruthy()

    act(() => root.unmount())
    root = createRoot(host)
    mount('?screen=/credits&finding=ux:copy:x')
    expect(byTest('screen-review')).toBeTruthy()
    act(() => byTest('screens-group-unscored')!.click())
    expect(path).not.toMatch(/[?&]screen=/)
    expect(path).not.toMatch(/[?&]finding=/)
    expect(byTest('screen-review')).toBeNull()
  })
})
