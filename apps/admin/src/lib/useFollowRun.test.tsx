/**
 * @vitest-environment jsdom
 *
 * A job a button started: the line stays while it runs, ends on another result than before the press,
 * and after the limit says that no answer came. It never ends on a clock or on a missing result.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunLine } from '../components/signal/RunLine'
import { useFollowRun } from './useFollowRun'
import { LIVE_RUN_POLL_MS } from './useFocusRefresh'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const LIMIT = 5 * 60_000
const read = vi.fn()
let run: ReturnType<typeof useFollowRun>
let host: HTMLDivElement
let root: Root

function Probe({ mark }: { mark: string | null | undefined }) {
  run = useFollowRun({ mark, read, limitMs: LIMIT })
  return createElement(RunLine, { state: run.state, running: 'It runs', ended: { status: 'idle', text: 'It ended' }, late: 'No answer came' })
}
const show = (mark: string | null | undefined) => act(() => root.render(createElement(Probe, { mark })))
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const line = () => host.querySelector('[role="status"]')!

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('useFollowRun', () => {
  it('reads nothing and says nothing until a job is started', () => {
    show('a')
    pass(LIMIT)
    expect(read).not.toHaveBeenCalled()
    expect(line().textContent).toBe('')
  })

  it('says it runs at once, keeps reading by itself, and ends on another result', () => {
    show('a')
    act(() => run.start('a'))
    expect(line().textContent).toBe('It runs')
    pass(LIVE_RUN_POLL_MS * 2)
    expect(read).toHaveBeenCalledTimes(2)
    show('a')
    expect(line().getAttribute('data-state')).toBe('running')
    show('b')
    expect(line().textContent).toBe('It ended')
    pass(LIMIT)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('says no answer came after the limit, and a later result still ends it', () => {
    show('a')
    act(() => run.start('a'))
    pass(LIMIT)
    expect(line().textContent).toBe('No answer came')
    show('b')
    expect(line().textContent).toBe('It ended')
  })

  it('a second press starts the clock again', () => {
    show('a')
    act(() => run.start('a'))
    pass(LIMIT - 1_000)
    act(() => run.start('a'))
    pass(2_000)
    expect(line().textContent).toBe('It runs')
  })

  it('takes the first read as what was there before, and a missing result is no result', () => {
    show(undefined)
    act(() => run.start(undefined))
    show('a')
    expect(line().textContent).toBe('It runs')
    show(null)
    expect(line().textContent).toBe('It runs')
    show('b')
    expect(line().textContent).toBe('It ended')
  })
})
