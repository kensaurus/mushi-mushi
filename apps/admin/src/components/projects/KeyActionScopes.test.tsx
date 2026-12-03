/**
 * @vitest-environment jsdom
 */

/**
 * The two switches on a coding-agent key (ADR 0088): turning one on or off
 * sends only that scope to PATCH …/keys/:keyId/scopes, the switch follows
 * the scopes the server saved, and a refusal leaves the switch as it was.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetchMutate: vi.fn(), toastError: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: mocks.toastError }) }))

import { KeyActionScopes, isAgentKey } from './KeyActionScopes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.apiFetchMutate.mockReset()
  mocks.toastError.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(scopes: string[]) {
  await act(async () => {
    root.render(
      createElement(MemoryRouter, null, createElement(KeyActionScopes, { projectId: 'p1', keyId: 'k1', keyPrefix: 'mushi_abc', scopes })),
    )
  })
}

const toggle = (label: string) => container.querySelector(`[role="switch"][aria-label^="${label}"]`) as HTMLButtonElement

describe('KeyActionScopes', () => {
  it('only agent keys get the switches', () => {
    expect(isAgentKey(['mcp:write'])).toBe(true)
    expect(isAgentKey(['report:write'])).toBe(false)
    expect(isAgentKey(['ops:write'])).toBe(false)
  })

  it('turns "Can ask to merge" on with only fixes:merge, then shows what the server saved', async () => {
    await render(['mcp:write', 'fixes:dispatch'])
    expect(toggle('Can ask to merge').getAttribute('aria-checked')).toBe('false')
    expect(toggle('Can ask to start fixes').getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('A person still approves each one here.')

    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: true, data: { id: 'k1', scopes: ['mcp:write', 'fixes:dispatch', 'fixes:merge'] } })
    await act(async () => toggle('Can ask to merge').click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/keys/k1/scopes', {
      method: 'PATCH',
      body: JSON.stringify({ add: ['fixes:merge'] }),
    })
    expect(toggle('Can ask to merge').getAttribute('aria-checked')).toBe('true')
  })

  it('turning one off sends a remove; a refusal keeps the switch and says why', async () => {
    await render(['mcp:write', 'fixes:dispatch'])
    mocks.apiFetchMutate.mockResolvedValueOnce({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can change a key.' } })
    await act(async () => toggle('Can ask to start fixes').click())
    expect(mocks.apiFetchMutate).toHaveBeenCalledWith('/v1/admin/projects/p1/keys/k1/scopes', {
      method: 'PATCH',
      body: JSON.stringify({ remove: ['fixes:dispatch'] }),
    })
    expect(toggle('Can ask to start fixes').getAttribute('aria-checked')).toBe('true')
    expect(mocks.toastError).toHaveBeenCalledWith('Could not change the key', 'Only an owner or admin can change a key.')
  })
})
