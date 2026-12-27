/**
 * @vitest-environment jsdom
 *
 * The fix queue with the fix in hand beside it: what the pane shows, how the pick moves, and that a live
 * update never puts another fix under the person's eyes.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixQueueRow } from '../lib/fixQueue'
import type { PageLead } from '../lib/pageContext'
import { PageNoteFrame, resetPageNotes } from '../lib/pageNotes'

const mocks = vi.hoisted(() => ({ error: null as string | null, data: null as unknown, wide: true, reload: vi.fn(), project: 'p1' }))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data, loading: false, error: mocks.error, reload: mocks.reload, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, mocks.wide] }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
const published = vi.hoisted(() => ({ ctx: null as { lead?: PageLead | null } | null }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: (ctx: typeof published.ctx) => { published.ctx = ctx } }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.project }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'yen-yen' } }) }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../components/fixes/AgentVerdictChoices', async () => {
  const { createElement: h } = await import('react')
  return { AgentVerdictChoices: ({ onDone, reportId }: { onDone: () => void; reportId: string }) => h('button', { 'data-testid': 'settle', 'data-for': reportId, onClick: onDone }, 'It is fixed: close') }
})

import { FixesQueuePage } from './FixesQueuePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Element.prototype.scrollIntoView ??= () => {}

const row = (id: string, state: string, extra: object = {}): FixQueueRow => ({
  report_id: id,
  title: `Bug ${id}`,
  bug_state: { state, label: state, line: `What happened to ${id}.`, action: { kind: 'none', label: '' }, fix_offered: true, ...extra },
  attempt: null,
  at: '2026-12-05T09:48:27Z',
}) as unknown as FixQueueRow
const review = (id: string) => row(id, 'ready_to_review', { action: { kind: 'review_pr', label: `Review ${id}`, url: 'https://example.test/1' } })
const asks = (id: string) => row(id, 'needs_you', { agent_verdict: 'needs_human' })
const queue = (needs_you: FixQueueRow[], working: FixQueueRow[] = [], done: FixQueueRow[] = [], more: object = {}) =>
  ({ projectId: 'p1', needs_you, working, done, counts: { needs_you: needs_you.length, working: working.length, done: done.length }, ...more })

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { where = useLocation().search; return null }
const draw = (at = '/fixes') => act(() => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(Where), createElement(FixesQueuePage))))
const update = (data: unknown) => { mocks.data = data; draw() }
const shown = () => host.querySelector('[data-testid="fix-pane"]')?.getAttribute('data-fix') ?? null
const marked = () => [...host.querySelectorAll('[data-pane-row][aria-current]')].map((r) => r.getAttribute('data-pane-row'))
const click = (el: Element | null) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
const press = (key: string) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  mocks.wide = true
  mocks.project = 'p1'
  mocks.reload.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the fix queue in two panes', () => {
  it('opens on the first fix that needs you, with one action on the whole page', () => {
    update(queue([review('a'), review('b')], [row('c', 'drafting')]))
    expect(shown()).toBe('a')
    expect(marked()).toEqual(['a'])
    expect([...host.querySelectorAll('[data-testid="fixes-queue-action"]')].map((b) => b.textContent)).toEqual(['Review a ↗'])
  })

  it('draws how far each fix is, and never the seal: the queue cannot tell that somebody saw it work', () => {
    const failed = row('b', 'fix_failed', { action: { kind: 'retry', label: 'Try again' } })
    update(queue([review('a'), failed, asks('c'), row('d', 'diagnosed')], [], [row('e', 'merged'), row('f', 'live')]))
    expect([...host.querySelectorAll('[data-pane-row] [data-testid="bug-way-mark"]')].map((m) => m.getAttribute('data-step'))).toEqual(['fixing', 'fixing', 'fixing', 'classified', 'fixing', 'live'])
    const way = () => host.querySelector<HTMLElement>('[data-testid="fix-pane"] [data-testid="bug-way"]')!
    expect([way().dataset.step, way().dataset.hold]).toEqual(['fixing', 'person'])
    click(host.querySelector('[data-pane-row="b"] a'))
    expect(way().dataset.hold).toBe('failed')
  })

  it('a serious bug nobody decided on leads with its prompt, as in the Bugs panel', () => {
    update(queue([row('d', 'diagnosed', { action: { kind: 'fix', label: 'Fix it' } })]))
    expect([...host.querySelectorAll('[data-testid="fix-pane"] button')].map((b) => b.textContent)).toEqual(['Copy the fix prompt'])
  })

  it('a click and j / k move the pick, and the address names it', () => {
    update(queue([review('a'), review('b')], [row('c', 'drafting')]))
    click(host.querySelector('[data-pane-row="b"] a'))
    expect(shown()).toBe('b')
    expect(where).toBe('?bug=b')
    press('j')
    expect(shown()).toBe('c')
    press('j')
    expect(shown()).toBe('c')
    press('k')
    expect(shown()).toBe('b')
  })

  it('two quick presses move two rows, before the first is drawn', () => {
    update(queue([review('a'), review('b'), review('c')]))
    act(() => { for (let i = 0; i < 2; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })) })
    expect(shown()).toBe('c')
    press('k')
    expect(shown()).toBe('b')
  })

  it('says so when the address names a fix the list does not have', () => {
    mocks.data = queue([review('a'), review('b')])
    draw('/fixes?bug=gone')
    expect(shown()).toBe('a')
    expect(host.querySelector('[data-testid="fixes-queue-not-here"]')?.textContent).toContain('not in the list')
    expect(host.querySelector('[data-testid="fixes-queue-not-here"] a')?.getAttribute('href')).toContain('/reports/gone')
    click(host.querySelector('[data-pane-row="b"] a'))
    expect(host.querySelector('[data-testid="fixes-queue-not-here"]')).toBeNull()
  })

  it('tells ready, live and merged apart by their sign, and drafting moves', () => {
    update(queue([review('a')], [row('c', 'drafting')], [row('l', 'live'), row('m', 'merged')]))
    const sign = (id: string) => host.querySelector(`[data-pane-row="${id}"] [data-badge] [data-sign]`)?.getAttribute('data-sign')
    expect([sign('a'), sign('l'), sign('m')]).toEqual(['◉', '✓', '⑂'])
    expect(host.querySelector('[data-pane-row="c"] [data-badge] .st-ring')).not.toBeNull()
  })

  it('a new fix on top does not change the one being read', () => {
    update(queue([review('a')]))
    update(queue([review('z'), review('a')]))
    expect(shown()).toBe('a')
    expect(marked()).toEqual(['a'])
  })

  it('follows a fix from Needs you into the part of Done that is folded', () => {
    update(queue([review('a')], [], [row('1', 'live'), row('2', 'live'), row('3', 'live'), row('4', 'live')]))
    click(host.querySelector('[data-pane-row="a"] a'))
    update(queue([], [], [row('1', 'live'), row('2', 'live'), row('3', 'live'), row('4', 'live'), row('a', 'live')]))
    expect(shown()).toBe('a')
    expect(marked()).toEqual(['a'])
  })

  it('keeps a fix that left the list, says so, and offers no button for it', () => {
    update(queue([asks('a'), review('b')]))
    update(queue([review('b')]))
    expect(shown()).toBe('a')
    expect(host.querySelector('[data-testid="fix-pane-gone"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="settle"]')).toBeNull()
    expect(marked()).toEqual([])
    press('j')
    expect(shown()).toBe('b')
  })

  it('after your own decision the next fix takes its place', () => {
    update(queue([review('x'), asks('a'), review('b')]))
    click(host.querySelector('[data-pane-row="a"] a'))
    click(host.querySelector('[data-testid="settle"]'))
    expect(mocks.reload).toHaveBeenCalled()
    expect(shown()).toBe('a')
    update(queue([review('x'), review('b')]))
    expect(shown()).toBe('b')
    expect(marked()).toEqual(['b'])
  })

  it('and stays there when the list changes again, until the settled one is picked by hand', () => {
    update(queue([review('x'), asks('a'), review('b')]))
    click(host.querySelector('[data-pane-row="a"] a'))
    click(host.querySelector('[data-testid="settle"]'))
    update(queue([review('x'), review('b')]))
    update(queue([review('new'), review('x'), review('b'), asks('a')]))
    expect(shown()).toBe('b')
    click(host.querySelector('[data-pane-row="a"] a'))
    expect(shown()).toBe('a')
  })

  it('a link to a fix that is not in the list shows the first one, and keeps to it', () => {
    mocks.data = queue([review('a'), review('b')])
    draw('/fixes?bug=nowhere')
    expect(shown()).toBe('a')
    mocks.data = queue([review('new'), review('a'), review('b')])
    draw('/fixes?bug=nowhere')
    expect(shown()).toBe('a')
  })

  it('Supervision opens beside the list from its line, and a row brings the fix back', () => {
    update(queue([review('a')]))
    expect(host.querySelector('[data-testid="fixes-supervision-line"]')!.textContent).toContain('Not checked yet')
    click(host.querySelector('[data-testid="fixes-supervision-line"]'))
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')).not.toBeNull()
    expect(shown()).toBeNull()
    expect(marked()).toEqual([])
    click(host.querySelector('[data-pane-row="a"] a'))
    expect(shown()).toBe('a')
  })

  it('another app starts with its own first fix', () => {
    update(queue([review('a')]))
    mocks.project = 'p2'
    update(queue([review('q')]))
    expect(shown()).toBe('q')
  })
})

describe('the first bug is said by Kenji above the page (ADR 0167)', () => {
  const underKenji = (data: unknown) => {
    mocks.data = data
    act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/fixes'] }, createElement(PageNoteFrame, { value: true }, createElement(FixesQueuePage)))))
  }
  const actions = () => [...host.querySelectorAll('[data-testid="fixes-queue-action"]')].map((b) => [b.textContent, b.getAttribute('data-button-strength')])
  beforeEach(() => { localStorage.clear(); resetPageNotes() })

  it('its button is his, so its pane has none, and another bug\'s button is quiet', () => {
    underKenji(queue([review('a'), review('b')]))
    expect(published.ctx!.lead).toMatchObject({ headline: '2 bugs need you. Start with the first one.', action: { label: 'Review a', to: 'https://example.test/1', external: true } })
    expect(actions()).toEqual([])
    click(host.querySelector('[data-pane-row="b"] a'))
    expect(actions()).toHaveLength(1)
    expect(actions()[0]![0]).toBe('Review b ↗')
    expect(actions()[0]![1]).not.toBe('main')
  })

  it('a decision with a form keeps its buttons with the bug', () => {
    underKenji(queue([asks('a')]))
    expect(published.ctx!.lead!.action).toBeUndefined()
    expect(host.querySelector('[data-testid="settle"]')).not.toBeNull()
  })

  it('says nothing from a kept answer: a failed read, or the queue of the app before', () => {
    mocks.error = 'timeout'
    underKenji(queue([review('a')]))
    expect(published.ctx!.lead).toBeNull()
    mocks.error = null
    mocks.project = 'p2'
    underKenji(queue([review('a')]))
    expect(published.ctx!.lead).toBeNull()
  })

  it('the pane has the button when no note stands over the page', () => {
    update(queue([review('a')]))
    expect(actions()).toEqual([['Review a ↗', 'main']])
  })
})

describe('the fix queue in one pane', () => {
  it('keeps the button on every row and Supervision under the list', () => {
    mocks.wide = false
    update(queue([review('a'), review('b')]))
    expect(host.querySelector('[data-testid="fix-pane"]')).toBeNull()
    expect([...host.querySelectorAll('[data-testid="fixes-queue-action"]')].map((b) => b.textContent)).toEqual(['Review a ↗', 'Review b ↗'])
    expect(host.querySelector('aside[aria-label="Fixes: supervision"]')).not.toBeNull()
  })
})
