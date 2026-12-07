/**
 * @vitest-environment jsdom
 *
 * The operator cockpit opens only for an operator. A failed entitlements read used to open it for
 * everyone; now it shows Try again and nothing of the page.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ent = vi.hoisted(() => ({ value: { isOperator: false, loading: false, error: null as string | null, reload: vi.fn() } }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ent.value }))
import { OperatorRoute } from './OperatorRoute'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
const show = async () => {
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(OperatorRoute, null, createElement('p', { 'data-testid': 'secret' }, 'cockpit')))))
}
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  ent.value = { isOperator: false, loading: false, error: null, reload: vi.fn() }
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

describe('OperatorRoute', () => {
  it('opens for an operator', async () => {
    ent.value.isOperator = true
    await show()
    expect(document.querySelector('[data-testid="secret"]')).not.toBeNull()
  })

  it('stays closed for everyone else', async () => {
    await show()
    expect(document.querySelector('[data-testid="secret"]')).toBeNull()
    expect(document.querySelector('[data-testid="operator-only"]')).not.toBeNull()
  })

  it('stays closed when the check fails, and offers Try again', async () => {
    ent.value.error = 'network down'
    await show()
    expect(document.querySelector('[data-testid="secret"]')).toBeNull()
    const retry = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Try again')!
    await act(async () => retry.click())
    expect(ent.value.reload).toHaveBeenCalledTimes(1)
  })
})
