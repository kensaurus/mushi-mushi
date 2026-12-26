/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/dlq/QueueWaiting.test.tsx
 * PURPOSE: Parked and stopped reports each say what happened and hold their own button, once on the page.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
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

const show = (over: Partial<QueueStats>, canEdit = true, retryListed: Parameters<typeof QueueWaiting>[0]['retryListed'] = null) => {
  const onSendOn = vi.fn()
  const onStartAgain = vi.fn()
  act(() => root.render(<MemoryRouter><QueueWaiting stats={{ ...EMPTY_QUEUE_STATS, hasAnyProject: true, ...over }} canEdit={canEdit} retryListed={retryListed} onSendOn={onSendOn} sendingOn={false} onStartAgain={onStartAgain} startingAgain={false} /></MemoryRouter>))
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

  it('has one filled button, on the worst of them', () => {
    const filled = () => [...host.querySelectorAll('.bg-brand')].map((b) => b.textContent)
    const onRetry = vi.fn()
    show({ topPriority: 'dead_letter', deadLetter: 2, reportsQueued: 2, recoverable: 3 }, true, { lane: 'dead_letter', label: 'Try these 2 again', onRetry })
    expect([...host.querySelectorAll('[data-list-row]')].map((r) => r.getAttribute('data-testid'))).toEqual(['queue-gave-up', 'queue-parked', 'queue-stopped'])
    expect(filled()).toEqual(['Try these 2 again'])
    act(() => button('Try these 2 again')!.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
    show({ topPriority: 'circuit_breaker', reportsQueued: 2, recoverable: 3 })
    expect(filled()).toEqual(['Read them now'])
    show({ topPriority: 'stalled', recoverable: 3, stalePending: 3, oldestPendingMinutes: 34_865 })
    expect(filled()).toEqual(['Start them again'])
    expect(host.textContent).toContain('the oldest has waited 24 d')
  })

  it('leads to the jobs that gave up while another state is listed, and is empty when all is well', () => {
    show({ topPriority: 'dead_letter', deadLetter: 1 })
    expect(host.querySelector('a')?.getAttribute('href')).toContain('/queue?status=dead_letter')
    show({ topPriority: 'healthy', completed: 9 })
    expect(host.textContent).toBe('')
  })

  it('shows a viewer the facts without the buttons', () => {
    show({ topPriority: 'healthy', reportsQueued: 1 }, false)
    expect(host.textContent).toContain('1 report is parked')
    expect(host.querySelector('button')).toBeNull()
  })
})
