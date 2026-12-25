/**
 * FILE: apps/admin/src/components/qa-coverage/TestPane.standing.test.tsx
 * PURPOSE: The controls of a scheduled test in the pane. A skipped-only test shows no
 *          0% rate and never reads as a failure. A list row holds no button of its own
 *          (axe nested-interactive), and its whole line opens the test.
 *          The run control shows the words "Run now", not only a play icon,
 *          and sets its own 32 px minimum size. A Chromium check, when the browser
 *          is installed, measures the control at least 24 x 24 px.
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { MemoryRouter } from 'react-router-dom'
import { PaneItem } from '../split/PaneItem'
import { TestStanding } from './TestPane'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const coverage = {
  story_id: 's1',
  project_id: 'p1',
  name: 'Checkout',
  enabled: true,
  browser_provider: 'local',
  last_run_status: 'skipped',
  runs_24h: 3,
  passed_24h: 0,
  failed_24h: 0,
  error_24h: 0,
  pass_rate_pct: null as number | null,
  last_run_at: '2026-10-28T00:00:00.000Z',
  last_failure_url: 'https://example.com/replay',
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('a scheduled test in the pane', () => {
  it('keeps every control out of the list row, whose whole line opens the test', async () => {
    const onPick = vi.fn()
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(PaneItem, { 'data-testid': 'qa-test-row', id: 's1', name: 'Checkout', at: coverage.last_run_at, current: false, to: { search: 'story=s1' }, onPick, children: 'Did not run' })))
    })
    const row = host.querySelector<HTMLElement>('[data-testid="qa-test-row"]')!
    expect(row.querySelectorAll('button')).toHaveLength(0)
    expect(row.querySelectorAll('a')).toHaveLength(1)
    expect(row.querySelector('a')!.getAttribute('href')).toContain('story=s1')
    await act(async () => { row.querySelector('a')!.click() })
    await act(async () => { row.click() })
    expect(onPick).toHaveBeenCalledTimes(2)
  })

  it('has Run now and the replay as controls of their own, and no 0% for a skipped test', async () => {
    const onRunNow = vi.fn()
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false, onRunNow }))
    })
    const play = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Run now'))!
    const replay = host.querySelector('a[href="https://example.com/replay"]')!
    expect(play).toBeTruthy()
    expect(replay).toBeTruthy()
    expect(play.contains(replay)).toBe(false)
    expect(play.closest('[role="button"]')).toBeNull()
    // Three skipped attempts are counted as skipped, never as runs that failed.
    expect(host.querySelector('[data-testid="qa-day"]')?.textContent).toBe('3 skipped in the last 24 hours, nothing checked')
    expect(host.textContent).not.toContain('0%')
    await act(async () => { play.click() })
    expect(onRunNow).toHaveBeenCalledWith('s1')
  })

  it('names a queued run in words', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: true, onRunNow: vi.fn() }))
    })
    const play = host.querySelector('button[data-button-kind="run"]')
    expect(play?.textContent).toContain('Queued…')
    expect(play?.textContent).not.toContain('Run now')
  })

  it('gives the run control its own minimum size', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false, onRunNow: vi.fn() }))
    })
    const tokens = (host.querySelector('button[data-button-kind="run"]')?.getAttribute('class') ?? '').split(/\s+/)
    expect(tokens).toContain('min-h-8')
    expect(tokens).toContain('min-w-8')
  })

  // The unit job does not install a browser. Skip there; run wherever Chromium is present.
  const chromiumBin = (() => {
    try {
      const { chromium } = createRequire(import.meta.url)('playwright') as {
        chromium: { executablePath: () => string }
      }
      const bin = chromium.executablePath()
      return existsSync(bin) ? bin : null
    } catch {
      return null
    }
  })()

  it.skipIf(!chromiumBin)('renders the run control at least 24 x 24 px', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false, onRunNow: vi.fn() }))
    })
    const classNames = new Set<string>()
    for (const el of [host, ...Array.from(host.querySelectorAll('*'))]) {
      for (const token of (el.getAttribute('class') ?? '').split(/\s+/)) if (token) classNames.add(token)
    }
    const require = createRequire(import.meta.url)
    const fromVite = createRequire(require.resolve('@tailwindcss/vite'))
    const { compile } = await import(fromVite.resolve('@tailwindcss/node')) as {
      compile: (css: string, options: { base: string, onDependency: () => void }) => Promise<{ build: (candidates: string[]) => string }>
    }
    const compiler = await compile('@import "tailwindcss";\n', { base: join(__dirname, '../..'), onDependency() {} })
    const utilityCss = compiler.build([...classNames])

    const { chromium } = require('playwright') as {
      chromium: { launch: () => Promise<{ newPage: (opts: { viewport: { width: number, height: number } }) => Promise<PwPage>, close: () => Promise<void> }> }
    }
    const browser = await chromium.launch()
    try {
      for (const width of [1280, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } })
        await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${utilityCss}</style></head><body style="margin:0"><div style="width:320px">${host.innerHTML}</div></body></html>`, { waitUntil: 'load' })
        const box = await page.evaluate(() => {
          const r = document.querySelector('button[data-button-kind="run"]')!.getBoundingClientRect()
          return { width: r.width, height: r.height }
        })
        expect(box.width, `${width}px ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(24)
        expect(box.height, `${width}px ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(24)
      }
    } finally {
      await browser.close()
    }
  })

  it('still shows a real 0% when finished runs failed', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, {
        test: { ...coverage, last_run_status: 'failed', pass_rate_pct: 0, failed_24h: 3, last_failure_url: null },
        queued: false,
        onRunNow: vi.fn(),
      }))
    })
    expect(host.textContent).toContain('0%')
    expect(host.querySelector('[data-testid="qa-day"]')?.textContent).toBe('0% passed in the last 24 hours (0 of 3 runs)')
    expect(host.querySelector('[data-testid="qa-skip-reason"]')).toBeNull()
  })

  it('says why a local story was skipped and holds the fix: Run in the cloud and the CLI command', async () => {
    const onRunInCloud = vi.fn()
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false, onRunNow: vi.fn(), onRunInCloud }))
    })
    const reason = host.querySelector('[data-testid="qa-skip-reason"]')!
    expect(reason.textContent).toMatch(/runs? on your computer/i)
    expect(reason.textContent).toContain('mushi qa run s1')
    const cloud = [...reason.querySelectorAll('button')].find((b) => b.textContent?.includes('Run in the cloud'))!
    expect(cloud).toBeTruthy()
    await act(async () => { cloud.click() })
    expect(onRunInCloud).toHaveBeenCalledWith('s1')
  })

  it('never offers the cloud for a Playwright script: it could pass there without running', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false, cloudCan: false, onRunNow: vi.fn(), onRunInCloud: vi.fn() }))
    })
    const reason = host.querySelector('[data-testid="qa-skip-reason"]')!
    expect(reason.textContent).toContain('Playwright script')
    expect(reason.textContent).toContain('mushi qa run s1')
    expect([...reason.querySelectorAll('button')].some((b) => b.textContent?.includes('Run in the cloud'))).toBe(false)
  })

  it('gives a viewer the command but no button that changes the story', async () => {
    await act(async () => {
      root.render(createElement(TestStanding, { test: coverage, queued: false }))
    })
    const reason = host.querySelector('[data-testid="qa-skip-reason"]')!
    expect(reason.textContent).toContain('mushi qa run s1')
    expect([...reason.querySelectorAll('button')].some((b) => b.textContent?.includes('Run in the cloud'))).toBe(false)
  })
})

interface PwPage {
  setContent: (html: string, opts: { waitUntil: 'load' }) => Promise<void>
  evaluate: <T>(fn: () => T) => Promise<T>
}
