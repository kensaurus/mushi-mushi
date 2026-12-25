import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRageCounter } from './rage-count'

let sessionId = 'ms_1'
vi.mock('@mushi-mushi/core', () => ({ getSessionId: () => sessionId }))

beforeEach(() => {
  sessionStorage.clear()
  sessionId = 'ms_1'
})

// Rage clicks per session (review r3 P2-1, decision D26): a number in memory, sent only with the
// session tracker's own requests.
describe('createRageCounter', () => {
  it('session_start says 0; session_end carries the total, a number only', () => {
    const c = createRageCounter()
    expect(c.extra('session_start')).toEqual({ rage_clicks: 0 })
    c.note()
    c.note()
    expect(c.extra('session_end')).toEqual({ rage_clicks: 2 })
    // Every hide repeats the total (the server overwrites it), never a delta.
    expect(c.extra('session_end')).toEqual({ rage_clicks: 2 })
  })

  it('a heartbeat carries the total only when it grew since it was last sent', () => {
    const c = createRageCounter()
    c.extra('session_start')
    expect(c.extra('session_heartbeat')).toBeUndefined()
    c.note()
    expect(c.extra('session_heartbeat')).toEqual({ rage_clicks: 1 })
    expect(c.extra('session_heartbeat')).toBeUndefined()
    c.note()
    expect(c.extra('session_heartbeat')).toEqual({ rage_clicks: 2 })
  })

  it('a session with no rage click sends nothing after its 0, and page views never carry it', () => {
    const c = createRageCounter()
    c.extra('session_start')
    expect(c.extra('session_end')).toBeUndefined()
    c.note()
    expect(c.extra('page_view')).toBeUndefined()
  })

  it('a new session starts at 0, and clicks before the first session_start are dropped', () => {
    const c = createRageCounter()
    c.note()
    expect(c.extra('session_start')).toEqual({ rage_clicks: 0 })
    expect(c.extra('session_end')).toBeUndefined()
    c.note()
    sessionId = 'ms_2'
    expect(c.extra('session_start')).toEqual({ rage_clicks: 0 })
    expect(c.extra('session_end')).toBeUndefined()
  })

  it('a page load in the same session goes on with the total', () => {
    const first = createRageCounter()
    first.extra('session_start')
    first.note()
    first.note()
    const second = createRageCounter()
    expect(second.extra('session_start')).toEqual({ rage_clicks: 2 })
    expect(second.extra('session_heartbeat')).toBeUndefined()
    second.note()
    expect(second.extra('session_end')).toEqual({ rage_clicks: 3 })
  })

  it('counts nothing while paused (consent denied), and keeps the total it had', () => {
    const c = createRageCounter()
    c.extra('session_start')
    c.note()
    c.pause(true)
    c.note()
    c.note()
    c.pause(false)
    expect(c.extra('session_end')).toEqual({ rage_clicks: 1 })
  })

  it('stops at the server bound of 10,000', () => {
    const c = createRageCounter()
    c.extra('session_start')
    for (let i = 0; i < 10_050; i++) c.note()
    expect(c.extra('session_end')).toEqual({ rage_clicks: 10_000 })
  })
})
