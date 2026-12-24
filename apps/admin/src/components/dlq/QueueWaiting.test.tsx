/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/dlq/QueueWaiting.test.tsx
 * PURPOSE: Parked and stopped reports each say what happened and hold their own button, once on the page.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueueWaiting } from './QueueWaiting'
import { EMPTY_QUEUE_STATS, type QueueStats } from './QueueStatsTypes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (over: Partial<QueueStats>, canEdit = true) => {
  const onSendOn = vi.fn()
  const onStartAgain = vi.fn()
  act(() => root.render(<QueueWaiting stats={{ ...EMPTY_QUEUE_STATS, hasAnyProject: true, ...over }} canEdit={canEdit} onSendOn={onSendOn} sendingOn={false} onStartAgain={onStartAgain} startingAgain={false} />))
  return { onSendOn, onStartAgain }
}
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === words)

describe('reports that wait', () => {
  it('says what stopped, part by part, and each button does its own job', () => {
    const calls = show({ topPriority: 'dead_letter', reportsQueued: 2, recoverable: 4, strandedReports: 1, retryableFailed: 2, stalePending: 1 })
    expect(host.querySelector('[data-testid="queue-parked"]')?.textContent).toContain('2 reports are parked')
    expect(host.querySelector('[data-testid="queue-stopped"]')?.textContent).toContain('1 report not read yet, 2 failed jobs with tries left, 1 job waiting over 15 minutes')
    act(() => button('Read them now')!.click())
    expect(calls.onSendOn).toHaveBeenCalledTimes(1)
    expect(calls.onStartAgain).not.toHaveBeenCalled()
    act(() => button('Start them again')!.click())
    expect(calls.onStartAgain).toHaveBeenCalledTimes(1)
  })

  it('leaves out what the message on top already offers', () => {
    show({ topPriority: 'circuit_breaker', reportsQueued: 2 })
    expect(host.textContent).toBe('')
    show({ topPriority: 'stalled', recoverable: 3, stalePending: 3 })
    expect(host.textContent).toBe('')
  })

  it('shows a viewer the facts without the buttons', () => {
    show({ topPriority: 'healthy', reportsQueued: 1 }, false)
    expect(host.textContent).toContain('1 report is parked')
    expect(host.querySelector('button')).toBeNull()
  })
})
