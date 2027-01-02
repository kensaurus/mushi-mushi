/**
 * @vitest-environment jsdom
 */

/**
 * Health > Safety stops: the platform load freeze (determinism T1). The Mushi
 * operator turns it on or lifts it with a reason; the save sends the platform
 * switches as they are plus loadFreeze. Others see it only while it is on, and
 * cannot change it. A server that cannot read it (null) shows nothing.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, reload: vi.fn() }))
const mocks = vi.hoisted(() => ({ apiFetchMutate: vi.fn(async (): Promise<{ ok: boolean; error?: { code: string; message: string } }> => ({ ok: true })), toastSuccess: vi.fn() }))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: state.data, loading: false, error: null, errorCode: null, reload: state.reload, lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.toastSuccess, error: vi.fn() }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title }: { title: string }) => createElement('h1', null, title),
}))

import { SafetyStopsPage } from './SafetyStopsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const off = { fix: false, dispatch: false, merge: false, llm: false, reason: null, updatedAt: null }

function view(over: Record<string, unknown> = {}) {
  return {
    projectId: 'p1',
    stops: [],
    switches: { platform: { ...off, llm: true }, project: off },
    widget: null,
    ring: null,
    thresholds: {},
    bounds: {},
    events: [],
    daily: [],
    drift: null,
    changeFailure: null,
    canManage: true,
    canManagePlatform: true,
    loadFreeze: false,
    ...over,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  mocks.apiFetchMutate.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render() {
  act(() => root.render(createElement(MemoryRouter, null, createElement(SafetyStopsPage))))
}

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('load freeze', () => {
  it('the operator turns it on with a reason; the platform switches go as they are', async () => {
    state.data = view()
    render()
    const box = container.querySelector('[data-testid="safety-load-freeze"]')!
    expect(box.textContent).toContain('Load freeze: no test suites or bulk runs against production')
    act(() => (box.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
    const button = () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Turn the load freeze on')) as HTMLButtonElement
    expect(button().disabled).toBe(true)
    act(() => setInput(box.querySelector('input:not([type="checkbox"])') as HTMLInputElement, 'memory outage'))
    expect(button().disabled).toBe(false)
    await act(async () => button().click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/safety/platform', {
      method: 'PUT',
      body: JSON.stringify({ fix: false, dispatch: false, merge: false, llm: true, loadFreeze: true, reason: 'memory outage' }),
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Load freeze is on.')
  })

  it('others see it only while it is on, and cannot change it; unknown shows nothing', () => {
    state.data = view({ canManagePlatform: false, loadFreeze: false })
    render()
    expect(container.querySelector('[data-testid="safety-load-freeze"]')).toBeNull()
    state.data = view({ canManagePlatform: false, loadFreeze: true })
    render()
    const box = container.querySelector('[data-testid="safety-load-freeze"]')!
    expect((box.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(true)
    state.data = view({ loadFreeze: null })
    render()
    expect(container.querySelector('[data-testid="safety-load-freeze"]')).toBeNull()
  })

  // console-design saw each "Pause: ..." sentence twice in this render: one list per scope editor
  // (This app, Every app), never the same list twice inside one editor.
  it('lists each pause switch once per scope editor', () => {
    const pauses = (sel: string) => (container.querySelector(sel)?.textContent?.match(/Pause: /g) ?? []).length
    state.data = view()
    render()
    expect(pauses('[data-testid="safety-switches-project"]')).toBe(4)
    expect(pauses('[data-testid="safety-switches-platform"]')).toBe(4)
    state.data = view({ canManagePlatform: false, switches: { platform: off, project: off } })
    render()
    expect(container.querySelector('[data-testid="safety-switches-platform"]')).toBeNull()
    expect((container.textContent?.match(/Pause: /g) ?? []).length).toBe(4)
  })
})

describe('a refused save', () => {
  it('keeps the typed reason for the next try, and a saved one empties it (2027-01-02)', async () => {
    state.data = view()
    render()
    const box = container.querySelector('[data-testid="safety-switches-project"]')!
    const why = () => box.querySelector('input:not([type="checkbox"])') as HTMLInputElement
    const save = () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Save switches')) as HTMLButtonElement
    act(() => (box.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
    act(() => setInput(why(), 'pause while I read'))
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'X', message: 'Not now.' } })
    await act(async () => save().click())
    expect(why().value).toBe('pause while I read')
    await act(async () => save().click())
    expect(why().value).toBe('')
  })
})

describe('when Mushi Mushi stops on its own', () => {
  const limits = { thresholds: { windowHours: 24, monthlyAlertUsd: null }, bounds: { windowHours: { min: 1, max: 168, integer: true }, monthlyAlertUsd: { min: 0, max: 10000, nullable: true } } }
  const list = () => container.querySelector('[data-testid="safety-thresholds"]')!

  it('names each field, says what is refused beside it, and lets an owner change it', () => {
    state.data = view(limits)
    render()
    const hours = list().querySelector<HTMLInputElement>('input[aria-label="Within (hours)"]')!
    expect(hours.value).toBe('24')
    expect(list().querySelector<HTMLInputElement>('input[aria-label^="Monthly AI spend alert"]')!.placeholder).toBe('off')
    act(() => setInput(hours, '900'))
    expect(document.getElementById(hours.getAttribute('aria-describedby')!)!.textContent).toBe('Use a whole number from 1 to 168.')
  })

  it('shows a viewer the limits as text', () => {
    state.data = view({ ...limits, canManage: false, canManagePlatform: false })
    render()
    expect(list().querySelector('input')).toBeNull()
    expect(list().textContent).toContain('Within (hours)24')
  })
})
