/**
 * @vitest-environment jsdom
 */

/**
 * The owner's weekly reading time (owner's console audit, 2026-12-16). The number is the owner's own:
 * the field starts empty and nothing is suggested. Saving sends whole minutes; clearing sends null.
 * Home's N6 tile names the fixes that waited and, while it is unset, the one step to set it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttentionSummary } from '../../lib/attention'
import type { PromiseHealthData } from '../../lib/promiseHealth'

const api = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string, init?: { body?: string }) => {
    api.calls.push({ path, body: init?.body ? JSON.parse(init.body) : null })
    return { ok: true, data: {} }
  }),
}))

import { AttentionBudgetDrawer } from './AttentionBudgetDrawer'
import { PromiseTilesView } from '../home/PromiseTiles'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const P = '22222222-2222-4222-8222-222222222222'
const unset: AttentionSummary = {
  gateOn: true,
  budgetMinutes: null,
  debt: { minutes: 510, heldShippedMinutes: 450, openHeldMinutes: 60, openHeld: 2, apps: 1 },
  waiting: 0,
  record: { likely: true, basis: '21 of the last 30 reviewed fixes needed a person', needed: 21, of: 30 },
  canSet: true,
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  api.calls = []
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('AttentionBudgetDrawer', () => {
  it('unset: says what waits and that nothing waits for it, suggests no number, and saves the minutes typed', async () => {
    await act(async () => root.render(createElement(AttentionBudgetDrawer, { projectId: P, attention: unset, onSaved: () => {} })))
    expect(q('attention-budget-line')!.textContent).toBe('◷ at least 8½ hours waits for you to read · your weekly reading time: not set, so no fix waits for it')
    expect(q('attention-budget-line')!.querySelector('[data-fact]')!.getAttribute('data-fact-value')).toBe('510')
    await act(async () => q('attention-budget-open')!.click())
    const input = q('attention-budget-input') as HTMLInputElement
    // Nothing is suggested: the number is the owner's.
    expect(input.value).toBe('')
    expect((q('attention-budget-save') as HTMLButtonElement).disabled).toBe(true)
    expect(document.body.textContent).toContain('This app: 21 of the last 30 reviewed fixes needed a person.')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '120')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(q('attention-budget-words')!.textContent).toBe('2 hours a week')
    await act(async () => q('attention-budget-save')!.click())
    expect(api.calls).toEqual([{ path: `/v1/admin/projects/${P}/attention-budget`, body: { weeklyMinutes: 120 } }])
  })

  it('set and over it: says fixes likely to need you wait; Clear it sends null', async () => {
    await act(async () => root.render(createElement(AttentionBudgetDrawer, { projectId: P, attention: { ...unset, budgetMinutes: 120 }, onSaved: () => {} })))
    expect(q('attention-budget-line')!.textContent).toContain('your weekly reading time: 2 hours a week, so fixes likely to need you wait')
    await act(async () => q('attention-budget-open')!.click())
    await act(async () => q('attention-budget-clear')!.click())
    expect(api.calls.at(-1)).toEqual({ path: `/v1/admin/projects/${P}/attention-budget`, body: { weeklyMinutes: null } })
  })
})

describe("Home's N6 tile", () => {
  const data = (attention: AttentionSummary): PromiseHealthData => ({
    projectId: P,
    generatedAt: new Date().toISOString(),
    freshDays: 7,
    promises: [{ promise: 'N6', state: 'ok', measured: 1, total: 1, metrics: [] }],
    attention,
  })

  it('leads with what waits for you, names the fixes that waited, and asks for the weekly time while it is unset', async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(PromiseTilesView, { data: data({ ...unset, waiting: 3 }), now: Date.now() }))))
    const tile = container.querySelector('[data-testid="promise-tile"][data-promise="N6"]')!
    expect(tile.querySelector('[data-testid="promise-tile-number"]')!.textContent).toContain('at least 8½ hours')
    expect(q('promise-tile-waiting')!.textContent).toContain('Waiting for your time: 3 fixes likely to need you, in the last day')
    expect(q('promise-tile-set-budget')!.getAttribute('href')).toBe('/promises#attention')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('no prompt once it is set, or for someone who cannot set it; no wait line with the gate off', async () => {
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(PromiseTilesView, { data: data({ ...unset, budgetMinutes: 600, gateOn: false, waiting: 3 }), now: Date.now() }))))
    expect(q('promise-tile-set-budget')).toBeNull()
    expect(q('promise-tile-waiting')).toBeNull()
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(PromiseTilesView, { data: data({ ...unset, canSet: false }), now: Date.now() }))))
    expect(q('promise-tile-set-budget')).toBeNull()
  })
})
