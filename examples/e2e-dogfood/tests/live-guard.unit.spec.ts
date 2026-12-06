/**
 * live-guard.ts without a network: a fake backend answers the probes, and each test keeps its
 * own state file. Tagged @live so CI runs it with the live subset; it sends nothing.
 *
 * Imports Playwright's own `test`, not fixtures.ts: the fixtures probe the real backend.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { abortReason, noteBackendStatus, probeBackend, takeToken } from './live-guard'

const KEYS = ['VITE_SUPABASE_URL', 'E2E_LIVE_STATE_FILE', 'E2E_LIVE_BUDGET', 'E2E_LIVE_RPS', 'E2E_LIVE_BURST'] as const
let saved: Record<string, string | undefined> = {}

test.beforeEach(({}, testInfo) => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  process.env.VITE_SUPABASE_URL = 'https://example.supabase.co'
  process.env.E2E_LIVE_STATE_FILE = path.join(os.tmpdir(), `mushi-live-guard-unit-${process.pid}-${testInfo.testId}.json`)
  process.env.E2E_LIVE_BURST = '1000'
  process.env.E2E_LIVE_BUDGET = '1000'
})

test.afterEach(() => {
  fs.rmSync(process.env.E2E_LIVE_STATE_FILE!, { force: true })
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

/** A backend whose health probe answers `status` after `delays[i]` ms. */
function fakeBackend(status: number, delays: number[]): APIRequestContext {
  let i = 0
  return {
    get: async () => {
      await new Promise((r) => setTimeout(r, delays[Math.min(i++, delays.length - 1)]))
      return { status: () => status }
    },
  } as unknown as APIRequestContext
}

test.describe('live guard', { tag: '@live' }, () => {
  test('a spent budget stops the run, and every later request', async () => {
    process.env.E2E_LIVE_BUDGET = '3'
    for (let i = 0; i < 3; i++) await takeToken()
    await expect(takeToken()).rejects.toThrow('request budget of 3 used')
    expect(abortReason()).toBe('request budget of 3 used')
    await expect(takeToken()).rejects.toThrow('run aborted')
  })

  test('paces requests to the rate once the burst is spent, and never faster than 0.7 a second', async () => {
    // Asking for 10 a second gets the 0.7 cap.
    process.env.E2E_LIVE_RPS = '10'
    process.env.E2E_LIVE_BURST = '1'
    const started = Date.now()
    for (let i = 0; i < 2; i++) await takeToken()
    // One from the burst, then the next one about 1.43 s later.
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_300)
  })

  test('serves waiters in the order they asked, so none starves', async () => {
    process.env.E2E_LIVE_BURST = '1'
    const done: number[] = []
    await Promise.all([0, 1, 2].map((i) => takeToken().then(() => done.push(i))))
    expect(done).toEqual([0, 1, 2])
  })

  test('a 5xx health probe stops the run', async () => {
    await probeBackend(fakeBackend(503, [1]))
    expect(abortReason()).toBe('health probe HTTP 503')
  })

  test('a 5xx a page saw stops the run', () => {
    noteBackendStatus(200, '/functions/v1/api/v1/admin/setup')
    expect(abortReason()).toBeNull()
    noteBackendStatus(504, '/functions/v1/api-loop/v1/admin/work/lanes')
    expect(abortReason()).toBe('HTTP 504 from /functions/v1/api-loop/v1/admin/work/lanes')
  })

  test('a backend twice as slow as its baseline stops the run', async () => {
    const backend = fakeBackend(200, [5, 5, 5, 1000, 1000])
    for (let i = 0; i < 3; i++) await probeBackend(backend)
    expect(abortReason()).toBeNull()
    await probeBackend(backend)
    expect(abortReason()).toBeNull()
    await probeBackend(backend)
    expect(abortReason()).toMatch(/^backend slowed: health probe median \d+ ms vs baseline \d+ ms$/)
  })

  test('a local stack is not guarded', async () => {
    process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.E2E_LIVE_BUDGET = '1'
    for (let i = 0; i < 5; i++) await takeToken()
    noteBackendStatus(500, '/x')
    expect(abortReason()).toBeNull()
  })
})
