/**
 * @vitest-environment jsdom
 *
 * "Take turns between accounts" (ADR 0109, amendment 2026-12-07): nothing is
 * read before the dialog opens, an account you don't manage can't be ticked,
 * and one account alone can't be saved.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))

import { CursorTurns } from './CursorTurns'

let host: HTMLDivElement
let root: Root
beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  apiFetch.mockReset().mockResolvedValue({
    ok: true,
    data: { can_change: true, accounts: ['A', 'B', 'C'].map((label) => ({ id: label, label, on: false, can_tick: label !== 'C' })) },
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(CursorTurns, { projectId: 'p1' })))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[data-testid="cursor-turns"] input')]
const save = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Save')!
const click = (el: HTMLElement) => act(async () => el.click())

it('ticks two accounts and saves them', async () => {
  expect(apiFetch).not.toHaveBeenCalled()
  await click(document.querySelector('[data-testid="cursor-turns-open"]')!)
  expect(boxes().map((b) => b.disabled)).toEqual([false, false, true])
  await click(boxes()[0])
  expect(save().disabled).toBe(true)
  await click(boxes()[1])
  await click(save())
  expect(apiFetch.mock.calls[1]).toEqual(['/v1/admin/projects/p1/cursor-turns', { method: 'PUT', body: JSON.stringify({ keyIds: ['A', 'B'] }) }])
})

it('a failed read can save nothing', async () => {
  apiFetch.mockResolvedValue({ ok: false, error: { message: 'down' } })
  await click(document.querySelector('[data-testid="cursor-turns-open"]')!)
  expect(document.querySelector('[role="alert"] p')?.textContent).toBe('down')
  expect(save().disabled).toBe(true)
})

it('Save stays off until the ticks change, and each row is a 44 px touch target', async () => {
  apiFetch.mockResolvedValue({ ok: true, data: { can_change: true, accounts: ['A', 'B'].map((id) => ({ id, label: id, on: true, can_tick: true })) } })
  await click(document.querySelector('[data-testid="cursor-turns-open"]')!)
  expect(save().disabled).toBe(true)
  expect(boxes()[0].closest('label')!.className).toContain('pointer-coarse:min-h-11')
  await click(boxes()[0])
  await click(boxes()[1])
  expect(save().disabled).toBe(false)
})

it('a viewer gets only Close', async () => {
  apiFetch.mockResolvedValue({ ok: true, data: { can_change: false, accounts: ['A', 'B'].map((id) => ({ id, label: id, on: false, can_tick: false })) } })
  await click(document.querySelector('[data-testid="cursor-turns-open"]')!)
  expect([...document.querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')].map((b) => b.textContent?.trim()).filter((t) => t !== '×' && t)).toEqual(['Close'])
})

it('a failed read offers Try again', async () => {
  apiFetch.mockResolvedValueOnce({ ok: false, error: { message: 'down' } })
  await click(document.querySelector('[data-testid="cursor-turns-open"]')!)
  const retry = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Try again')!
  await click(retry)
  expect(apiFetch).toHaveBeenCalledTimes(2)
  expect(boxes()).toHaveLength(3)
})
