/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/lib/visibleTimeout.test.ts
 * PURPOSE: A chained poll's next tick waits for a visible tab (MB-089): a hidden tab makes no
 *          read, a returning tab resumes at once, and a cancel stops both the timer and the wait.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearVisibleTimeout, visibleTimeout } from './visibleTimeout'

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('visibleTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.useRealTimers()
    setVisibility('visible')
  })

  it('runs after the delay in a visible tab', () => {
    const fn = vi.fn()
    visibleTimeout(fn, 10_000)
    vi.advanceTimersByTime(9_999)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('makes no call while hidden, then runs once when the tab is visible again', () => {
    const fn = vi.fn()
    setVisibility('hidden')
    visibleTimeout(fn, 10_000)
    vi.advanceTimersByTime(60_000)
    expect(fn).not.toHaveBeenCalled()
    setVisibility('visible')
    expect(fn).toHaveBeenCalledTimes(1)
    setVisibility('hidden')
    setVisibility('visible')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('a cancel stops the timer and the wait for visibility', () => {
    const a = vi.fn()
    clearVisibleTimeout(visibleTimeout(a, 10_000))
    vi.advanceTimersByTime(10_000)
    expect(a).not.toHaveBeenCalled()

    const b = vi.fn()
    setVisibility('hidden')
    const t = visibleTimeout(b, 10_000)
    vi.advanceTimersByTime(10_000)
    clearVisibleTimeout(t)
    setVisibility('visible')
    expect(b).not.toHaveBeenCalled()
    clearVisibleTimeout(null)
  })
})
