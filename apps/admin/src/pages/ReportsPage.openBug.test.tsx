/**
 * @vitest-environment jsdom
 *
 * Bugs with a bug open beside the list: the addresses, the keys and where the keyboard goes. The bug's
 * own page is a stand-in here; the list and its frame are real. The body's width is faked: jsdom lays
 * nothing out.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REPORTS_STATS } from '../components/reports/ReportsStatsTypes'
import { useBugPane, type BugPane } from '../lib/bugPane'

const APP = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const bug = (id: string, title: string) => ({
  id, project_id: APP, project_name: 'solo', title, summary: `${title}, at length.`, description: title, category: 'bug', severity: 'high', status: 'classified',
  source: 'widget', created_at: '2026-10-02T10:00:00Z', user_category: 'bug', confidence: 0.9, component: null,
})
const ROWS = [bug('a', 'Alpha'), bug('b', 'Beta'), bug('c', 'Gamma')]

const server = vi.hoisted(() => ({ calls: [] as string[], replied: '' }))
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string) => {
    server.calls.push(path)
    if (path.startsWith('/v1/admin/reports?')) return { ok: true, data: { reports: ROWS.map((r) => (r.id === server.replied ? { ...r, last_reporter_reply_at: '2026-10-03T10:00:00Z' } : r)), total: 3, facets: { total: 3, openCount: 3 } } }
    if (path.startsWith('/v1/admin/reports/stats')) return { ok: true, data: { ...EMPTY_REPORTS_STATS, hasAnyProject: true, hasIngest: true, topPriority: 'clear', totalAllTime: 3 } }
    if (path.startsWith('/v1/org')) return { ok: true, data: { organizations: [{ id: 'o1', role: 'owner' }] } }
    if (path.startsWith('/v1/admin/setup')) return { ok: true, data: { has_any_project: true, projects: [] } }
    return { ok: true, data: {} }
  },
}))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ loading: false, ready: true, checks: [], failing: [], error: null, reload: () => {}, repoUrl: null }) }))
vi.mock('../lib/useStagedRealtime', () => ({ useStagedRealtime: () => ({ stagedCount: 0, apply: () => {}, discard: () => {}, channelState: 'idle' }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))

import { ReportsPage } from './ReportsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
let router: ReturnType<typeof createMemoryRouter>
let pane: BugPane | null = null
function TheBug() {
  pane = useBugPane()
  return (
    <div>
      <p>The whole report</p>
      <input aria-label="A note" />
      <button type="button">Fix it</button>
    </div>
  )
}

beforeEach(() => {
  server.calls = []
  window.localStorage.clear()
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('[role="dialog"]').forEach((e) => e.remove())
  vi.restoreAllMocks()
})

const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() })
}
const WIDE = 1140
const NARROW = 380
async function open(width: number, url: string) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 10, top: 0, left: 0, right: width, bottom: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
  router = createMemoryRouter([{ path: '/reports', element: <ReportsPage />, children: [{ path: ':id', element: <TheBug /> }] }], { initialEntries: [url] })
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
}
const key = async (k: string, target: Element | null = document.activeElement) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  await act(async () => { (target ?? document.body).dispatchEvent(e) })
  await settle()
  // The list moves the focus on the next drawn frame.
  await act(async () => { await new Promise((done) => requestAnimationFrame(() => done(null))) })
  return e
}
const back = async () => {
  await act(async () => { await router.navigate(-1) })
  await settle()
}
const at = () => router.state.location.pathname + router.state.location.search
const list = () => host.querySelector<HTMLElement>('[data-testid="bug-list-pane"]')!
const pane_ = () => host.querySelector<HTMLElement>('[data-testid="open-bug"]')
const row = (id: string) => list().querySelector<HTMLElement>(`[data-report-link="${id}"]`)!
const LIST = `/reports?severity=high&project=${APP}`

describe('addresses', () => {
  it('opens a bug at its own address, with the list and its filters beside it, and Back closes it', async () => {
    await open(WIDE, LIST)
    await act(async () => row('b').click())
    await settle()
    expect(router.state.location.pathname).toBe('/reports/b')
    expect(new URLSearchParams(router.state.location.search).get('severity')).toBe('high')
    expect(pane_()?.dataset.openBug).toBe('b')
    expect(list().closest('[hidden]')).toBeNull()
    expect(host.querySelector('tr[aria-current="true"] [data-testid="report-row-title"]')?.textContent).toBe('Beta')
    await back()
    expect(at()).toBe(LIST)
    expect(pane_()).toBeNull()
  })

  it('a link straight to a bug opens it with the list beside it', async () => {
    await open(WIDE, `/reports/c?project=${APP}`)
    expect(pane_()?.textContent).toContain('The whole report')
    expect(row('a')).toBeTruthy()
    // Nobody pressed anything: the page does not take the keyboard.
    expect(document.activeElement).toBe(document.body)
  })

  it('on a phone a link straight to a bug shows that bug alone and does not read the list', async () => {
    await open(NARROW, `/reports/c?project=${APP}`)
    expect(pane_()?.textContent).toContain('Back to bugs')
    expect(list().closest('[hidden]')).not.toBeNull()
    expect(server.calls.filter((p) => p.startsWith('/v1/admin/reports?'))).toEqual([])
    await act(async () => host.querySelector<HTMLElement>('[data-testid="open-bug-close"]')!.click())
    await settle()
    expect(router.state.location.pathname).toBe('/reports')
    expect(list().closest('[hidden]')).toBeNull()
    expect(row('c')).toBeTruthy()
  })

  it('keeps the list and its ticks while bugs open and close', async () => {
    await open(WIDE, LIST)
    await key('x', document.body)
    const reads = server.calls.filter((p) => p.startsWith('/v1/admin/reports?')).length
    await act(async () => row('b').click())
    await settle()
    await key('Escape')
    expect(list().querySelectorAll('tbody input:checked')).toHaveLength(1)
    expect(server.calls.filter((p) => p.startsWith('/v1/admin/reports?')).length).toBe(reads)
  })

  it('clears "New reply" in the list once the bug itself was read', async () => {
    server.replied = 'b'
    await open(WIDE, `/reports/b?project=${APP}`)
    expect(host.textContent).toContain('New reply')
    await act(async () => pane!.onSeen('b'))
    server.replied = ''
    expect(host.textContent).not.toContain('New reply')
  })

  it('reads the list again when the open bug changes', async () => {
    await open(WIDE, `/reports/a?project=${APP}`)
    const reads = server.calls.filter((p) => p.startsWith('/v1/admin/reports?')).length
    await act(async () => pane!.onChanged())
    await settle()
    expect(server.calls.filter((p) => p.startsWith('/v1/admin/reports?')).length).toBeGreaterThan(reads)
  })
})

describe('keys and focus', () => {
  it('arrows walk the list, Enter opens and moves into the bug, Esc goes back to its row', async () => {
    await open(WIDE, LIST)
    expect((await key('ArrowDown', document.body)).defaultPrevented).toBe(true)
    await key('Enter', document.body)
    expect(router.state.location.pathname).toBe('/reports/b')
    expect(document.activeElement).toBe(pane_())
    await key('Escape')
    expect(at()).toBe(LIST)
    expect(document.activeElement).toBe(row('b'))
    // From the row the keyboard goes along with the arrows.
    await key('ArrowDown')
    expect(document.activeElement).toBe(row('c'))
    await key('k')
    expect(document.activeElement).toBe(row('b'))
  })

  it('in the open bug j and k are the next and the last one, and the arrows still scroll', async () => {
    await open(WIDE, LIST)
    await act(async () => row('a').click())
    await settle()
    const said = () => host.querySelector('[data-testid="open-bug-said"]')!.textContent
    const first = said()
    expect(first).toBeTruthy()
    expect(host.querySelector('[data-testid="open-bug"]')!.getAttribute('aria-label')).toBe(`Open bug: ${first}`)
    await key('j')
    expect(said()).toBeTruthy()
    expect(said()).not.toBe(first)
    expect(router.state.location.pathname).toBe('/reports/b')
    await key('k')
    expect(router.state.location.pathname).toBe('/reports/a')
    expect((await key('ArrowDown')).defaultPrevented).toBe(false)
    expect((await key(' ')).defaultPrevented).toBe(false)
  })

  it('keeps the list’s own keys out of the open bug', async () => {
    await open(WIDE, `/reports/a?project=${APP}`)
    const fix = [...pane_()!.querySelectorAll('button')].find((b) => b.textContent === 'Fix it')!
    fix.focus()
    await key('x')
    await key('a')
    await key('Enter')
    expect(list().querySelectorAll('tbody input:checked')).toHaveLength(0)
    expect(router.state.location.pathname).toBe('/reports/a')
  })

  it('Esc leaves a field first, and never closes the bug under a dialog', async () => {
    await open(WIDE, `/reports/a?project=${APP}`)
    pane_()!.querySelector('input')!.focus()
    await key('Escape')
    expect(router.state.location.pathname).toBe('/reports/a')
    expect(document.activeElement).toBe(document.body)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    await key('Escape', document.body)
    expect(router.state.location.pathname).toBe('/reports/a')
    dialog.remove()
    await key('Escape', document.body)
    expect(router.state.location.pathname).toBe('/reports')
  })
})

describe('the rest of Fix first, open over the end of the list', () => {
  const more = () => host.querySelector<HTMLElement>('[data-testid="reports-fix-first-more"]')!
  const shown = () => more().getAttribute('aria-expanded') === 'true'
  const press = async (el: Element) => {
    await act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    await act(async () => { (el as HTMLElement).click() })
    await settle()
  }

  it('Esc closes it first, wherever the keyboard is, and then the bug', async () => {
    await open(WIDE, `/reports/b?severity=high&project=${APP}`)
    await press(more())
    expect(shown()).toBe(true)
    await key('Escape', pane_())
    expect(shown()).toBe(false)
    expect(at()).toContain('/reports/b')
    await key('Escape', pane_())
    expect(at()).toBe(LIST)
  })

  it('Esc inside it gives the keyboard back to its button, and leaves the ticks alone', async () => {
    await open(WIDE, LIST)
    await act(async () => list().querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click())
    await press(more())
    const link = host.querySelector<HTMLElement>('[data-testid="reports-fix-first-next"] a')!
    act(() => link.focus())
    await key('Escape')
    expect(shown()).toBe(false)
    expect(document.activeElement).toBe(more())
    expect(list().querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.checked).toBe(true)
  })

  it('a press outside closes it, a press inside does not, and its own button still toggles', async () => {
    await open(WIDE, LIST)
    await press(more())
    await act(async () => { host.querySelector('[data-testid="reports-fix-first-next"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(shown()).toBe(true)
    await act(async () => { list().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(shown()).toBe(false)
    await press(more())
    expect(shown()).toBe(true)
    await press(more())
    expect(shown()).toBe(false)
  })
})
