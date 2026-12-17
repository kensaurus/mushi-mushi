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
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(AttentionBudgetDrawer, { projectId: P, attention: unset, onSaved: () => {} }))))
    expect(q('attention-budget-line')!.textContent).toBe('◷ Your weekly reading time is not set, so no fix waits for it')
    expect(q('attention-backlog-line')!.textContent).toBe('Waiting for you to read: at least 8½ hours · Open Sign-offs')
    expect(q('attention-backlog-line')!.querySelector('[data-fact]')!.getAttribute('data-fact-value')).toBe('510')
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

  const week = { budgetMinutes: 60, backlogShare: 0.5, forNewMinutes: 30, usedMinutes: 20, leftMinutes: 10, started: 2 }
  const set: AttentionSummary = { ...unset, budgetMinutes: 60, week, debt: { ...unset.debt!, agedOutCount: 5, agedOutMinutes: 180 } }
  const show = (attention: AttentionSummary) =>
    act(async () => root.render(createElement(MemoryRouter, null, createElement(AttentionBudgetDrawer, { key: JSON.stringify(attention), projectId: P, attention, onSaved: () => {} }))))

  it('set: the week against the week, and the pile as its own number, never one against the other (ADR 0142)', async () => {
    await show(set)
    expect(q('attention-budget-line')!.textContent).toBe("This week's new reading: at least 20 minutes of the 30 minutes for new fixes")
    expect(q('attention-backlog-line')!.textContent).toBe(
      'Waiting for you to read: at least 8½ hours · at 30 minutes a week, at least 17 weeks · 5 shipped over 30 days ago and nobody ever read them (at least 3 hours) · Open Sign-offs',
    )
    const bar = document.body.querySelector('[data-testid="stacked-share-bar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Your 1 hour a week, in minutes: New fixes, last 7 days 20, Left for new ones 10, Kept for what already waits 30')
    expect(container.textContent).not.toMatch(/more than your|so fixes likely to need you wait/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('a week that could not be read is said so, never 0; with the gate off nothing claims to wait', async () => {
    await show({ ...set, week: null })
    expect(q('attention-budget-line')!.textContent).toBe("This week's new reading: could not be added up")
    await show({ ...set, gateOn: false })
    expect(q('attention-budget-line')!.textContent).toContain('no fix on this app waits for it yet')
  })

  it('the share kept for the pile is sent only when it changed; Clear it sends null', async () => {
    await show(set)
    await act(async () => q('attention-budget-open')!.click())
    await act(async () => q('attention-budget-save')!.click())
    expect(api.calls.at(-1)!.body).toEqual({ weeklyMinutes: 60 })
    const kept = q('attention-budget-kept') as HTMLInputElement
    expect(kept.value).toBe('50')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(kept, '75')
      kept.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => q('attention-budget-save')!.click())
    expect(api.calls.at(-1)!.body).toEqual({ weeklyMinutes: 60, backlogShare: 0.75 })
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
    expect(tile.querySelector('[data-testid="promise-tile-number"]')!.textContent).toContain('Waiting for you to read')
    expect(tile.textContent).toContain('at least 8½ hours')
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
