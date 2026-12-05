/**
 * @vitest-environment jsdom
 *
 * /fixes?view=attempts on a phone (2026-12-04): at 390 px the attempts table was 664 px wide
 * inside a 348 px scroll box, and an opened row's detail (steps, timeline, quality) spanned the
 * whole table, so all of it scrolled sideways. On a phone the attempts are stacked rows and the
 * opened detail sits inside its row at the screen's width.
 *
 * HOW: FixesTable is rendered in jsdom with the phone media query matching, one row opened with
 * a real timeline. The markup is loaded into headless Chromium with the admin's own compiled
 * Tailwind CSS (src/index.css through @tailwindcss/vite) and measured, as in
 * CopyViewLinkButton.browser.test.tsx.
 *
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium), so `pnpm test` stays
 * browser-free:
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/fixes/FixesTable.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Browser } from 'playwright'
import { MemoryRouter } from 'react-router-dom'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(() => new Promise(() => {})) }))

import { FixesTable } from './FixesTable'
import type { FixTimelineEvent } from '../FixGitGraph'
import type { FixAttempt } from './types'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'

/** Phones the console is checked at (390), the smallest common phone, and the last width below `sm`. */
const WIDTHS = [320, 390, 639]
/** Page side padding at phone widths (Layout's px-3). */
const PAD = 12

const fix = (n: number, over: Partial<FixAttempt> = {}): FixAttempt =>
  ({
    id: `f${n}`,
    report_id: `r${n}`,
    agent: 'cursor_cloud',
    cursor_agent_id: 'bc-1234567890abcdef',
    status: 'completed',
    started_at: '2026-12-04T09:00:00Z',
    completed_at: '2026-12-04T09:12:00Z',
    report_fix_state: 'pr_open',
    is_latest_attempt: true,
    retryable: false,
    report_title: `The save button on the settings page does nothing on a phone after the second tap ${n}`,
    summary: 'Wired the save handler to the form submit and kept the button enabled while saving.',
    branch: 'mushi/fix-settings-save-button-does-nothing-on-second-tap',
    pr_url: 'https://github.com/o/r/pull/1234',
    pr_number: 1234,
    pr_state: 'open',
    commit_sha: '0123456789abcdef0123456789abcdef01234567',
    lines_changed: 42,
    files_changed: ['apps/web/src/features/settings/components/SettingsSaveButton.tsx', 'apps/web/src/features/settings/hooks/useSettingsForm.ts'],
    rationale: 'The handler was attached to the button click and the form submit, so the second tap cancelled the first.',
    ...over,
  }) as FixAttempt

const timeline: FixTimelineEvent[] = [
  { kind: 'dispatched', at: '2026-12-04T09:00:00Z', label: 'Sent to Cursor', status: 'ok' },
  { kind: 'branch', at: '2026-12-04T09:02:00Z', label: 'Branch mushi/fix-settings-save-button-does-nothing-on-second-tap', status: 'ok' },
  { kind: 'commit', at: '2026-12-04T09:08:00Z', label: 'fix(settings): one submit path for the save button', status: 'ok' },
  { kind: 'pr_opened', at: '2026-12-04T09:10:00Z', label: 'PR #1234 opened', status: 'ok' },
  { kind: 'ci_started', at: '2026-12-04T09:10:30Z', label: 'CI started', status: 'pending' },
]

function renderMarkup(): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  // The phone query matches, as it does in a real 390 px browser.
  window.matchMedia = ((q: string) => ({
    matches: /max-width:\s*639/.test(q),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(FixesTable, {
          fixes: [fix(1), fix(2), fix(3, { status: 'failed', retryable: true, error: 'Cursor API error 500: upstream', pr_url: undefined, pr_number: undefined })],
          expandedId: 'f2',
          timelines: { f2: timeline },
          traceUrlFor: () => null,
          inFlightReportIds: new Set<string>(),
          inventoryActions: {},
          onToggle: () => {},
          onRetry: () => {},
          onSelectFix: () => {},
          selectedIds: new Set<string>(),
        }),
      ),
    )
  })
  const html = container.innerHTML
  act(() => root.unmount())
  container.remove()
  return html
}

async function compileAdminCss(): Promise<string> {
  const { createServer } = await import('vite')
  const { default: tailwindcss } = await import('@tailwindcss/vite')
  const { resolve } = await import('node:path')
  const server = await createServer({
    configFile: false,
    root: resolve(__dirname, '../../..'),
    plugins: [tailwindcss()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  try {
    const mod = (await server.ssrLoadModule('/src/index.css?inline')) as { default: string }
    return mod.default
  } finally {
    await server.close()
  }
}

interface Measured {
  /** Widest sideways overflow of any element on the attempts surface, with its name. */
  overflow: { px: number; what: string }
  /** The opened row's detail: its box, and the main column's right edge. */
  detailLeft: number
  detailRight: number
  mainRight: number
  /** Every row's report title stays inside the screen. */
  titlesOutside: string[]
}

describe.skipIf(!enabled)('fix attempts on a phone (real browser)', () => {
  let browser: Browser
  let html = ''
  let css = ''

  beforeAll(async () => {
    html = renderMarkup()
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  async function measure(width: number): Promise<Measured> {
    const page = await browser.newPage({ viewport: { width, height: 1200 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 ${PAD}px">${html}</main></body></html>`,
      )
      return await page.evaluate(() => {
        const main = document.querySelector('main')!
        let worst = { px: 0, what: '' }
        for (const el of main.querySelectorAll<HTMLElement>('*')) {
          const over = el.scrollWidth - el.clientWidth
          // Only boxes that scroll or clip: a code line inside its own scroll well is fine,
          // the attempts list (or the row detail) scrolling sideways is not.
          const ox = getComputedStyle(el).overflowX
          if (over > 1 && (ox === 'auto' || ox === 'scroll') && over > worst.px) {
            const inOwnWell = el.closest('pre, code, [data-scroll-well]') !== null
            if (!inOwnWell) worst = { px: over, what: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}` }
          }
        }
        const detail = document.querySelector<HTMLElement>('[data-testid="fix-detail-panel"]')
          ?? [...main.querySelectorAll<HTMLElement>('h4')].find((h) => /What happened, step by step/.test(h.textContent ?? ''))?.closest<HTMLElement>('td > div, li > div')
          ?? null
        const d = detail?.getBoundingClientRect()
        const mainBox = main.getBoundingClientRect()
        const mainRight = mainBox.right - parseFloat(getComputedStyle(main).paddingRight)
        // The rows' report titles (the detail's step canvas is clipped in its own box).
        const titlesOutside = [...main.querySelectorAll<HTMLAnchorElement>('a[href^="/reports/r"]')]
          .filter((a) => /^The save button/.test(a.textContent ?? ''))
          .filter((a) => a.getBoundingClientRect().right > mainRight + 0.5)
          .map((a) => a.textContent?.trim().slice(0, 40) ?? '')
        return {
          overflow: worst,
          detailLeft: d ? d.left : NaN,
          detailRight: d ? d.right : NaN,
          mainRight,
          titlesOutside,
        }
      })
    } finally {
      await page.close()
    }
  }

  it.each(WIDTHS)('at %ipx nothing scrolls sideways and the opened detail fits the screen', async (width) => {
    const m = await measure(width)
    expect(m.overflow.px, `sideways scroll in ${m.overflow.what}`).toBeLessThanOrEqual(1)
    expect(Number.isNaN(m.detailRight), 'the opened row shows its detail').toBe(false)
    expect(m.detailLeft).toBeGreaterThanOrEqual(PAD - 0.5)
    expect(m.detailRight, 'detail right edge past the screen').toBeLessThanOrEqual(m.mainRight + 0.5)
    expect(m.titlesOutside, 'report titles past the screen').toEqual([])
  })
})
