import { describe, expect, it } from 'vitest'
import { cursorReachLine } from './CursorReachLine'

const at = '2026-12-01T12:00:00Z'

describe('a Cursor key that cannot reach your repos', () => {
  it('says which repo in one line, with the one fix and the worker path when it reaches none', () => {
    const line = cursorReachLine({ checkedAt: at, reachable: [], unreachable: ['kensaurus/glot.it', 'kensaurus/a', 'kensaurus/b', 'kensaurus/c', 'kensaurus/d', 'kensaurus/e', 'kensaurus/f'], error: null })
    expect(line).toMatchObject({ tone: 'warn', connect: true, worker: true })
    expect(line!.text).toMatch(/^Can't reach kensaurus\/glot\.it and 6 more\./)
  })

  it('reaching some repos offers the fix but not the worker path', () => {
    expect(cursorReachLine({ checkedAt: at, reachable: ['kensaurus/a'], unreachable: ['kensaurus/b'], error: null })).toMatchObject({ connect: true, worker: false })
  })

  it('reaching every repo is one calm line; a failed listing never reads as "cannot reach"', () => {
    expect(cursorReachLine({ checkedAt: at, reachable: ['kensaurus/a', 'kensaurus/b'], unreachable: [], error: null })).toMatchObject({ tone: 'ok', connect: false })
    expect(cursorReachLine({ checkedAt: at, reachable: [], unreachable: [], error: 'rate_limited' })).toMatchObject({ tone: 'muted', connect: false })
    expect(cursorReachLine(null)).toBeNull()
  })
})
