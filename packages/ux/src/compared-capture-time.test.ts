/**
 * A compared capture waits longer for each picture. Pages that never hold still take the whole wait on
 * every load: that may leave a second load out, and never fails or cuts off the run. No browser: the
 * clock moves only while the capture waits.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSession } from './capture.js'
import type { CaptureRequest } from './capture-request.js'
import { capturePages } from './capture-signed-in.js'
import { captureFolder, COMPARED_WAIT } from './scorecard.js'
import type { ComparedFacts } from './second-load.js'

/** The share of a run's time a branch capture gives this step (packages/cli/src/worker/branch-capture.ts). */
const CAPTURE_MINUTES = 14
const pages = Array.from({ length: 8 }, (_, i) => ({ key: `/__head__/p${i}`, path: `/p${i}`, label: `Page ${i}` }))

let out: string
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'mushi-ux-time-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(out, { recursive: true, force: true })
})

/** A browser whose pages change their words every second for ever, and take `openMs` to open. */
function tickingSession(openMs: number): BrowserSession {
  const pass = (ms: number) => void vi.setSystemTime(Date.now() + ms)
  const page = {
    on: () => {},
    isClosed: () => false,
    setViewportSize: async () => {},
    goto: async () => (pass(openMs), {}),
    waitForTimeout: async (ms: number) => pass(ms),
    waitForLoadState: async () => {},
    screenshot: async () => Buffer.from([1]),
    evaluate: async () => {
      const text = `Tick ${Math.floor(Date.now() / 1000)}`
      return { title: 'Clock', breadcrumb: '', headings: [], text, controls: [], overflowX: false, busy: false, sig: text, viewport: { width: 1, height: 1 }, skeletons: [], pulses: [], textLength: 900 }
    },
    url: () => 'https://app.test/p',
    locator: () => ({ count: async () => 0 }),
  }
  return { freshContext: async () => ({ newPage: async () => page, close: async () => {} }), ignore: [] } as unknown as BrowserSession
}

async function run(openMs: number) {
  const result: Parameters<typeof capturePages>[5] = { taken: 0, total: 0, failed: [] }
  const req = { url: 'https://app.test/', pages, viewport: { width: 1280, height: 800 }, minutes: CAPTURE_MINUTES, loads: 2, account: null, linkKey: null } as unknown as CaptureRequest
  await capturePages(req, out, tickingSession(openMs), null, () => {}, result)
  const facts = pages.map((p) => JSON.parse(readFileSync(join(out, 'pages', captureFolder(p.key), 'facts.json'), 'utf8')) as ComparedFacts)
  return { result, facts, minutes: Date.now() / 60_000 }
}

describe('a compared capture of pages that never hold still', () => {
  it('takes both loads of all eight in its time, each marked as never settled', async () => {
    const { result, facts, minutes } = await run(1000)
    expect(result).toMatchObject({ taken: 8, failed: [] })
    for (const f of facts) {
      expect(f.settleMs).toBeGreaterThanOrEqual(COMPARED_WAIT.maxMs)
      expect(f.second).toMatchObject({ settleMs: expect.any(Number) })
    }
    expect(minutes).toBeLessThan(CAPTURE_MINUTES)
  })

  it('on a slow server keeps every first picture, leaves second loads out for lack of time, and does not fail', async () => {
    const { result, facts, minutes } = await run(45_000)
    expect(result).toMatchObject({ taken: 8, failed: [] })
    expect(facts.map((f) => f.second && 'missing' in f.second ? f.second.missing : 'there').filter((x) => x === 'time').length).toBeGreaterThan(0)
    // No load starts past the limit, so the step ends within one page's own time of it.
    expect(minutes).toBeLessThan(CAPTURE_MINUTES + (45_000 + COMPARED_WAIT.maxMs) / 60_000)
  })
})
