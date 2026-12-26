/**
 * @vitest-environment jsdom
 *
 * "Re-check the account" only asks the machine, which answers a minute or two later. The page said
 * "Asked" in a toast and then nothing. Now it waits in place, says what came back even when the
 * problem's card is gone, and says when the machine did not answer.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkerFlag, WorkerHost } from '../../lib/workers'

vi.mock('../../lib/supabase', () => ({ apiFetch: async () => ({ ok: true, data: { id: 'h1', message: 'Asked.' } }), apiFetchMutate: vi.fn() }))

import { ToastProvider } from '../../lib/toast'
import { WorkerFlags } from './WorkerFlags'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flag: WorkerFlag = { id: 'account_check:h1', kind: 'account_check', severity: 'warn', hostId: 'h1', hostname: 'box', laneId: null, laneName: null, projectId: null, title: 'The check timed out', cause: 'It did not answer.', sinceSec: 600, actions: [{ kind: 'recheck_account', label: 'Re-check the account', hostId: 'h1' }] }
const machine = (beat: string, ageSec: number, result: string) => ({ id: 'h1', hostname: 'box', lastHeartbeatAt: beat, status: { checks: { cursor: { result, ageSec } } } }) as unknown as WorkerHost
const reload = vi.fn()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  reload.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const render = (flags: WorkerFlag[], h: WorkerHost) => act(async () => root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(WorkerFlags, { flags, hosts: [h], onChanged: reload })))))
const press = () => act(async () => host.querySelector<HTMLButtonElement>('[data-testid="worker-flag-account_check-recheck_account"]')!.click())
const line = () => host.querySelector('[data-testid="worker-account-check"]')

it('waits for the machine, then says what it found, with the card gone', async () => {
  await render([flag], machine('2026-12-26T00:10:00Z', 600, 'timed_out'))
  await press()
  expect(line()!.textContent).toContain('Asked box to check its account.')
  reload.mockReset()
  await act(async () => void vi.advanceTimersByTime(10_000))
  expect(reload).toHaveBeenCalled()
  // The same check, one heartbeat later: a few seconds of rounding is not a new check.
  await render([flag], machine('2026-12-26T00:11:05Z', 660, 'timed_out'))
  expect(line()!.getAttribute('data-state')).toBe('running')
  await render([], machine('2026-12-26T00:12:00Z', 5, 'expected'))
  expect(line()!.textContent).toContain('the right one is signed in')
})

it('says so when the machine does not answer', async () => {
  await render([flag], machine('2026-12-26T00:10:00Z', 600, 'timed_out'))
  await press()
  await act(async () => void vi.advanceTimersByTime(5 * 60_000))
  expect(line()!.textContent).toContain('No answer from box after 5 minutes.')
})
