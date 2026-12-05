/**
 * @vitest-environment jsdom
 *
 * "Shipped in PR #N → Link" (F1). Checking a big batch PR takes seconds; the
 * form said nothing but a spinner, and a toast that came and went left no
 * answer on the page (console walk 2026-12-04, report page gap C).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch, toast } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { ShippedInForm } from './ShippedInForm'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockReset()
  toast.success.mockReset()
  toast.error.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function typeAndLink(pr: string) {
  const input = container.querySelector('input') as HTMLInputElement
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, pr)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    ;(container.querySelector('[data-testid="report-shipped-in-link"]') as HTMLButtonElement).click()
  })
}

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`)

describe('ShippedInForm', () => {
  it('says what it is checking while it runs, then keeps the answer on the page', async () => {
    let finish!: (v: unknown) => void
    apiFetch.mockReturnValue(new Promise((r) => { finish = r }))
    const onLinked = vi.fn()
    act(() => root.render(createElement(ShippedInForm, { fixId: 'f1', prNumber: 1692, onLinked, testIdPrefix: 'report' })))
    await typeAndLink('1698')
    expect(q('report-shipped-in-checking')?.textContent).toContain('Checking PR #1698')
    await act(async () => finish({ ok: true, data: { shipped: { linked: true, release: { number: 1698 } } } }))
    expect(q('report-shipped-in-checking')).toBeNull()
    expect(q('report-shipped-in-result')?.textContent).toBe('Linked: shipped in #1698. The bug is marked fixed.')
    expect(toast.success).toHaveBeenCalledWith('Linked: shipped in #1698', 'The bug is marked fixed.')
    expect(onLinked).toHaveBeenCalledTimes(1)
  })

  it('a refusal stays on the page too', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: { shipped: { linked: false, reason: 'not_merged' } } })
    act(() => root.render(createElement(ShippedInForm, { fixId: 'f1', prNumber: 1692, testIdPrefix: 'report' })))
    await typeAndLink('1698')
    expect(q('report-shipped-in-result')?.textContent).toMatch(/^Not linked to #1698\./)
    expect(toast.error).toHaveBeenCalled()
  })
})
