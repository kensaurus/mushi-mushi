/**
 * @vitest-environment jsdom
 *
 * Similar bugs (2026-12-24): what is still open leads, the closed groups are folded, the pane says why the
 * reports are together, and the map is a list on a phone.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ wide: true, phone: false, groups: [] as unknown[], truncated: false, stats: {} as Record<string, unknown>, sent: [] as unknown[], unread: false, said: [] as unknown[] }))

vi.mock('../lib/pageContext', async (real) => ({ ...(await real<object>()), usePublishPageContext: (c: { summary?: string } | null) => void h.said.push(c?.summary) }))

vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), h.wide] }
})
vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: (q: string) => q.includes('max-width: 639') && h.phone }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'app' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [{ project_id: 'app', project_name: 'Shop' }, { project_id: 'blog', project_name: 'Blog' }] } }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => undefined }))
vi.mock('../lib/supabase', () => ({ apiFetch: async (path: string, init?: { method?: string; body?: string }) => { h.sent.push([init?.method, path, JSON.parse(init?.body ?? 'null')]); return { ok: true, data: {} } } }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ title, strip }: { title: string; strip?: unknown }) => createElement('header', null, createElement('h2', null, title), strip as never) }))
vi.mock('../components/graph/OntologyPanel', () => ({ OntologyPanel: () => null }))
vi.mock('../components/graph/GraphBackendPanel', () => ({ GraphBackendPanel: () => null }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string) => ({ reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: false, error: null, data: h.unread ? null : path.includes('/stats') ? h.stats : { groups: h.groups, truncated: h.truncated } }),
}))

import { ToastProvider } from '../lib/toast'
import { GraphPage } from './GraphPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const report = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, status, summary: `Report ${id}`, severity: 'medium', created_at: '2026-12-20T10:00:00Z', page: '/cart', ...over })
const group = (id: string, reports: unknown[], over: Record<string, unknown> = {}) => ({ id, project_id: 'app', title: null, canonical_report_id: null, can_merge: true, reports, ...over })

let root: Root
let host: HTMLDivElement
let router: ReturnType<typeof createMemoryRouter>
const open = async (at = '/graph') => {
  router = createMemoryRouter([{ path: '/graph', element: createElement(ToastProvider, null, createElement(GraphPage)) }], { initialEntries: [at] })
  await act(async () => root.render(createElement(RouterProvider, { router })))
}
const test = (id: string) => host.querySelector(`[data-testid="${id}"]`)
const pane = () => test('bug-group-pane')
const press = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => (el as HTMLElement).click()) }
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name)

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined
  Object.assign(h, {
    wide: true, phone: false, truncated: false, unread: false, stats: { hasAnyProject: true, hasIngest: true, projectName: 'Shop', topPriority: 'clear' },
    groups: [
      group('closed', [report('a', 'fixed'), report('b', 'fixed'), report('c', 'dismissed')]),
      group('open', [report('d', 'classified', { came_back: true }), report('e', 'fixed', { page: '/help' })], { canonical_report_id: 'd' }),
    ],
  })
  h.sent.length = 0
  h.said.length = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('what the page says about right now', () => {
  it('counts the groups, and says nothing while none has been read', async () => {
    await open()
    expect(h.said.at(-1)).toBe('2 problems, 1 still open')
    h.unread = true
    await open()
    // "0 problems" before the answer is a claim nobody checked.
    expect(h.said.at(-1)).toBeUndefined()
  })
})

describe('the groups', () => {
  it('opens the one with something open, and folds the closed ones with their number', async () => {
    await open()
    expect(host.querySelector('h2')?.textContent).toBe('Same bug, many reports')
    expect(test('groups-headline')?.textContent).toContain('1 of 2 groups has something open.')
    expect(pane()?.getAttribute('data-group')).toBe('open')
    expect(host.querySelector('[data-pane-row="closed"]')).toBeNull()
    await press(test('groups-closed')?.querySelector('button'))
    expect(host.querySelector('[data-pane-row="closed"]')).toBeTruthy()
  })

  it('says in the row and in the pane that a bug came back', async () => {
    await open()
    expect(host.querySelector('[data-pane-row="open"]')?.textContent).toContain('1 came back')
    expect(pane()?.textContent).toContain('1 came back')
    expect(pane()?.querySelectorAll('[data-testid="group-report"] [data-testid="came-back"]')).toHaveLength(1)
  })

  it('leads to the main report while it is open, and to nothing when all is closed', async () => {
    await open()
    expect(test('group-open-report')?.getAttribute('href')).toBe('/reports/d')
    await act(async () => router.navigate('/graph?group=closed'))
    expect(pane()?.getAttribute('data-group')).toBe('closed')
    expect(test('group-open-report')).toBeNull()
  })

  it('offers the merge only to who may merge', async () => {
    await open()
    expect(button('Merge into another group')).toBeTruthy()
    h.groups = [group('open', [report('d', 'classified'), report('e', 'fixed')], { can_merge: false })]
    await open()
    expect(button('Merge into another group')).toBeUndefined()
  })

  it('a merge empties the open group into the picked one, after a second press', async () => {
    await open()
    await press(button('Merge into another group'))
    const dialog = document.querySelector('[role="dialog"]')!
    const confirm = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes('Merge groups'))!
    expect(dialog.textContent).toContain('All 2 reports move')
    expect(confirm().disabled).toBe(true)
    const select = dialog.querySelector('select')!
    expect([...select.options].map((o) => o.value)).toEqual(['', 'closed'])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'closed')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(h.sent).toEqual([])
    await press(confirm())
    expect(h.sent).toEqual([['POST', '/v1/admin/groups/open/merge', { targetGroupId: 'closed' }]])
    expect(router.state.location.search).toBe('?group=closed')
  })

  it('old links to hotspots and regressions land on the list', async () => {
    for (const view of ['fragile', 'regressions']) {
      await open(`/graph?view=${view}`)
      expect(pane()?.getAttribute('data-group'), view).toBe('open')
    }
  })

  it('a link to a group that is gone says so and keeps the list', async () => {
    await open('/graph?group=gone')
    expect(test('group-missing')).toBeTruthy()
    expect(host.querySelector('[data-pane-row="open"]')).toBeTruthy()
  })

  it('on a phone a group stands alone, with a way back', async () => {
    h.wide = false
    await open()
    expect(pane()).toBeNull()
    await press(host.querySelector('[data-pane-row="open"] a'))
    expect(pane()?.getAttribute('data-group')).toBe('open')
    await press(test('pane-back'))
    expect(pane()).toBeNull()
  })

  it('says that it shows only a part when the server read only a part', async () => {
    await open()
    expect(test('groups-only-a-part')).toBeNull()
    h.truncated = true
    h.groups = [group('closed', [report('a', 'fixed'), report('b', 'fixed')])]
    await open('/graph?again=1')
    expect(test('groups-only-a-part')?.textContent).toContain('Only a part is shown')
    // Not "All groups are closed": the rest was not read.
    expect(test('groups-headline')?.textContent?.trim()).toBe('Nothing open in the part that was read.')
    await open('/graph?tab=map')
    expect(test('groups-only-a-part')?.textContent).toContain('counts can be too low')
  })

  it('without groups it says what makes one', async () => {
    h.groups = []
    await open()
    expect(host.textContent).toContain('No two bugs read alike yet')
  })
})

describe('the map', () => {
  it('with two apps names the app beside each place, and links into it', async () => {
    h.groups = [group('shop', [report('a', 'fixed', { part: 'Cart' }), report('b', 'fixed')]), group('blog', [report('c', 'fixed', { part: 'Cart' }), report('d', 'fixed')], { project_id: 'blog' })]
    await open('/graph?tab=map')
    await press(button('Table'))
    const rows = [...host.querySelectorAll('tbody tr')]
    expect([...host.querySelectorAll('th')].map((t) => t.textContent)).toContain('App')
    expect(rows.map((r) => r.lastElementChild?.textContent).sort()).toEqual(['Blog', 'Blog', 'Shop', 'Shop'])
    const blog = rows.filter((r) => r.lastElementChild?.textContent === 'Blog').flatMap((r) => [...r.querySelectorAll('a')].map((l) => l.getAttribute('href')))
    expect(blog.length).toBeGreaterThan(0)
    expect(blog.every((href) => href!.includes('project=blog'))).toBe(true)
    h.phone = true
    await open('/graph?tab=map&again=1')
    await press(button('Places'))
    expect(test('map-places')?.textContent).toContain('/cart in Blog')
    expect(test('map-places')?.textContent).toContain('/cart in Shop')
  })

  it('on a phone lists each place with its groups, and draws nothing', async () => {
    h.phone = true
    await open('/graph?tab=map')
    expect(test('bug-map')).toBeNull()
    const place = [...test('map-places')!.children][0]!
    expect(place.textContent).toContain('/cart')
    expect(place.textContent).toContain('2 groups')
    expect([...place.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/graph?group=open', '/graph?group=closed'])
  })

  it('says the same in a table', async () => {
    await open('/graph?tab=map')
    await press(button('Table'))
    expect([...host.querySelectorAll('tbody tr')].map((r) => r.textContent)).toEqual(['Report d2/cartPage', 'Report a3/cartPage'])
  })
})
