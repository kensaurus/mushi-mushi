/**
 * @vitest-environment jsdom
 *
 * Screens with the problem in hand beside the list: how the pick moves, how a screen's review takes the
 * pane and gives it back, and where "This check" and a problem marked "not a problem" are read.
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
    data: path?.includes('/ux-scorecard') ? state.data : path === '/v1/admin/projects' ? { projects: [{ id: 'p1', name: 'harbour-shop' }] } : null,
    loading: false,
    error: null,
    isValidating: false,
    reload: () => {},
    lastFetchedAt: null,
  }),
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return { PageHeaderBar: ({ strip, children }: { strip?: unknown; children?: unknown }) => h('header', null, strip as never, children as never) }
})

import { ScreensPage } from './ScreensPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const screen = (key: string, label: string, overall: number) => ({ key, label, overall, issues: [], history: [], sameAs: null, scores: {}, why: {} })
const cause = (patternKey: string, title: string, severity: string, keys: string[], over: Record<string, unknown> = {}) => ({
  patternKey, title, severity, dimension: 'states', kind: 'finding', problem: `${title}: what happens`, fix: `${title}: the fix`,
  pages: keys.map((key) => ({ key, label: key, issueTitle: title, evidence: title })), confidence: 0.9, evidenceSeen: true, mark: null, ...over,
})
const START = [cause('pay', 'No waiting state', 'high', ['/pay', '/cart']), cause('grey', 'Grey text', 'medium', ['/cart']), cause('word', 'A shop word', 'low', ['/home'])]
const check = (causes: unknown[] = START) => {
  const r = { local_run_id: 'r1', status: 'done', started_at: new Date(Date.now() - 86_400_000).toISOString(), platform: 'web', start_url: 'https://shop.example.test/', env_url: null, saved: 3, counts: { pages: 3 } }
  return { run: r, runs: [r], rows: [screen('/pay', 'Pay', 3), screen('/cart', 'Cart', 4), screen('/home', 'Home', 8)], causes, reports: [], viewport: '1440x900', fixesSince: { count: 0, latestAt: null }, moved: null }
}

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { where = useLocation().search; return null }
const mount = (at = '/screens') => act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(ScreensPage), createElement(Where))))
const byTest = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const shown = () => byTest('screens-cause-pane')?.getAttribute('data-finding') ?? null
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
const press = (key: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  state.data = check()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('Screens, two panes', () => {
  it('opens on the first problem, with one set of verdict buttons on the page', async () => {
    await mount()
    expect(shown()).toBe('pay')
    expect(byTest('screens-cause-pane')!.textContent).toContain('No waiting state: the fix')
    expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Real problem')).toHaveLength(1)
  })

  it('has one filled button: the verdict on the problem in hand, else Check new screens', async () => {
    const filled = () => [...host.querySelectorAll<HTMLElement>('[data-button-strength="main"]')].map((b) => b.textContent)
    await mount()
    expect(filled()).toEqual(['Real problem'])
    await click(byTest('screens-cause-screens')!.querySelector('button'))
    expect(filled()).toEqual(['Check new screens'])
  })

  it('j and k walk the problems and the address names the one in hand', async () => {
    await mount()
    await press('j')
    expect(shown()).toBe('grey')
    expect(where).toContain('finding=grey')
    await press('k')
    expect(shown()).toBe('pay')
  })

  it("a picture opens that screen's review in the pane, and closing it gives the same problem back", async () => {
    await mount('/screens?finding=grey')
    await click(byTest('screens-cause-screens')!.querySelector('button'))
    expect(host.querySelectorAll('[data-testid="screen-review"]')).toHaveLength(1)
    expect(byTest('screens-side-pane')!.contains(byTest('screen-review'))).toBe(true)
    expect(where).toContain('screen=')
    expect(shown()).toBeNull()
    await click([...byTest('screen-review')!.querySelectorAll('button')].find((b) => b.textContent === 'Close'))
    expect(byTest('screen-review')).toBeNull()
    expect(shown()).toBe('grey')
  })

  it('"This check" is read in the pane, and the next problem takes its place', async () => {
    await mount()
    await click(byTest('screens-this-check')!.matches('button,a') ? byTest('screens-this-check') : byTest('screens-this-check')!.querySelector('button,a'))
    expect(where).toContain('show=check')
    expect(byTest('screens-check-line')).toBeTruthy()
    expect(shown()).toBeNull()
    await press('j')
    expect(shown()).toBe('grey')
    expect(where).not.toContain('show=')
  })

  it('a check with no problems shows itself in the pane', async () => {
    state.data = check([])
    await mount()
    expect(shown()).toBeNull()
    expect(byTest('screens-check-line')).toBeTruthy()
  })

  it('a problem marked "not a problem" is set aside, not counted, and can still be read', async () => {
    const mark = { verdict: 'not_a_problem', reason: 'taste', note: null, at: new Date().toISOString(), reportId: null }
    state.data = check([START[0], cause('grey', 'Grey text', 'medium', ['/cart'], { mark }), START[2]])
    await mount('/screens?finding=grey')
    expect(byTest('screens-causes-set-aside')!.querySelectorAll('[data-testid="screens-cause"]')).toHaveLength(1)
    expect(shown()).toBe('grey')
    expect(byTest('screens-cause-pane')!.textContent).toContain('Not a problem')
  })

  it('Serious lists what it counts', async () => {
    await mount('/screens?causes=serious')
    expect(host.querySelectorAll('[data-testid="screens-cause"]')).toHaveLength(1)
    expect(byTest('screens-cause-filter')!.textContent).toMatch(/Serious\s*1/)
  })
})
