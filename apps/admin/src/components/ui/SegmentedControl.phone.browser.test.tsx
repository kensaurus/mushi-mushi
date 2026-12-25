/**
 * @vitest-environment jsdom
 *
 * A segmented control on a phone (consistency pass 2026-12-06): Compliance's five tabs ran 53 px
 * past a 390 px column ("Reside…") and nothing scrolled them into view. The default track (neither
 * `wrap` nor `scrollable`) now wraps below `sm`; from `sm` up it stays one row.
 *
 * HOW: the control is rendered in jsdom, then the markup is loaded into headless Chromium with the
 * admin's own compiled Tailwind CSS and measured, as in PipelinePace.phone.browser.test.tsx.
 * Runs only with MUSHI_ADMIN_BROWSER_TESTS=1 (it launches Chromium):
 *   MUSHI_ADMIN_BROWSER_TESTS=1 pnpm --filter @mushi-mushi/admin exec vitest run src/components/ui/SegmentedControl.phone.browser.test.tsx
 */

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SegmentedControl } from './forms'

const enabled = process.env.MUSHI_ADMIN_BROWSER_TESTS === '1'
const WIDTHS = [320, 390, 639]
const PAD = 12
// Compliance's tabs, the shape the pass found cut off.
const OPTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'retention', label: 'Retention' },
  { id: 'dsars', label: 'DSARs' },
  { id: 'residency', label: 'Residency' },
] as const

// Personas' choice of test account: one option longer than a phone's column.
const LONG = [
  { id: 'overview', label: 'Off' },
  { id: 'evidence', label: 'A hook in your app' },
  { id: 'retention', label: "This Mushi Mushi's own sign-in (operators) and some more words" },
] as const

function renderMarkup(withLabel: boolean, long = false): string {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(createElement(SegmentedControl, { value: 'overview', options: long ? LONG : OPTIONS, wrap: long, onChange: () => {}, ariaLabel: 'Compliance sections', ...(withLabel ? { label: 'Show' } : {}) }))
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

describe.skipIf(!enabled)('SegmentedControl on a phone (real browser)', () => {
  let browser: Browser
  let css = ''

  beforeAll(async () => {
    css = await compileAdminCss()
    const { chromium } = await import('playwright')
    const channel = process.env.MUSHI_ADMIN_BROWSER_CHANNEL
    browser = await chromium.launch(channel ? { channel } : {})
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  const cases = WIDTHS.flatMap((w) => [[w, false, false], [w, true, false], [w, false, true]] as const)
  it.each(cases)('at %i px (label: %s, a long option: %s) every tab stays inside the page column', async (width, withLabel, long) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    try {
      await page.setContent(
        `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head>` +
          `<body style="margin:0"><main style="padding:0 ${PAD}px">${renderMarkup(withLabel, long)}</main></body></html>`,
      )
      const m = await page.evaluate(() => {
        const main = document.querySelector('main')!
        const right = main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight)
        const outside = [...main.querySelectorAll<HTMLElement>('[role="radio"]')]
          .filter((el) => el.getBoundingClientRect().right > right + 0.5)
          .map((el) => el.textContent)
        const rows = new Set([...main.querySelectorAll<HTMLElement>('[role="radio"]')].map((el) => Math.round(el.getBoundingClientRect().top))).size
        return { outside, rows, pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth }
      })
      expect(m.outside).toEqual([])
      expect(m.pageScroll).toBe(0)
      // From sm up (640) the five tabs fit one row; 639 is the last phone width.
      if (width >= 640) expect(m.rows).toBe(1)
    } finally {
      await page.close()
    }
  })
})
