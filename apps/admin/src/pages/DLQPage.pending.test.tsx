/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/DLQPage.pending.test.tsx
 * PURPOSE: /queue must not tell someone to create a project while its stats
 *          request is still in flight and the selected app already has jobs.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_QUEUE_STATS, type QueueStats } from '../components/dlq/QueueStatsTypes'
import { forgetHasAnyProject } from '../lib/projectPresence'

const mocks = vi.hoisted(() => {
  const job = {
    id: 'job-1',
    report_id: 'report-1',
    project_id: 'p1',
    stage: 'stage2',
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    last_error: null,
    created_at: new Date().toISOString(),
    completed_at: null,
    reports: {
      description: 'Checkout button does nothing',
      user_category: 'bug',
      created_at: new Date().toISOString(),
    },
  }
  return {
    stats: null as QueueStats | null,
    open: false,
    waiters: [] as Array<() => void>,
    reload: () => {},
    job,
    items: [job],
    refuse: '',
    waiting: 1,
    retried: [] as string[],
  }
})

vi.mock('../lib/supabase', () => ({
  apiFetch: (path: string) => {
    const id = /queue\/([^/]+)\/retry$/.exec(path)?.[1]
    if (id) {
      mocks.retried.push(id)
      return Promise.resolve(id === mocks.refuse ? { ok: false, error: { code: 'FULL', message: 'The queue is full.' } } : { ok: true })
    }
    const payload = {
      ok: true,
      data: {
        items: mocks.items,
        total: mocks.items.length,
        byStatus: { pending: mocks.waiting, dead_letter: 0, failed: 0, running: 0, completed: 0 },
        byStage: {},
        stages: [] as string[],
        days: [] as unknown[],
      },
    }
    if (mocks.open) return Promise.resolve(payload)
    return new Promise((resolve) => {
      mocks.waiters.push(() => resolve(payload))
    })
  },
}))

vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title, children }: { title?: string; children?: unknown }) =>
    createElement('header', null, title, children as never),
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path === '/v1/admin/queue/stats' ? mocks.stats : null,
    loading: path === '/v1/admin/queue/stats' ? mocks.stats == null : false,
    error: null,
    errorCode: null,
    errorMessage: null,
    requestId: null,
    errorEndpoint: null,
    isValidating: path === '/v1/admin/queue/stats' ? mocks.stats == null : false,
    lastFetchedAt: null,
    reload: mocks.reload,
  }),
}))

import { DLQPage } from './DLQPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function releaseQueue() {
  mocks.open = true
  const waiters = mocks.waiters.splice(0)
  for (const waiter of waiters) waiter()
}

beforeEach(() => {
  forgetHasAnyProject()
  window.localStorage.clear()
  mocks.stats = null
  mocks.open = false
  mocks.waiters = []
  mocks.items = [mocks.job]
  mocks.retried = []
  mocks.waiting = 1
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  releaseQueue()
  await act(async () => {
    root.unmount()
  })
  host.remove()
})

function renderPage() {
  act(() => {
    root.render(createElement(MemoryRouter, null, createElement(DLQPage)))
  })
}

describe('queue page while stats are still loading', () => {
  it('does not tell the user to create a project when the selected app already has a pending job', async () => {
    renderPage()
    expect(host.textContent).not.toContain('No apps yet')
    expect(host.textContent).not.toContain('Add your first app')

    mocks.stats = {
      ...EMPTY_QUEUE_STATS,
      hasAnyProject: true,
      projectId: 'p1',
      projectName: 'glot.it',
      projectCount: 1,
      pending: 1,
      topPriority: 'healthy',
      topPriorityLabel: '0 running · 1 pending — pipeline nominal.',
    }
    await act(async () => {
      releaseQueue()
    })
    expect(host.textContent).toContain('Checkout button does nothing')
    expect(host.textContent).not.toContain('No apps yet')
    expect(host.textContent).not.toContain('Add your first app')
  })

  it('still says to create a project when the account really has none', () => {
    mocks.stats = { ...EMPTY_QUEUE_STATS, hasAnyProject: false, topPriority: 'no_project' }
    renderPage()
    // The shared no-app state (review r4): plain "app" words and one way forward.
    expect(host.textContent).toContain('No apps yet')
    expect(host.textContent).toContain('Add your first app to see the reports waiting to be read.')
    expect(host.querySelector('a[href="/onboarding"]')?.textContent).toContain('Add your first app')
  })
})

/** The button in the message, not a row's own "Try again". */
const toastButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Try again→')!

describe('trying this page of stopped jobs again', () => {
  it('says how many started and why the rest did not, and tries only those again', async () => {
    mocks.stats = { ...EMPTY_QUEUE_STATS, hasAnyProject: true, projectId: 'p1', projectName: 'glot.it', projectCount: 1, failed: 2 }
    mocks.open = true
    mocks.items = [{ ...mocks.job, id: 'job-1', status: 'failed' }, { ...mocks.job, id: 'job-2', status: 'failed' }]
    mocks.refuse = 'job-2'
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(DLQPage))))
    })
    const press = (label: string) =>
      act(async () => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).pop()!.click())
    await press('Try these 2 again')
    await press('Retry 2')
    expect(mocks.retried).toEqual(['job-1', 'job-2'])
    expect(document.body.textContent).toContain('Started 1 of 2 jobs again')
    expect(document.body.textContent).toContain('1 is still stopped. The queue is full.')
    // The page keeps the count until the queue is empty, without a reload.
    const line = () => host.querySelector('[data-testid="queue-run"]')!.textContent
    expect(line()).toContain('1 job waiting or running.')
    mocks.retried = []
    await act(async () => toastButton().click())
    expect(mocks.retried).toEqual(['job-2'])
    expect(document.body.textContent).toContain('The job was not started again')
  })
})
