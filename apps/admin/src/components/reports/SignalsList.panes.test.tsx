/**
 * @vitest-environment jsdom
 *
 * Signals with the one in hand beside the list: how the pick moves, and what a decision, a new report of
 * the same cause and an empty list leave in the pane.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ rows: null as unknown[] | null, apiFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn() }, reload: vi.fn() }))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const data = path?.includes('/bug-trail/') ? { hours: [], collection: [], persistence: null } : path?.includes('/heat') ? { heat: null } : mocks.rows && { reports: mocks.rows, total: mocks.rows.length }
    return { data, loading: !data, error: null, reload: mocks.reload }
  },
}))
vi.mock('../../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { SignalsList } from './SignalsList'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= () => {}

const row = (id: string, title: string) => ({ id, project_id: 'p1', project_name: 'harbour-shop', source: 'sentry', title, summary: null, description: `Seen: ${title}`, created_at: '2026-12-20T09:00:00Z' })
const START = [row('a', 'One'), row('b', 'Two'), row('c', 'Three')]

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { where = useLocation().search; return null }
const draw = () => act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/signals'] }, createElement(Where), createElement(SignalsList, { scope: 'project', enabled: true, onChanged: () => {} }))))
const update = (rows: unknown[] | null) => { mocks.rows = rows; return draw() }
const shown = () => host.querySelector('[data-testid="signal-pane"]')?.getAttribute('data-signal') ?? null
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click() })
const press = (key: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  mocks.rows = START
  for (const said of [mocks.toast.success, mocks.toast.error, mocks.toast.warn, mocks.reload]) said.mockReset()
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: { outcome: 'promoted' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('Signals, two panes', () => {
  it('opens on the first one when the rows arrive, with one pair of buttons on the page', async () => {
    await update(null)
    expect(shown()).toBeNull()
    await update(START)
    expect(shown()).toBe('a')
    expect(host.querySelectorAll('[data-testid="mushi-signal-promote"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-testid="mushi-signal-dismiss"]')).toHaveLength(1)
  })

  it('draws the days a signal has left in the pane, and on its row in the last three only', async () => {
    const leaves = (days: number) => new Date(Date.now() + days * 86_400_000 - 60_000).toISOString()
    await update([{ ...row('a', 'One'), signal_expires_at: leaves(7) }, { ...row('d', 'Four'), signal_expires_at: leaves(2) }, { ...row('b', 'Two'), signal_expires_at: leaves(-1) }, row('c', 'Three')])
    const bar = (at: string) => host.querySelector(`${at} [role="img"]`)
    expect(bar('[data-testid="signal-pane"]')!.getAttribute('aria-label')).toBe('Leaves in 7 days, of 14 days')
    expect((bar('[data-testid="signal-pane"]')!.firstElementChild as HTMLElement).style.width).toBe('50%')
    expect(host.querySelector('[data-pane-row="a"]')!.textContent).not.toContain('left')
    expect(host.querySelector('[data-pane-row="d"]')!.textContent).toContain('2 days left')
    expect((bar('[data-pane-row="b"]')!.firstElementChild as HTMLElement).style.width).toBe('0%')
    expect(host.querySelector('[data-pane-row="b"]')!.textContent).toContain('Leaves today')
    expect(bar('[data-pane-row="c"]')).toBeNull()
  })

  it('a click and j / k move the pick, and the address names it', async () => {
    await draw()
    await click(host.querySelector('[data-pane-row="b"] a'))
    expect([shown(), where]).toEqual(['b', '?signal=b'])
    await press('j')
    expect([shown(), where]).toEqual(['c', '?signal=c'])
  })

  it('after a promotion the next one takes its place', async () => {
    await draw()
    await click(host.querySelector('[data-testid="mushi-signal-promote"]'))
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/reports/a/promote', { method: 'POST' })
    await update(START.slice(1))
    expect(shown()).toBe('b')
  })

  // 2026-12-24: one refused answer said "Nothing was changed" though the other reports were dismissed.
  it('a cause dismissed only in part: says how many, reads the list again, and tries the rest only', async () => {
    const answers = (refused: string[]) => mocks.apiFetch.mockImplementation(async (path: string) => ({ ok: !refused.some((id) => path.endsWith(`/${id}`)) }))
    const asked = () => mocks.apiFetch.mock.calls.map(([path]) => (path as string).split('/').at(-1))
    const cause = [row('a', 'One'), row('a2', 'One'), row('a3', 'One')]
    await update([...cause, row('b', 'Two')])
    answers(['a2'])
    await click(host.querySelector('[data-testid="mushi-signal-dismiss"]'))
    expect(asked()).toEqual(['a', 'a2', 'a3'])
    expect(mocks.toast.error).not.toHaveBeenCalled()
    expect(mocks.toast.warn).toHaveBeenCalledWith('Dismissed 2 of 3', '1 could not be dismissed and is still on the list.', { label: 'Try again', onClick: expect.any(Function) })
    expect(mocks.reload).toHaveBeenCalled()
    await update([cause[1]!, row('b', 'Two')])
    expect(shown()).toBe('a2')
    expect(host.querySelector('[data-testid="signal-pane-gone"]')).toBeNull()

    mocks.apiFetch.mockReset()
    answers([])
    await act(async () => mocks.toast.warn.mock.calls[0]![2].onClick())
    expect(asked()).toEqual(['a2'])
    expect(mocks.toast.success).toHaveBeenCalledWith('Dismissed', expect.any(String))
    await update([row('b', 'Two')])
    expect(shown()).toBe('b')
  })

  it('a cause of which nothing was dismissed says so, and stays', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: false })
    await update([row('a', 'One'), row('a2', 'One')])
    await click(host.querySelector('[data-testid="mushi-signal-dismiss"]'))
    expect(mocks.toast.error).toHaveBeenCalledWith('Could not dismiss it', 'Nothing was changed. Try again in a moment.')
    expect(mocks.toast.warn).not.toHaveBeenCalled()
    expect(shown()).toBe('a')
  })

  it('a newer report of the same cause leads it, and the pane stays on that cause', async () => {
    await draw()
    await click(host.querySelector('[data-pane-row="b"] a'))
    await update([row('b2', 'Two'), ...START])
    expect(shown()).toBe('b2')
    expect(host.querySelector('[data-testid="signal-pane"]')!.textContent).toContain('One cause, 2 reports')
  })

  it('one that left stays, says so, and offers no button', async () => {
    await draw()
    await update(START.slice(1))
    expect(shown()).toBe('a')
    expect(host.querySelector('[data-testid="signal-pane-gone"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="mushi-signal-promote"]')).toBeNull()
  })

  it('what is collected opens from its line, and is the pane when nothing is on the list', async () => {
    await draw()
    await click(host.querySelector('[data-testid="mushi-signals-collected-line"]'))
    expect(shown()).toBeNull()
    expect(host.querySelector('[data-testid="signals-side-pane"] [data-testid="mushi-signals-collected"]')).not.toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    await update([])
    expect(host.querySelector('[data-testid="signals-side-pane"] [data-testid="mushi-signals-collected"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="mushi-signals-collected-line"]')).toBeNull()
  })
})
