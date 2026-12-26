/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/QaCoveragePage.empty.test.tsx
 * PURPOSE: The Scheduled tests page as a list beside the test being read.
 *          An app with no scheduled tests shows one empty state with one
 *          "+ New story" (2026-11-18 sweep: a banner, a snapshot of zeros and
 *          an empty card said it three times, with three buttons).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  coverage: [] as unknown[],
  loading: false,
  wide: true,
  pending: [] as unknown[],
  runs: [] as unknown[],
  fetch: (_path: string, _init?: RequestInit): unknown => ({ ok: true, data: null }),
}))

vi.mock('../lib/supabase', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  apiFetch: async (path: string, init?: RequestInit) => mocks.fetch(path, init),
}))

vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ has: () => mocks.pending.length > 0, canEditProject: true }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const base = { reload: vi.fn(), lastFetchedAt: null, isValidating: false, loading: mocks.loading, error: null }
    if (!path) return { ...base, data: null }
    if (path.endsWith('/qa-coverage/stats')) {
      return { ...base, data: { hasAnyProject: true, projectId: 'p1', projectName: 'Shop', totalStories: 0, enabledStories: 0, topPriority: 'no_stories', topPriorityLabel: null } }
    }
    // Nothing has answered yet: no data, as the real hook has it.
    if (path.endsWith('/qa-coverage')) return { ...base, data: mocks.loading ? null : { coverage: mocks.coverage } }
    if (path.endsWith('/pending-review')) return { ...base, data: { stories: mocks.pending } }
    if (path.includes('/runs?')) return { ...base, data: { runs: mocks.runs } }
    return { ...base, data: null }
  },
}))
vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), mocks.wide] }
})
vi.mock('../lib/realtime', () => ({ useRealtime: () => undefined, useRealtimeReload: () => undefined }))
vi.mock('../components/PageHeaderBar', () => ({
  PageHeaderBar: ({ title, projectScope, strip, children }: { title: string; projectScope?: string | null; strip?: unknown; children?: unknown }) =>
    createElement('header', { 'data-testid': 'header' }, title, projectScope ? ` · ${projectScope}` : '', strip as never, children as never),
}))

import { QaCoveragePage } from './QaCoveragePage'
import { rememberProjectNames } from '../lib/projectPresence'
import { setStoredProjectScopeMode } from '../lib/projectScope'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  mocks.loading = false
  mocks.wide = true
  mocks.pending = []
  mocks.runs = []
  mocks.coverage = []
  mocks.fetch = () => ({ ok: true, data: null })
  window.localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('QaCoveragePage with no scheduled tests', () => {
  it('says so once, with one "+ New test" and no snapshot of zeros', async () => {
    mocks.coverage = []
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(QaCoveragePage))))
    })
    const text = host.textContent ?? ''
    expect(text).toContain('No scheduled tests yet')
    expect(text).not.toContain('No scheduled tests on Shop')
    expect(text).not.toContain('Summary')
    const newStory = [...host.querySelectorAll('button')].filter((b) => b.textContent?.includes('New test'))
    expect(newStory).toHaveLength(1)
    expect(host.querySelector('[data-testid="header"]')!.textContent).not.toContain('New test')
  })

  it('puts the CTA before a collapsed, neutral runner guide with real code (round-2 sweep)', async () => {
    mocks.coverage = []
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(QaCoveragePage))))
    })
    const text = host.textContent ?? ''
    const details = host.querySelector('details')!
    expect(details).not.toBeNull()
    expect(details.open).toBe(false)
    // "+ New story" comes before the guide in document order.
    const newStory = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('New test'))!
    expect(newStory.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(text).not.toContain('No stories')
    expect(text).not.toContain('`')
    expect(details.querySelector('code')?.textContent).toBe('mushi qa run')
    expect(details.querySelector('[class*="bg-warn"]')).toBeNull()
  })
})

describe('QaCoveragePage while the list is loading under All apps', () => {
  it('names the app in the header instead of leaving the scope blank', async () => {
    mocks.loading = true
    rememberProjectNames([{ id: 'p1', name: 'glot.it' }])
    setStoredProjectScopeMode('all')
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/qa-coverage?apps=all'] },
          createElement(ToastProvider, null, createElement(QaCoveragePage)),
        ),
      )
    })
    const header = host.querySelector('[data-testid="header"]')!.textContent ?? ''
    expect(header).toContain('Robot tests')
    expect(header).toContain('glot.it')
    expect(host.querySelector('[aria-label="Loading scheduled tests"]')).not.toBeNull()
  })
})

describe('QaCoveragePage lead when every test was skipped', () => {
  it('says why in one sentence and offers one button that moves them to the cloud', async () => {
    const story = (id: string, name: string) => ({
      story_id: id, project_id: 'p1', name, enabled: true, browser_provider: 'local', last_run_status: 'skipped',
      runs_24h: 24, passed_24h: 0, failed_24h: 0, error_24h: 0, pass_rate_pct: null, last_run_at: null, last_failure_url: null,
      last_7d: [{ day: '2026-11-19', passed: 0, failed: 0, skipped: 24 }],
    })
    mocks.coverage = [story('a', 'Login'), story('b', 'Checkout'), story('c', 'Signup')]
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(QaCoveragePage))))
    })
    const status = host.querySelector('[data-testid="qa-status"]')!
    expect(status.textContent).toContain('3 tests never ran: they are set to run on your computer only.')
    expect(host.querySelector('[data-testid="qa-run-all-in-cloud"]')?.textContent).toBe('Run all 3 in the cloud')
    // Each row says it did not run, and each test says why where it is read.
    const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="qa-test-row"]')]
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Did not run'), expect.stringContaining('Did not run'), expect.stringContaining('Did not run')])
    for (const r of rows) {
      await act(async () => r.querySelector('a')!.click())
      expect(host.querySelectorAll('[data-testid="qa-skip-reason"]')).toHaveLength(1)
      expect(host.querySelector('[data-testid="qa-skip-reason"]')!.textContent).toContain('so the schedule skips it')
    }
    // Its strip marks the day as skipped, not failed.
    expect(host.querySelector('[data-testid="qa-run-strip"] li')?.getAttribute('data-tone')).toBe('skip')
    // The old banner and the snapshot of numbers are gone: the status is said once.
    expect(host.textContent).not.toContain('No test results yet')
    expect(host.textContent).not.toContain('Summary')
  })

  it('gives one answer for the lot: how many moved, why the rest did not, and tries only the refused one again', async () => {
    const story = (id: string) => ({
      story_id: id, project_id: 'p1', name: id, enabled: true, browser_provider: 'local', last_run_status: 'skipped',
      runs_24h: 24, passed_24h: 0, failed_24h: 0, error_24h: 0, pass_rate_pct: null, last_run_at: null, last_failure_url: null,
      last_7d: [{ day: '2026-11-19', passed: 0, failed: 0, skipped: 24 }],
    })
    mocks.coverage = [story('a'), story('b'), story('c')]
    const saved: string[] = []
    let refuse = true
    mocks.fetch = (path, init) => {
      const id = path.split('/').pop()!
      if (init?.method !== 'PATCH' && init?.method !== 'PUT') return { ok: true, data: { script: id === 'c' ? "import { test } from '@playwright/test'\ntest('x', async ({ page }) => { await page.goto('/') })" : null } }
      saved.push(id)
      return refuse && id === 'b' ? { ok: false, error: { code: 'X', message: 'This plan has no cloud runs left.' } } : { ok: true, data: null }
    }
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(QaCoveragePage))))
    })
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="qa-run-all-in-cloud"]')!.click())
    expect(saved).toEqual(['a', 'b'])
    expect(document.body.textContent).toContain('1 of 3 tests now run in the cloud')
    expect(document.body.textContent).toContain('1 is a Playwright script')
    expect(document.body.textContent).toContain('1 could not be switched. This plan has no cloud runs left.')
    refuse = false
    saved.length = 0
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Try again→')!.click())
    expect(saved).toEqual(['b'])
    expect(document.body.textContent).toContain('It now runs in the cloud on its schedule')
  })
})

describe('the list and the test beside it', () => {
  const test = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    story_id: id, project_id: 'p1', name, enabled: true, browser_provider: 'firecrawl_actions', last_run_status: 'passed',
    runs_24h: 24, passed_24h: 24, failed_24h: 0, error_24h: 0, pass_rate_pct: 100, last_run_at: null, last_failure_url: null, last_7d: null, ...over,
  })
  const failing = (id: string, name: string, rate: number) => test(id, name, { last_run_status: 'failed', pass_rate_pct: rate, passed_24h: 1, failed_24h: 1 })
  const review = (id: string, name: string) => ({ id, name, source: 'test_gen_from_story', origin_story_node_id: null, automation_mode: 'review', approval_status: 'pending_review', generated_pr_url: null, created_at: '2026-12-01T00:00:00Z' })
  const open = (at = '/qa-coverage') =>
    act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(ToastProvider, null, createElement(QaCoveragePage)))))
  const names = () => [...host.querySelectorAll('[data-testid="qa-test-row"] a')].map((a) => a.textContent)
  const inPane = () => host.querySelector('aside h3')?.textContent
  const button = (words: string, from: ParentNode = document) => [...from.querySelectorAll('button')].find((b) => b.textContent?.includes(words))

  it('lists the worst first, then what waits for a person, and reads the first one', async () => {
    mocks.coverage = [test('ok', 'Search'), test('off', 'Old', { enabled: false, runs_24h: 0, passed_24h: 0, pass_rate_pct: null }), failing('bad', 'Login', 60), failing('worst', 'Checkout', 10), test('w1', 'Waits')]
    mocks.pending = [review('w1', 'Waits')]
    await open()
    // A test that waits is a stored test too: it stands in the list once.
    expect(names()).toEqual(['Checkout', 'Login', 'Waits', 'Search', 'Old'])
    expect(inPane()).toBe('Checkout')
    expect(host.querySelector('[data-testid="qa-status"]')!.textContent).toBe('2 tests failing in the last 24 hours.')
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(['All5', 'To review1', 'Failing2', 'Passing1', 'Nothing checked in 24h0', 'Turned off1'])
  })

  // 2026-12-25: New test, Run all in the cloud and Approve were filled at the same time.
  it('has one filled button at a time: the test in hand, then the line above the list, then New test', async () => {
    const filled = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent)
    mocks.coverage = [failing('bad', 'Login', 10), test('ok', 'Search')]
    mocks.pending = [review('w1', 'Waits')]
    await open()
    expect(inPane()).toBe('Login')
    expect(filled()).toEqual(['Run now'])
    expect(host.querySelector('[data-testid="qa-open-worst"]')).toBeNull()
    const row = (name: string) => [...host.querySelectorAll<HTMLElement>('[data-testid="qa-test-row"] a')].find((a) => a.textContent === name)!
    await act(async () => row('Waits').click())
    expect(filled()).toEqual(['Approve'])
    await act(async () => row('Search').click())
    expect(filled()).toEqual(['Open the failed test'])
    await act(async () => host.querySelector<HTMLElement>('[data-testid="qa-open-worst"]')!.click())
    expect(inPane()).toBe('Login')
    await act(async () => root.unmount())
    root = createRoot(host)
    mocks.coverage = [test('ok', 'Search')]
    mocks.pending = []
    await open()
    expect(filled()).toEqual(['New test'])
  })

  it('on a phone the line above the list opens the failed test, from another tab too', async () => {
    mocks.wide = false
    mocks.coverage = [failing('bad', 'Login', 10), test('ok', 'Search')]
    await open('/qa-coverage?tab=passing')
    await act(async () => host.querySelector<HTMLElement>('[data-testid="qa-open-worst"]')!.click())
    expect(inPane()).toBe('Login')
  })

  it('opens the test an older link names, and says when a link names none of the list', async () => {
    mocks.coverage = [failing('bad', 'Login', 60), test('ok', 'Search')]
    await open('/qa-coverage?highlight=ok')
    expect(inPane()).toBe('Search')
    await act(async () => root.unmount())
    root = createRoot(host)
    await open('/qa-coverage?tab=failing&story=ok')
    expect(names()).toEqual(['Login'])
    expect(host.querySelector('[data-testid="qa-test-missing"]')).not.toBeNull()
  })

  it('on a phone shows the list alone, then the test with a way back', async () => {
    mocks.wide = false
    mocks.coverage = [failing('bad', 'Login', 60)]
    await open()
    expect(host.querySelector('[data-testid="qa-test-pane"]')).toBeNull()
    await act(async () => host.querySelector<HTMLElement>('[data-testid="qa-test-row"] a')!.click())
    expect(host.querySelector('[data-testid="qa-test-pane"]')).not.toBeNull()
    await act(async () => host.querySelector<HTMLElement>('[data-testid="pane-back"]')!.click())
    expect(host.querySelector('[data-testid="qa-test-pane"]')).toBeNull()
  })

  it('takes an approved test off the list and keeps a refused one', async () => {
    mocks.pending = [review('w1', 'Waits'), review('w2', 'Waits too')]
    mocks.fetch = () => ({ ok: false, error: { code: 'X', message: 'Not now.' } })
    await open()
    await act(async () => button('Approve', host)!.click())
    expect(names()).toEqual(['Waits', 'Waits too'])
    expect(document.body.textContent).toContain('Not now.')
    const sent: unknown[] = []
    mocks.fetch = (path, init) => {
      sent.push([path, init?.method, JSON.parse(String(init?.body)).status])
      return { ok: true, data: null }
    }
    await act(async () => button('Approve', host)!.click())
    expect(sent).toEqual([['/v1/admin/inventory/p1/stories/w1/approval', 'PATCH', 'approved']])
    expect(names()).toEqual(['Waits too'])
    expect(inPane()).toBe('Waits too')
  })

  it('gives Run now back when the run it started has ended', async () => {
    mocks.coverage = [test('ok', 'Search')]
    mocks.fetch = () => ({ ok: true, data: { run_id: 'r9', queued: true } })
    await open()
    await act(async () => button('Run now', host)!.click())
    expect(button('Queued…', host)).toBeTruthy()
    expect(button('Run now', host)).toBeUndefined()
    mocks.runs = [{ id: 'r9', story_id: 'ok', status: 'passed', latency_ms: 900, started_at: '2026-12-01T00:00:00Z', finished_at: null, provider: null, provider_session_url: null, summary: 'Fine', assertion_failures: [], error_message: null, triggered_by: 'manual', created_at: '2026-12-01T00:00:00Z' }]
    await open()
    expect(button('Run now', host)).toBeTruthy()
  })

  it('shows the press at once, stays Queued well past two minutes, and says when no result came', async () => {
    vi.useFakeTimers()
    try {
      mocks.coverage = [test('ok', 'Search')]
      let accept: (answer: unknown) => void = () => {}
      mocks.fetch = () => new Promise((resolve) => { accept = resolve })
      await open()
      await act(async () => button('Run now', host)!.click())
      expect(button('Run now', host)!.disabled).toBe(true)
      await act(async () => accept({ ok: true, data: { run_id: 'r9', queued: true } }))
      await act(async () => void vi.advanceTimersByTime(3 * 60_000))
      expect(button('Queued…', host)).toBeTruthy()
      await act(async () => void vi.advanceTimersByTime(7 * 60_000))
      expect(button('Run now', host)!.disabled).toBe(false)
      expect(host.querySelector('[data-testid="qa-run-late"]')!.textContent).toContain('No result from the last run you started.')
    } finally {
      vi.useRealTimers()
    }
  })
})
