/**
 * @vitest-environment jsdom
 *
 * Sign-offs with the fix in hand beside the list: how the pick moves, what a tick does, and what a
 * decision, another filter and a live change leave in the pane.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeldFixRow } from '../lib/heldFixes'

const mocks = vi.hoisted(() => ({ rows: null as unknown[] | null, run: null as unknown, wide: true, apiFetch: vi.fn() }))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.endsWith('/sample')
      ? { population: 3, options: [{ limit: 0.1, sampleSize: 2, atMost: 1 }], run: mocks.run }
      : mocks.rows && { projectId: 'p1', days: 30, rows: mocks.rows, counts: { shipped: 9, unreviewed: mocks.rows.length, high: 2, highUnreviewed: 2 } },
    loading: !mocks.rows, error: null, reload: vi.fn(),
  }),
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, mocks.wide] }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/security/VerifyItsYouDialog', () => ({ useVerifyItsYou: () => ({ ask: async () => 'verified', dialog: null }) }))
vi.mock('../lib/personProof', () => ({ withPersonProof: async (_ask: unknown, _what: unknown, send: (proof: boolean) => unknown) => send(true) }))
vi.mock('../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { FixesHeldPage } from './FixesHeldPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= () => {}

const id = (n: number) => `6000000e-0000-4000-8000-00000000000${n}`
const row = (n: number, over: Partial<HeldFixRow> = {}): HeldFixRow => ({
  attemptId: id(n), reportId: `4000000e-0000-4000-8000-00000000000${n}`, reportTitle: `Fix ${n}`, prNumber: n, prUrl: null, diffUrl: null, batchPrNumber: 9, batchPrUrl: null,
  shippedAt: '2026-12-10T09:00:00Z', verdict: 'hold', reviewSummary: null, high: false, areas: [], highFiles: [], person: null, decidedAt: null, note: null, cameBack: false, pending: false, ...over,
})
const START = [row(1, { high: true, areas: ['payments'] }), row(2), row(3), row(4, { cameBack: true, bugBack: true })]

let host: HTMLDivElement
let root: Root
const draw = () => act(async () => root.render(createElement(MemoryRouter, { initialEntries: ['/sign-offs'] }, createElement(FixesHeldPage))))
const update = (rows: unknown[] | null) => { mocks.rows = rows; return draw() }
const pane = () => host.querySelector('[data-testid="sign-offs-side-pane"]')
const shown = () => pane()?.querySelector('a[href*="/reports/"]')?.textContent ?? null
const marked = () => [...host.querySelectorAll('[data-pane-row][aria-current]')].map((r) => r.getAttribute('data-pane-row'))
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
const press = (key: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const line = (n: number) => host.querySelector(`[data-pane-row="${id(n)}"]`)!
const button = (text: string) => [...host.querySelectorAll('button, [role="tab"], [role="radio"]')].find((b) => b.textContent?.trim().startsWith(text))

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Object.assign(mocks, { rows: START, run: null, wide: true })
  mocks.apiFetch.mockReset().mockResolvedValue({ ok: true, data: { verified: true, read: true } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('Changes to read, two panes', () => {
  it('reads in order under its headings, and opens on the first fix', async () => {
    await draw()
    expect([...host.querySelectorAll('[data-testid="sign-offs-queue"] h3')].map((h) => h.textContent)).toEqual([expect.stringContaining('The bug came back1'), expect.stringContaining('High or unknown risk1'), expect.stringContaining('Low and medium risk2')])
    expect(shown()).toBe('Fix 4')
    expect(marked()).toEqual([id(4)])
  })

  it('shows both panes when the rows arrive after the page', async () => {
    await update(null)
    expect(pane()).toBeNull()
    await update(START)
    expect(shown()).toBe('Fix 4')
  })

  it('a click and j / k move the pick', async () => {
    await draw()
    await click(line(2).querySelector('a'))
    expect(shown()).toBe('Fix 2')
    await press('j')
    expect(shown()).toBe('Fix 3')
    await press('k')
    expect(marked()).toEqual([id(2)])
  })

  it('a tick picks for the batch and does not open the fix; the batch button is then the solid one', async () => {
    await draw()
    expect(line(1).querySelector('input')).toBeNull()
    await click(line(3).querySelector('input'))
    expect(shown()).toBe('Fix 4')
    expect(button('I read them: fine (1)')).toBeTruthy()
  })

  it('after your decision the next fix takes its place', async () => {
    await draw()
    await click(button('I read it: fine'))
    expect(mocks.apiFetch).toHaveBeenCalledWith(expect.stringContaining(`${id(4)}/decide`), expect.objectContaining({ method: 'POST' }))
    await update(START.slice(0, 3))
    expect(shown()).toBe('Fix 1')
  })

  it('a "fine" that does not count as read keeps the fix and says why', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { verified: true, read: false } })
    await draw()
    await click(button('I read it: fine'))
    await update([...START.slice(0, 3), { ...START[3], person: 'acknowledged' }])
    expect(shown()).toBe('Fix 4')
    expect(pane()!.textContent).toContain('Saved as acknowledged, not read')
  })

  it('a fix somebody else decided stays, says so, and offers no button', async () => {
    await draw()
    await update(START.slice(0, 3))
    expect(shown()).toBe('Fix 4')
    expect(pane()!.querySelector('[data-testid="sign-off-gone"]')).not.toBeNull()
    expect(pane()!.querySelector('[data-testid="fixes-held-fine"], [data-testid="sign-off-revert-open"]')).toBeNull()
  })

  it('another filter starts at its own first fix', async () => {
    mocks.run = { id: 'r', population: 3, sampleSize: 2, limit: 0.1, atMost: 1, readCount: 0, state: 'reading', attemptIds: [id(2), id(3)] }
    await draw()
    await click(button('The sample (2)'))
    expect(shown()).toBe('Fix 2')
  })

  it('the sample opens in the pane from its line, and a row brings the fix back', async () => {
    await draw()
    await click(host.querySelector('[data-testid="sign-offs-sample-line"]'))
    expect(pane()!.querySelector('[data-testid="sign-offs-sample"]')).not.toBeNull()
    expect(marked()).toEqual([])
    await click(line(1).querySelector('a'))
    expect(shown()).toBe('Fix 1')
  })
})

describe('Changes to read, one pane', () => {
  it('opens the fix under its row', async () => {
    mocks.wide = false
    await draw()
    const rows = [...host.querySelectorAll('[data-testid="fixes-held-row"]')]
    await click(rows[2]!.querySelector('[data-testid="fixes-held-select"]'))
    expect(rows[2]!.nextElementSibling?.querySelector('[data-testid="sign-off-detail"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="sign-off-detail"]')).toHaveLength(1)
  })

  it.each([['one pane', false], ['two panes', true]])('keeps a half-written note when a live update drops the fix (%s)', async (_, wide) => {
    mocks.wide = wide
    await draw()
    await click(host.querySelector('[data-testid="fixes-held-needs-fix"]'))
    const note = () => host.querySelector<HTMLTextAreaElement>('textarea')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), 'The old address comes back')
      note()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const same = note()
    await update(START.slice(0, 3))
    expect(host.querySelector('[data-testid="sign-off-gone"]')).not.toBeNull()
    expect(note()).toBe(same)
    expect(note()!.value).toBe('The old address comes back')
    // It can be copied, not sent: the decision was made elsewhere.
    expect(host.querySelector('[aria-label="Copy your note"]')).not.toBeNull()
    expect(button('Reopen the bug')).toBeFalsy()
  })

  it('leaves the dropped fix where it was, until another one is opened', async () => {
    mocks.wide = false
    await draw()
    await update(START.slice(0, 3))
    const rows = () => [...host.querySelectorAll('[data-testid="fixes-held-row"]')]
    expect(rows()).toHaveLength(4)
    await click(rows()[1]!.querySelector('[data-testid="fixes-held-select"]'))
    expect(rows()).toHaveLength(3)
  })
})
