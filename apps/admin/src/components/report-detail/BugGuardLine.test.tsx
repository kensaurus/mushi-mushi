/**
 * @vitest-environment jsdom
 *
 * "Feature removed" retires a bug guard, which the server takes from an owner or admin only
 * (bug-guards.ts). A member got the button too, and a refusal after typing the reason (2026-12-24).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ role: null as string | null, active: 'p1', send: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, reload: vi.fn() }) }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.send }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: mocks.role }) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.active }))

import type { GuardRow } from '../../lib/bugGuards'
import { BugGuardLine } from './BugGuardLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const guard = { id: 'g1', reportId: 'r1', repo: 'acme/shop', testPath: 'tests/cart.test.ts', state: 'active', reasonChecked: true, proofHeadSha: 'bbbbbbbbbbbb', createdAt: '2026-12-20T09:00:00Z' } as GuardRow
const reload = vi.fn()
let host: HTMLDivElement
let root: Root
const draw = (role: string | null, active = 'p1') => {
  mocks.role = role
  mocks.active = active
  return act(async () => root.render(createElement(BugGuardLine, { projectId: 'p1', reportId: 'r1', read: { data: { guards: [guard] }, reload } })))
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

beforeEach(() => {
  for (const fn of [mocks.send, mocks.toast.success, mocks.toast.error, reload]) fn.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('BugGuardLine', () => {
  it.each(['owner', 'admin'])('an %s can remove the guard', async (role) => {
    await draw(role)
    expect(button('Feature removed')).toBeDefined()
  })

  it.each([['a member', 'member'], ['a viewer', 'viewer'], ['a role not known yet', null]])('%s reads the state without the button', async (_who, role) => {
    await draw(role)
    expect(host.textContent).toContain('tests/cart.test.ts')
    expect(host.querySelector('button')).toBeNull()
  })

  it('the role in another app does not count', async () => {
    await draw('owner', 'p2')
    expect(host.querySelector('button')).toBeNull()
  })

  it('a refused removal gives the reason of the server', async () => {
    mocks.send.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND', message: 'No live guard with that id on this project.' } })
    await draw('owner')
    await act(async () => button('Feature removed')!.click())
    await act(async () => {
      const input = host.querySelector('input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'The cart is gone')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Remove the guard')!.click())
    expect(mocks.toast.error).toHaveBeenCalledWith('The guard was not removed', 'No live guard with that id on this project.')
    expect(reload).not.toHaveBeenCalled()
  })
})
