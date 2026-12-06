/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fixes/FixExpectation.test.tsx
 * PURPOSE: What a fix PR asks of its reviewer (ADR 0124): the time with
 *          "Not checked" beside it; nothing when Mushi check has not computed
 *          a contract; one view record when the view ends (never on a timer),
 *          marked automated under a driven browser, never naming who looked.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { FixExpectation } from './FixExpectation'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CONTRACT = {
  expectation: { bucket: 'le10', notChecked: ['Screens: not compared', 'Whether the change is right: Mushi checks screens, rules and risk, not the logic. CI and you do.'], held: [], checked: ['Design rules: kept'] },
  summary: 'A screen change: 1 file and 2 changed lines, medium risk.',
}

let host: HTMLDivElement
let root: Root

async function render(): Promise<void> {
  await act(async () => {
    root.render(createElement(FixExpectation, { fixId: 'f1' }))
  })
}

const posts = () => mocks.apiFetch.mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method === 'POST')

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetch.mockReset()
  mocks.apiFetch.mockImplementation(async (path: string) => (path.endsWith('/expectation') ? { ok: true, data: CONTRACT } : { ok: true, data: { recorded: true } }))
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true })
})

describe('FixExpectation', () => {
  it('shows the time with what was not checked beside it', async () => {
    await render()
    const text = host.textContent ?? ''
    expect(text).toContain('About 10 minutes to review.')
    expect(text).toContain('A screen change: 1 file and 2 changed lines, medium risk.')
    expect(text).toContain('Not checked: Screens: not compared')
    expect(text).toContain('history is not used yet')
  })

  it('shows nothing until Mushi check computed a contract', async () => {
    mocks.apiFetch.mockImplementation(async (path: string) => (path.endsWith('/expectation') ? { ok: true, data: { expectation: null, summary: null } } : { ok: true }))
    await render()
    expect(host.textContent).toBe('')
  })

  it('records the view once, when it ends, as a bucketable length with no name', async () => {
    await render()
    expect(posts()).toHaveLength(0)
    act(() => root.unmount())
    expect(posts()).toHaveLength(1)
    const [path, init] = posts()[0]!
    expect(path).toBe('/v1/admin/fixes/f1/attention')
    const body = JSON.parse((init as { body: string }).body)
    expect(Object.keys(body).sort()).toEqual(['dwellMs', 'viewId'])
    expect(typeof body.dwellMs).toBe('number')
    // A second end (the tab hidden, then the panel closed) sends nothing more.
    root = createRoot(host)
  })

  it('sends once when the tab goes to the background, not again on close', async () => {
    await render()
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    expect(posts()).toHaveLength(1)
    act(() => root.unmount())
    expect(posts()).toHaveLength(1)
    root = createRoot(host)
  })

  it('marks a view under browser automation as automated', async () => {
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
    await render()
    act(() => root.unmount())
    expect(JSON.parse((posts()[0]![1] as { body: string }).body).automated).toBe(true)
    root = createRoot(host)
  })
})
