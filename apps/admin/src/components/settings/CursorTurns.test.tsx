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
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('down')
  expect(save().disabled).toBe(true)
})
