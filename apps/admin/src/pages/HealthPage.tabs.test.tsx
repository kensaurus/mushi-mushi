/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/pages/HealthPage.tabs.test.tsx
 * PURPOSE: What the sections of Mushi Mushi health say about a busy server: AI calls (what they were for,
 *          which models answered), scheduled jobs (with the scheduler's list, and without it) and the
 *          newest calls with their filters and links.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const NOW = '2026-12-20T09:00:00Z'
const call = (over: object = {}) => ({
  function_name: 'classify-report', used_model: 'small-model', primary_model: 'small-model', fallback_used: false, status: 'success', latency_ms: 850,
  input_tokens: 900, output_tokens: 100, created_at: '2026-12-20T08:58:00Z', langfuse_trace_id: null, report_id: 'r1', key_source: null, ...over,
})
const LLM = {
  window: '24h', totalCalls: 1200, fallbacks: 60, fallbackRate: 0.05, errors: 3, errorRate: 0.0025, avgLatencyMs: 850, p95LatencyMs: 4200, latencyExact: false, breakdownCalls: 1000,
  byModel: { 'small-model': { calls: 900, errors: 0, tokens: 120000 }, 'large-model': { calls: 100, errors: 1, tokens: 45000 } },
  byFunction: {
    'classify-report': { calls: 900, errors: 0, fallbacks: 60, avgLatencyMs: 850, p95LatencyMs: 2000, costUsd: 0.1234 },
    'fix-worker': { calls: 100, errors: 2, fallbacks: 0, avgLatencyMs: 4200, p95LatencyMs: 9000, costUsd: 3.456, unpricedCalls: 7, lastFailureAt: NOW },
  },
  recent: [call(), call({ function_name: 'fix-worker', used_model: 'large-model', status: 'error', latency_ms: 4200, report_id: null }), call({ used_model: 'backup-model', fallback_used: true })],
}
const job = (key: string, over: object = {}) => ({ key, jobname: `mushi-${key}`, schedule: '14 3 * * *', word: 'OK', tone: 'ok', reason: 'Finished in 2 s', lastRunAt: '2026-12-20T03:14:00Z', failed: false, late: false, ...over })
const run = (over: object = {}) => ({ lastRun: '2026-12-20T03:14:00Z', lastStatus: 'success', successRate: 1, avgDurationMs: 900, runs: 3, stalenessMinutes: 346, staleness: 'ok', ...over })
const CRON = { byJob: { 'judge-batch': run(), 'data-retention': run({ lastStatus: 'error' }) }, jobs: [job('vuln-watch', { word: 'Needs you', tone: 'warn', late: true, reason: 'Last ran 4 days ago' }), job('judge-batch')] as object[] | null }

const h = vi.hoisted(() => ({ llm: {} as object, cron: {} as object, queue: null as object | null, posts: [] as string[], post: { ok: true, data: { status: 'ok', latencyMs: 420 } } as object }))
vi.mock('../lib/usePageData', async () => {
  const { EMPTY_HEALTH_STATS } = await import('../components/health/HealthStatsTypes')
  return {
    usePageData: (path: string | null) => ({
      data: !path ? null : path.includes('/health/stats') ? { ...EMPTY_HEALTH_STATS, hasAnyProject: true, totalCalls: 1200, errorRatePct: 0.3, fallbackRatePct: 5 } : path.includes('/health/llm') ? h.llm : path.includes('/health/cron') ? h.cron : path.includes('/queue/stats') ? h.queue : null,
      loading: false, isValidating: false, error: null, lastFetchedAt: null, reload: () => {},
    }),
  }
})
vi.mock('../lib/supabase', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  apiFetch: async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST') h.posts.push(path)
    return h.post
  },
}))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ data: { projects: [] }, resolved: true, hasAnyProject: true, error: null, activeProject: null, reload: () => {} }) }))
vi.mock('../lib/useEntitlements', () => ({ isByokLocked: () => false, useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null, has: () => true }) }))
vi.mock('../lib/realtime', () => ({ useRealtime: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))

import { HealthPage } from './HealthPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
let root: Root
let address = ''
function Address() {
  const { pathname, search } = useLocation()
  address = pathname + search
  return null
}
async function open(at: string, { phone = false } = {}) {
  window.matchMedia = ((media: string) => ({ matches: phone && media.includes('max-width'), media, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(HealthPage), createElement(Address))))
}
const rows = (label: string) => [...host.querySelectorAll(`table[aria-label="${label}"] tbody tr`)].map((tr) => [...tr.children].map((c) => c.textContent!.trim()))
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(words))!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  Object.assign(h, { llm: LLM, cron: CRON, queue: null, posts: [], post: { ok: true, data: { status: 'ok', latencyMs: 420 } } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the overview', () => {
  const problems = () => [...host.querySelectorAll('[data-testid="health-problems"] > li')].map((li) => li.querySelector('p')!.textContent)
  const filled = () => [...host.querySelectorAll('button')].filter((b) => b.dataset.buttonStrength === 'main').map((b) => b.textContent)

  it('leads with the problems, worst first, and fills one button', async () => {
    h.queue = { hasAnyProject: true, strandedReports: 2, retryableFailed: 0, stalePending: 0, recoverable: 2 }
    await open('/health')
    expect(problems()).toEqual(['2 reports stuck before triage', '1 scheduled job is overdue'])
    expect(filled()).toEqual(['Run recovery now'])
    await act(async () => button('Run recovery now').click())
    expect(h.posts).toEqual(['/v1/admin/health/cron/pipeline-recovery/trigger'])
  })

  it('draws the jobs from the same list, with no numbers over the page', async () => {
    await open('/health')
    expect(host.textContent).toContain('Scheduled jobs · 1 of 2 OK')
    expect([...host.querySelectorAll('[data-testid="health-job-bars"] li')].map((li) => li.getAttribute('data-tone'))).toEqual(['warn'])
    expect(host.querySelector('[data-testid="health-job-bars"]')!.textContent).toContain('1 more is OK.')
    expect(host.querySelector('dl')).toBeNull()
  })

  it('never calls the jobs fine when their answer did not come', async () => {
    h.cron = null as unknown as object
    await open('/health')
    expect(problems()).toEqual(['The scheduled jobs could not be read'])
    expect(host.textContent).toContain('Not checked.')
  })
})

describe('AI calls', () => {
  it('lists what the calls were for, most first, with time, cost and problems', async () => {
    await open('/health?tab=llm')
    expect(rows('AI calls by function')).toEqual([
      ['classify-report', '900', '850 ms', '2.0 s', '$0.12', '60 by the backup model', 'See calls: classify-report'],
      ['fix-worker', '100', '4.2 s', '9.0 s', '$3.46', '2 errors7 unpriced', 'See calls: fix-worker'],
    ])
    expect(rows('AI calls by model')).toEqual([['small-model', '900', '120,000', ''], ['large-model', '100', '45,000', '1 error']])
    const text = host.textContent!
    for (const words of ['5% by the backup model', '850 ms average, slowest 5% 4.2 s, newest calls only', 'Covers the newest 1,000 of 1,200 calls']) expect(text).toContain(words)
  })

  it('on a phone the same calls are rows, not a table cut after three columns', async () => {
    await open('/health?tab=llm', { phone: true })
    expect(host.querySelectorAll('table')).toHaveLength(0)
    const items = [...host.querySelectorAll('ul[aria-label="AI calls by function"] > li')].map((li) => li.textContent)
    expect(items).toHaveLength(2)
    expect(items[1]).toContain('4.2 s, slowest 5% 9.0 s · $3.46')
    expect(host.querySelectorAll('ul[aria-label="AI calls by model"] > li')).toHaveLength(2)
  })

  it('"See calls" opens the newest calls of that function', async () => {
    await open('/health?tab=llm')
    await act(async () => button('See calls: fix-worker').click())
    expect(Object.fromEntries(new URLSearchParams(address.split('?')[1]))).toEqual({ fn: 'fix-worker', tab: 'activity' })
    expect(host.querySelectorAll('[data-testid="health-recent-calls"] th[scope="rowgroup"]')).toHaveLength(1)
  })

  it('says so when nothing was called', async () => {
    h.llm = { ...LLM, totalCalls: 0, breakdownCalls: 0, byModel: {}, byFunction: {}, recent: [] }
    await open('/health?tab=llm')
    expect(host.textContent!.split('No AI calls in the last 24h').length - 1).toBe(2)
  })
})

describe('Scheduled jobs', () => {
  it('lists every job of the scheduler and runs one by hand', async () => {
    await open('/health?tab=cron')
    expect([...host.querySelectorAll('[data-testid="health-cron-jobs"] > li')].map((li) => li.getAttribute('data-testid'))).toEqual(['health-cron-vuln-watch', 'health-cron-judge-batch'])
    expect(host.textContent).toContain('Scheduled jobs · 1 of 2 OK')
    const list = host.querySelector('[data-testid="health-cron-jobs"]')!
    expect(list.querySelectorAll('button')).toHaveLength(1)
    await act(async () => list.querySelector('button')!.click())
    expect(h.posts).toEqual(['/v1/admin/health/cron/judge-batch/trigger'])
  })

  it('without the scheduler’s list the three known jobs stand in, each with its state', async () => {
    h.cron = { ...CRON, jobs: null }
    await open('/health?tab=cron')
    const states = Object.fromEntries([...host.querySelectorAll('[data-testid="health-cron-jobs"] > li')].map((li) => [li.getAttribute('data-testid'), li.getAttribute('data-tone')]))
    expect(Object.keys(states)).toEqual(['health-cron-judge-batch', 'health-cron-intelligence-report', 'health-cron-data-retention'])
    expect(states['health-cron-judge-batch']).toBe('ok')
    expect(states['health-cron-data-retention']).toBe('danger')
    // Data retention deletes: nobody starts it by hand.
    expect(host.querySelectorAll('[data-testid="health-cron-data-retention"] button')).toHaveLength(0)
  })
})

describe('Recent traces', () => {
  const groups = () => [...host.querySelectorAll('[data-testid="health-recent-calls"] th[scope="rowgroup"]')].map((t) => t.textContent)

  it('groups the newest calls and links each to its report', async () => {
    await open('/health?tab=activity')
    expect(groups()).toEqual(['classify-reportsmall-model1 call', 'fix-workerlarge-modelerror1 call', 'classify-reportbackup-modelbackup model1 call'])
    expect(host.querySelectorAll('[data-testid="health-recent-calls"] a[href="/reports/r1"]')).toHaveLength(2)
  })

  it('keeps to the filters in the address, and says so when none match', async () => {
    await open('/health?tab=activity&recent=errors')
    expect(groups()).toEqual(['fix-workerlarge-modelerror1 call'])
    act(() => root.unmount())
    root = createRoot(host)
    await open('/health?tab=activity&recent=fallbacks&fn=fix-worker')
    expect(groups()).toEqual([])
    expect(host.textContent).toContain('No calls match these filters')
  })

  it('tests a provider with one call and says what it found', async () => {
    await open('/health?tab=activity')
    expect(host.querySelector('[data-testid="health-probes"]')!.textContent).toContain('Not tested yet')
    await act(async () => button('Test now').click())
    expect(h.posts).toEqual(['/v1/admin/health/integration/anthropic'])
    expect(host.querySelector('[data-testid="health-probes"] li')!.textContent).toMatch(/Works.*420 ms · tested/)
  })
})
