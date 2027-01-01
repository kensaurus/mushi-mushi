/**
 * "Waiting on the owner" on a report (lost-bugs gap 12): set with an optional reason after a
 * confirm, cleared with one press; each sends the report PATCH's `waiting_on_owner`.
 * Its words are an action and a flag about Mushi's retries, never a status (ADR 0075 §4,
 * ADR 0131 live walk 2026-12-08 finding 2).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
const says = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../../lib/toast', () => ({ useToast: () => says }))

import { WaitingOnOwnerControl, waitingOnOwnerOf } from './WaitingOnOwnerControl'
import { apiFetch } from '../../lib/supabase'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.mocked(apiFetch).mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const sent = () => JSON.parse(String((vi.mocked(apiFetch).mock.calls[0]![1] as { body: string }).body))

describe('WaitingOnOwnerControl', () => {
  it('reads the hold from the report metadata', () => {
    expect(waitingOnOwnerOf(null)).toBeNull()
    expect(waitingOnOwnerOf({ waiting_on_owner: { since: 's', reason: 'r' } })).toEqual({ since: 's', reason: 'r' })
  })

  it('sets the hold with a reason, after a confirm', async () => {
    const onChanged = vi.fn()
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: {}, onChanged })))
    expect(q('waiting-on-owner-set')!.textContent).toBe('Stop automatic retries')
    act(() => q('waiting-on-owner-set')!.click())
    expect(apiFetch).not.toHaveBeenCalled()
    const box = q('waiting-on-owner-reason') as HTMLTextAreaElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Only the owner can do the account step')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const confirm = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Stop automatic retries' && b !== q('waiting-on-owner-set'))!
    await act(async () => confirm.click())
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1', expect.objectContaining({ method: 'PATCH' }))
    expect(sent()).toEqual({ waiting_on_owner: { reason: 'Only the owner can do the account step' } })
    expect(onChanged).toHaveBeenCalled()
  })

  it('a refused hold keeps the dialog and the typed reason', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ ok: false, error: { code: 'FORBIDDEN', message: 'Your role can read this bug but not change it.' } })
    const onChanged = vi.fn()
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: {}, onChanged })))
    act(() => q('waiting-on-owner-set')!.click())
    act(() => {
      const box = q('waiting-on-owner-reason') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'The store account')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[data-primary]')!.click())
    expect(onChanged).not.toHaveBeenCalled()
    expect((q('waiting-on-owner-reason') as HTMLTextAreaElement).value).toBe('The store account')
    // The server's reason, not "Could not load this page."
    expect(says.error).toHaveBeenCalledWith('Not saved', 'Your role can read this bug but not change it.')
  })

  it('a held bug says so and clears with one press', async () => {
    const onChanged = vi.fn()
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: { waiting_on_owner: { since: 's', reason: 'store setting' } }, onChanged })))
    expect(q('waiting-on-owner')?.textContent).toContain('store setting')
    expect(q('waiting-on-owner')?.textContent).toContain('Automatic retries are off')
    expect(q('waiting-on-owner')?.textContent).not.toContain('Waiting on the owner')
    expect(q('waiting-on-owner-clear')!.textContent).toBe('Turn automatic retries back on')
    await act(async () => q('waiting-on-owner-clear')!.click())
    expect(sent()).toEqual({ waiting_on_owner: null })
    expect(onChanged).toHaveBeenCalled()
  })

  it('splits into the flag (only when set) and the action (only when not set)', () => {
    const held = { waiting_on_owner: { since: 's', reason: null } }
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: {}, onChanged: vi.fn(), show: 'flag' })))
    expect(container.textContent).toBe('')
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: held, onChanged: vi.fn(), show: 'action' })))
    expect(container.textContent).toBe('')
    act(() => root.render(createElement(WaitingOnOwnerControl, { reportId: 'r1', customMetadata: held, onChanged: vi.fn(), show: 'flag' })))
    expect(q('waiting-on-owner')).not.toBeNull()
  })
})
