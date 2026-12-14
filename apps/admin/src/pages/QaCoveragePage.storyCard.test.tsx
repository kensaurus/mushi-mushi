/**
 * FILE: apps/admin/src/pages/QaCoveragePage.storyCard.test.tsx
 * PURPOSE: Story card controls stay siblings. A card button that wraps Run
 *          fails axe nested-interactive. A skipped-only story shows no 0% rate.
 *          The card's run control shows the words "Run now", not only a play icon,
 *          and sets its own 32 px minimum size. A Chromium check, when the browser
 *          is installed, measures the control at least 24 x 24 px.
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))

import { StoryCard } from './QaCoveragePage'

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

describe('StoryCard controls', () => {
  it('keeps Run and Replay outside the open button', async () => {
    const onSelect = vi.fn()
    const onRunNow = vi.fn()
    await act(async () => {
      root.render(createElement(StoryCard, { coverage, isQueued: false, onRunNow, onSelect, highlighted: false }))
    })

    const open = host.querySelector('button[aria-label="Open Checkout"]')
    const play = host.querySelector('button[aria-label="Run now, Checkout"]')
    const replay = host.querySelector('a[href="https://example.com/replay"]')
    expect(open).toBeTruthy()
    expect(play).toBeTruthy()
    // The play glyph is not the name: the card shows the same words as the drawer.
    expect(play!.textContent).toContain('Run now')
    expect(replay).toBeTruthy()
    expect(open!.contains(play!)).toBe(false)
    expect(open!.contains(replay!)).toBe(false)
    expect(play!.closest('[role="button"]')).toBeNull()
    // The state is a mark with a plain word; the runner is named in words, not "Local". A skipped
    // run did not run: the word is "Did not run", never a failure (review 2026-12-14 M3).
    expect(host.querySelector('[data-testid="status-pill"][data-status="cancelled"]')?.textContent).toContain('Did not run')
    expect(host.querySelector('[data-testid="qa-story-runner"]')?.textContent).toBe('On your computer')
    expect(host.textContent).not.toContain('0%')

    await act(async () => { (open as HTMLButtonElement).click() })
    expect(onSelect).toHaveBeenCalledWith('s1')
    expect(onRunNow).not.toHaveBeenCalled()

    onSelect.mockClear()
    await act(async () => { (play as HTMLButtonElement).click() })
    expect(onRunNow).toHaveBeenCalledWith('s1')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('names a queued run in words', async () => {
    await act(async () => {
      root.render(createElement(StoryCard, { coverage, isQueued: true, onRunNow: vi.fn(), onSelect: vi.fn(), highlighted: false }))
    })
    const play = host.querySelector('button[aria-label="Queued…, Checkout"]')
    expect(play?.textContent).toContain('Queued…')
    expect(play?.textContent).not.toContain('Run now')
  })

  it('gives the run control its own minimum size', async () => {
    await act(async () => {
      root.render(createElement(StoryCard, { coverage, isQueued: false, onRunNow: vi.fn(), onSelect: vi.fn(), highlighted: false }))
    })
    const tokens = (host.querySelector('button[aria-label="Run now, Checkout"]')?.getAttribute('class') ?? '').split(/\s+/)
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
      root.render(createElement(StoryCard, { coverage, isQueued: false, onRunNow: vi.fn(), onSelect: vi.fn(), highlighted: false }))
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
          const r = document.querySelector('button[aria-label="Run now, Checkout"]')!.getBoundingClientRect()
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
      root.render(createElement(StoryCard, {
        coverage: { ...coverage, last_run_status: 'failed', pass_rate_pct: 0, failed_24h: 3, last_failure_url: null },
        isQueued: false,
        onRunNow: vi.fn(),
        onSelect: vi.fn(),
        highlighted: false,
      }))
    })
    expect(host.textContent).toContain('0%')
    expect(host.querySelector('[data-testid="status-pill"][data-status="failed"]')?.textContent).toContain('Failed')
    expect(host.querySelector('[data-testid="qa-skip-reason"]')).toBeNull()
  })

  it('says why a local story was skipped and holds the fix: Run in the cloud and the CLI command', async () => {
    const onRunInCloud = vi.fn()
    await act(async () => {
      root.render(createElement(StoryCard, { coverage, isQueued: false, onRunNow: vi.fn(), onSelect: vi.fn(), highlighted: false, onRunInCloud }))
    })
    const reason = host.querySelector('[data-testid="qa-skip-reason"]')!
    expect(reason.textContent).toMatch(/runs? on your computer/i)
    expect(reason.textContent).toContain('mushi qa run s1')
    const cloud = [...reason.querySelectorAll('button')].find((b) => b.textContent?.includes('Run in the cloud'))!
    expect(cloud).toBeTruthy()
    await act(async () => { cloud.click() })
    expect(onRunInCloud).toHaveBeenCalledWith('s1')
  })

  it('gives a viewer the command but no button that changes the story', async () => {
    await act(async () => {
      root.render(createElement(StoryCard, { coverage, isQueued: false, onSelect: vi.fn(), highlighted: false }))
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
