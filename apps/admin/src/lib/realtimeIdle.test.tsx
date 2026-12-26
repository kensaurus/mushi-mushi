/**
 * @vitest-environment jsdom
 *
 * 2026-12-26: one forgotten console tab held 20 live channels, and the database read its change log
 * for them all day. With nobody at the window the channels are closed; coming back opens them and
 * reads what changed, also between the first refresh and the moment the channels are live again.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rt = vi.hoisted(() => {
  const open = new Set<object>()
  const waiting: Array<() => void> = []
  return {
    open,
    waiting,
    channel: vi.fn(() => {
      const ch = {
        on: () => ch,
        subscribe: (cb?: (s: string) => void) => {
          open.add(ch)
          waiting.push(() => cb?.('SUBSCRIBED'))
          return ch
        },
      }
      return ch
    }),
    removeChannel: vi.fn((ch: object) => { open.delete(ch) }),
  }
})
vi.mock('./supabase', () => ({ supabase: { channel: rt.channel, removeChannel: rt.removeChannel } }))

import { useRealtime, useRealtimeReload } from './realtime'
import { useStagedRealtime } from './useStagedRealtime'
import { IDLE_PAUSE_MS, resetIdleForTests } from './userIdle'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const reload = vi.fn()
const answer = () => act(() => { for (const w of rt.waiting.splice(0)) w() })
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  resetIdleForTests()
  rt.open.clear()
  rt.waiting.length = 0
  reload.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const HOOKS = {
  useRealtime: { use: () => useRealtime({ table: 'reports' }, reload), channels: 1 },
  useRealtimeReload: { use: () => useRealtimeReload(['reports', 'fix_attempts'], reload), channels: 2 },
  useStagedRealtime: { use: () => useStagedRealtime({ tables: ['reports'], onApply: reload }), channels: 1 },
}

describe.each(Object.entries(HOOKS))('%s with nobody at the window', (_name, { use, channels }) => {
  function Page() {
    use()
    return null
  }

  it('closes its channels after 15 minutes, and coming back reads what changed once they are live', () => {
    act(() => root.render(createElement(Page)))
    answer()
    advance(1_000)
    expect(rt.open.size).toBe(channels)
    expect(reload).not.toHaveBeenCalled()

    advance(IDLE_PAUSE_MS)
    expect(rt.open.size).toBe(0)

    act(() => { window.dispatchEvent(new Event('keydown')) })
    expect(rt.open.size).toBe(channels)
    advance(1_000)
    const beforeLive = reload.mock.calls.length
    answer()
    advance(1_000)
    expect(reload.mock.calls.length).toBe(beforeLive + 1)
    // Nothing keeps firing after that.
    advance(60_000)
    expect(reload.mock.calls.length).toBe(beforeLive + 1)
  })
})
