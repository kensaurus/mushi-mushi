/**
 * @vitest-environment jsdom
 *
 * 2026-12-04: automation browsers report every tab visible, so visibility-only polling never
 * paused (21k api calls an hour); a person's forgotten tab did the same. With nobody at the window
 * the console polls every 5 minutes after 2 minutes, stops after 15, and any input resumes at once.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getIdleState, IDLE_PAUSE_MS, IDLE_SLOW_MS, onIdleResume, resetIdleForTests } from './userIdle'
import { useVisiblePolling } from './useVisiblePolling'
import { FreshnessPill } from '../components/ui/layout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  resetIdleForTests()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const MIN = 60_000
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function Poller({ reload }: { reload: () => void }) {
  useVisiblePolling(reload, 15_000)
  return null
}

describe('idle state', () => {
  it('goes slow after 2 minutes, paused after 15, and back to active on input', () => {
    const resumed = vi.fn()
    const off = onIdleResume(resumed)
    expect(getIdleState()).toBe('active')
    advance(IDLE_SLOW_MS)
    expect(getIdleState()).toBe('slow')
    advance(IDLE_PAUSE_MS - IDLE_SLOW_MS)
    expect(getIdleState()).toBe('paused')
    act(() => { window.dispatchEvent(new Event('keydown')) })
    expect(getIdleState()).toBe('active')
    expect(resumed).toHaveBeenCalledOnce()
    off()
  })
})

describe('polling backs off when nobody is at the window', () => {
  it('polls as asked while active, every 5 minutes after 2 idle minutes, never after 15', () => {
    const reload = vi.fn()
    act(() => root.render(createElement(Poller, { reload })))
    advance(2 * MIN - 1_000)
    // 15 s polling while active (15 s .. 105 s): 7 reads.
    expect(reload).toHaveBeenCalledTimes(7)
    reload.mockClear()
    advance(13 * MIN)
    // Slow from 2 to 15 minutes: one read per 5 minutes at most (was 52 at 15 s).
    expect(reload.mock.calls.length).toBeLessThanOrEqual(3)
    reload.mockClear()
    advance(60 * MIN)
    // Paused: nothing for an hour (was 240 reads).
    expect(reload).not.toHaveBeenCalled()
  })

  it('any input resumes at once with a refresh, then polls as usual', () => {
    const reload = vi.fn()
    act(() => root.render(createElement(Poller, { reload })))
    advance(20 * MIN)
    reload.mockClear()
    act(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect(reload).toHaveBeenCalledTimes(1)
    advance(30_000)
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('says "Paused while idle" with a Resume button, and Resume refreshes', () => {
    const reload = vi.fn()
    act(() => root.render(createElement('div', null, createElement(Poller, { reload }), createElement(FreshnessPill, { at: new Date().toISOString() }))))
    expect(host.querySelector('[data-testid="freshness-paused"]')).toBeNull()
    advance(IDLE_PAUSE_MS)
    const paused = host.querySelector('[data-testid="freshness-paused"]')
    expect(paused?.textContent).toContain('Paused while idle')
    reload.mockClear()
    act(() => { (paused!.querySelector('button') as HTMLButtonElement).click() })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="freshness-paused"]')).toBeNull()
  })
})
