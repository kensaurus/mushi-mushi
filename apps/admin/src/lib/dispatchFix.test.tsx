/**
 * @vitest-environment jsdom
 *
 * Following a started fix: one lost read no longer reads as a failed fix, and after ten minutes a fix
 * the server calls running is not called failed to start.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./supabase', () => ({
  apiFetch: (path: string, init?: { method?: string }) => (init?.method === 'POST' ? Promise.resolve({ ok: true, data: { dispatchId: 'd1' } }) : mocks.read(path)),
  // No session: the hook polls instead of opening a stream.
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}))
vi.mock('./track', () => ({ trackSelf: vi.fn() }))

import { useDispatchFix, type DispatchState } from './dispatchFix'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let state: DispatchState
let start: () => Promise<unknown>
let root: Root
function Probe() {
  const fix = useDispatchFix('r1', 'p1')
  state = fix.state
  start = fix.dispatch
  return null
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
beforeEach(async () => {
  vi.useFakeTimers()
  mocks.read.mockReset()
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Probe)))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

it('one lost read is not a failed fix', async () => {
  mocks.read.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, data: { dispatchId: 'd1', status: 'completed', pr_url: 'https://github.com/o/web/pull/1' } })
  await act(async () => void (await start()))
  await pass(0)
  expect(state.status).toBe('queued')
  await pass(2_500)
  expect(state).toMatchObject({ status: 'completed', prUrl: 'https://github.com/o/web/pull/1' })
})

it('a fix that still runs after ten minutes is not called one that did not start', async () => {
  mocks.read.mockResolvedValue({ ok: true, data: { dispatchId: 'd1', status: 'running' } })
  await act(async () => void (await start()))
  await pass(11 * 60_000)
  expect(state.error).toBe('No result after 10 minutes. The agent may still be working: the Fixes page shows it.')
})
