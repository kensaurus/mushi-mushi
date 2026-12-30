// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest'
import { endRuns } from './end-runs.js'

describe('Ctrl+C in the studio', () => {
  it('ends at once when no run is going', () => {
    const exit = vi.fn()
    endRuns([], exit, vi.fn())()
    expect(exit).toHaveBeenCalledWith(130)
  })

  it('stops the run, waits until it has put its things away, then ends', async () => {
    const exit = vi.fn()
    const abort = new AbortController()
    let finish = () => {}
    const done = new Promise<void>((resolve) => { finish = resolve })
    endRuns([{ abort, done }], exit, vi.fn())()
    expect(abort.signal.aborted).toBe(true)
    expect(exit).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130))
  })

  it('ends at once on the second press', () => {
    const exit = vi.fn()
    const press = endRuns([{ abort: new AbortController(), done: new Promise(() => {}) }], exit, vi.fn())
    press()
    press()
    expect(exit).toHaveBeenCalledTimes(1)
  })
})
