/**
 * @vitest-environment jsdom
 *
 * /ci finished jobs (BL-430): a "CI Gate" that failed only because the test job did gets no card
 * and is not in "Tests failed" or "All". A link straight to it still shows it.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import type { CiJob } from '../../lib/ciTypes'
import { FIXTURE_JOBS } from './__fixtures__/ciOverview'
import { CiQueueBoard } from './CiQueueBoard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
const failed = (id: string, over: Partial<CiJob> = {}): CiJob => ({ ...FIXTURE_JOBS.find((j) => j.id === 'j7')!, id, jobName: id, createdAt: at(30), startedAt: at(29), completedAt: at(20), ...over })
const JOBS = [failed('tests'), failed('CI-Gate', { repeats: true })]

let root: Root | null = null
let host: HTMLDivElement | null = null
const render = (focusJobId: string | null) => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(createElement(MemoryRouter, null, createElement(CiQueueBoard, { jobs: JOBS, fixLinks: new Map(), focusJobId } as never))))
  return host
}
afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
})

describe('CiQueueBoard', () => {
  it('shows and counts the failure once', () => {
    const el = render(null)
    expect(el.querySelector('[data-testid="ci-queue-job-tests"]')).not.toBeNull()
    expect(el.querySelector('[data-testid="ci-queue-job-CI-Gate"]')).toBeNull()
    expect(el.querySelector('[data-testid="ci-queue-count-finished"]')?.textContent).toContain('1')
  })

  it('shows the summing-up job when a link leads to it', () => {
    expect(render('CI-Gate').querySelector('[data-testid="ci-queue-job-CI-Gate"]')).not.toBeNull()
  })
})
