/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/explore/codeMapRuns.test.tsx
 * PURPOSE: "Rebuild the code map" and "Retry indexing now" say how they ended, from what the server
 *          stored. An error that was there before, or no answer, is never read as an end.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ start: {} as object, job: {} as object }))
vi.mock('../../lib/supabase', () => ({
  apiFetch: async (path: string, init?: { method?: string }) => {
    if (path.endsWith('/codebase/settings')) return { ok: true, data: { scope_paths: null, exclude_globs: null, output_language: 'en' } }
    if (init?.method === 'POST') return mocks.start
    return { ok: true, data: mocks.job }
  },
}))

import { ExploreIndexScopePanel, rebuildEnd } from './ExploreIndexScopePanel'
import { readEnd, useRetryIndexing } from './useRetryIndexing'
import type { ExploreStats } from './ExploreStatsTypes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const line = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''
const press = (label: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click())
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  mocks.start = { ok: true, data: { job_id: 'j1', status: 'queued' } }
  mocks.job = { id: 'j1', status: 'queued' }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('Rebuild the code map', () => {
  const onRebuilt = vi.fn()
  const open = async () => {
    onRebuilt.mockClear()
    await act(async () => root.render(createElement(ExploreIndexScopePanel, { projectId: 'p1', mayChange: true, onRebuilt })))
    await press('Rebuild the code map')
  }

  it('waits, runs, then says what the new map holds and reads the page again', async () => {
    await open()
    expect(line('map-rebuild-run')).toContain('waits for its turn')
    mocks.job = { id: 'j1', status: 'running' }
    await pass(11_000)
    expect(line('map-rebuild-run')).toContain('is being rebuilt')
    expect(onRebuilt).not.toHaveBeenCalled()
    mocks.job = { id: 'j1', status: 'completed', plan: { node_count: 1200, edge_count: 1 } }
    await pass(11_000)
    expect(line('map-rebuild-run')).toContain('The code map was rebuilt: 1,200 parts of your code and 1 link between them.')
    expect(onRebuilt).toHaveBeenCalledTimes(1)
  })

  it('no answer after the limit is not a failure, and an answer that comes later still shows', async () => {
    await open()
    await pass(6 * 60_000)
    expect(line('map-rebuild-run')).toContain('No answer yet after 5 minutes. It may still come')
    expect(line('map-rebuild-run')).not.toMatch(/fail/i)
    mocks.job = { id: 'j1', status: 'completed', plan: { node_count: 3, edge_count: 2 } }
    await pass(61_000)
    expect(line('map-rebuild-run')).toContain('The code map was rebuilt: 3 parts of your code and 2 links between them.')
  })

  it('a refusal says that it did not start, and why', async () => {
    mocks.start = { ok: false, error: { code: 'FORBIDDEN', message: 'No.' } }
    await open()
    expect(line('map-rebuild-run')).toContain('The rebuild did not start.')
  })

  it('tells an unchanged map and a failed one from a new one', () => {
    expect(rebuildEnd({ id: 'j', status: 'completed', plan: { unchanged: true } })).toMatchObject({ status: 'idle', text: expect.stringContaining('has not changed') })
    const failed = rebuildEnd({ id: 'j', status: 'failed', error: 'codebase_nodes write failed: x' })
    expect(failed.status).toBe('failed')
    expect(failed.text).toContain('the old one stays. The new map could not be saved.')
    expect(failed.text).not.toContain('codebase_nodes')
  })
})

describe('Retry indexing now', () => {
  const T1 = '2026-12-27T01:00:00Z'
  const T2 = '2026-12-27T02:00:00Z'

  it('reads an end only from something that changed', () => {
    const before = { lastIndexedAt: T1, lastIndexError: 'rate limit' }
    expect(readEnd(before, before)).toBeNull()
    expect(readEnd(before, { lastIndexedAt: T1, lastIndexError: null })).toBeNull()
    expect(readEnd(before, { lastIndexedAt: T1, lastIndexError: 'initial sweep kick failed: timeout' })).toBeNull()
    // The starter gave up waiting: the read may still be going. Any other reply of the reader's is an end.
    expect(readEnd(before, { lastIndexedAt: T1, lastIndexError: 'initial sweep kick failed: HTTP 504 {"code":"IDLE_TIMEOUT"}' })).toBeNull()
    expect(readEnd(before, { lastIndexedAt: T1, lastIndexError: 'initial sweep kick failed: HTTP 500 {}' })).toBe('failed')
    expect(readEnd(before, { lastIndexedAt: T1, lastIndexError: 'repo not found' })).toBe('failed')
    expect(readEnd(before, { lastIndexedAt: T2, lastIndexError: 'repo not found' })).toBe('failed')
    expect(readEnd(before, { lastIndexedAt: T2, lastIndexError: null })).toBe('read')
  })

  const reload = vi.fn()
  function Page({ stats }: { stats: ExploreStats }) {
    const reading = useRetryIndexing({ projectId: 'p1', stats, reload })
    return createElement('div', null, createElement('button', { onClick: reading.retry }, 'Retry'), reading.line)
  }
  const show = (over: object) => act(async () => root.render(createElement(MemoryRouter, null, createElement(Page, { stats: { lastIndexedAt: T1, lastIndexError: 'rate limit', indexNote: null, repoUrl: null, indexedFiles: 12, ...over } as unknown as ExploreStats }))))

  it('runs until the server reports an end, then says how many files were read', async () => {
    reload.mockClear()
    await show({})
    await press('Retry')
    expect(line('index-run')).toContain('is reading your code from GitHub')
    await pass(11_000)
    expect(reload).toHaveBeenCalled()
    expect(line('index-run')).toContain('is reading your code from GitHub')
    await show({ lastIndexedAt: T2, lastIndexError: null })
    expect(line('index-run')).toContain('The code was read again: 12 files.')
  })

  it("the reader's own crash is said in words, and an error cleared later never turns into a success", async () => {
    await show({})
    await press('Retry')
    await show({ lastIndexError: 'initial sweep kick failed: HTTP 401 {"msg":"bad key"}' })
    expect(line('index-run')).toContain('The code was not read to the end. The part of Mushi Mushi that reads code stopped with an error.')
    expect(line('index-run')).not.toMatch(/401|bad key|GitHub/)
    await show({ lastIndexError: null })
    expect(line('index-run')).toBe('')
  })

  it('a read less than 2 minutes ago is no failure, another refusal is', async () => {
    mocks.start = { ok: false, error: { code: 'ALREADY_INDEXING', message: 'Indexing started less than 2 minutes ago.' } }
    await show({})
    await press('Retry')
    expect(line('index-run')).toContain('No new read was started, because one started or ended less than 2 minutes ago.')
    mocks.start = { ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot re-run indexing' } }
    await press('Retry')
    expect(line('index-run')).toContain('The read did not start. Viewers cannot re-run indexing')
  })
})
