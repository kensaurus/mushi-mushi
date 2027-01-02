/**
 * @vitest-environment jsdom
 */

/** Who pays on a worker machine: "Stop all accounts" is the emergency stop, so a refusal must not look done. */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const put = vi.hoisted(() => vi.fn())
vi.mock('../../lib/workers', async (orig) => ({ ...(await orig<Record<string, unknown>>()), putAccountRouting: put }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import type { WorkerHost } from '../../lib/workers'
import { WhoPaysSection } from './WhoPaysSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = { id: 'h1', hostname: 'build-box', platform: 'linux', version: null, online: true, lastHeartbeatAt: '2026-12-04T09:00:00Z', status: { accounts: [{ id: 'main', state: 'ready', first: 10 }] }, guards: {}, revoked: false, mine: true, accountRouting: null } as unknown as WorkerHost

it('a refused "Stop all accounts" keeps the question open with the typed reason; a saved one closes it', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  act(() => root.render(createElement(MemoryRouter, null, createElement(WhoPaysSection, { host, now: Date.parse('2026-12-04T09:00:00Z'), onChanged: vi.fn() }))))
  act(() => document.querySelector<HTMLElement>('[data-testid="worker-host-h1-who-pays-stop-all"]')!.click())
  const why = () => document.querySelector<HTMLInputElement>('#worker-host-h1-who-pays-reason')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(why(), 'the bill ran away')
    why()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const go = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="alertdialog"] button')].find((b) => b.textContent?.includes('Stop all accounts'))!
  put.mockResolvedValueOnce({ ok: false, message: 'Not stopped.' })
  await act(async () => go().click())
  expect(why()?.value).toBe('the bill ran away')
  put.mockResolvedValueOnce({ ok: true, message: 'Stopped.' })
  await act(async () => go().click())
  expect(why()).toBeNull()
  act(() => root.unmount())
  container.remove()
})
